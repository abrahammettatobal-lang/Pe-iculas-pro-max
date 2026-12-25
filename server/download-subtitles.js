/**
 * Subtítulos para películas descargadas (funcionan sin conexión).
 *
 * Fuentes, por orden:
 *  1. Archivos .srt/.vtt/.ass junto a la película (los del torrent y los guardados de OpenSubtitles).
 *  2. Pistas de texto incrustadas en el MKV/MP4 (se extraen una vez con FFmpeg y se cachean).
 *  3. OpenSubtitles: si no hay español/inglés en local, se descargan y se guardan junto al vídeo,
 *     así quedan disponibles offline la próxima vez.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { resolveFfmpegPath } from './ffmpeg-path.js';
import { decodeSubtitleText, toVttFromRaw, guessLangFromFilename, langLabel, applyVttOffset } from './subtitles.js';
import { fetchOpenSubtitles, isOpenSubtitlesConfigured } from './sources/opensubtitles.js';

export const SUB_EXTS = ['.srt', '.vtt', '.ass', '.ssa'];
const TEXT_CODECS = /^(subrip|srt|ass|ssa|mov_text|webvtt|text)$/i;
const ISO = {
  spa: 'es', esl: 'es', es: 'es', eng: 'en', en: 'en', fre: 'fr', fra: 'fr', fr: 'fr',
  por: 'pt', pob: 'pt', pt: 'pt', ita: 'it', it: 'it', ger: 'de', deu: 'de', de: 'de'
};
const ONLINE_RETRY_MS = 6 * 60 * 60 * 1000;

const probeCache = new Map(); // filePath|mtime -> streams
const extracting = new Map(); // cachePath -> Promise

function isSubFile(name) {
  const lower = name.toLowerCase();
  return SUB_EXTS.some((ext) => lower.endsWith(ext));
}

function inside(root, p) {
  const r = path.resolve(root);
  const t = path.resolve(p);
  return t === r || t.startsWith(r + path.sep);
}

function baseName(filePath) {
  return path.basename(filePath, path.extname(filePath));
}

/** Carpeta de la película y si es la raíz de descargas (entonces solo cuentan los archivos con su mismo nombre). */
function movieDir(entry, downloadsDir) {
  const dir = path.dirname(entry.filePath);
  return { dir, atRoot: path.resolve(dir) === path.resolve(downloadsDir) };
}

export function listSidecars(entry, downloadsDir) {
  if (!entry?.filePath) return [];
  const { dir, atRoot } = movieDir(entry, downloadsDir);
  const base = baseName(entry.filePath).toLowerCase();
  const found = [];
  const scan = (folder, depth) => {
    let items = [];
    try {
      items = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const it of items) {
      const full = path.join(folder, it.name);
      if (it.isDirectory()) {
        if (!atRoot && depth < 2 && !it.name.startsWith('.')) scan(full, depth + 1);
        continue;
      }
      if (!isSubFile(it.name)) continue;
      if (atRoot && !it.name.toLowerCase().startsWith(base)) continue;
      found.push({ path: full, rel: path.relative(dir, full), name: it.name, lang: guessLangFromFilename(it.name) });
    }
  };
  scan(dir, 0);
  const rank = (l) => (l === 'es' ? 0 : l === 'en' ? 1 : 2);
  return found.sort((a, b) => rank(a.lang) - rank(b.lang) || a.name.localeCompare(b.name));
}

function runFfmpeg(args, { timeoutMs = 180000 } = {}) {
  const ffmpeg = resolveFfmpegPath();
  if (!ffmpeg) return Promise.reject(new Error('FFmpeg no disponible'));
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (d) => {
      if (stderr.length < 200000) stderr += d;
    });
    const timer = setTimeout(() => proc.kill('SIGKILL'), timeoutMs);
    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stderr });
    });
  });
}

/** Pistas de subtítulos incrustadas (solo texto; PGS/VobSub no se pueden convertir a VTT). */
export async function probeEmbedded(filePath) {
  if (!resolveFfmpegPath()) return [];
  let mtime = 0;
  try {
    mtime = fs.statSync(filePath).mtimeMs;
  } catch {
    return [];
  }
  const key = `${filePath}|${mtime}`;
  if (probeCache.has(key)) return probeCache.get(key);
  const { stderr } = await runFfmpeg(['-hide_banner', '-i', filePath], { timeoutMs: 20000 }).catch(() => ({ stderr: '' }));
  const streams = [];
  let current = null;
  for (const line of stderr.split(/\r?\n/)) {
    const m = /Stream #0:(\d+)(?:\[0x[0-9a-f]+\])?(?:\((\w+)\))?: (\w+): (\w+)/i.exec(line);
    if (m) {
      current = null;
      if (m[3].toLowerCase() === 'subtitle') {
        current = {
          index: Number(m[1]),
          lang: ISO[(m[2] || '').toLowerCase()] || (m[2] && m[2] !== 'und' ? m[2].toLowerCase() : 'und'),
          codec: m[4].toLowerCase(),
          forced: /\(forced\)/i.test(line),
          title: ''
        };
        streams.push(current);
      }
      continue;
    }
    const t = /^\s+title\s*:\s*(.+)$/i.exec(line);
    if (t && current) current.title = t[1].trim();
  }
  const text = streams.filter((s) => TEXT_CODECS.test(s.codec));
  probeCache.set(key, text);
  return text;
}

function subCacheDir(downloadsDir, hash) {
  return path.join(downloadsDir, '.subcache', hash);
}

export function removeSubCache(downloadsDir, hash) {
  fs.rm(subCacheDir(downloadsDir, hash), { recursive: true, force: true }, () => {});
}

