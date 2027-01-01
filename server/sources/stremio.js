// Agregador de addons Stremio (Torrentio, Comet, MediaFusion, etc.).
// Cada addon expone un endpoint público /stream/movie/{imdb_id}.json con el
// shape { streams: [{ name, title, infoHash, fileIdx, sources[] }] }.
//
// Estos addons ya hacen el trabajo de 400+ trackers por nosotros. Con 3–5
// addons cubres casi cualquier película con múltiples releases y calidades.
//
// Sin API key. Se activa con PPM_STREMIO_ADDONS en el .env (csv de URLs base
// del addon, hasta el manifest.json). Ejemplo:
//   PPM_STREMIO_ADDONS=https://torrentio.strem.fun,https://comet.elfhosted.com

import { fetchJsonWithRetry } from '../http-util.js';

const DEFAULT_ADDONS = [
  'https://torrentio.strem.fun/providers=yts,eztv,rarbg,1337x,thepiratebay,kickasstorrents,torrentgalaxy,magnetdl|qualityfilter=720p,1080p,2160p|sort=qualitysize|limit=10'
];

const ADDON_USER_AGENT = 'peniculas-pro-max/1.0';
const HOST_COOLDOWN_MS = 5 * 60 * 1000;
const PER_ADDON_TIMEOUT = 9000;

const addonState = new Map();

