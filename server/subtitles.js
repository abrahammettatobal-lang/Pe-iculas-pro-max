import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchOpenSubtitles } from './sources/opensubtitles.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// En Android el directorio del bundle puede no ser escribible: usar DATADIR.
// En el .exe (Electron) el bundle está dentro de app.asar (solo lectura): usar PPM_CACHE_DIR.
const CACHE_ROOT = process.env.PPM_CACHE_DIR
  ? path.join(process.env.PPM_CACHE_DIR, 'subtitles')
  : process.env.DATADIR
  ? path.join(process.env.DATADIR, 'cache', 'subtitles')
  : path.join(__dirname, '.cache', 'subtitles');

const SUB_EXTS = ['.srt', '.vtt', '.ass'];
const LANG_FROM_NAME = [
  { re: /\b(spanish|español|espanol|castellano|latino|spa|\.es\.|_es_|_es\.|-es\.|-es_)\b/i, lang: 'es' },
  { re: /\b(english|inglés|ingles|eng|\.en\.|_en_|_en\.|-en\.|-en_)\b/i, lang: 'en' },
  { re: /\b(french|français|francais|fre|fra)\b/i, lang: 'fr' },
  { re: /\b(portuguese|português|portugues|por|pob)\b/i, lang: 'pt' }
];

const resolveCache = new Map();

export function pickSubtitleFiles(files) {
  if (!files?.length) return [];

  return files
    .map((file, fileIndex) => ({ file, fileIndex }))
    .filter(({ file }) => SUB_EXTS.some((ext) => file.name.toLowerCase().endsWith(ext)))
    .map(({ file, fileIndex }) => ({
      file,
      fileIndex,
      name: file.name,
      lang: guessLangFromFilename(file.name),
      size: file.length
    }));
}

export function guessLangFromFilename(name) {
  const lower = name.toLowerCase();
  for (const { re, lang } of LANG_FROM_NAME) {
    if (re.test(lower)) return lang;
  }
  return 'und';
}

export function langLabel(lang) {
  if (lang === 'es') return 'Español';
  if (lang === 'en') return 'Inglés';
  if (lang === 'fr') return 'Francés';
  if (lang === 'pt') return 'Portugués';
  if (lang === 'und') return 'Subtítulos';
  return lang.toUpperCase();
}

export function decodeSubtitleText(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  let text = buf.toString('utf8');
  if (text.includes('\ufffd')) {
    text = buf.toString('latin1');
  }
  return text.replace(/^\uFEFF/, '');
}

function normalizeSrtTime(raw) {
  if (!raw) return null;
  let t = raw.trim().replace(/\s+/g, '');
  t = t.replace('.', ',');

  const parts = t.split(':');
  if (parts.length === 2) {
    t = `00:${parts[0]}:${parts[1]}`;
  }

  const m = t.match(/^(\d+):(\d{2}):(\d{2}),(\d{1,3})$/);
  if (!m) return null;

  const hours = m[1].padStart(2, '0');
  const ms = m[4].padEnd(3, '0').slice(0, 3);
  return `${hours}:${m[2]}:${m[3]}.${ms}`;
}

function vttTimeToSeconds(raw) {
  const m = raw.trim().match(/^(\d+):(\d{2}):(\d{2})\.(\d{1,3})$/);
  if (!m) return 0;
  return (
    Number.parseInt(m[1], 10) * 3600 +
    Number.parseInt(m[2], 10) * 60 +
    Number.parseInt(m[3], 10) +
    Number.parseInt(m[4].padEnd(3, '0'), 10) / 1000
  );
}

function secondsToVttTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const totalMs = Math.round(seconds * 1000);
  const h = Math.floor(totalMs / 3600000);
  const m = Math.floor((totalMs % 3600000) / 60000);
  const s = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

export function applyVttOffset(vtt, offsetSec) {
  const offset = Number.parseFloat(offsetSec);
  if (!Number.isFinite(offset) || Math.abs(offset) < 0.001) return vtt;

  const lines = vtt.replace(/\r\n/g, '\n').split('\n');
  const out = [];

  for (const line of lines) {
    if (!line.includes('-->')) {
      out.push(line);
      continue;
    }

    const [startRaw, endRaw] = line.split('-->').map((s) => s.trim());
    const start = vttTimeToSeconds(startRaw) + offset;
    const end = vttTimeToSeconds(endRaw) + offset;
    if (end <= 0) continue;
    out.push(`${secondsToVttTime(Math.max(0, start))} --> ${secondsToVttTime(Math.max(0.001, end))}`);
  }

  return out.join('\n');
}

