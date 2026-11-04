import express from 'express';
import './load-env.js';
import fs, { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebTorrent from 'webtorrent';
import { ESP_GENRES, getSpanishTitle, searchVariants } from './catalog-es.js';
import { browseApibayLatino, searchApibayLatino } from './sources/apibay.js';
import { isFfmpegAvailable, needsTranscode, pipeTranscodeToMp4Aac, probeAudioTracks, waitForDownload } from './transcode.js';
import { cleanupHls, getHlsPath, startHlsTranscode } from './hls-transcode.js';
import { cleanupPlayMp4, ensurePlayMp4, getPlayFilePath, servePlayFile } from './play-mp4.js';
import { addTorrent } from './torrent-add.js';
import {
  cleanupSubtitleCache,
  getSubtitleVtt,
  resolveSubtitleTracks,
  summarizeSubtitleFiles
} from './subtitles.js';
import { isOpenSubtitlesConfigured } from './sources/opensubtitles.js';
import { clearDurationCache, getCachedDuration, scheduleDurationProbe } from './probe-duration.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3001;
const isMobileRuntime = Boolean(process.env.DATADIR);
const VIDEO_EXTS = ['.mp4', '.mkv', '.webm', '.avi', '.mov', '.m4v'];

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

const app = express();
let client = null;

function getClient() {
  if (client) return client;
  client = new WebTorrent({
    tracker: true,
    dht: true,
    lsd: !isMobileRuntime,
    utp: false,
    webSeeds: true,
    natUpnp: false,
    natPmp: false,
    maxConns: isMobileRuntime ? 80 : 80
  });
  client.on('error', (err) => {
    console.error('[webtorrent]', err.message);
    mobileLog(`WebTorrent error: ${err.message}`);
  });
  return client;
}
const torrents = new Map();
const pending = new Set();

app.use(express.json({ limit: '4kb' }));

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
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
  if (!torrent.pieceLength || !file) return null;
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

function getTorrent(hash) {
  return torrents.get(hash.toLowerCase()) ?? null;
}

const YTS_HOSTS = [
  'https://yts.lt',
  'https://movies-api.accel.li'
];

const YTS_USER_AGENT = 'peniculas-pro-max/1.0';

const YTS_PAGE_LIMIT = 50;
const YTS_MAX_PAGES = 10;

async function fetchYtsPage(host, { query, page, sortBy = 'seeds', genre = null }) {
  const params = new URLSearchParams({
    limit: String(YTS_PAGE_LIMIT),
    page: String(page),
    sort_by: sortBy
  });
  if (query) params.set('query_term', query);
  if (genre) params.set('genre', genre);

  const url = `${host}/api/v2/list_movies.json?${params}`;
  const res = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': YTS_USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) return null;
  const data = await res.json();
  if (data?.status !== 'ok' || !data?.data?.movies?.length) return null;
  return data;
}

function enrichMovies(movies) {
  return movies.map((movie) => ({
    ...movie,
    title_es: getSpanishTitle(movie.title)
  }));
}

async function fetchYtsCatalog(query) {
  for (const host of YTS_HOSTS) {
    try {
      const merged = new Map();
      let totalCount = 0;

      for (let page = 1; page <= YTS_MAX_PAGES; page++) {
        const data = await fetchYtsPage(host, { query, page });
        if (!data) break;

        totalCount = data.data.movie_count ?? totalCount;
        for (const movie of data.data.movies) {
          merged.set(movie.id, movie);
        }

        const fetched = page * YTS_PAGE_LIMIT;
        if (data.data.movies.length < YTS_PAGE_LIMIT || fetched >= totalCount) break;
      }

      if (merged.size) {
        const movies = enrichMovies([...merged.values()].sort((a, b) => maxSeeds(b) - maxSeeds(a)));
        return {
          status: 'ok',
          data: { movie_count: totalCount, limit: YTS_PAGE_LIMIT, movies }
        };
      }
    } catch (err) {
      console.warn(`[search] ${host}: ${err.message}`);
    }
  }
  return null;
}

async function fetchYtsBrowse(page = 1, genre = null) {
  for (const host of YTS_HOSTS) {
    try {
      const data = await fetchYtsPage(host, { query: null, page, sortBy: 'download_count', genre });
      if (data) {
        data.data.movies = enrichMovies(data.data.movies);
        return data;
      }
    } catch (err) {
      console.warn(`[browse] ${host}: ${err.message}`);
    }
  }
  return null;
}

function maxSeeds(movie) {
  return Math.max(0, ...(movie.torrents?.map((t) => t.seeds) ?? [0]));
}

app.get('/api/genres', (_req, res) => {
  res.json({ genres: ESP_GENRES });
});

function movieMaxSeeds(movie) {
  return Math.max(0, ...(movie.torrents ?? []).map((t) => t.seeds ?? 0));
}

function mergeCatalog(ytsMovies, latinoMovies) {
  const latinoHashes = new Set(latinoMovies.map((m) => m.torrents[0]?.hash));
  const ytsFiltered = ytsMovies.filter((m) => {
    const h = m.torrents?.find((t) => t.seeds > 0)?.hash;
    return !h || !latinoHashes.has(h.toLowerCase());
  });

  const merged = [
    ...latinoMovies,
    ...ytsFiltered.map((m) => ({ ...m, source: 'yts', language: 'en' }))
  ];

  return merged.sort((a, b) => movieMaxSeeds(b) - movieMaxSeeds(a));
}

app.get('/api/search', async (req, res) => {
  const query = req.query.q?.trim();
  if (!query) {
    res.status(400).json({ error: 'Falta el término de búsqueda' });
    return;
  }

  let ytsMovies = [];
  for (const variant of searchVariants(query)) {
    const data = await fetchYtsCatalog(variant);
    if (data) {
      ytsMovies = data.data.movies;
      break;
    }
  }

  const latinoMovies = await searchApibayLatino(query);
  const merged = mergeCatalog(ytsMovies, latinoMovies);

  if (!merged.length) {
    res.status(404).json({ error: 'No se encontraron películas para ese título.' });
    return;
  }

  res.json({
    status: 'ok',
    data: {
      movie_count: merged.length,
      latino_count: latinoMovies.length,
      movies: merged
    }
  });
});

app.get('/api/browse', async (req, res) => {
  const page = Math.max(1, Number.parseInt(req.query.page ?? '1', 10) || 1);
  const genre = req.query.genre?.trim() || null;
  const latinoOnly = req.query.latino === '1' || req.query.source === 'latino';

  const latinoMovies = await browseApibayLatino(page, genre, latinoOnly);
  let ytsMovies = [];

  if (!latinoOnly) {
    if (genre) {
      for (const host of YTS_HOSTS) {
        try {
          const data = await fetchYtsPage(host, { query: null, page, sortBy: 'download_count', genre });
          if (data) {
            ytsMovies = enrichMovies(data.data.movies);
            break;
          }
        } catch (err) {
          console.warn(`[browse:yts] ${host}: ${err.message}`);
        }
      }
    } else {
      const data = await fetchYtsBrowse(page);
      if (data) ytsMovies = data.data.movies;
    }
  }

  const merged = latinoOnly ? latinoMovies : mergeCatalog(ytsMovies, latinoMovies);

  if (latinoOnly && !latinoMovies.length) {
    res.status(503).json({
      error: 'Catálogo latino no disponible ahora. Prueba buscar una película concreta (ej. Harry Potter 3).'
    });
    return;
  }

  if (!merged.length) {
    res.status(404).json({ error: 'Catálogo no disponible.' });
    return;
  }

  res.json({
    status: 'ok',
    data: {
      movie_count: merged.length,
      latino_count: latinoMovies.length,
      movies: merged
    }
  });
});

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    engine: 'node-webtorrent',
    port: Number(process.env.PORT) || null,
    features: {
      latinoBrowse: true,
      apibay: true,
      aacTranscode: isFfmpegAvailable(),
      hlsTranscode: isFfmpegAvailable(),
      openSubtitles: isOpenSubtitlesConfigured()
    }
  });
});

