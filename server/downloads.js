/**
 * Descargas offline — guarda películas completas en disco y las sirve con Range.
 *
 * Uso (server/index.js):
 *   import { registerDownloadRoutes } from './downloads.js';
 *   const downloads = registerDownloadRoutes(app, {
 *     getClient,                       // REQUIRED  () => WebTorrent client (lazy OK)
 *     downloadsDir,                    // REQUIRED  carpeta escribible (se crea)
 *     makeMagnet,                      // optional  (hash, title) => magnet URI
 *     fetchTorrentBuffer,              // optional  async (hash) => Buffer .torrent (apibay)
 *     announce,                        // optional  string[] trackers extra
 *     onTorrentReplaced,               // optional  (torrent) => void; ver "Streaming" abajo
 *     maxActive: 2,                    // optional  descargas simultáneas (resto en cola)
 *     log                              // optional  (msg) => void
 *   });
 *   // devuelve { getTorrent(hash), list(), flush(), shutdown() }
 *
 * Índice persistente: <downloadsDir>/downloads.json
 *
 * Streaming + descarga del mismo hash:
 *  - Si el torrent ya está en el cliente con almacenamiento en disco (escritorio),
 *    se reutiliza tal cual (los datos quedan en su ruta, p. ej. %TEMP%/webtorrent).
 *  - Si está en RAM (MemoryChunkStore, móvil) no puede guardarse: si se pasa
 *    `onTorrentReplaced`, se destruye y se vuelve a añadir en disco y se notifica
 *    el nuevo torrent para que index.js lo registre en su mapa; si no, la
 *    descarga queda en cola hasta que el streaming se cierre.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import express from 'express';
import MemoryChunkStore from 'memory-chunk-store';
import { resolveFfmpegPath } from './ffmpeg-path.js';
import { SUB_EXTS, listDownloadTracks, getDownloadTrackVtt, fetchOnlineSidecars, removeSubCache } from './download-subtitles.js';

const VIDEO_EXTS = ['.mp4', '.mkv', '.webm', '.avi', '.mov', '.m4v'];
const MIME = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.mov': 'video/quicktime'
};
const STATUSES = new Set(['queued', 'downloading', 'paused', 'completed', 'error']);
const HEX_RE = /^[a-f0-9]{40}$/;
const B32_RE = /^[a-z2-7]{32}$/;

function base32ToHex(str) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = '';
  for (const ch of str) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
  let hex = '';
  for (let i = 0; i + 4 <= bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex.slice(0, 40);
}

export function normalizeHash(raw) {
  const h = String(raw || '').trim().toLowerCase();
  if (HEX_RE.test(h)) return h;
  if (B32_RE.test(h)) return base32ToHex(h);
  return null;
}

function isVideo(name) {
  const lower = String(name || '').toLowerCase();
  return VIDEO_EXTS.some((ext) => lower.endsWith(ext));
}

function pickLargestVideo(files) {
  if (!files?.length) return null;
  const videos = files.filter((f) => isVideo(f.name));
  const pool = videos.length ? videos : files;
  return pool.reduce((best, f) => (f.length > best.length ? f : best), pool[0]);
}

function mimeFor(name) {
  return MIME[path.extname(String(name || '')).toLowerCase()] || 'application/octet-stream';
}

function cleanText(value, max = 300) {
  if (value == null) return null;
  const s = String(value).trim();
  return s ? s.slice(0, max) : null;
}

/** Ruta real del archivo según el chunk store (fs-chunk-store sanea nombres). */
function resolveStorePath(torrent, file) {
  let store = torrent.store;
  for (let depth = 0; store && depth < 5; depth++) {
    const files = Array.isArray(store.files) ? store.files : null;
    if (files) {
      const match = files.find((f) => f && f.offset === file.offset && f.length === file.length && f.path);
      if (match) return match.path;
    }
    store = store.store || store._store || null;
  }
  return path.join(torrent.path || '', file.path || file.name);
}

