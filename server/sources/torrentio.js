// Torrentio (addon de Stremio) — sin API key, pero limitamos a 3 req/s contra el dominio.
// Expone fetchStreams(imdbId) y fetchMovieDetails({imdb_code}) con caché 15min por imdb.

import { fetchJsonWithRetry } from '../http-util.js';
import { TtlCache } from '../cache.js';

const BASE_URL = process.env.TORRENTIO_URL
  || 'https://torrentio.strem.fun/providers=yts,eztv,rarbg,1337x,thepiratebay,kickasstorrents|qualityfilter=720p,1080p,2160p';
const USER_AGENT = 'peniculas-pro-max/1.0';
const TTL_MS = 15 * 60 * 1000;
const cache = new TtlCache({ ttlMs: TTL_MS, maxEntries: 200 });

// Throttle global: como mucho 3 req/s al dominio.
const RATE_LIMIT = 3;
const RATE_WINDOW_MS = 1000;
const recent = [];
function takeSlot() {
  const now = Date.now();
  while (recent.length && recent[0] <= now - RATE_WINDOW_MS) recent.shift();
  if (recent.length < RATE_LIMIT) {
    recent.push(now);
    return 0;
  }
  const wait = recent[0] + RATE_WINDOW_MS - now;
  recent.push(now + wait);
  return wait;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function throttled() {
  const wait = takeSlot();
  if (wait > 0) await sleep(wait);
}

function isValidImdb(id) {
  return /^tt\d{5,10}$/i.test(String(id || '').trim());
}

function parseQuality(text = '') {
  const lower = text.toLowerCase();
  if (lower.includes('2160p') || lower.includes('4k') || lower.includes('uhd')) return '2160p';
  if (lower.includes('1080p')) return '1080p';
  if (lower.includes('720p')) return '720p';
  if (lower.includes('480p')) return '480p';
  return '720p';
}

function parseSeeds(title = '') {
  // Los títulos de Torrentio incluyen "👤 42" o "Seeds: 42".
  const match = title.match(/(?:👤|Seeds?:?)\s*(\d+)/i);
  return match ? Number.parseInt(match[1], 10) : 0;
}

function parseSize(title = '') {
  // "💾 2.34 GB" o "Size: 2.34 GB".
  const match = title.match(/(?:💾|Size:?)\s*([\d.]+)\s*(GB|MB|TB|KB)/i);
  if (!match) return { size: '?', size_bytes: 0 };
  const n = Number.parseFloat(match[1]);
  const unit = match[2].toUpperCase();
  const mult = { KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 }[unit] || 1;
  return { size: `${n.toFixed(2)} ${unit}`, size_bytes: Math.round(n * mult) };
}

function normalizeStream(stream) {
  const hash = String(stream.infoHash || '').toLowerCase();
  if (!/^[a-f0-9]{40}$/.test(hash)) return null;

  // name = etiqueta del proveedor + calidad; title = descripción larga con seeds/tamaño.
  const label = `${stream.name || ''} ${stream.title || ''}`;
  const { size, size_bytes } = parseSize(stream.title || '');

  return {
    hash,
    quality: parseQuality(label),
    type: /\b(latino|castellano|spanish)\b/i.test(label) ? 'latino' : 'multi',
    seeds: parseSeeds(stream.title || ''),
    peers: 0,
    size,
    size_bytes,
    source: 'torrentio',
    file_idx: Number.isInteger(stream.fileIdx) ? stream.fileIdx : null,
    release: String(stream.title || '').split('\n')[0] || (stream.name || 'torrentio')
  };
}

async function fetchStreamsRaw(imdbId) {
  await throttled();
  const url = `${BASE_URL}/stream/movie/${encodeURIComponent(imdbId)}.json`;
  const data = await fetchJsonWithRetry(
    url,
    { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } },
    { timeout: 12000, retries: 1, backoff: 500, label: 'torrentio' }
  );
  const streams = Array.isArray(data?.streams) ? data.streams : [];
  const torrents = streams
    .map(normalizeStream)
    .filter(Boolean)
    .sort((a, b) => b.seeds - a.seeds);
  // Dedupe por hash (Torrentio a veces repite el mismo info_hash desde varios proveedores).
  const seen = new Set();
  const unique = [];
  for (const t of torrents) {
    if (seen.has(t.hash)) continue;
    seen.add(t.hash);
    unique.push(t);
  }
  return unique;
}

/** Array de torrents para un imdb, o [] si no hay. Siempre de caché si está vigente. */
export async function fetchStreams(imdbId) {
  const id = String(imdbId || '').trim().toLowerCase();
  if (!isValidImdb(id)) return [];
  return cache.wrap(`streams:${id}`, () => fetchStreamsRaw(id), {
    // Solo cacheamos respuestas con al menos un torrent; un vacío transitorio no debe pegarse 15min.
    shouldCache: (v) => Array.isArray(v) && v.length > 0
  });
}

/**
 * Devuelve { torrents } para mergear en /api/movie. Los posters/summary los aporta el
 * resto del pipeline (YTS/TMDB); aquí solo añadimos streams.
 */
export async function fetchMovieDetails({ imdb_code } = {}) {
  const torrents = await fetchStreams(imdb_code);
  if (!torrents.length) return null;
  return { torrents };
}

export function isEnabled() {
  return true;
}