async function extractEmbedded(entry, downloadsDir, streamIndex) {
  const out = path.join(subCacheDir(downloadsDir, entry.hash), `e${streamIndex}.vtt`);
  if (fs.existsSync(out)) return fs.readFileSync(out, 'utf8');
  if (!extracting.has(out)) {
    const job = (async () => {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const tmp = `${out}.tmp`;
      const { code, stderr } = await runFfmpeg([
        '-hide_banner', '-loglevel', 'error', '-y',
        '-i', entry.filePath, '-map', `0:${streamIndex}`, '-f', 'webvtt', tmp
      ]);
      if (code !== 0 || !fs.existsSync(tmp)) {
        fs.rmSync(tmp, { force: true });
        throw new Error(`No se pudo extraer el subtítulo (${String(stderr).trim().slice(0, 120) || code})`);
      }
      fs.renameSync(tmp, out);
    })();
    extracting.set(out, job);
    job.finally(() => extracting.delete(out)).catch(() => {});
  }
  await extracting.get(out);
  return fs.readFileSync(out, 'utf8');
}

/**
 * Descarga de OpenSubtitles (es/en) y guarda los .srt junto a la película.
 * Devuelve cuántos guardó. Marca entry.subsCheckedAt para no repetir en cada apertura.
 */
export async function fetchOnlineSidecars(entry, downloadsDir, { force = false, onSave } = {}) {
  if (!entry?.filePath || !isOpenSubtitlesConfigured()) return 0;
  if (!force && entry.subsCheckedAt && Date.now() - entry.subsCheckedAt < ONLINE_RETRY_MS) return 0;
  const have = new Set(listSidecars(entry, downloadsDir).map((s) => s.lang));
  const wanted = ['es', 'en'].filter((l) => !have.has(l));
  if (!wanted.length) return 0;
  entry.subsCheckedAt = Date.now();
  onSave?.();
  const items = await fetchOpenSubtitles({
    imdb: entry.imdb,
    title: entry.titleEn || entry.title,
    titleEs: entry.title,
    year: entry.year,
    release: entry.fileName ? baseName(entry.fileName) : entry.title,
    languages: wanted
  }).catch(() => []);
  const { dir } = movieDir(entry, downloadsDir);
  const base = baseName(entry.filePath);
  let saved = 0;
  for (const item of items) {
    if (!item?.content || !wanted.includes(item.lang)) continue;
    try {
      fs.writeFileSync(path.join(dir, `${base}.${item.lang}.srt`), item.content, 'utf8');
      saved += 1;
    } catch {
      // carpeta no escribible: se ignora
    }
  }
  return saved;
}

const encodeId = (rel) => `f-${Buffer.from(rel, 'utf8').toString('base64url')}`;
const decodeId = (id) => Buffer.from(id.slice(2), 'base64url').toString('utf8');

/** Lista de pistas para el reproductor offline. */
export async function listDownloadTracks(entry, downloadsDir, { online = true, preferLang = 'es', onSave } = {}) {
  if (!entry?.filePath || !fs.existsSync(entry.filePath)) return { tracks: [], defaultId: null };

  let sidecars = listSidecars(entry, downloadsDir);
  const embedded = await probeEmbedded(entry.filePath);
  const langs = new Set([...sidecars.map((s) => s.lang), ...embedded.filter((e) => !e.forced).map((e) => e.lang)]);
  if (online && (!langs.has('es') || !langs.has('en'))) {
    const saved = await fetchOnlineSidecars(entry, downloadsDir, { onSave });
    if (saved) sidecars = listSidecars(entry, downloadsDir);
  }

  const tracks = [];
  const seen = new Map();
  const uniq = (label) => {
    const n = (seen.get(label) || 0) + 1;
    seen.set(label, n);
    return n > 1 ? `${label} ${n}` : label;
  };
  for (const s of sidecars) {
    const forced = /forced|forzad/i.test(s.name);
    tracks.push({
      id: encodeId(s.rel),
      lang: s.lang,
      label: uniq(`${langLabel(s.lang)}${forced ? ' (forzados)' : ''}`),
      source: 'archivo',
      forced
    });
  }
  for (const e of embedded) {
    const extra = e.forced || /forced|forzad/i.test(e.title) ? ' (forzados)' : e.title && !/^(sub|subtitle|srt)/i.test(e.title) ? ` · ${e.title}` : '';
    tracks.push({
      id: `e${e.index}`,
      lang: e.lang,
      label: uniq(`${langLabel(e.lang === 'und' ? 'und' : e.lang)}${extra}`),
      source: 'incrustado',
      forced: Boolean(e.forced)
    });
  }

  const pick = (lang) => tracks.find((t) => t.lang === lang && !t.forced);
  const def = pick(preferLang) || pick(preferLang === 'es' ? 'en' : 'es') || null;
  return { tracks, defaultId: def?.id || null };
}

export async function getDownloadTrackVtt(entry, downloadsDir, id, offsetSec = 0) {
  if (!entry?.filePath) throw new Error('Descarga sin archivo');
  let vtt;
  if (id.startsWith('f-')) {
    const { dir } = movieDir(entry, downloadsDir);
    const full = path.resolve(dir, decodeId(id));
    if (!inside(dir, full) || !isSubFile(full) || !fs.existsSync(full)) throw new Error('Subtítulo no encontrado');
    vtt = toVttFromRaw(decodeSubtitleText(fs.readFileSync(full)), full);
  } else if (/^e\d+$/.test(id)) {
    vtt = await extractEmbedded(entry, downloadsDir, Number(id.slice(1)));
  } else {
    throw new Error('ID de subtítulo inválido');
  }
  return offsetSec ? applyVttOffset(vtt, offsetSec) : vtt;
}
