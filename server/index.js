import express from 'express';
import './load-env.js';
import fs, { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESP_GENRES, searchVariants } from './catalog-es.js';
import { browseApibayLatino, searchApibayLatino } from './sources/apibay.js';
import { resolveStreams } from './streams/index.js';
import {
  fetchBrowse as fetchJackettBrowse,
  fetchCatalog as fetchJackettCatalog,
  getJackettStatus,
  isEnabled as isJackettEnabled
} from './sources/jackett.js';
import { fetchStreams as fetchTorrentioStreams } from './sources/torrentio.js';
import { fetchStremioTorrents, isStremioEnabled, stremioHealth } from './sources/stremio.js';
import * as x1337 from './sources/x1337.js';
import * as tgx from './sources/torrentgalaxy.js';
import * as nyaa from './sources/nyaa.js';
import { withPosters } from './posters.js';
import {
  YTS_PAGE_LIMIT,
  enrichMovies,
  fetchYtsBrowse,
  fetchYtsCatalog,
  fetchYtsMovieDetails,
  fetchYtsPage,
  fetchYtsSuggestions,
  maxSeeds,
  normalizeMovie
} from './sources/yts.js';
import { isFfmpegAvailable, needsTranscode, pipeTranscodeToMp4Aac, probeAudioTracks, waitForDownload } from './transcode.js';
import { cleanupHls, getHlsPath, startHlsTranscode } from './hls-transcode.js';
import { cleanupPlayMp4, ensurePlayMp4, getPlayFilePath, servePlayFile } from './play-mp4.js';
import { addTorrent, SHARED_TRACKERS, fetchApibayTorrentBuffer } from './torrent-add.js';
import { registerDownloadRoutes } from './downloads.js';
import { makeMagnet } from '../trackers.js';

/** Gestor de descargas (se registra antes del 404 de /api). */
let downloads = null;
import {
  cleanupSubtitleCache,
  getSubtitleVtt,
  resolveSubtitleTracks,
  summarizeSubtitleFiles
} from './subtitles.js';
import { isOpenSubtitlesConfigured } from './sources/opensubtitles.js';
import { clearDurationCache, getCachedDuration, scheduleDurationProbe } from './probe-duration.js';
import { TtlCache } from './cache.js';
import { parseRange, pipeToResponse } from './http-util.js';
import {
  IDLE_MINUTES,
  MAX_TORRENTS,
  destroyClient,
  destroyTorrent,
  ensureCapacity,
  getClient,
  getDownloadsDir,
  getStreamingDir,
  getTorrent,
  isMobileRuntime,
  onTorrentReleased,
  openStream,
  pending,
  registerTorrent,
  startIdleReaper,
  torrentActivity,
  torrents,
  touchTorrent
} from './torrent-manager.js';

// Reexportado para módulos que integre el lead (p. ej. registerDownloadRoutes(app, { getClient, ... })).
export {
  app,
  getClient,
  getDownloadsDir,
  getStreamingDir,
  getTorrent,
  pickVideoFile,
  getMimeType,
  sanitizeDownloadName,
  isFileDownloadReady
};
export {
  destroyTorrent,
  ensureCapacity,
  openStream,
  registerTorrent,
  setTorrentPinned,
  touchTorrent
} from './torrent-manager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3001;
const VIDEO_EXTS = ['.mp4', '.mkv', '.webm', '.avi', '.mov', '.m4v'];
const startedAt = Date.now();

// Fuentes activas: si no se indica, todas las disponibles.
// `ENABLED_SOURCES=yts,apibay,1337x,tgx,nyaa,torrentio` o `PPM_SOURCES=...` como alias.
const ALL_SOURCES = ['yts', 'apibay', 'jackett', 'torrentio', 'stremio', '1337x', 'tgx', 'nyaa'];
const ENABLED_SOURCES = (() => {
  const raw = (process.env.ENABLED_SOURCES || process.env.PPM_SOURCES || '').trim();
  if (!raw) return new Set(ALL_SOURCES);
  const set = new Set(raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
  return set.size ? set : new Set(ALL_SOURCES);
})();
const sourceEnabled = (name) => ENABLED_SOURCES.has(name);

if (!isJackettEnabled()) {
  console.log('[jackett] disabled (define JACKETT_URL+JACKETT_API_KEY o PROWLARR_URL+PROWLARR_API_KEY)');
}

function mobileLog(msg) {
  if (!isMobileRuntime) return;
  try {
    fs.appendFileSync(
      path.join(process.env.DATADIR || '.', 'boot.log'),
      `[${new Date().toISOString()}] ${msg}\n`
    );
  } catch {
    // ignore
  }
}

// --- Errores de proceso: registrar en vez de tumbar el servidor -------------
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason?.stack || reason?.message || reason);
  mobileLog(`unhandledRejection: ${reason?.message || reason}`);
});
process.on('uncaughtException', (err) => {
  if (err?.code === 'EADDRINUSE') return; // lo gestiona server.on('error')
  console.error('[uncaughtException]', err?.stack || err?.message || err);
  mobileLog(`uncaughtException: ${err?.message || err}`);
});

// --- Cachés (más pequeñas en el teléfono) -----------------------------------
const CATALOG_TTL_MS = 10 * 60 * 1000;
const catalogCache = new TtlCache({ ttlMs: CATALOG_TTL_MS, maxEntries: isMobileRuntime ? 30 : 150 });
const movieCache = new TtlCache({ ttlMs: 30 * 60 * 1000, maxEntries: isMobileRuntime ? 60 : 300 });
const PARTIAL_TTL_MS = 60 * 1000;
setInterval(() => {
  catalogCache.prune();
  movieCache.prune();
}, 5 * 60 * 1000).unref();

onTorrentReleased((hash) => {
  cleanupHls(hash);
  cleanupPlayMp4(hash);
  cleanupSubtitleCache(hash);
  clearDurationCache(hash);
});

const app = express();

/** Envuelve handlers async para que los rechazos lleguen al error handler. */
const asyncRoute = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

function sendError(res, status, message, extra = {}) {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.status(status).json({ error: message, ...extra });
}

app.use(express.json({ limit: '4kb' }));

// Todas las rutas con :hash exigen un infohash válido (40 hex o 32 base32).
// Evita rutas como /api/torrent/%2e%2e/hls/… que salían de la carpeta temporal.
app.param('hash', (req, res, next, value) => {
  if (/^[a-f0-9]{40}$/i.test(value) || /^[a-z2-7]{32}$/i.test(value)) return next();
  res.status(400).json({ error: 'Hash inválido' });
});

