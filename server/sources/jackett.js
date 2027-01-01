// Meta-agregador Jackett / Prowlarr.
//
// Prowlarr gana si está configurado (API JSON, más limpio); si no, Torznab de Jackett.
// Ambos devuelven releases de varios trackers que se normalizan y agrupan por película.

import { XMLParser } from 'fast-xml-parser';
import { fetchWithRetry } from '../http-util.js';

const JACKETT_URL = (process.env.JACKETT_URL || '').replace(/\/+$/, '');
const JACKETT_API_KEY = process.env.JACKETT_API_KEY || '';
const JACKETT_INDEXERS_RAW = process.env.JACKETT_INDEXERS || 'all';
const PROWLARR_URL = (process.env.PROWLARR_URL || '').replace(/\/+$/, '');
const PROWLARR_API_KEY = process.env.PROWLARR_API_KEY || '';
const USER_AGENT = 'peniculas-pro-max/1.0';
const TIMEOUT_MS = 12000;
const MOVIES_CATEGORY = 2000;
const MIN_SEEDS = 1;

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  textNodeName: '_text',
  parseAttributeValue: false,
  trimValues: true,
  allowBooleanAttributes: true
});

const prowlarrEnabled = () => Boolean(PROWLARR_URL && PROWLARR_API_KEY);
const jackettEnabled = () => Boolean(JACKETT_URL && JACKETT_API_KEY);

/** true si hay al menos una de las dos fuentes configuradas. */
export function isEnabled() {
  return prowlarrEnabled() || jackettEnabled();
}

/** 'prowlarr' | 'jackett' | null — la activa (Prowlarr gana). */
export function activeBackend() {
  if (prowlarrEnabled()) return 'prowlarr';
  if (jackettEnabled()) return 'jackett';
  return null;
}

function inferQuality(name = '') {
  const lower = name.toLowerCase();
  if (lower.includes('2160p') || lower.includes('4k') || lower.includes('uhd')) return '2160p';
  if (lower.includes('1080p')) return '1080p';
  if (lower.includes('720p')) return '720p';
  if (lower.includes('480p') || lower.includes('dvdrip')) return '480p';
  return '720p';
}

function isSeriesName(name = '') {
  return /\bS\d{1,2}\s?E\d{1,3}\b|\b\d{1,2}x\d{2}\b|\b(complete\s+series|season\s+\d|temporada\s+\d)\b/i.test(name);
}

function extractYear(name = '') {
  const match = name.match(/\b(19|20)\d{2}\b/);
  return match ? Number.parseInt(match[0], 10) : null;
}

function parseHashFromMagnet(magnet) {
  if (!magnet) return null;
  const match = String(magnet).match(/btih:([a-fA-F0-9]{40}|[a-zA-Z2-7]{32})/i);
  return match?.[1]?.toLowerCase() ?? null;
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '?';
  return `${(n / (1024 ** 3)).toFixed(2)} GB`;
}

function normalizeTitleKey(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Torznab: recoge el valor de un campo torznab:attr name="X". */
function torznabAttr(attrs, name) {
  if (!attrs) return null;
  const list = Array.isArray(attrs) ? attrs : [attrs];
  for (const a of list) {
    if (!a) continue;
    if ((a.name || a['@_name']) === name) return a.value || a['@_value'] || null;
  }
  return null;
}

/** Toma un release ya parseado (campos crudos) y devuelve el shape normalizado, o null. */
function normalizeRelease(raw) {
  const title = (raw.title || '').trim();
  if (!title || isSeriesName(title)) return null;

  const seeds = Number.parseInt(raw.seeders, 10) || 0;
  if (seeds < MIN_SEEDS) return null;

  const hash = (raw.infoHash || parseHashFromMagnet(raw.magnetUrl) || '').toLowerCase();
  if (!hash || !/^[a-f0-9]{40}$|^[a-z2-7]{32}$/i.test(hash)) return null;

  const peers = Number.parseInt(raw.peers, 10) || 0;
  const sizeBytes = Number.parseInt(raw.size, 10) || 0;
  const imdb = raw.imdb ? String(raw.imdb).trim().toLowerCase() : null;
  const year = Number.parseInt(raw.year, 10) || extractYear(title);

  return {
    title,
    year: Number.isFinite(year) && year > 1900 ? year : null,
    imdb_code: imdb && /^tt\d+$/i.test(imdb) ? imdb : (imdb && /^\d+$/.test(imdb) ? `tt${imdb.padStart(7, '0')}` : null),
    torrent: {
      hash,
      quality: inferQuality(title),
      type: 'multi',
      seeds,
      peers,
      size: formatBytes(sizeBytes),
      size_bytes: sizeBytes,
      source: 'jackett',
      release: title
    }
  };
}

function parseTorznabXml(xml) {
  let parsed;
  try {
    parsed = xmlParser.parse(xml);
  } catch {
    return [];
  }
  const items = parsed?.rss?.channel?.item;
  if (!items) return [];
  const list = Array.isArray(items) ? items : [items];

  const releases = [];
  for (const item of list) {
    const attrs = item['torznab:attr'] || item.attr;
    const raw = {
      title: item.title,
      seeders: torznabAttr(attrs, 'seeders'),
      peers: torznabAttr(attrs, 'peers') ?? torznabAttr(attrs, 'leechers'),
      size: item.size ?? torznabAttr(attrs, 'size'),
      magnetUrl: torznabAttr(attrs, 'magneturl') ?? item.link,
      infoHash: torznabAttr(attrs, 'infohash') ?? torznabAttr(attrs, 'infoHash'),
      imdb: torznabAttr(attrs, 'imdbid') ?? torznabAttr(attrs, 'imdb'),
      year: torznabAttr(attrs, 'year')
    };
    const normalized = normalizeRelease(raw);
    if (normalized) releases.push(normalized);
  }
  return releases;
}

function parseProwlarrJson(data) {
  if (!Array.isArray(data)) return [];
  const releases = [];
  for (const item of data) {
    const raw = {
      title: item.title,
      seeders: item.seeders,
      peers: item.leechers ?? item.peers,
      size: item.size,
      magnetUrl: item.magnetUrl ?? item.downloadUrl,
      infoHash: item.infoHash ?? item.guid,
      imdb: item.imdbId,
      year: item.year
    };
    const normalized = normalizeRelease(raw);
    if (normalized) releases.push(normalized);
  }
  return releases;
}

async function fetchProwlarr(params) {
  const search = new URLSearchParams({
    ...params,
    type: params.type || 'search',
    categories: String(MOVIES_CATEGORY)
  });
  const url = `${PROWLARR_URL}/api/v1/search?${search}`;
  const res = await fetchWithRetry(
    url,
    {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
        'X-Api-Key': PROWLARR_API_KEY
      }
    },
    { timeout: TIMEOUT_MS, retries: 1, backoff: 500, label: 'prowlarr' }
  );
  if (!res.ok) {
    res.body?.cancel?.().catch(() => {});
    console.warn(`[prowlarr] HTTP ${res.status}`);
    return [];
  }
  const text = await res.text();
  try {
    return parseProwlarrJson(JSON.parse(text));
  } catch {
    return [];
  }
}