function isMemoryBacked(torrent) {
  return torrent?._store === MemoryChunkStore || torrent?._store?.name === 'MemoryChunkStore';
}

function fallbackMagnet(hash, title, announce) {
  const tr = (announce || []).map((t) => `&tr=${encodeURIComponent(t)}`).join('');
  return `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(title || hash)}${tr}`;
}

function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m) return null;
  let start;
  let end;
  if (m[1] === '' && m[2] === '') return null;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return 'invalid';
  return { start, end };
}

export function registerDownloadRoutes(app, deps = {}) {
  const {
    getClient,
    downloadsDir,
    makeMagnet,
    fetchTorrentBuffer,
    announce,
    onTorrentReplaced,
    maxActive = 2,
    log = (msg) => console.log(`[downloads] ${msg}`)
  } = deps;

  if (!app || typeof app.get !== 'function') throw new Error('registerDownloadRoutes: falta app de Express');
  if (!downloadsDir) throw new Error('registerDownloadRoutes: falta downloadsDir');
  if (typeof getClient !== 'function') log('AVISO: falta getClient — solo se podrán reproducir descargas completadas');

  const isMobile = Boolean(process.env.DATADIR);
  const indexFile = path.join(downloadsDir, 'downloads.json');
  const entries = new Map(); // hash -> entry
  const active = new Map(); // hash -> { torrent, owned, file }
  const starting = new Set();
  let saveTimer = null;
  let tickTimer = null;
  let closed = false;

  try {
    fs.mkdirSync(downloadsDir, { recursive: true });
  } catch (err) {
    log(`No se pudo crear ${downloadsDir}: ${err.message}`);
  }

  // ---------- persistencia ----------

  function serializable(entry) {
    const { downloadSpeed, peers, finalizing, ...rest } = entry;
    return rest;
  }

  function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    try {
      const data = JSON.stringify([...entries.values()].map(serializable), null, 1);
      const tmp = `${indexFile}.tmp`;
      fs.writeFileSync(tmp, data);
      fs.renameSync(tmp, indexFile);
    } catch (err) {
      log(`No se pudo guardar el índice: ${err.message}`);
    }
  }

  function save() {
    if (saveTimer) return;
    saveTimer = setTimeout(saveNow, 800);
    saveTimer.unref?.();
  }

  function setStatus(entry, status, extra = {}) {
    entry.status = status;
    Object.assign(entry, extra);
    if (status !== 'downloading') {
      entry.downloadSpeed = 0;
      entry.peers = 0;
    }
    if (status !== 'error') entry.error = extra.error ?? null;
    save();
  }

  function loadIndex() {
    let list = [];
    try {
      if (fs.existsSync(indexFile)) list = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
    } catch (err) {
      log(`Índice corrupto, se ignora: ${err.message}`);
      list = [];
    }
    if (!Array.isArray(list)) list = [];
    for (const raw of list) {
      const hash = normalizeHash(raw?.hash);
      if (!hash) continue;
      const entry = {
        ...raw,
        id: hash,
        hash,
        status: STATUSES.has(raw.status) ? raw.status : 'queued',
        progress: Number(raw.progress) || 0,
        downloadSpeed: 0,
        peers: 0
      };
      if (entry.status === 'completed') {
        const ok = entry.filePath && fs.existsSync(entry.filePath);
        if (!ok) Object.assign(entry, { status: 'error', error: 'Archivo no encontrado' });
      } else if (entry.status === 'downloading' || entry.status === 'queued') {
        entry.status = 'queued';
      }
      entries.set(hash, entry);
    }
    if (entries.size) log(`Índice restaurado: ${entries.size} descargas`);
  }

  // ---------- motor ----------

  function client() {
    if (typeof getClient !== 'function') return null;
    try {
      return getClient();
    } catch (err) {
      log(`getClient falló: ${err.message}`);
      return null;
    }
  }

  function findClientTorrent(hash) {
    const c = client();
    if (!c?.torrents) return null;
    return c.torrents.find((t) => t.infoHash === hash && !t.destroyed) || null;
  }

  function attachFile(hash) {
    const slot = active.get(hash);
    const entry = entries.get(hash);
    if (!slot || !entry) return;
    const { torrent } = slot;
    if (!torrent.files?.length || slot.file) return;
    const file = pickLargestVideo(torrent.files);
    if (!file) return;
    slot.file = file;
    try {
      if (slot.owned) {
        torrent.files.forEach((f) => {
          if (f !== file) f.deselect();
        });
      } else if (torrent.pieces?.length) {
        // quita la selección "todo el torrent" por defecto; deja las de streaming
        torrent.deselect(0, torrent.pieces.length - 1);
      }
      file.select();
      torrent.files.forEach((f) => {
        if (f !== file && SUB_EXTS.some((ext) => f.name.toLowerCase().endsWith(ext))) f.select();
      });
    } catch (err) {
      log(`select falló ${hash.slice(0, 8)}: ${err.message}`);
    }
    entry.fileName = file.name;
    entry.sizeBytes = file.length;
    entry.filePath = resolveStorePath(torrent, file);
    entry.torrentPath = torrent.path || entry.torrentPath || downloadsDir;
    save();
    refresh(hash);
  }

  function refresh(hash) {
    const slot = active.get(hash);
    const entry = entries.get(hash);
    if (!slot || !entry) return;
    const { torrent, file } = slot;
    if (torrent.destroyed) return;
    entry.downloadSpeed = Math.round(torrent.downloadSpeed || 0);
    entry.peers = torrent.numPeers || 0;
    if (!file) return;
    const progress = file.length ? Math.min(1, (file.downloaded || 0) / file.length) : 0;
    if (Math.abs(progress - entry.progress) >= 0.001) {
      entry.progress = progress;
      save();
    }
    if (entry.status === 'downloading' && !entry.finalizing && (file.done || progress >= 0.9999)) {
      void complete(hash);
    }
  }

  function isInsideDownloads(p) {
    if (!p) return false;
    const root = path.resolve(downloadsDir);
    return path.resolve(p).startsWith(root + path.sep);
  }

  function safeDirName(s) {
    return String(s || '').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ').replace(/[. ]+$/, '').trim().slice(0, 120) || 'pelicula';
  }

  /**
   * Antes de marcarla como completada: comprueba que el archivo está entero en disco
   * y, si vive fuera de downloadsDir (torrent de streaming reutilizado en %TEMP%),
   * lo copia a la carpeta de descargas. El streaming borra su carpeta al cerrarse,
   * así que sin esta copia la descarga "completada" se quedaba sin archivo.
   */
  async function complete(hash) {
    const entry = entries.get(hash);
    const slot = active.get(hash);
    if (!entry || entry.finalizing) return;
    entry.finalizing = true;
    try {
      const expected = slot?.file?.length || entry.sizeBytes || 0;
      const src = entry.filePath;
      const st = src ? await fs.promises.stat(src).catch(() => null) : null;
      if (!st || (expected && st.size < expected)) return; // aún no está en disco: siguiente tick
      if (!isInsideDownloads(src)) {
        const folder = safeDirName(slot?.torrent?.name || entry.title || hash);
        const destDir = path.join(downloadsDir, folder);
        const dest = path.join(destDir, entry.fileName || path.basename(src));
        entry.waiting = 'copy';
        save();
        await fs.promises.mkdir(destDir, { recursive: true });
        const tmp = `${dest}.part`;
        await fs.promises.copyFile(src, tmp);
        await fs.promises.rename(tmp, dest);
        // subtítulos del torrent que ya estén completos en disco
        for (const f of slot?.torrent?.files || []) {
          if (!SUB_EXTS.some((ext) => f.name.toLowerCase().endsWith(ext))) continue;
          const from = resolveStorePath(slot.torrent, f);
          const to = path.join(destDir, path.relative(path.dirname(src), from));
          if (!fs.existsSync(from) || !isInsideDownloads(to)) continue;
          await fs.promises.mkdir(path.dirname(to), { recursive: true }).catch(() => {});
          await fs.promises.copyFile(from, to).catch(() => {});
        }
        entry.filePath = dest;
        entry.torrentPath = downloadsDir;
        log(`Copiada ${hash.slice(0, 8)} → ${dest}`);
      }
    } catch (err) {
      if (active.get(hash) === slot) stopTorrent(hash);
      setStatus(entry, 'error', { error: `No se pudo guardar el archivo (${err.message})`, waiting: null });
      pump();
      return;
    } finally {
      entry.finalizing = false;
    }
    if (entry.status !== 'downloading' || entries.get(hash) !== entry) return;
    if (!entry.filePath || !isInsideDownloads(entry.filePath)) return;
    setStatus(entry, 'completed', { progress: 1, completedAt: Date.now(), waiting: null });
    log(`Completada ${hash.slice(0, 8)} → ${entry.filePath}`);
    // Dejar subtítulos guardados para verla sin conexión.
    fetchOnlineSidecars(entry, downloadsDir, { onSave: save })
      .then((n) => n && log(`Subtítulos guardados (${n}) para ${hash.slice(0, 8)}`))
      .catch(() => {});
    if (slot) {
      active.delete(hash);
      // liberar RAM/conexiones: solo destruimos torrents propios
      if (slot.owned && !slot.torrent.destroyed) {
        setTimeout(() => {
          try {
            slot.torrent.destroy({ destroyStore: false });
          } catch {
            // ignore
          }
        }, 1500).unref?.();
      }
    }
    saveNow();
    pump();
  }

  function track(hash, torrent, owned) {
    active.set(hash, { torrent, owned, file: null });
    const onMeta = () => attachFile(hash);
    if (torrent.files?.length) onMeta();
    else {
      torrent.once('metadata', onMeta);
      torrent.once('ready', onMeta);
    }
    torrent.on('download', () => {
      const slot = active.get(hash);
      if (slot?.file?.done) refresh(hash);
    });
    torrent.once('done', () => refresh(hash));
    torrent.on('error', (err) => {
      const entry = entries.get(hash);
      if (active.get(hash)?.torrent === torrent) active.delete(hash);
      if (entry && entry.status === 'downloading') {
        setStatus(entry, 'error', { error: err?.message || 'Error de torrent' });
      }
      pump();
    });
    torrent.once('close', () => {
      if (active.get(hash)?.torrent !== torrent) return;
      active.delete(hash);
      const entry = entries.get(hash);
      // Cerrado desde fuera (p. ej. DELETE /api/torrent): reintentar desde disco.
      if (entry && entry.status === 'downloading') setStatus(entry, 'queued');
      setTimeout(pump, 500).unref?.();
    });
  }

  async function resolveSource(entry) {
    if (typeof fetchTorrentBuffer === 'function') {
      try {
        const buf = await fetchTorrentBuffer(entry.hash);
        if (buf?.length) return buf;
      } catch {
        // magnet
      }
    }
    if (typeof makeMagnet === 'function') {
      try {
        return makeMagnet(entry.hash, entry.title || entry.hash);
      } catch {
        // fallback
      }
    }
    return fallbackMagnet(entry.hash, entry.title, announce);
  }

  async function start(entry) {
    const { hash } = entry;
    if (active.has(hash) || starting.has(hash)) return;
    const c = client();
    if (!c) {
      setStatus(entry, 'error', { error: 'Motor P2P no disponible' });
      return;
    }

    const existing = findClientTorrent(hash);
    if (existing) {
      if (!isMemoryBacked(existing)) {
        setStatus(entry, 'downloading', { waiting: null });
        track(hash, existing, false);
        log(`Reutilizando torrent activo ${hash.slice(0, 8)}`);
        return;
      }
      if (typeof onTorrentReplaced !== 'function') {
        if (entry.waiting !== 'stream') {
          entry.waiting = 'stream';
          save();
        }
        return; // en cola hasta que termine el streaming en RAM
      }
      try {
        existing.destroy({ destroyStore: false });
      } catch {
        // ignore
      }
    }

    starting.add(hash);
    setStatus(entry, 'downloading', { waiting: null });
    try {
      const source = await resolveSource(entry);
      if (closed || entries.get(hash) !== entry || entry.status !== 'downloading') return;
      // Las descargas propias siempre van a downloadsDir (nunca a la carpeta temporal del streaming).
      const dir = entry.torrentPath && isInsideDownloads(path.join(entry.torrentPath, 'x')) && fs.existsSync(entry.torrentPath)
        ? entry.torrentPath
        : downloadsDir;
      fs.mkdirSync(dir, { recursive: true });
      const opts = {
        path: dir,
        deselect: true,
        strategy: 'sequential',
        uploads: isMobile ? 4 : 8,
        maxWebConns: isMobile ? 4 : 8,
        storeCacheSlots: isMobile ? 16 : 64
      };
      if (Array.isArray(announce) && announce.length) opts.announce = announce;
      const torrent = c.add(source, opts);
      track(hash, torrent, true);
      if (existing && typeof onTorrentReplaced === 'function') {
        try {
          onTorrentReplaced(torrent);
        } catch (err) {
          log(`onTorrentReplaced falló: ${err.message}`);
        }
      }
      log(`Descargando ${hash.slice(0, 8)} en ${dir}`);
    } catch (err) {
      active.delete(hash);
      setStatus(entry, 'error', { error: err?.message || 'No se pudo iniciar la descarga' });
    } finally {
      starting.delete(hash);
    }
  }

  function stopTorrent(hash) {
    const slot = active.get(hash);
    if (!slot) return;
    active.delete(hash);
    try {
      if (slot.owned) {
        if (!slot.torrent.destroyed) slot.torrent.destroy({ destroyStore: false });
      } else if (slot.file && !slot.torrent.destroyed) {
        slot.file.deselect(); // el streaming sigue con sus propias selecciones
      }
    } catch {
      // ignore
    }
  }

  function pump() {
    if (closed) return;
    let running = active.size + starting.size;
    const queued = [...entries.values()]
      .filter((e) => e.status === 'queued')
      .sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0));
    for (const entry of queued) {
      if (running >= maxActive) break;
      if (entry.waiting === 'stream') {
        const t = findClientTorrent(entry.hash);
        if (t && isMemoryBacked(t)) continue;
      }
      running += 1;
      void start(entry);
    }
  }

  async function cacheCover(entry) {
    const url = entry.cover;
    if (!url || !/^https?:\/\//i.test(url) || typeof fetch !== 'function') return;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      const res = await fetch(url, { signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) return;
      const type = res.headers.get('content-type') || 'image/jpeg';
      if (!type.startsWith('image/')) return;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 2 * 1024 * 1024) return;
      const coverPath = path.join(downloadsDir, `${entry.hash}.cover`);
      fs.writeFileSync(coverPath, buf);
      entry.coverPath = coverPath;
      entry.coverType = type;
      save();
    } catch {
      // sin portada offline
    }
  }

  function view(entry) {
    if (active.has(entry.hash)) refresh(entry.hash);
    if (entry.status === 'completed' && !(entry.filePath && fs.existsSync(entry.filePath))) {
      setStatus(entry, 'error', { error: 'El archivo ya no está en el disco. Pulsa reintentar para descargarla de nuevo.' });
    }
    const speed = entry.status === 'downloading' ? entry.downloadSpeed || 0 : 0;
    const total = entry.sizeBytes || 0;
    const remaining = total ? total * (1 - (entry.progress || 0)) : 0;
    const { coverPath, coverType, torrentPath, ...pub } = entry;
    return {
      ...pub,
      downloadSpeed: speed,
      peers: entry.status === 'downloading' ? entry.peers || 0 : 0,
      eta: speed > 0 && remaining > 0 ? Math.round(remaining / speed) : null,
      coverUrl: coverPath ? `/api/downloads/${entry.hash}/cover` : entry.cover || null,
      fileUrl: entry.filePath ? `/api/downloads/${entry.hash}/file` : null,
      playable: entry.status === 'completed' || (Boolean(entry.filePath) && (entry.progress || 0) >= 0.05)
    };
  }

  function listView() {
    return [...entries.values()].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0)).map(view);
  }

  // ---------- rutas ----------

  const jsonBody = express.json({ limit: '16kb' });

  app.get('/api/downloads', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(listView());
  });

  app.post('/api/downloads', jsonBody, (req, res) => {
    const body = req.body || {};
    const hash = normalizeHash(body.hash);
    if (!hash) {
      res.status(400).json({ error: 'Hash inválido' });
      return;
    }
    let entry = entries.get(hash);
    if (entry) {
      if (entry.status === 'error' || entry.status === 'paused') {
        setStatus(entry, 'queued', { error: null });
        pump();
      }
      res.json(view(entry));
      return;
    }
    entry = {
      id: hash,
      hash,
      title: cleanText(body.title, 200) || hash.slice(0, 8),
      cover: cleanText(body.cover, 1000),
      year: Number.parseInt(body.year, 10) || null,
      quality: cleanText(body.quality, 20),
      size: cleanText(body.size, 30),
      sizeBytes: Number(body.sizeBytes) || null,
      imdb: /^tt\d{5,10}$/i.test(String(body.imdb || '')) ? String(body.imdb).toLowerCase() : null,
      titleEn: cleanText(body.titleEn, 200),
      status: 'queued',
      progress: 0,
      downloadSpeed: 0,
      peers: 0,
      filePath: null,
      fileName: null,
      addedAt: Date.now(),
      completedAt: null,
      error: null
    };
    entries.set(hash, entry);
    saveNow();
    void cacheCover(entry);
    pump();
    res.status(201).json(view(entry));
  });

  app.post('/api/downloads/:hash/pause', (req, res) => {
    const entry = entries.get(normalizeHash(req.params.hash));
    if (!entry) {
      res.status(404).json({ error: 'Descarga no encontrada' });
      return;
    }
    if (entry.status === 'downloading' || entry.status === 'queued') {
      stopTorrent(entry.hash);
      setStatus(entry, 'paused', { waiting: null });
      pump();
    }
    res.json(view(entry));
  });

  app.post('/api/downloads/:hash/resume', (req, res) => {
    const entry = entries.get(normalizeHash(req.params.hash));
    if (!entry) {
      res.status(404).json({ error: 'Descarga no encontrada' });
      return;
    }
    if (entry.status === 'paused' || entry.status === 'error') {
      setStatus(entry, 'queued', { error: null });
      pump();
    }
    res.json(view(entry));
  });

  app.delete('/api/downloads/:hash', (req, res) => {
    const hash = normalizeHash(req.params.hash);
    const entry = hash && entries.get(hash);
    if (!entry) {
      res.status(404).json({ error: 'Descarga no encontrada' });
      return;
    }
    stopTorrent(hash);
    entries.delete(hash);
    const deleteFiles = ['1', 'true', 'yes'].includes(String(req.query.deleteFiles || '').toLowerCase());
    if (entry.coverPath) fs.rm(entry.coverPath, { force: true }, () => {});
    removeSubCache(downloadsDir, hash);
    if (deleteFiles && entry.filePath) {
      const root = path.resolve(downloadsDir);
      const target = path.resolve(entry.filePath);
      // solo borrar dentro de downloadsDir (los torrents reutilizados viven en otra ruta)
      if (target.startsWith(root + path.sep)) {
        // carpeta propia del torrent (primer nivel bajo downloadsDir), si nadie más la usa
        const top = path.join(root, path.relative(root, target).split(path.sep)[0]);
        const shared = [...entries.values()].some((e) => e.filePath && path.resolve(e.filePath).startsWith(top + path.sep));
        const victim = top !== target && !shared ? top : target;
        if (victim === target) {
          // película suelta en la raíz: borrar también sus .srt guardados
          const base = path.basename(target, path.extname(target)).toLowerCase();
          try {
            for (const n of fs.readdirSync(path.dirname(target))) {
              if (n.toLowerCase().startsWith(`${base}.`) && SUB_EXTS.some((ext) => n.toLowerCase().endsWith(ext))) {
                fs.rm(path.join(path.dirname(target), n), { force: true }, () => {});
              }
            }
          } catch {
            // ignore
          }
        }
        // Windows: el archivo puede seguir abierto unos ms tras destroy()
        const rmRetry = (attempt = 0) => {
          fs.rm(victim, { recursive: true, force: true }, (err) => {
            if (err && attempt < 6) setTimeout(() => rmRetry(attempt + 1), 500);
            else if (err) log(`No se pudo borrar ${victim}: ${err.message}`);
          });
        };
        setTimeout(rmRetry, 200);
      }
    }
    saveNow();
    pump();
    res.json({ ok: true });
  });

  app.get('/api/downloads/:hash/cover', (req, res) => {
    const entry = entries.get(normalizeHash(req.params.hash));
    if (!entry?.coverPath || !fs.existsSync(entry.coverPath)) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', entry.coverType || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    fs.createReadStream(entry.coverPath).on('error', () => res.end()).pipe(res);
  });

  function sendFile(req, res) {
    const entry = entries.get(normalizeHash(req.params.hash));
    if (!entry) {
      res.status(404).json({ error: 'Descarga no encontrada' });
      return;
    }
    const slot = active.get(entry.hash);
    const liveFile = slot?.file && !slot.torrent.destroyed && !slot.file.done ? slot.file : null;

    let size = 0;
    if (liveFile) size = liveFile.length;
    else if (entry.filePath && fs.existsSync(entry.filePath)) {
      try {
        size = fs.statSync(entry.filePath).size;
      } catch {
        size = 0;
      }
      if (entry.sizeBytes && entry.status !== 'completed') size = Math.min(size, entry.sizeBytes);
    }
    if (!size) {
      res.status(409).json({ error: 'El archivo aún no está disponible' });
      return;
    }

    const mime = mimeFor(entry.fileName || entry.filePath);
    const range = parseRange(req.headers.range, size);
    if (range === 'invalid') {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    const start = range ? range.start : 0;
    const end = range ? range.end : size - 1;
    const headers = {
      'Content-Type': mime,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Cache-Control': 'no-store'
    };
    if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    res.writeHead(range ? 206 : 200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    // Descarga en curso: leer vía torrent (espera piezas que falten).
    // Completada o en pausa: leer directamente del disco (offline).
    const stream = liveFile
      ? liveFile.createReadStream({ start, end })
      : fs.createReadStream(entry.filePath, { start, end });
    stream.on('error', (err) => {
      if (!/destroy|abort|premature/i.test(err?.message || '')) log(`stream ${entry.hash.slice(0, 8)}: ${err?.message}`);
      res.destroy();
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  /**
   * Reproducción compatible para archivos que Chromium no abre (MKV/AVI, audio AC3/DTS…):
   * vídeo copiado tal cual + audio a AAC estéreo, en MP4 fragmentado. ?t=segundos para empezar más tarde.
   */
  function sendCompat(req, res) {
    const entry = entries.get(normalizeHash(req.params.hash));
    if (!entry?.filePath || !fs.existsSync(entry.filePath) || entry.status !== 'completed') {
      res.status(404).json({ error: 'El archivo no está disponible' });
      return;
    }
    const ffmpeg = resolveFfmpegPath();
    if (!ffmpeg) {
      res.status(503).json({ error: 'FFmpeg no disponible' });
      return;
    }
    const t = Math.max(0, Number.parseFloat(req.query.t) || 0);
    const vcodec = req.query.v === 'h264' ? ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22'] : ['-c:v', 'copy'];
    const args = [
      '-hide_banner', '-loglevel', 'error',
      ...(t ? ['-ss', String(t)] : []),
      '-i', entry.filePath,
      '-map', '0:v:0', '-map', '0:a:0?',
      ...vcodec,
      '-c:a', 'aac', '-ac', '2', '-b:a', '192k',
      '-sn', '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
      '-f', 'mp4', 'pipe:1'
    ];
    const proc = spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' });
    proc.stdout.pipe(res);
    proc.stderr.on('data', (d) => log(`ffmpeg ${entry.hash.slice(0, 8)}: ${String(d).trim().slice(0, 200)}`));
    proc.on('error', () => res.destroy());
    proc.on('close', () => res.end());
    res.on('close', () => {
      if (proc.exitCode == null) proc.kill('SIGKILL');
    });
  }

  app.get('/api/downloads/:hash/compat', sendCompat);

  app.get('/api/downloads/:hash/subtitles', async (req, res) => {
    const entry = entries.get(normalizeHash(req.params.hash));
    if (!entry?.filePath || !fs.existsSync(entry.filePath)) {
      res.status(404).json({ error: 'Descarga no encontrada' });
      return;
    }
    try {
      const { tracks, defaultId } = await listDownloadTracks(entry, downloadsDir, {
        online: req.query.online !== '0',
        preferLang: req.query.lang === 'en' ? 'en' : 'es',
        onSave: save
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        tracks: tracks.map((t) => ({ ...t, url: `/api/downloads/${entry.hash}/subtitles/${encodeURIComponent(t.id)}` })),
        defaultId
      });
    } catch (err) {
      res.status(500).json({ error: err?.message || 'No se pudieron listar los subtítulos' });
    }
  });

  app.get('/api/downloads/:hash/subtitles/:trackId', async (req, res) => {
    const entry = entries.get(normalizeHash(req.params.hash));
    if (!entry?.filePath) {
      res.status(404).json({ error: 'Descarga no encontrada' });
      return;
    }
    try {
      const offset = Number.parseFloat(req.query.offset || '0');
      const vtt = await getDownloadTrackVtt(entry, downloadsDir, req.params.trackId, Number.isFinite(offset) ? offset : 0);
      res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(vtt);
    } catch (err) {
      res.status(404).json({ error: err?.message || 'Subtítulo no disponible' });
    }
  });
  app.get('/api/downloads/:hash/file', sendFile);
  app.head('/api/downloads/:hash/file', sendFile);

  // ---------- arranque ----------

  loadIndex();
  saveNow();
  // El cliente WebTorrent puede crearse después del listen (móvil): diferir.
  setTimeout(pump, 1500).unref?.();
  tickTimer = setInterval(() => {
    for (const hash of active.keys()) refresh(hash);
    pump();
  }, 2000);
  tickTimer.unref?.();

  return {
    /** Torrent de descarga activo para ese hash (para que /api/torrent lo adopte). */
    getTorrent(hash) {
      const slot = active.get(normalizeHash(hash));
      return slot && !slot.torrent.destroyed ? slot.torrent : null;
    },
    list: listView,
    flush: saveNow,
    shutdown() {
      closed = true;
      clearInterval(tickTimer);
      saveNow();
    }
  };
}

export default registerDownloadRoutes;