// CORS: solo la propia app (misma URL, Vite en desarrollo y el WebView del APK).
// Antes era '*': cualquier web abierta en el navegador podía borrar descargas o lanzar torrents.
const DEV_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:(5173|5174|5175|4173))?$/i;
const APP_ORIGINS = new Set(['capacitor://localhost', 'ionic://localhost', 'http://localhost', 'https://localhost']);
function isAllowedOrigin(origin, req) {
  if (!origin) return true; // misma página, <video src>, curl…
  if (APP_ORIGINS.has(origin) || DEV_ORIGIN_RE.test(origin)) return true;
  try {
    return new URL(origin).host === req.headers.host; // misma origen (incluye acceso por IP de la LAN)
  } catch {
    return false;
  }
}

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (!isAllowedOrigin(origin, req)) {
    sendError(res, 403, 'Origen no permitido');
    return;
  }
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,POST,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, X-Cache');
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
});

function parseInfoHash(magnet) {
  const match = magnet.match(/btih:([a-fA-F0-9]{40}|[a-zA-Z2-7]{32})/i);
  return match?.[1]?.toLowerCase() ?? null;
}

function pickVideoFile(files) {
  if (!files?.length) return null;

  const videos = files.filter((f) => VIDEO_EXTS.some((ext) => f.name.toLowerCase().endsWith(ext)));
  const pool = videos.length ? videos : files;
  const mp4 = pool.find((f) => f.name.toLowerCase().endsWith('.mp4'));
  if (mp4) return mp4;

  return pool.reduce((largest, file) => (file.length > largest.length ? file : largest), pool[0]);
}

function getMimeType(name) {
  const ext = path.extname(name).toLowerCase();
  const types = {
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.webm': 'video/webm',
    '.mkv': 'video/x-matroska',
    '.avi': 'video/x-msvideo',
    '.mov': 'video/quicktime'
  };
  return types[ext] || 'application/octet-stream';
}

function sanitizeDownloadName(name) {
  const base = path.basename(name || 'video.mp4');
  return base.replace(/[^\w.\-() \[\]]+/g, '_').slice(0, 180) || 'video.mp4';
}

function isFileDownloadReady(file, torrent) {
  if (!file?.length) return false;
  if (file.done) return true;
  const downloaded = file.downloaded ?? torrent?.downloaded ?? 0;
  return downloaded >= file.length * 0.999 || (torrent?.progress ?? 0) >= 0.999;
}

function getFilePieceRange(torrent, file, start = 0, end = Math.min(file.length - 1, 2 * 1024 * 1024)) {
  if (!torrent.pieceLength || !file || !torrent.pieces?.length) return null;
  const fileOffset = file.offset || 0;
  const absStart = fileOffset + Math.max(0, start);
  const absEnd = fileOffset + Math.max(start, end);
  return {
    start: Math.floor(absStart / torrent.pieceLength),
    end: Math.min(torrent.pieces.length - 1, Math.floor(absEnd / torrent.pieceLength))
  };
}

function contiguousStartBytes(torrent, file) {
  if (!torrent.bitfield || !torrent.pieceLength || !file) return 0;

  const range = getFilePieceRange(torrent, file, 0, file.length - 1);
  if (!range) return 0;

  let bytes = 0;
  for (let piece = range.start; piece <= range.end; piece++) {
    if (!torrent.bitfield.get(piece)) break;

    const pieceStart = piece * torrent.pieceLength;
    const pieceEnd = pieceStart + torrent.pieceLength - 1;
    const fileStart = file.offset || 0;
    const fileEnd = fileStart + file.length - 1;
    const usableStart = Math.max(pieceStart, fileStart);
    const usableEnd = Math.min(pieceEnd, fileEnd);
    bytes += Math.max(0, usableEnd - usableStart + 1);
  }
  return Math.min(bytes, file.length);
}

function torrentStatus(torrent) {
  const files = torrent.files ?? [];
  const file = pickVideoFile(files);
  const fileName = file?.name ?? null;
  const downloadedBytes = file?.downloaded ?? torrent.downloaded ?? 0;
  const startupBytes = contiguousStartBytes(torrent, file);
  let subtitleFiles = [];
  try {
    subtitleFiles = summarizeSubtitleFiles(files);
  } catch {
    subtitleFiles = [];
  }
  return {
    hash: torrent.infoHash,
    name: torrent.name,
    ready: torrent.ready,
    peers: torrent.numPeers,
    progress: torrent.progress,
    downloadedBytes,
    downloadSpeed: torrent.downloadSpeed,
    uploadSpeed: torrent.uploadSpeed,
    fileName,
    fileLength: file?.length ?? 0,
    needsTranscode: fileName ? needsTranscode(fileName) : false,
    subtitleFiles,
    downloadedHeadBytes: startupBytes,
    startupBytes,
    canStream: startupBytes >= 256 * 1024 || downloadedBytes >= 256 * 1024,
    paused: Boolean(torrent.paused),
    durationSeconds: getCachedDuration(torrent.infoHash),
    downloadComplete: isFileDownloadReady(file, torrent),
    downloadReady: isFileDownloadReady(file, torrent)
  };
}

/** Torrent vivo o responde 404 (y devuelve null). */
function requireTorrent(req, res) {
  const torrent = getTorrent(req.params.hash);
  if (!torrent) {
    sendError(res, 404, 'Torrent not found');
    return null;
  }
  touchTorrent(torrent.infoHash);
  return torrent;
}

// --- Catálogo -------------------------------------------------------------

function movieMaxSeeds(movie) {
  return maxSeeds(movie);
}

function collectHashes(movies) {
  const set = new Set();
  for (const m of movies) {
    for (const t of m.torrents ?? []) {
      if (t?.hash) set.add(String(t.hash).toLowerCase());
    }
  }
  return set;
}

function mergeCatalog(ytsMovies, latinoMovies, extraMovies = []) {
  const latinoHashes = new Set(latinoMovies.map((m) => m.torrents?.[0]?.hash).filter(Boolean));
  const seenYts = new Set();
  const ytsFiltered = ytsMovies.filter((m) => {
    const key = m.id ?? m.imdb_code;
    if (key != null) {
      if (seenYts.has(key)) return false;
      seenYts.add(key);
    }
    const h = m.torrents?.find((t) => t.seeds > 0)?.hash;
    return !h || !latinoHashes.has(h.toLowerCase());
  });

  const merged = [
    ...latinoMovies.map(normalizeMovie),
    ...ytsFiltered.map((m) => normalizeMovie({ ...m, source: 'yts', language: 'en' }))
  ];

  // Jackett, 1337x, TGX, Nyaa aportan releases extra: si comparten imdb con algo ya en la
  // lista se fusionan torrents; si es una peli nueva se añade. Dedupe por hash contra todo lo aceptado.
  if (extraMovies.length) {
    const allHashes = collectHashes(merged);
    const byImdb = new Map();
    for (const m of merged) {
      const imdb = m.imdb_code?.toLowerCase();
      if (imdb) byImdb.set(imdb, m);
    }

    for (const jm of extraMovies) {
      const imdb = jm.imdb_code?.toLowerCase();
      const existing = imdb ? byImdb.get(imdb) : null;
      const newTorrents = (jm.torrents ?? []).filter((t) => t?.hash && !allHashes.has(t.hash.toLowerCase()));
      if (!newTorrents.length) continue;

      if (existing) {
        existing.torrents.push(...newTorrents);
        existing.torrents.sort((a, b) => (b.seeds ?? 0) - (a.seeds ?? 0));
      } else {
        const fresh = normalizeMovie({ ...jm, torrents: newTorrents });
        merged.push(fresh);
        if (imdb) byImdb.set(imdb, fresh);
      }
      for (const t of newTorrents) allHashes.add(t.hash.toLowerCase());
    }
  }

  return merged.sort((a, b) => movieMaxSeeds(b) - movieMaxSeeds(a));
}