app.post('/api/torrent', async (req, res) => {
  const magnet = req.body?.magnet?.trim();
  if (!magnet) {
    res.status(400).json({ error: 'Missing magnet URI' });
    return;
  }

  const hash = parseInfoHash(magnet);
  if (!hash) {
    res.status(400).json({ error: 'Invalid magnet URI' });
    return;
  }

  const existing = getTorrent(hash);
  if (existing) {
    res.json(torrentStatus(existing));
    return;
  }

  if (pending.has(hash)) {
    res.status(202).json({ status: 'adding', hash });
    return;
  }

  pending.add(hash);

  try {
    const torrent = await addTorrent(getClient(), { magnet, hash });
    pending.delete(torrent.infoHash.toLowerCase());
    torrents.set(torrent.infoHash.toLowerCase(), torrent);

    bindVideoStreaming(torrent);
    torrent.on('ready', () => bindVideoStreaming(torrent));

    torrent.on('error', (err) => {
      console.error(`[torrent:${torrent.infoHash}]`, err.message);
    });

    torrent.on('close', () => {
      pending.delete(torrent.infoHash.toLowerCase());
      cleanupHls(torrent.infoHash);
      cleanupPlayMp4(torrent.infoHash);
      cleanupSubtitleCache(torrent.infoHash);
      clearDurationCache(torrent.infoHash);
      torrents.delete(torrent.infoHash.toLowerCase());
    });

    res.json(torrentStatus(torrent));
  } catch (err) {
    pending.delete(hash);
    console.error('[torrent:add]', err.message);
    res.status(500).json({ error: err.message || 'No se pudo añadir el torrent' });
  }
});