function getConfiguredAddons() {
  const raw = process.env.PPM_STREMIO_ADDONS?.trim();
  if (!raw) return DEFAULT_ADDONS;
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

function markAddon(url, ok) {
  const st = addonState.get(url) || { failedAt: 0, failures: 0 };
  if (ok) {
    st.failedAt = 0;
    st.failures = 0;
  } else {
    st.failedAt = Date.now();
    st.failures += 1;
  }
  addonState.set(url, st);
}

function isAddonHealthy(url) {
  const st = addonState.get(url);
  if (!st) return true;
  return Date.now() - st.failedAt > HOST_COOLDOWN_MS;
}

/** Extrae una calidad ("1080p", "2160p"…) del nombre o título del stream. */
function parseQuality(text = '') {
  const m = String(text).match(/\b(2160p|4k|uhd|1080p|720p|480p|360p|3d)\b/i);
  if (!m) return null;
  const q = m[1].toLowerCase();
  if (q === '4k' || q === 'uhd') return '2160p';
  return q;
}

/** Parsea tamaño del título: "💾 2.3 GB" → 2469606195 bytes. */
function parseSize(text = '') {
  const m = String(text).match(/([\d.]+)\s*(GB|MB|TB)/i);
  if (!m) return null;
  const n = Number.parseFloat(m[1]);
  const unit = m[2].toUpperCase();
  if (!Number.isFinite(n)) return null;
  const mult = unit === 'TB' ? 1024 ** 4 : unit === 'GB' ? 1024 ** 3 : 1024 ** 2;
  return Math.round(n * mult);
}

/** Parsea seeds del título Torrentio: "👤 42". */
function parseSeeds(text = '') {
  const m = String(text).match(/👤\s*(\d+)/);
  if (m) return Number.parseInt(m[1], 10) || 0;
  const m2 = String(text).match(/seeds?[:\s]*(\d+)/i);
  return m2 ? Number.parseInt(m2[1], 10) || 0 : 0;
}

/** Detecta idioma por flags y tags comunes. */
function parseLang(text = '') {
  const s = String(text).toLowerCase();
  if (/(\besp\b|latino|castellano|🇪🇸|🇲🇽|🇦🇷|\bspa\b|spanish)/i.test(s)) return 'es';
  if (/(dual|multi)/i.test(s)) return 'multi';
  return 'en';
}

/** Llama al endpoint /stream/movie/{imdb}.json de un addon. */
async function fetchAddon(addonUrl, imdbId) {
  if (!isAddonHealthy(addonUrl)) return null;
  const base = addonUrl.replace(/\/manifest\.json\/?$/, '').replace(/\/$/, '');
  const url = `${base}/stream/movie/${encodeURIComponent(imdbId)}.json`;
  try {
    const data = await fetchJsonWithRetry(
      url,
      { headers: { 'User-Agent': ADDON_USER_AGENT, Accept: 'application/json' } },
      { timeout: PER_ADDON_TIMEOUT, retries: 1, backoff: 400, label: `stremio ${new URL(base).hostname}` }
    );
    if (!data || !Array.isArray(data.streams)) {
      markAddon(addonUrl, false);
      return null;
    }
    markAddon(addonUrl, true);
    return data.streams;
  } catch (err) {
    markAddon(addonUrl, false);
    console.warn(`[stremio] ${addonUrl}:`, err.message);
    return null;
  }
}

/** Convierte un stream de Stremio al shape { hash, quality, size, seeds, lang, ... } de Peñículas. */
function normalizeStream(stream, addonHostname) {
  const hash = String(stream.infoHash || '').toLowerCase();
  if (!hash || !/^[0-9a-f]{40}$/.test(hash)) return null;

  const text = `${stream.name || ''} ${stream.title || ''}`;
  const quality = parseQuality(text) || '1080p';
  const size = parseSize(text);
  const seeds = parseSeeds(text);
  const lang = parseLang(text);

  // Primera línea del título suele ser el nombre del release
  const [releaseLine = ''] = String(stream.title || stream.name || '').split('\n');

  return {
    hash,
    quality,
    size_bytes: size ?? undefined,
    size: size ? humanSize(size) : undefined,
    seeds,
    peers: 0,
    lang,
    type: 'bluray',
    release: releaseLine.trim().slice(0, 140),
    source: 'stremio',
    source_addon: addonHostname,
    fileIdx: Number.isInteger(stream.fileIdx) ? stream.fileIdx : undefined,
    announce_sources: Array.isArray(stream.sources) ? stream.sources.slice(0, 20) : undefined
  };
}

function humanSize(bytes) {
  const GB = 1024 ** 3;
  const MB = 1024 ** 2;
  if (bytes >= GB) return `${(bytes / GB).toFixed(2)} GB`;
  return `${(bytes / MB).toFixed(0)} MB`;
}

/**
 * Trae todos los torrents para un imdb_id consultando TODOS los addons configurados
 * en paralelo. Devuelve los torrents deduplicados por hash y ordenados por seeds desc.
 */
export async function fetchStremioTorrents(imdbId) {
  if (!/^tt\d+$/i.test(imdbId)) return [];
  const addons = getConfiguredAddons();
  if (!addons.length) return [];

  const results = await Promise.allSettled(addons.map((a) => fetchAddon(a, imdbId)));

  const byHash = new Map();
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (r.status !== 'fulfilled' || !r.value) continue;
    const hostname = safeHostname(addons[i]);
    for (const raw of r.value) {
      const norm = normalizeStream(raw, hostname);
      if (!norm) continue;
      const prev = byHash.get(norm.hash);
      // Si el mismo hash aparece en varios addons, nos quedamos con el que tenga más seeds.
      if (!prev || (norm.seeds || 0) > (prev.seeds || 0)) {
        byHash.set(norm.hash, norm);
      }
    }
  }

  return [...byHash.values()].sort((a, b) => (b.seeds || 0) - (a.seeds || 0));
}

function safeHostname(url) {
  try {
    return new URL(url.replace(/\/manifest\.json\/?$/, '').replace(/\/$/, '')).hostname;
  } catch {
    return 'unknown';
  }
}

export function isStremioEnabled() {
  return getConfiguredAddons().length > 0;
}

export function stremioHealth() {
  const addons = getConfiguredAddons();
  return addons.map((a) => {
    const st = addonState.get(a);
    return {
      addon: safeHostname(a),
      healthy: !st || Date.now() - st.failedAt > HOST_COOLDOWN_MS,
      failures: st?.failures || 0
    };
  });
}