/** Llama una fuente solo si está habilitada; si no, devuelve un resultado 'disabled'. */
function runOptional(name, label, fn) {
  if (!sourceEnabled(name)) return Promise.resolve({ status: 'disabled', movies: [] });
  return runSource(label, fn);
}

/** Ejecuta una fuente y nunca lanza: { status: 'ok'|'empty'|'error', movies }. */
async function runSource(label, fn) {
  try {
    const movies = (await fn()) ?? [];
    return { status: movies.length ? 'ok' : 'empty', movies };
  } catch (err) {
    console.warn(`[${label}]`, err?.message || err);
    return { status: 'error', movies: [] };
  }
}

/** YTS: la consulta original completa; si no hay nada, el resto de variantes en paralelo. */
async function searchYts(query) {
  const variants = searchVariants(query);
  if (!variants.length) return [];
  const first = await fetchYtsCatalog(variants[0]);
  if (first?.movies?.length) return first.movies;

  const rest = variants.slice(1, 6);
  if (!rest.length) {
    if (first === null) throw new Error('YTS sin respuesta');
    return [];
  }
  const results = await Promise.allSettled(rest.map((v) => fetchYtsCatalog(v, { maxPages: 3 })));
  for (const r of results) {
    if (r.status === 'fulfilled' && r.value?.movies?.length) return r.value.movies;
  }
  // fetchYtsCatalog devuelve null tanto si no hay resultados como si YTS no responde;
  // no distinguimos aquí: se informa como 'empty'.
  return [];
}

function cacheTtlFor(...sources) {
  return sources.some((s) => s.status === 'error') ? PARTIAL_TTL_MS : CATALOG_TTL_MS;
}

/** Ejecuta Jackett si está habilitado; si no, devuelve disabled silencioso. */
function runJackett(label, fn) {
  if (!sourceEnabled('jackett') || !isJackettEnabled()) {
    return Promise.resolve({ status: 'disabled', movies: [] });
  }
  return runSource(label, fn);
}

app.get('/api/genres', (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.json({ genres: ESP_GENRES });
});

app.get('/api/search', asyncRoute(async (req, res) => {
  const query = String(req.query.q ?? '').trim().slice(0, 200);
  if (!query) {
    sendError(res, 400, 'Falta el término de búsqueda');
    return;
  }

  const key = `search:${query.toLowerCase()}`;
  let payload = catalogCache.get(key);
  res.setHeader('X-Cache', payload ? 'HIT' : 'MISS');

  if (!payload) {
    // Fuentes en paralelo; si una cae se devuelven resultados parciales.
    const [yts, latino, jackett, ex1337, exTgx, exNyaa] = await Promise.all([
      sourceEnabled('yts')
        ? runSource('search:yts', () => searchYts(query))
        : Promise.resolve({ status: 'disabled', movies: [] }),
      sourceEnabled('apibay')
        ? runSource('search:apibay', () => searchApibayLatino(query))
        : Promise.resolve({ status: 'disabled', movies: [] }),
      runJackett('search:jackett', () => fetchJackettCatalog(query)),
      runOptional('1337x', 'search:1337x', () => x1337.fetchCatalog(query)),
      runOptional('tgx', 'search:tgx', () => tgx.fetchCatalog(query)),
      runOptional('nyaa', 'search:nyaa', () => nyaa.fetchCatalog(query))
    ]);
    latino.movies = await withPosters(latino.movies, yts.movies);
    const extras = [...jackett.movies, ...ex1337.movies, ...exTgx.movies, ...exNyaa.movies];
    const merged = mergeCatalog(yts.movies, latino.movies, extras);
    payload = {
      status: 'ok',
      data: {
        movie_count: merged.length,
        latino_count: latino.movies.length,
        jackett_count: jackett.movies.length,
        '1337x_count': ex1337.movies.length,
        tgx_count: exTgx.movies.length,
        nyaa_count: exNyaa.movies.length,
        movies: merged
      },
      sources: {
        yts: yts.status,
        latino: latino.status,
        jackett: jackett.status,
        '1337x': ex1337.status,
        tgx: exTgx.status,
        nyaa: exNyaa.status
      },
      partial: [yts, latino, jackett, ex1337, exTgx, exNyaa].some((s) => s.status === 'error')
    };

    const realSources = [yts, latino, jackett, ex1337, exTgx, exNyaa].filter((s) => s.status !== 'disabled');
    if (!merged.length) {
      if (realSources.length && realSources.every((s) => s.status === 'error')) {
        sendError(res, 503, 'Fuentes de catálogo no disponibles. Inténtalo de nuevo en unos segundos.');
      } else {
        sendError(res, 404, 'No se encontraron películas para ese título.');
      }
      return;
    }
    catalogCache.set(key, payload, cacheTtlFor(yts, latino, jackett, ex1337, exTgx, exNyaa));
  }

  res.json(payload);
}));