app.get('/api/torrent/:hash', (req, res) => {
  try {
    const hash = req.params.hash.toLowerCase();

    if (pending.has(hash)) {
      res.status(202).json({ status: 'pending', hash });
      return;
    }

    const torrent = getTorrent(hash);
    if (!torrent || torrent.destroyed) {
      res.status(404).json({ error: 'Torrent not found' });
      return;
    }

    scheduleDurationProbe(torrent, { prioritizeRange, pickVideoFile });
    res.json(torrentStatus(torrent));
  } catch (err) {
    console.error('[torrent:status]', err.message);
    res.status(500).json({ error: 'Error reading torrent status' });
  }
});

app.post('/api/torrent/:hash/reannounce', (req, res) => {
  const torrent = getTorrent(req.params.hash);
  if (!torrent || torrent.destroyed) {
    res.status(404).json({ error: 'Torrent not found' });
    return;
  }
  try {
    torrent.resume?.();
    torrent.reannounce?.();
    res.json({ ok: true, peers: torrent.numPeers, progress: torrent.progress });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/torrent/:hash', (req, res) => {
  const torrent = getTorrent(req.params.hash);
  if (!torrent) {
    res.status(404).json({ error: 'Torrent not found' });
    return;
  }
  torrent.destroy();
  cleanupHls(torrent.infoHash);
  cleanupPlayMp4(torrent.infoHash);
  cleanupSubtitleCache(torrent.infoHash);
  clearDurationCache(torrent.infoHash);
  torrents.delete(torrent.infoHash.toLowerCase());
  res.json({ ok: true });
});

function pipeStream(readStream, res) {
  readStream.on('error', (err) => {
    if (!res.headersSent) res.status(500).end();
    console.error('[stream]', err.message);
  });

  res.on('close', () => {
    readStream.destroy();
  });

  readStream.pipe(res).on('error', () => {
    readStream.destroy();
  });
}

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
  setTimeout(() => torrent.reannounce?.(), 3000);
}