export function srtToVtt(text) {
  const normalized = decodeSubtitleText(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  const blocks = normalized.split(/\n\n+/);
  const cues = [];

  for (const block of blocks) {
    const lines = block.split('\n').filter(Boolean);
    if (lines.length < 2) continue;

    let timeLineIdx = 0;
    if (!lines[0].includes('-->')) timeLineIdx = 1;
    const timeLine = lines[timeLineIdx];
    if (!timeLine?.includes('-->')) continue;

    const [startRaw, endRaw] = timeLine.split('-->').map((s) => s.trim());
    const start = normalizeSrtTime(startRaw);
    const end = normalizeSrtTime(endRaw);
    if (!start || !end) continue;

    const body = lines.slice(timeLineIdx + 1).join('\n');
    cues.push(`${start} --> ${end}\n${body}`);
  }

  return `WEBVTT\n\n${cues.join('\n\n')}\n`;
}

export function assToVtt(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const cues = [];

  for (const line of lines) {
    if (!line.startsWith('Dialogue:')) continue;
    const parts = line.split(',');
    if (parts.length < 10) continue;

    const start = assTimeToVtt(parts[1]?.trim());
    const end = assTimeToVtt(parts[2]?.trim());
    const payload = parts.slice(9).join(',').replace(/\{[^}]*\}/g, '').replace(/\\N/g, '\n').trim();
    if (!start || !end || !payload) continue;
    cues.push(`${start} --> ${end}\n${payload}`);
  }

  if (!cues.length) return null;
  return `WEBVTT\n\n${cues.join('\n\n')}\n`;
}

function assTimeToVtt(t) {
  if (!t) return null;
  const m = t.match(/^(\d+):(\d{2}):(\d{2})\.(\d{2})$/);
  if (!m) return null;
  const cs = m[4].padEnd(3, '0');
  return `${m[1]}:${m[2]}:${m[3]}.${cs}`;
}

export function toVttFromRaw(text, fileName) {
  const lower = (fileName || '').toLowerCase();
  if (lower.endsWith('.vtt')) {
    return text.startsWith('WEBVTT') ? text : `WEBVTT\n\n${text}`;
  }
  if (lower.endsWith('.ass')) {
    return assToVtt(text) || srtToVtt(text);
  }
  return srtToVtt(text);
}

function cacheDir(hash) {
  return path.join(CACHE_ROOT, hash.toLowerCase());
}

function cachePath(hash, trackId) {
  const safe = trackId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return path.join(cacheDir(hash), `${safe}.vtt`);
}

export function cleanupSubtitleCache(hash) {
  const dir = cacheDir(hash);
  // Las claves son `${hash}:...` — borrar todas las de este torrent (antes se filtraban en memoria).
  const prefix = `${hash.toLowerCase()}:`;
  for (const key of resolveCache.keys()) {
    if (key.startsWith(prefix)) resolveCache.delete(key);
  }
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

function writeCache(hash, trackId, vtt) {
  const fp = cachePath(hash, trackId);
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  fs.writeFileSync(fp, vtt, 'utf8');
  return fp;
}

function readCache(hash, trackId) {
  const fp = cachePath(hash, trackId);
  if (!fs.existsSync(fp)) return null;
  return fs.readFileSync(fp, 'utf8');
}

export function listTorrentSubtitleTracks(torrent) {
  return pickSubtitleFiles(torrent.files).map(({ file, fileIndex, name, lang, size }) => ({
    id: `t${fileIndex}`,
    source: 'torrent',
    label: langLabel(lang),
    lang,
    name,
    size,
    fileIndex
  }));
}

export async function materializeSubtitleFile(file, timeoutMs = 30000) {
  file.select?.();

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const got = file.downloaded ?? 0;
    if (file.done || got >= file.length) break;
    await new Promise((r) => setTimeout(r, 300));
  }

  if ((file.downloaded ?? 0) < file.length && !file.done) {
    throw new Error('Timeout descargando subtítulo del torrent');
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    const stream = file.createReadStream();
    stream.on('data', (chunk) => chunks.push(chunk));
    stream.on('end', () => resolve(decodeSubtitleText(Buffer.concat(chunks))));
    stream.on('error', reject);
  });
}