app.get('/api/browse', asyncRoute(async (req, res) => {
  const page = Math.min(500, Math.max(1, Number.parseInt(req.query.page ?? '1', 10) || 1));
  const genre = String(req.query.genre ?? '').trim().toLowerCase() || null;
  const latinoOnly = req.query.latino === '1' || req.query.source === 'latino';

  const key = `browse:${page}:${genre ?? ''}:${latinoOnly ? 1 : 0}`;
  let payload = catalogCache.get(key);
  res.setHeader('X-Cache', payload ? 'HIT' : 'MISS');

  if (!payload) {
    const emptyWhenLatino = latinoOnly
      ? Promise.resolve({ status: 'empty', movies: [] })
      : null;
    const [latino, yts, jackett, ex1337, exTgx, exNyaa] = await Promise.all([
      sourceEnabled('apibay')
        ? runSource('browse:apibay', () => browseApibayLatino(page, genre, latinoOnly))
        : Promise.resolve({ status: 'disabled', movies: [] }),
      latinoOnly || !sourceEnabled('yts')
        ? Promise.resolve({ status: latinoOnly ? 'empty' : 'disabled', movies: [] })
        : runSource('browse:yts', async () => {
          const movies = await fetchYtsBrowse(page, genre);
          if (movies === null) throw new Error('YTS sin respuesta');
          return movies;
        }),
      emptyWhenLatino ?? runJackett('browse:jackett', () => fetchJackettBrowse(page, genre)),
      emptyWhenLatino ?? runOptional('1337x', 'browse:1337x', () => x1337.fetchBrowse(page, genre)),
      emptyWhenLatino ?? runOptional('tgx', 'browse:tgx', () => tgx.fetchBrowse(page, genre)),
      emptyWhenLatino ?? runOptional('nyaa', 'browse:nyaa', () => nyaa.fetchBrowse(page, genre))
    ]);

    latino.movies = await withPosters(latino.movies, yts.movies);
    const extras = latinoOnly ? [] : [...jackett.movies, ...ex1337.movies, ...exTgx.movies, ...exNyaa.movies];
    const merged = latinoOnly
      ? latino.movies.map(normalizeMovie)
      : mergeCatalog(yts.movies, latino.movies, extras);

    if (latinoOnly && !latino.movies.length) {
      sendError(res, 503, 'Catálogo latino no disponible ahora. Prueba buscar una película concreta (ej. Harry Potter 3).');
      return;
    }

    if (!merged.length) {
      const allDown = latino.status === 'error' && (latinoOnly || yts.status === 'error');
      sendError(res, allDown ? 503 : 404, 'Catálogo no disponible.');
      return;
    }

    payload = {
      status: 'ok',
      data: {
        movie_count: merged.length,
        latino_count: latino.movies.length,
        jackett_count: jackett.movies.length,
        '1337x_count': ex1337.movies.length,
        tgx_count: exTgx.movies.length,
        nyaa_count: exNyaa.movies.length,
        movies: merged
      },
      sources: {
        yts: yts.status,
        latino: latino.status,
        jackett: jackett.status,
        '1337x': ex1337.status,
        tgx: exTgx.status,
        nyaa: exNyaa.status
      },
      partial: [yts, latino, jackett, ex1337, exTgx, exNyaa].some((s) => s.status === 'error')
    };
    catalogCache.set(key, payload, cacheTtlFor(yts, latino, jackett, ex1337, exTgx, exNyaa));
  }

  res.json(payload);
}));

function getMovieDetails(id) {
  return movieCache.wrap(`movie:${String(id).toLowerCase()}`, () => fetchYtsMovieDetails(id));
}

/** Añade streams de Torrentio al array torrents[], dedupe por hash y orden por seeds. */
async function enrichWithTorrentio(movie) {
  if (!sourceEnabled('torrentio')) return movie;
  const imdb = movie?.imdb_code;
  if (!imdb || !/^tt\d+$/i.test(imdb)) return movie;
  try {
    const extra = await fetchTorrentioStreams(imdb);
    if (!extra.length) return movie;
    const existingHashes = new Set((movie.torrents ?? []).map((t) => t.hash?.toLowerCase()).filter(Boolean));
    const fresh = extra.filter((t) => !existingHashes.has(t.hash.toLowerCase()));
    if (!fresh.length) return movie;
    const torrents = [...(movie.torrents ?? []), ...fresh].sort((a, b) => (b.seeds ?? 0) - (a.seeds ?? 0));
    return { ...movie, torrents };
  } catch (err) {
    console.warn('[torrentio:movie]', err?.message || err);
    return movie;
  }
}

/** Añade streams de los addons Stremio configurados en PPM_STREMIO_ADDONS. */
async function enrichWithStremio(movie) {
  if (!sourceEnabled('stremio') || !isStremioEnabled()) return movie;
  const imdb = movie?.imdb_code;
  if (!imdb || !/^tt\d+$/i.test(imdb)) return movie;
  try {
    const extra = await fetchStremioTorrents(imdb);
    if (!extra.length) return movie;
    const existingHashes = new Set((movie.torrents ?? []).map((t) => t.hash?.toLowerCase()).filter(Boolean));
    const fresh = extra.filter((t) => !existingHashes.has(t.hash.toLowerCase()));
    if (!fresh.length) return movie;
    const torrents = [...(movie.torrents ?? []), ...fresh].sort((a, b) => (b.seeds ?? 0) - (a.seeds ?? 0));
    return { ...movie, torrents };
  } catch (err) {
    console.warn('[stremio:movie]', err?.message || err);
    return movie;
  }
}

app.get('/api/movie/:id', asyncRoute(async (req, res) => {
  const id = String(req.params.id).trim();
  if (!/^(tt\d{5,10}|\d{1,9})$/i.test(id)) {
    sendError(res, 400, 'ID inválido (usa código IMDb tt… o id numérico de YTS)');
    return;
  }
  const base = await getMovieDetails(id);
  if (!base) {
    sendError(res, 404, 'Película no encontrada');
    return;
  }
  const afterTorrentio = await enrichWithTorrentio(base);
  const movie = await enrichWithStremio(afterTorrentio);
  res.json({ status: 'ok', data: { movie } });
}));

/**
 * Películas relacionadas: sugerencias de YTS + películas mejor valoradas del
 * género principal, ordenadas por coincidencia de géneros y valoración.
 * Acepta ?genres=Action,Drama como alternativa (p. ej. para películas "latino-*").
 */