function prioritizeRange(torrent, file, start, end) {
  const range = getFilePieceRange(torrent, file, start, end);
  if (!range) return;

  const pieceStart = range.start;
  const pieceEnd = Math.min(torrent.pieces.length - 1, range.end + 16);
  torrent.select?.(pieceStart, pieceEnd, 100);
  torrent.critical?.(pieceStart, pieceEnd);
}

app.get('/api/torrent/:hash/subtitles', async (req, res) => {
  try {
    const torrent = getTorrent(req.params.hash);
    if (!torrent || torrent.destroyed) {
      res.status(404).json({ error: 'Torrent not found' });
      return;
    }

    const meta = {
      imdb: req.query.imdb || null,
      title: req.query.title || null,
      titleEs: req.query.titleEs || null,
      year: req.query.year ? Number.parseInt(req.query.year, 10) : null,
      release: req.query.release || torrent.name || null,
      preferEs: req.query.preferEs === '1' || req.query.lang === 'es'
    };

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
    res.status(500).json({ error: err.message || 'No se pudieron resolver subtítulos' });
  }
});

app.get('/api/torrent/:hash/subtitles/:trackId', async (req, res) => {
  try {
    const torrent = getTorrent(req.params.hash);
    if (!torrent || torrent.destroyed) {
      res.status(404).json({ error: 'Torrent not found' });
      return;
    }

    const trackId = decodeURIComponent(req.params.trackId);
    const offset = Number.parseFloat(req.query.offset || '0');
    const offsetSec = Number.isFinite(offset) ? offset : 0;
    const vtt = await getSubtitleVtt(torrent, trackId, offsetSec);

    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.send(vtt);
  } catch (err) {
    console.warn('[subtitles:serve]', err.message);
    res.status(404).json({ error: err.message || 'Subtítulo no disponible' });
  }
});