function jackettIndexers() {
  return JACKETT_INDEXERS_RAW
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

async function fetchJackettIndexer(indexer, params) {
  const search = new URLSearchParams({
    apikey: JACKETT_API_KEY,
    cat: String(MOVIES_CATEGORY),
    ...params
  });
  const url = `${JACKETT_URL}/api/v2.0/indexers/${encodeURIComponent(indexer)}/results/torznab/api?${search}`;
  try {
    const res = await fetchWithRetry(
      url,
      { headers: { 'User-Agent': USER_AGENT, Accept: 'application/xml, text/xml' } },
      { timeout: TIMEOUT_MS, retries: 1, backoff: 500, label: `jackett:${indexer}` }
    );
    if (!res.ok) {
      res.body?.cancel?.().catch(() => {});
      // Un indexer roto no debe tumbar al resto: se ignora silenciosamente salvo 401/403.
      if (res.status === 401 || res.status === 403) {
        console.warn(`[jackett] ${indexer}: HTTP ${res.status} (revisa API key)`);
      }
      return [];
    }
    const xml = await res.text();
    return parseTorznabXml(xml);
  } catch (err) {
    console.warn(`[jackett] ${indexer}: ${err.message}`);
    return [];
  }
}

async function fetchJackett(params) {
  const indexers = jackettIndexers();
  const results = await Promise.all(indexers.map((ix) => fetchJackettIndexer(ix, params)));
  return results.flat();
}

/** Agrupa releases por imdb o por título+año, combinando torrents ordenados por seeds desc. */
function groupReleases(releases) {
  const groups = new Map();

  for (const r of releases) {
    const key = r.imdb_code
      ? `imdb:${r.imdb_code}`
      : `t:${normalizeTitleKey(r.title)}:${r.year ?? '?'}`;

    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, {
        id: `jackett-${key}`,
        title: r.title,
        title_es: null,
        year: r.year,
        rating: 0,
        genres: [],
        imdb_code: r.imdb_code,
        medium_cover_image: null,
        summary: null,
        source: 'jackett',
        language: 'multi',
        torrents: [r.torrent]
      });
      continue;
    }

    if (!existing.torrents.some((t) => t.hash === r.torrent.hash)) {
      existing.torrents.push(r.torrent);
    }
    if (!existing.year && r.year) existing.year = r.year;
    if (!existing.imdb_code && r.imdb_code) existing.imdb_code = r.imdb_code;
    // El título con más seeds tiende a ser el release "canónico".
    const topSeeds = Math.max(...existing.torrents.map((t) => t.seeds));
    if (r.torrent.seeds === topSeeds) existing.title = r.title;
  }

  for (const movie of groups.values()) {
    movie.torrents.sort((a, b) => b.seeds - a.seeds);
  }
  return [...groups.values()].sort((a, b) => (b.torrents[0]?.seeds ?? 0) - (a.torrents[0]?.seeds ?? 0));
}

/** Búsqueda libre. Devuelve [] si no está configurado. */
export async function fetchCatalog(query) {
  if (!isEnabled() || !query?.trim()) return [];
  try {
    const releases = prowlarrEnabled()
      ? await fetchProwlarr({ query })
      : await fetchJackett({ t: 'search', q: query });
    return groupReleases(releases);
  } catch (err) {
    console.warn('[jackett] fetchCatalog:', err.message);
    return [];
  }
}

/**
 * Listado por página. Torznab no pagina por número de página: usa offset.
 * El género se ignora (Torznab no tiene categorías por género finas).
 */
export async function fetchBrowse(page = 1, _genre = null) {
  if (!isEnabled()) return [];
  const limit = 50;
  const offset = Math.max(0, (Math.max(1, page) - 1) * limit);
  try {
    const releases = prowlarrEnabled()
      ? await fetchProwlarr({ query: '', type: 'movie', offset: String(offset), limit: String(limit) })
      : await fetchJackett({ t: 'movie', offset: String(offset), limit: String(limit) });
    return groupReleases(releases);
  } catch (err) {
    console.warn('[jackett] fetchBrowse:', err.message);
    return [];
  }
}

/** Indica qué backend respondería a los próximos calls. */
export function getJackettStatus() {
  if (prowlarrEnabled()) return 'prowlarr';
  if (jackettEnabled()) return 'jackett';
  return 'disabled';
}