app.get('/api/movie/:id/related', asyncRoute(async (req, res) => {
  const id = String(req.params.id).trim();
  const limit = Math.min(30, Math.max(1, Number.parseInt(req.query.limit ?? '12', 10) || 12));
  const queryGenres = String(req.query.genres ?? '')
    .split(',')
    .map((g) => g.trim())
    .filter(Boolean)
    .slice(0, 5);

  const key = `related:${id.toLowerCase()}:${queryGenres.join(',').toLowerCase()}:${limit}`;
  const cached = movieCache.get(key);
  if (cached) {
    res.setHeader('X-Cache', 'HIT');
    res.json(cached);
    return;
  }

  const isYtsId = /^(tt\d{5,10}|\d{1,9})$/i.test(id);
  const source = isYtsId ? await getMovieDetails(id).catch(() => null) : null;
  const genres = source?.genres?.length ? source.genres : queryGenres;

  if (!source && !genres.length) {
    sendError(res, 404, 'Película no encontrada (pasa ?genres=Action,Drama para obtener relacionadas)');
    return;
  }

  const [suggestions, byGenre] = await Promise.all([
    source?.id ? fetchYtsSuggestions(source.id).catch(() => []) : Promise.resolve([]),
    genres.length
      ? fetchYtsPage({ genre: genres[0].toLowerCase(), sortBy: 'rating', limit: Math.min(YTS_PAGE_LIMIT, limit * 2) })
        .then((d) => (d ? enrichMovies(d.data.movies) : []))
        .catch(() => [])
      : Promise.resolve([])
  ]);

  const genreSet = new Set(genres.map((g) => g.toLowerCase()));
  const seen = new Set([source?.id, source?.imdb_code].filter(Boolean));
  const scored = [];
  for (const [list, bonus] of [[suggestions, 2], [byGenre, 0]]) {
    for (const m of list) {
      if (seen.has(m.id) || (m.imdb_code && seen.has(m.imdb_code))) continue;
      seen.add(m.id);
      if (m.imdb_code) seen.add(m.imdb_code);
      const overlap = m.genres.filter((g) => genreSet.has(g.toLowerCase())).length;
      scored.push({ m: normalizeMovie({ ...m, source: 'yts', language: 'en' }), score: overlap + bonus + m.rating / 10 });
    }
  }
  scored.sort((a, b) => b.score - a.score || maxSeeds(b.m) - maxSeeds(a.m));
  const movies = scored.slice(0, limit).map((s) => s.m);

  const payload = {
    status: 'ok',
    data: {
      movie_count: movies.length,
      movies,
      source: source
        ? { id: source.id, imdb_code: source.imdb_code, title: source.title, genres: source.genres }
        : { id, imdb_code: null, title: null, genres }
    }
  };
  if (movies.length) movieCache.set(key, payload);
  res.json(payload);
}));

// Streams HTTP directos por imdb_id (plan A; el torrent es plan B).
app.get('/api/movie/:id/streams', asyncRoute(async (req, res) => {
  const id = String(req.params.id).trim();
  if (!/^(tt\d{5,10}|\d{5,10})$/i.test(id)) {
    sendError(res, 400, 'ID inválido (usa código IMDb tt…)');
    return;
  }
  const preferLang = req.query.lang === 'es' || req.query.es === '1' ? 'es' : undefined;
  const payload = await resolveStreams(id, { preferLang });
  if (payload.status === 'empty') {
    res.setHeader('Cache-Control', 'no-store');
  } else {
    res.setHeader('Cache-Control', 'public, max-age=60');
  }
  res.json(payload);
}));

// --- Estado -----------------------------------------------------------------

app.get('/api/health', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true,
    engine: 'node-webtorrent',
    port: Number(process.env.PORT) || null,
    uptime: Math.round((Date.now() - startedAt) / 1000),
    torrents: torrents.size,
    maxTorrents: MAX_TORRENTS,
    features: {
      latinoBrowse: true,
      apibay: true,
      jackett: isJackettEnabled(),
      torrentio: sourceEnabled('torrentio'),
      stremio: sourceEnabled('stremio') && isStremioEnabled(),
      aacTranscode: isFfmpegAvailable(),
      hlsTranscode: isFfmpegAvailable(),
      openSubtitles: isOpenSubtitlesConfigured(),
      related: true,
      torrentStop: true
    }
  });
});

/**
 * Probe rápido del estado de cada fuente. `ok` si respondió; `error` si falló;
 * `disabled` si no se configuró o se excluyó de ENABLED_SOURCES.
 */
app.get('/api/health/sources', asyncRoute(async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');

  const ytsCheck = sourceEnabled('yts')
    ? fetchYtsPage({ query: null, page: 1, sortBy: 'download_count', limit: 1 })
      .then((d) => (d ? 'ok' : 'error'))
      .catch(() => 'error')
    : Promise.resolve('disabled');

  const apibayCheck = sourceEnabled('apibay')
    ? searchApibayLatino('matrix').then((items) => (items.length ? 'ok' : 'empty')).catch(() => 'error')
    : Promise.resolve('disabled');

  const jackettCheck = !sourceEnabled('jackett') || !isJackettEnabled()
    ? Promise.resolve('disabled')
    : fetchJackettCatalog('matrix').then((items) => (items.length ? 'ok' : 'empty')).catch(() => 'error');

  const torrentioCheck = sourceEnabled('torrentio')
    ? fetchTorrentioStreams('tt0133093').then((items) => (items.length ? 'ok' : 'empty')).catch(() => 'error')
    : Promise.resolve('disabled');

  const stremioCheck = !sourceEnabled('stremio') || !isStremioEnabled()
    ? Promise.resolve('disabled')
    : fetchStremioTorrents('tt0133093').then((items) => (items.length ? 'ok' : 'empty')).catch(() => 'error');

  const [yts, apibay, jackett, torrentio, stremio] = await Promise.all([ytsCheck, apibayCheck, jackettCheck, torrentioCheck, stremioCheck]);
  res.json({
    yts,
    apibay,
    jackett,
    torrentio,
    stremio,
    backend: { jackett: getJackettStatus(), stremio: stremioHealth() },
    enabled: [...ENABLED_SOURCES]
  });
}));

app.get('/api/torrents', (_req, res) => {
  res.json({
    max: MAX_TORRENTS,
    idleMinutes: IDLE_MINUTES,
    pending: [...pending],
    torrents: [...torrents.values()]
      .filter((t) => !t.destroyed)
      .map((t) => {
        const act = torrentActivity(t.infoHash);
        return {
          ...torrentStatus(t),
          activeStreams: act?.streams ?? 0,
          pinned: Boolean(act?.pinned),
          idleSeconds: act ? Math.round(act.idleMs / 1000) : null
        };
      })
  });
});

// --- Torrents ---------------------------------------------------------------

app.post('/api/torrent', asyncRoute(async (req, res) => {
  const magnet = typeof req.body?.magnet === 'string' ? req.body.magnet.trim() : '';
  if (!magnet) {
    sendError(res, 400, 'Missing magnet URI');
    return;
  }

  const hash = parseInfoHash(magnet);
  if (!hash) {
    sendError(res, 400, 'Invalid magnet URI');
    return;
  }

  const existing = getTorrent(hash);
  if (existing) {
    touchTorrent(hash);
    res.json(torrentStatus(existing));
    return;
  }

  if (pending.has(hash)) {
    res.status(202).json({ status: 'adding', hash });
    return;
  }

  // Si ya se está descargando, reutilizar ese torrent (WebTorrent no admite duplicados).
  const fromDownloads = downloads?.getTorrent?.(hash);
  if (fromDownloads && !fromDownloads.destroyed) {
    registerTorrent(fromDownloads, { pinned: true });
    bindVideoStreaming(fromDownloads);
    res.json(torrentStatus(fromDownloads));
    return;
  }

  // Respetar el límite de torrents simultáneos (desaloja el menos usado).
  if (!(await ensureCapacity(1))) {
    sendError(res, 503, `Demasiados torrents activos (máx. ${MAX_TORRENTS}). Detén alguno e inténtalo de nuevo.`);
    return;
  }

  pending.add(hash);

  try {
    const torrent = await addTorrent(getClient(), { magnet, hash });
    if (!pending.has(hash) && hash === torrent.infoHash.toLowerCase()) {
      // Se canceló (DELETE) mientras se añadía.
      torrent.destroy({ destroyStore: true });
      sendError(res, 409, 'Torrent cancelado');
      return;
    }
    pending.delete(hash);
    registerTorrent(torrent);

    bindVideoStreaming(torrent);
    torrent.once('ready', () => bindVideoStreaming(torrent));

    torrent.on('error', (err) => {
      console.error(`[torrent:${torrent.infoHash}]`, err.message);
    });

    res.json(torrentStatus(torrent));
  } catch (err) {
    pending.delete(hash);
    console.error('[torrent:add]', err.message);
    sendError(res, 500, err.message || 'No se pudo añadir el torrent');
  }
}));