app.get('/api/torrent/:hash/audio', async (req, res) => {
  try {
    const torrent = getTorrent(req.params.hash);
    if (!torrent || torrent.destroyed) {
      res.status(404).json({ error: 'Torrent not found' });
      return;
    }

    const file = pickVideoFile(torrent.files);
    if (!file) {
      res.status(425).json({ error: 'Metadata not ready' });
      return;
    }

    file.select?.();
    await waitForDownload(file, 512 * 1024, 30000);
    const preferSpanish = req.query.lang === 'es' || req.query.es === '1';
    const probe = await Promise.race([
      probeAudioTracks(file, torrent.infoHash, { preferSpanish }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout analizando audio')), 25000))
    ]);
    res.json(probe);
  } catch (err) {
    console.warn('[audio:probe]', err.message);
    const preferSpanish = req.query.lang === 'es' || req.query.es === '1';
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
  }
});

app.get('/api/torrent/:hash/play/prepare', async (req, res) => {
  try {
    const torrent = getTorrent(req.params.hash);
    if (!torrent || torrent.destroyed) {
      res.status(404).json({ error: 'Torrent not found' });
      return;
    }

    if (!isFfmpegAvailable()) {
      res.status(503).json({ error: 'FFmpeg no disponible.' });
      return;
    }

    const file = pickVideoFile(torrent.files);
    if (!file) {
      res.status(425).json({ error: 'Metadata not ready' });
      return;
    }

    const requestedTrack = Math.max(0, Number.parseInt(req.query.audio ?? '0', 10) || 0);
    const preferSpanish = req.query.lang === 'es' || req.query.es === '1';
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
    res.status(425).json({ error: err.message });
  }
});

app.get('/api/torrent/:hash/play', async (req, res) => {
  try {
    const torrent = getTorrent(req.params.hash);
    if (!torrent || torrent.destroyed) {
      res.status(404).json({ error: 'Torrent not found' });
      return;
    }

    const file = pickVideoFile(torrent.files);
    if (!file) {
      res.status(425).json({ error: 'Metadata not ready' });
      return;
    }

    const requestedTrack = Math.max(0, Number.parseInt(req.query.audio ?? '0', 10) || 0);
    const preferSpanish = req.query.lang === 'es' || req.query.es === '1';
    let fp = getPlayFilePath(torrent.infoHash, requestedTrack);

    if (!fp) {
      if (!isFfmpegAvailable()) {
        res.status(503).json({ error: 'FFmpeg no disponible.' });
        return;
      }
      const result = await ensurePlayMp4(file, torrent.infoHash, {
        audioTrack: requestedTrack,
        preferSpanish
      });
      fp = result.path;
    }

    servePlayFile(req, res, fp);
  } catch (err) {
    console.warn('[play:stream]', err.message);
    if (!res.headersSent) {
      res.status(425).json({ error: err.message });
    }
  }
});

app.get('/api/torrent/:hash/hls/start', async (req, res) => {
  try {
    const torrent = getTorrent(req.params.hash);
    if (!torrent || torrent.destroyed) {
      res.status(404).json({ error: 'Torrent not found' });
      return;
    }

    if (!isFfmpegAvailable()) {
      res.status(503).json({ error: 'FFmpeg no disponible.' });
      return;
    }

    const file = pickVideoFile(torrent.files);
    if (!file) {
      res.status(425).json({ error: 'Metadata not ready' });
      return;
    }

    const preferSpanish = req.query.lang === 'es' || req.query.es === '1';
    const audioTrack = Math.max(0, Number.parseInt(req.query.audio ?? '0', 10) || 0);

    const result = await startHlsTranscode(file, torrent.infoHash, { audioTrack });
    res.json({
      ...result,
      manifest: `/api/torrent/${torrent.infoHash}/hls/index.m3u8`
    });
  } catch (err) {
    console.warn('[hls:start]', err.message, err.stack?.split('\n')[1] ?? '');
    res.status(425).json({ error: err.message });
  }
});

app.get('/api/torrent/:hash/hls/:file', (req, res) => {
  const fp = getHlsPath(req.params.hash, req.params.file);
  if (!fp || !existsSync(fp)) {
    res.status(404).end();
    return;
  }

  const ext = path.extname(fp).toLowerCase();
  const type = ext === '.m3u8' ? 'application/vnd.apple.mpegurl' : 'video/mp2t';
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.type(type);
  fs.createReadStream(fp).pipe(res).on('error', () => {
    if (!res.headersSent) res.status(500).end();
  });
});

app.get('/api/torrent/:hash/stream', async (req, res) => {
  const torrent = getTorrent(req.params.hash);
  if (!torrent) {
    res.status(404).end();
    return;
  }

  const file = pickVideoFile(torrent.files);
  if (!file) {
    res.status(425).json({ error: 'Metadata not ready' });
    return;
  }

  const mime = getMimeType(file.name);
  prepareVideoForStreaming(torrent, file);

  if (req.method === 'HEAD') {
    res.writeHead(200, {
      'Content-Length': file.length,
      'Content-Type': mime,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store'
    });
    res.end();
    return;
  }

  const useAac = req.query.aac === '1' || req.query.format === 'aac';
  const audioTrack = Math.max(0, Number.parseInt(req.query.audio ?? '0', 10) || 0);

  if (useAac) {
    if (!isFfmpegAvailable()) {
      res.status(503).json({ error: 'FFmpeg no disponible para convertir audio a AAC.' });
      return;
    }
    await pipeTranscodeToMp4Aac(file, res, {
      hash: torrent.infoHash,
      audioTrack,
      preferSpanish: req.query.lang === 'es' || req.query.es === '1'
    });
    return;
  }

  const range = req.headers.range;

  if (range) {
    const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
    const start = Number.parseInt(startStr, 10);
    const end = endStr ? Number.parseInt(endStr, 10) : file.length - 1;
    const chunkSize = end - start + 1;

    if (start >= file.length || end >= file.length) {
      res.status(416).set({ 'Content-Range': `bytes */${file.length}` }).end();
      return;
    }

    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${file.length}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': mime
    });
    prioritizeRange(torrent, file, start, end);
    // Precargar más allá del rango pedido por el navegador durante reproducción
    const ahead = Math.min(file.length - 1, end + 24 * 1024 * 1024);
    if (ahead > end) prioritizeRange(torrent, file, end, ahead);
    prioritizeMoovTail(torrent, file);
    pipeStream(file.createReadStream({ start, end }), res);
    return;
  }

  prioritizeRange(torrent, file, 0, Math.min(file.length - 1, 4 * 1024 * 1024));
  res.writeHead(200, {
    'Content-Length': file.length,
    'Content-Type': mime,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store'
  });
  pipeStream(file.createReadStream(), res);
});