async function ensureTorrentTrackVtt(torrent, track) {
  const cached = readCache(torrent.infoHash, track.id);
  if (cached) return cached;

  const file = torrent.files[track.fileIndex];
  if (!file) throw new Error('Archivo de subtítulo no encontrado');

  const raw = await materializeSubtitleFile(file);
  const vtt = toVttFromRaw(raw, file.name);
  writeCache(torrent.infoHash, track.id, vtt);
  return vtt;
}

async function ensureOpenSubtitlesTracks(torrent, meta) {
  const downloads = await fetchOpenSubtitles({
    imdb: meta.imdb,
    title: meta.title,
    titleEs: meta.titleEs,
    year: meta.year,
    release: meta.release || torrent.name,
    languages: ['es', 'en']
  });

  const tracks = [];
  for (const item of downloads) {
    const id = `os-${item.lang}`;
    const cached = readCache(torrent.infoHash, id);
    if (!cached) {
      const vtt = srtToVtt(item.content);
      writeCache(torrent.infoHash, id, vtt);
    }
    tracks.push({
      id,
      source: 'opensubtitles',
      label: item.label,
      lang: item.lang
    });
  }
  return tracks;
}

function pickDefaultTrackId(tracks, preferEs) {
  if (!tracks.length) return null;
  if (preferEs) {
    const es = tracks.find((t) => t.lang === 'es');
    if (es) return es.id;
  }
  const en = tracks.find((t) => t.lang === 'en');
  if (en) return en.id;
  return tracks[0].id;
}

export async function resolveSubtitleTracks(torrent, meta = {}) {
  const hash = torrent.infoHash.toLowerCase();
  const cacheKey = `${hash}:${meta.imdb || ''}:${meta.title || ''}:${meta.year || ''}:${meta.release || ''}:${meta.preferEs ? 1 : 0}`;

  if (resolveCache.has(cacheKey)) {
    return resolveCache.get(cacheKey);
  }

  const promise = (async () => {
    const torrentTracks = listTorrentSubtitleTracks(torrent);

    let tracks = torrentTracks.map(({ id, source, label, lang, name }) => ({
      id,
      source,
      label,
      lang,
      name
    }));

    if (!tracks.length) {
      tracks = await ensureOpenSubtitlesTracks(torrent, meta);
    }

    const defaultId = pickDefaultTrackId(tracks, meta.preferEs);
    return { tracks, defaultId };
  })();

  resolveCache.set(cacheKey, promise);
  try {
    return await promise;
  } catch (err) {
    resolveCache.delete(cacheKey);
    throw err;
  }
}

export async function getSubtitleVtt(torrent, trackId, offsetSec = 0) {
  const cached = readCache(torrent.infoHash, trackId);
  if (cached) return applyVttOffset(cached, offsetSec);

  if (trackId.startsWith('t')) {
    const fileIndex = Number.parseInt(trackId.slice(1), 10);
    const subs = pickSubtitleFiles(torrent.files);
    const match = subs.find((s) => s.fileIndex === fileIndex);
    if (!match) throw new Error('Pista de subtítulo no encontrada');
    const vtt = await ensureTorrentTrackVtt(torrent, {
      id: trackId,
      fileIndex: match.fileIndex
    });
    return applyVttOffset(vtt, offsetSec);
  }

  if (trackId.startsWith('os-')) {
    const vtt = readCache(torrent.infoHash, trackId);
    if (vtt) return applyVttOffset(vtt, offsetSec);
    throw new Error('Subtítulo OpenSubtitles no cacheado — vuelve a listar pistas');
  }

  throw new Error('ID de subtítulo inválido');
}

export function summarizeSubtitleFiles(files) {
  return pickSubtitleFiles(files).map(({ name, lang, size, fileIndex }) => ({
    name,
    lang,
    size,
    fileIndex
  }));
}