app.get('/api/torrent/:hash', (req, res) => {
  const hash = req.params.hash.toLowerCase();

  if (pending.has(hash)) {
    res.status(202).json({ status: 'pending', hash });
    return;
  }

  const torrent = requireTorrent(req, res);
  if (!torrent) return;

  scheduleDurationProbe(torrent, { prioritizeRange, pickVideoFile });
  res.json(torrentStatus(torrent));
});

app.post('/api/torrent/:hash/reannounce', (req, res) => {
  const torrent = requireTorrent(req, res);
  if (!torrent) return;
  torrent.resume?.();
  torrent.reannounce?.();
  res.json({ ok: true, peers: torrent.numPeers, progress: torrent.progress });
});

/** Detiene y libera un torrent (memoria + disco). ?keepFiles=1 conserva los datos. */
const stopTorrentRoute = asyncRoute(async (req, res) => {
  const hash = req.params.hash.toLowerCase();
  const keepFiles = req.query.keepFiles === '1' || req.body?.keepFiles === true;
  const wasPending = pending.delete(hash);
  // Un torrent que pertenece a una descarga no se destruye al salir del reproductor.
  const dlTorrent = downloads?.getTorrent?.(hash);
  if (dlTorrent && torrents.get(hash) === dlTorrent) {
    torrents.delete(hash);
    res.json({ ok: true, hash, kept: 'download', torrents: torrents.size });
    return;
  }
  const existed = await destroyTorrent(hash, { keepFiles });
  if (!existed && !wasPending) {
    sendError(res, 404, 'Torrent not found');
    return;
  }
  res.json({ ok: true, hash, torrents: torrents.size });
});
app.delete('/api/torrent/:hash', stopTorrentRoute);
app.post('/api/torrent/:hash/stop', stopTorrentRoute);

function prepareVideoForStreaming(torrent, targetFile) {
  if (!targetFile) return;
  for (const file of torrent.files ?? []) {
    if (file === targetFile) {
      file.select?.(100);
    } else {
      file.deselect?.();
    }
  }
  torrent.resume?.();
}

function prioritizeMoovTail(torrent, file) {
  if (!file?.length) return;
  const ext = path.extname(file.name || '').toLowerCase();
  if (ext !== '.mp4' && ext !== '.m4v' && ext !== '.mov') return;
  const tailStart = Math.max(0, file.length - 16 * 1024 * 1024);
  prioritizeRange(torrent, file, tailStart, file.length - 1);
}

function seekByteRange(file, time, duration) {
  const total = Number(duration) || 0;
  if (total <= 0 || !file?.length) {
    return { byteOffset: 0, start: 0, end: Math.min((file?.length ?? 1) - 1, 8 * 1024 * 1024) };
  }
  const ratio = Math.max(0, Math.min(1, time / total));
  const byteOffset = Math.floor(ratio * file.length);
  const before = 4 * 1024 * 1024;
  const after = 32 * 1024 * 1024;
  return {
    byteOffset,
    start: Math.max(0, byteOffset - before),
    end: Math.min(file.length - 1, byteOffset + after)
  };
}

function bindVideoStreaming(torrent) {
  if (torrent.destroyed) return;
  const videoFile = pickVideoFile(torrent.files);
  prepareVideoForStreaming(torrent, videoFile);
  if (videoFile?.length) {
    const headLen = Math.min(videoFile.length - 1, 8 * 1024 * 1024);
    prioritizeRange(torrent, videoFile, 0, headLen);
    prioritizeMoovTail(torrent, videoFile);
  }
  scheduleDurationProbe(torrent, { prioritizeRange, pickVideoFile });
  torrent.resume?.();
  torrent.reannounce?.();
  const t = setTimeout(() => {
    if (!torrent.destroyed) torrent.reannounce?.();
  }, 3000);
  t.unref?.();
}

function prioritizeRange(torrent, file, start, end) {
  if (torrent.destroyed) return;
  const range = getFilePieceRange(torrent, file, start, end);
  if (!range) return;

  const pieceStart = range.start;
  const pieceEnd = Math.min(torrent.pieces.length - 1, range.end + 16);
  torrent.select?.(pieceStart, pieceEnd, 100);
  torrent.critical?.(pieceStart, pieceEnd);
}

app.get('/api/torrent/:hash/subtitles', asyncRoute(async (req, res) => {
  const torrent = requireTorrent(req, res);
  if (!torrent) return;

  const meta = {
    imdb: req.query.imdb || null,
    title: req.query.title || null,
    titleEs: req.query.titleEs || null,
    year: req.query.year ? Number.parseInt(req.query.year, 10) : null,
    release: req.query.release || torrent.name || null,
    preferEs: req.query.preferEs === '1' || req.query.lang === 'es'
  };

  try {
    const { tracks, defaultId } = await resolveSubtitleTracks(torrent, meta);
    const hash = torrent.infoHash.toLowerCase();

    res.json({
      tracks: tracks.map((track) => ({
        id: track.id,
        label: track.label,
        lang: track.lang,
        source: track.source,
        url: `/api/torrent/${hash}/subtitles/${encodeURIComponent(track.id)}`
      })),
      defaultId
    });
  } catch (err) {
    console.warn('[subtitles:list]', err.message);
    sendError(res, 500, err.message || 'No se pudieron resolver subtítulos');
  }
}));

app.get('/api/torrent/:hash/subtitles/:trackId', asyncRoute(async (req, res) => {
  const torrent = requireTorrent(req, res);
  if (!torrent) return;

  try {
    const trackId = req.params.trackId; // Express ya decodifica los params.
    const offset = Number.parseFloat(req.query.offset || '0');
    const offsetSec = Number.isFinite(offset) ? offset : 0;
    const vtt = await getSubtitleVtt(torrent, trackId, offsetSec);

    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(vtt);
  } catch (err) {
    console.warn('[subtitles:serve]', err.message);
    sendError(res, 404, err.message || 'Subtítulo no disponible');
  }
}));