app.get('/api/torrent/:hash/download', (req, res) => {
  const torrent = getTorrent(req.params.hash);
  if (!torrent || torrent.destroyed) {
    res.status(404).json({ error: 'Torrent not found' });
    return;
  }

  const file = pickVideoFile(torrent.files);
  if (!file) {
    res.status(425).json({ error: 'Metadata not ready' });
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

  if (req.method === 'HEAD') {
    res.writeHead(200, {
      'Content-Length': file.length,
      'Content-Type': mime,
      'Content-Disposition': `attachment; filename="${safeName}"`
    });
    res.end();
    return;
  }

  res.writeHead(200, {
    'Content-Length': file.length,
    'Content-Type': mime,
    'Content-Disposition': `attachment; filename="${safeName}"`,
    'Cache-Control': 'no-store'
  });
  pipeStream(file.createReadStream(), res);
});

app.post('/api/torrent/:hash/seek', (req, res) => {
  try {
    const torrent = getTorrent(req.params.hash);
    if (!torrent || torrent.destroyed) {
      res.status(404).json({ error: 'Torrent not found' });
      return;
    }

    const file = pickVideoFile(torrent.files);
    if (!file) {
      res.status(425).json({ error: 'Metadata not ready' });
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
  } catch (err) {
    console.warn('[torrent:seek]', err.message);
    res.status(500).json({ error: err.message });
  }
});

const distPath = path.join(__dirname, '..', 'dist');
if (fs.existsSync(distPath)) {
  app.use(express.static(distPath));
  app.get(/^(?!\/api).*/, (_req, res) => {
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Ruta API no encontrada. Reinicia con: npm run dev' });
});

app.use((err, _req, res, _next) => {
  console.error('[server]', err.message);
  if (!res.headersSent) {
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

const listenHost = isMobileRuntime ? '127.0.0.1' : '0.0.0.0';
const listenPort = isMobileRuntime ? 0 : Number(PORT);
const server = app.listen(listenPort, listenHost, () => {
  const bound = server.address();
  const actualPort = typeof bound === 'object' && bound ? bound.port : listenPort;
  if (isMobileRuntime) {
    process.env.PORT = String(actualPort);
    try {
      const { channel } = require('bridge');
      channel.send('server-ready', { ok: true, port: actualPort, host: listenHost });
    } catch {
      // bridge optional during desktop tests
    }
  }
  console.log(`Stream bridge running on http://${listenHost}:${actualPort}`);
  console.log('Routes: /api/health /api/search /api/browse /api/torrent /api/torrent/:hash/subtitles');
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
  }, 45000);
});

server.on('error', (err) => {
  console.error('[server] listen failed:', err.message);
  mobileLog(`HTTP error: ${err?.code || 'ERR'} ${err.message}`);
  if (err.code === 'EADDRINUSE' && !isMobileRuntime) {
    console.error('[server] Puerto 3001 ocupado. Cierra otras instancias de npm run dev e inténtalo de nuevo.');
    process.exit(1);
  }
});

if (!isMobileRuntime) {
  getClient();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

function shutdown() {
  const finish = () => process.exit(0);
  if (client) {
    client.destroy(() => {
      server.close(finish);
    });
  } else {
    server.close(finish);
  }
  setTimeout(finish, 2000).unref();
}