app.get('/api/torrent/:hash/audio', asyncRoute(async (req, res) => {
  const torrent = requireTorrent(req, res);
  if (!torrent) return;

  const file = pickVideoFile(torrent.files);
  if (!file) {
    sendError(res, 425, 'Metadata not ready');
    return;
  }

  const preferSpanish = req.query.lang === 'es' || req.query.es === '1';
  let timer;
  try {
    file.select?.();
    await waitForDownload(file, 512 * 1024, 30000);
    const probe = await Promise.race([
      probeAudioTracks(file, torrent.infoHash, { preferSpanish }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timeout analizando audio')), 25000);
      })
    ]);
    res.json(probe);
  } catch (err) {
    console.warn('[audio:probe]', err.message);
    res.json({
      tracks: [{
        index: 0,
        language: preferSpanish ? 'spa' : 'eng',
        codec: 'unknown',
        label: preferSpanish ? 'Pista 1 · Español' : 'Pista 1 · Inglés'
      }],
      recommended: 0,
      count: 1,
      fallback: true
    });
  } finally {
    clearTimeout(timer);
  }
}));

app.get('/api/torrent/:hash/play/prepare', asyncRoute(async (req, res) => {
  const torrent = requireTorrent(req, res);
  if (!torrent) return;

  if (!isFfmpegAvailable()) {
    sendError(res, 503, 'FFmpeg no disponible.');
    return;
  }

  const file = pickVideoFile(torrent.files);
  if (!file) {
    sendError(res, 425, 'Metadata not ready');
    return;
  }

  const requestedTrack = Math.max(0, Number.parseInt(req.query.audio ?? '0', 10) || 0);
  const preferSpanish = req.query.lang === 'es' || req.query.es === '1';
  // La preparación puede tardar minutos: cuenta como actividad para el reaper.
  const release = openStream(torrent.infoHash);
  try {
    const result = await ensurePlayMp4(file, torrent.infoHash, {
      audioTrack: requestedTrack,
      preferSpanish
    });
    const resolvedTrack = result.audioTrack ?? requestedTrack;
    res.json({
      ok: true,
      audioTrack: resolvedTrack,
      playUrl: `/api/torrent/${torrent.infoHash}/play?audio=${resolvedTrack}`
    });
  } catch (err) {
    console.warn('[play:prepare]', err.message);
    sendError(res, 425, err.message);
  } finally {
    release();
  }
}));

app.get('/api/torrent/:hash/play', asyncRoute(async (req, res) => {
  const torrent = requireTorrent(req, res);
  if (!torrent) return;

  const file = pickVideoFile(torrent.files);
  if (!file) {
    sendError(res, 425, 'Metadata not ready');
    return;
  }

  const requestedTrack = Math.max(0, Number.parseInt(req.query.audio ?? '0', 10) || 0);
  const preferSpanish = req.query.lang === 'es' || req.query.es === '1';
  const release = openStream(torrent.infoHash);
  try {
    let fp = getPlayFilePath(torrent.infoHash, requestedTrack);

    if (!fp) {
      if (!isFfmpegAvailable()) {
        sendError(res, 503, 'FFmpeg no disponible.');
        release();
        return;
      }
      const result = await ensurePlayMp4(file, torrent.infoHash, {
        audioTrack: requestedTrack,
        preferSpanish
      });
      fp = result.path;
    }

    servePlayFile(req, res, fp, { onDone: release });
  } catch (err) {
    release();
    console.warn('[play:stream]', err.message);
    sendError(res, 425, err.message);
  }
}));

app.get('/api/torrent/:hash/hls/start', asyncRoute(async (req, res) => {
  const torrent = requireTorrent(req, res);
  if (!torrent) return;

  if (!isFfmpegAvailable()) {
    sendError(res, 503, 'FFmpeg no disponible.');
    return;
  }

  const file = pickVideoFile(torrent.files);
  if (!file) {
    sendError(res, 425, 'Metadata not ready');
    return;
  }

  const audioTrack = Math.max(0, Number.parseInt(req.query.audio ?? '0', 10) || 0);

  try {
    const result = await startHlsTranscode(file, torrent.infoHash, { audioTrack });
    res.json({
      ...result,
      manifest: `/api/torrent/${torrent.infoHash}/hls/index.m3u8`
    });
  } catch (err) {
    console.warn('[hls:start]', err.message, err.stack?.split('\n')[1] ?? '');
    sendError(res, 425, err.message);
  }
}));

app.get('/api/torrent/:hash/hls/:file', (req, res) => {
  const fp = getHlsPath(req.params.hash, req.params.file);
  if (!fp || !existsSync(fp)) {
    sendError(res, 404, 'Segmento HLS no encontrado');
    return;
  }
  touchTorrent(req.params.hash);

  const ext = path.extname(fp).toLowerCase();
  const type = ext === '.m3u8' ? 'application/vnd.apple.mpegurl' : 'video/mp2t';
  res.setHeader('Cache-Control', 'no-store');
  res.type(type);
  pipeToResponse(fs.createReadStream(fp), res, { label: 'hls' });
});

app.get('/api/torrent/:hash/stream', asyncRoute(async (req, res) => {
  const torrent = requireTorrent(req, res);
  if (!torrent) return;

  const file = pickVideoFile(torrent.files);
  if (!file) {
    sendError(res, 425, 'Metadata not ready');
    return;
  }

  const mime = getMimeType(file.name);
  prepareVideoForStreaming(torrent, file);

  const useAac = req.query.aac === '1' || req.query.format === 'aac';
  const audioTrack = Math.max(0, Number.parseInt(req.query.audio ?? '0', 10) || 0);

  if (useAac && req.method !== 'HEAD') {
    if (!isFfmpegAvailable()) {
      sendError(res, 503, 'FFmpeg no disponible para convertir audio a AAC.');
      return;
    }
    const release = openStream(torrent.infoHash);
    res.once('close', release);
    try {
      await pipeTranscodeToMp4Aac(file, res, {
        hash: torrent.infoHash,
        audioTrack,
        preferSpanish: req.query.lang === 'es' || req.query.es === '1'
      });
    } catch (err) {
      release();
      throw err;
    }
    return;
  }

  const range = parseRange(req.headers.range, file.length);

  if (range === 'invalid') {
    res.status(416).set({ 'Content-Range': `bytes */${file.length}` }).end();
    return;
  }

  if (range) {
    const { start, end } = range;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${file.length}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Content-Type': mime,
      'Cache-Control': 'no-store'
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    prioritizeRange(torrent, file, start, end);
    // Precargar más allá del rango pedido por el navegador durante reproducción
    const ahead = Math.min(file.length - 1, end + 24 * 1024 * 1024);
    if (ahead > end) prioritizeRange(torrent, file, end, ahead);
    prioritizeMoovTail(torrent, file);
    pipeToResponse(file.createReadStream({ start, end }), res, {
      label: 'stream',
      onDone: openStream(torrent.infoHash)
    });
    return;
  }

  res.writeHead(200, {
    'Content-Length': file.length,
    'Content-Type': mime,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store'
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  prioritizeRange(torrent, file, 0, Math.min(file.length - 1, 4 * 1024 * 1024));
  pipeToResponse(file.createReadStream(), res, { label: 'stream', onDone: openStream(torrent.infoHash) });
}));

app.get('/api/torrent/:hash/download', (req, res) => {
  const torrent = requireTorrent(req, res);
  if (!torrent) return;

  const file = pickVideoFile(torrent.files);
  if (!file) {
    sendError(res, 425, 'Metadata not ready');
    return;
  }

  if (!isFileDownloadReady(file, torrent)) {
    const pct = Math.round((torrent.progress ?? 0) * 100);
    res.status(425).json({
      error: 'Descarga incompleta',
      progress: torrent.progress ?? 0,
      message: `Espera al 100% (ahora ~${pct}%)`
    });
    return;
  }

  const safeName = sanitizeDownloadName(file.name);
  const mime = getMimeType(file.name);
  const headers = {
    'Content-Length': file.length,
    'Content-Type': mime,
    'Content-Disposition': `attachment; filename="${safeName}"`,
    'Cache-Control': 'no-store'
  };

  if (req.method === 'HEAD') {
    res.writeHead(200, headers);
    res.end();
    return;
  }

  res.writeHead(200, headers);
  pipeToResponse(file.createReadStream(), res, { label: 'download', onDone: openStream(torrent.infoHash) });
});

app.post('/api/torrent/:hash/seek', (req, res) => {
  const torrent = requireTorrent(req, res);
  if (!torrent) return;

  const file = pickVideoFile(torrent.files);
  if (!file) {
    sendError(res, 425, 'Metadata not ready');
    return;
  }

  const time = Math.max(0, Number(req.body?.time) || 0);
  const duration = Math.max(0, Number(req.body?.duration) || 0);
  prepareVideoForStreaming(torrent, file);

  const { byteOffset, start, end } = seekByteRange(file, time, duration);
  prioritizeRange(torrent, file, start, end);
  prioritizeMoovTail(torrent, file);
  torrent.resume?.();
  torrent.reannounce?.();

  res.json({ ok: true, byteOffset, start, end, fileLength: file.length });
});

const distPath = process.env.PPM_DIST_DIR || path.join(__dirname, '..', 'dist');
if (fs.existsSync(path.join(distPath, 'index.html'))) {
  app.use(express.static(distPath));
  app.get(/^(?!\/api).*/, (_req, res) => {
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

downloads = registerDownloadRoutes(app, {
  getClient,
  downloadsDir: getDownloadsDir({ create: true }),
  makeMagnet,
  fetchTorrentBuffer: fetchApibayTorrentBuffer,
  announce: SHARED_TRACKERS,
  maxActive: isMobileRuntime ? 1 : 2,
  onTorrentReplaced: (t) => {
    registerTorrent(t, { pinned: true });
    bindVideoStreaming(t);
  }
});

app.use('/api', (_req, res) => {
  sendError(res, 404, 'Ruta API no encontrada. Reinicia con: npm run dev');
});

// Manejador de errores final: siempre JSON con { error }.
app.use((err, req, res, _next) => {
  let status = Number(err?.status || err?.statusCode) || 500;
  let message = 'Error interno del servidor';
  if (err?.type === 'entity.parse.failed') {
    status = 400;
    message = 'JSON inválido';
  } else if (err?.type === 'entity.too.large') {
    status = 413;
    message = 'Cuerpo de la petición demasiado grande';
  } else if (status < 500 && err?.message) {
    message = err.message;
  }
  if (status >= 500) console.error(`[server] ${req.method} ${req.originalUrl}:`, err?.stack || err?.message || err);
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.status(status).json({ error: message });
});

const listenHost = isMobileRuntime || process.env.PPM_DESKTOP ? '127.0.0.1' : '0.0.0.0';
const listenPort = isMobileRuntime ? 0 : Number(PORT);
const server = app.listen(listenPort, listenHost, () => {
  const bound = server.address();
  const actualPort = typeof bound === 'object' && bound ? bound.port : listenPort;
  process.env.PORT = String(actualPort);
  if (isMobileRuntime) {
    try {
      const { channel } = require('bridge');
      channel.send('server-ready', { ok: true, port: actualPort, host: listenHost });
    } catch {
      // bridge optional during desktop tests
    }
  }
  console.log(`Stream bridge running on http://${listenHost}:${actualPort}`);
  console.log('Routes: /api/health /api/search /api/browse /api/movie/:id/related /api/torrent /api/torrents');
  console.log(`[torrents] máx ${MAX_TORRENTS} simultáneos · liberación tras ${IDLE_MINUTES} min inactivo`);
  mobileLog(`HTTP escuchando en ${listenHost}:${actualPort}`);

  if (isMobileRuntime) {
    try {
      getClient();
      mobileLog('WebTorrent iniciado');
    } catch (err) {
      mobileLog(`WebTorrent falló al iniciar: ${err?.message || err}`);
    }
  }

  if (!isOpenSubtitlesConfigured()) {
    console.warn('[subtitles] OPENSUBTITLES_API_KEY no configurada — solo subs del torrent');
  }

  startIdleReaper();

  setInterval(() => {
    for (const torrent of torrents.values()) {
      if (torrent.destroyed) continue;
      if (torrent.progress < 0.02 || torrent.numPeers === 0) {
        try {
          torrent.reannounce?.();
        } catch {
          // ignore
        }
      }
    }
  }, 45000).unref();
});

// Conexiones de vídeo largas: sin timeout de socket, pero cabeceras con límite.
server.headersTimeout = 30000;
server.requestTimeout = 0;
server.keepAliveTimeout = 5000;

server.on('error', (err) => {
  console.error('[server] listen failed:', err.message);
  mobileLog(`HTTP error: ${err?.code || 'ERR'} ${err.message}`);
  if (err.code === 'EADDRINUSE' && !isMobileRuntime) {
    console.error(`[server] Puerto ${listenPort} ocupado. Cierra otras instancias de npm run dev e inténtalo de nuevo.`);
    process.exit(1);
  }
});

if (!isMobileRuntime) {
  getClient();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  const finish = () => process.exit(0);
  try { downloads?.shutdown?.(); } catch { /* ignore */ }
  destroyClient(() => server.close(finish));
  setTimeout(finish, 2000).unref();
}
