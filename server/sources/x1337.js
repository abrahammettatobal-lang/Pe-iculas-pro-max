// Cliente 1337x: scrape HTML del listado y de la página de detalle para
// extraer magnet. Mismo patrón que yts.js: fallback entre espejos, cooldown
// por fallo, preferencia al último sano, timeouts y reintentos.

import { getSpanishTitle } from '../catalog-es.js';
import { fetchTextWithRetry } from '../http-util.js';
import { makeMagnet } from '../../trackers.js';

const HOSTS = ['https://www.1337x.to', 'https://1337x.to', 'https://1337x.tw', 'https://1337x.st', 'https://www.1337xx.to'];
const USER_AGENT = 'Mozilla/5.0 (peniculas-pro-max) Safari/605.1.15';
const HOST_COOLDOWN_MS = 2 * 60 * 1000;
const MAX_LIST_ITEMS = 20;
const DETAIL_CONCURRENCY = 6;

const hostState = new Map(HOSTS.map((h) => [h, { failedAt: 0 }]));
let preferredHost = HOSTS[0];

function orderedHosts() {
  const now = Date.now();
  const healthy = [];
  const cooling = [];
  for (const host of [preferredHost, ...HOSTS.filter((h) => h !== preferredHost)]) {
    const st = hostState.get(host);
    (now - st.failedAt < HOST_COOLDOWN_MS ? cooling : healthy).push(host);
  }
  return [...healthy, ...cooling];
}

function markHost(host, ok) {
  const st = hostState.get(host);
  if (!st) return;
  if (ok) {
    st.failedAt = 0;
    preferredHost = host;
  } else {
    st.failedAt = Date.now();
  }
}

function decodeEntities(s) {
  return String(s)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&ntilde;/gi, 'ñ')
    .replace(/&aacute;/gi, 'á')
    .replace(/&eacute;/gi, 'é')
    .replace(/&iacute;/gi, 'í')
    .replace(/&oacute;/gi, 'ó')
    .replace(/&uacute;/gi, 'ú');
}

function stripTags(html) {
  return decodeEntities(String(html).replace(/<[^>]+>/g, '')).trim();
}

function inferQuality(name) {
  const lower = name.toLowerCase();
  if (lower.includes('2160p') || lower.includes('4k')) return '2160p';
  if (lower.includes('1080p')) return '1080p';
  if (lower.includes('720p')) return '720p';
  if (lower.includes('480p')) return '480p';
  return '720p';
}

function extractYear(name) {
  const match = name.match(/\b(19|20)\d{2}\b/);
  return match ? Number.parseInt(match[0], 10) : null;
}

function isSeriesName(name) {
  return /\bS\d{1,2}\s?E\d{1,3}\b|\b\d{1,2}x\d{2}\b|\bS\d{2}\b(?!\w)|\b(complete.?series|season \d|temporada|serie completa)\b/i.test(name);
}

function parseSize(text) {
  const cleaned = String(text).replace(/<[^>]+>/g, '').trim();
  const match = cleaned.match(/([\d.,]+)\s*(KB|MB|GB|TB)/i);
  if (!match) return { display: cleaned || '?', bytes: 0 };
  const num = Number.parseFloat(match[1].replace(',', '.'));
  const unit = match[2].toUpperCase();
  const mult = { KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 }[unit] || 0;
  return { display: `${num.toFixed(2)} ${unit}`, bytes: Math.round(num * mult) };
}

/**
 * Parsea un listado de 1337x. Estructura esperada (simplificada):
 *   <tr>
 *     <td class="coll-1 name"><a ...><i .../></a><a href="/torrent/12345/Slug/">Name</a></td>
 *     <td class="coll-2 seeds">123</td>
 *     <td class="coll-3 leeches">45</td>
 *     <td class="coll-date">...</td>
 *     <td class="coll-4 size ...">1.5 GB<span ...>...</span></td>
 *     ...
 *   </tr>
 */
function parseListingHtml(html) {
  const rows = [];
  // Cada fila empieza con un <tr> que contiene un td.coll-1.name; lo localizamos por ancla.
  const rowRe = /<tr>([\s\S]*?)<\/tr>/g;
  let m;
  while ((m = rowRe.exec(html)) !== null) {
    const row = m[1];
    if (!/coll-1\s+name/.test(row)) continue;

    const nameMatch = row.match(/<td[^>]*class="[^"]*coll-1[^"]*name[^"]*"[^>]*>([\s\S]*?)<\/td>/);
    if (!nameMatch) continue;
    const nameCell = nameMatch[1];

    // Buscar TODOS los <a> del nameCell y quedarnos con el que apunta a /torrent/
    const linkRe = /<a\s+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
    let nameLink = null;
    let lm;
    while ((lm = linkRe.exec(nameCell)) !== null) {
      if (/^\/torrent\//.test(lm[1])) {
        nameLink = { href: lm[1], text: stripTags(lm[2]) };
        break;
      }
    }
    if (!nameLink || !nameLink.text) continue;

    const seedsMatch = row.match(/<td[^>]*class="[^"]*coll-2[^"]*seeds[^"]*"[^>]*>([\s\S]*?)<\/td>/);
    const leechMatch = row.match(/<td[^>]*class="[^"]*coll-3[^"]*leeches[^"]*"[^>]*>([\s\S]*?)<\/td>/);
    const sizeMatch = row.match(/<td[^>]*class="[^"]*coll-4[^"]*size[^"]*"[^>]*>([\s\S]*?)<\/td>/);

    const seeds = Number.parseInt(stripTags(seedsMatch?.[1] ?? '0'), 10) || 0;
    const peers = Number.parseInt(stripTags(leechMatch?.[1] ?? '0'), 10) || 0;
    const { display: sizeDisplay, bytes: sizeBytes } = parseSize(sizeMatch?.[1] ?? '');

    rows.push({
      name: nameLink.text,
      detailPath: nameLink.href,
      seeds,
      peers,
      sizeDisplay,
      sizeBytes
    });
  }
  return rows;
}

/** Busca un magnet:? dentro del HTML de la página de detalle. */
function parseMagnetFromDetail(html) {
  const m = html.match(/href="(magnet:\?[^"]+)"/i);
  if (!m) return null;
  const magnet = decodeEntities(m[1]);
  const hashMatch = magnet.match(/btih:([a-fA-F0-9]{40}|[a-zA-Z2-7]{32})/i);
  return hashMatch ? hashMatch[1].toLowerCase() : null;
}

async function requestHtml(pathAndQuery) {
  const opts = {
    redirect: 'follow',
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.7,es;q=0.6'
    }
  };
  for (const host of orderedHosts()) {
    try {
      const text = await fetchTextWithRetry(
        `${host}${pathAndQuery}`,
        opts,
        { timeout: 9000, retries: 1, backoff: 400, label: `1337x ${new URL(host).hostname}` }
      );
      if (text && text.length > 200) {
        markHost(host, true);
        return text;
      }
      markHost(host, false);
    } catch (err) {
      markHost(host, false);
      console.warn(`[1337x] ${host}${pathAndQuery}: ${err.message}`);
    }
  }
  return null;
}

async function resolveHashes(entries) {
  const top = entries.slice(0, MAX_LIST_ITEMS);
  const resolved = new Array(top.length);
  let index = 0;

  async function worker() {
    while (index < top.length) {
      const i = index++;
      const entry = top[i];
      try {
        const html = await requestHtml(entry.detailPath);
        if (!html) continue;
        const hash = parseMagnetFromDetail(html);
        if (hash) resolved[i] = { ...entry, hash };
      } catch (err) {
        console.warn(`[1337x] detalle ${entry.detailPath}: ${err.message}`);
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(DETAIL_CONCURRENCY, top.length) }, () => worker())
  );
  return resolved.filter(Boolean);
}

function toMovieShape(entry) {
  const quality = inferQuality(entry.name);
  const year = extractYear(entry.name);
  const title = entry.name;
  const magnet = makeMagnet(entry.hash, title);
  return {
    id: `1337x-${entry.hash}`,
    title,
    title_es: getSpanishTitle(title) || null,
    year,
    rating: 0,
    genres: [],
    imdb_code: null,
    medium_cover_image: null,
    large_cover_image: null,
    background_image: null,
    summary: null,
    source: '1337x',
    language: /\b(latino|castellano|español|espanol|spanish|dual)\b/i.test(title) ? 'es' : 'multi',
    torrents: [{
      hash: entry.hash,
      quality,
      type: '1337x',
      seeds: entry.seeds,
      peers: entry.peers,
      size: entry.sizeDisplay,
      size_bytes: entry.sizeBytes,
      magnet,
      url: magnet
    }]
  };
}

/** Listado destacado de películas de 1337x. */
export async function fetchBrowse(page = 1, _genre = null) {
  const p = Math.max(1, Number.parseInt(page, 10) || 1);
  console.info('[source:1337x]', 'browse', { page: p });
  const html = await requestHtml(`/popular-movies`);
  if (!html) return null;
  const entries = parseListingHtml(html).filter((e) => !isSeriesName(e.name) && e.seeds > 0);
  const withHashes = await resolveHashes(entries);
  return withHashes.map(toMovieShape);
}

/** Búsqueda por texto. Usa sort-search (seeders desc). */
export async function fetchCatalog(query) {
  const q = String(query ?? '').trim();
  if (!q) return null;
  console.info('[source:1337x]', 'search', { query: q });
  const path = `/sort-search/${encodeURIComponent(q)}/seeders/desc/1/`;
  const html = await requestHtml(path);
  if (!html) {
    // Fallback al endpoint clásico /search/<q>/1/
    const alt = await requestHtml(`/search/${encodeURIComponent(q)}/1/`);
    if (!alt) return null;
    const entries = parseListingHtml(alt).filter((e) => !isSeriesName(e.name) && e.seeds > 0);
    const withHashes = await resolveHashes(entries);
    return withHashes.map(toMovieShape);
  }
  const entries = parseListingHtml(html).filter((e) => !isSeriesName(e.name) && e.seeds > 0);
  const withHashes = await resolveHashes(entries);
  return withHashes.map(toMovieShape);
}

/** Alias coherente con yts.fetchYtsMovieDetails: aquí usa la query como texto. */
export async function fetchMovieDetails(query) {
  const list = await fetchCatalog(query);
  if (!list?.length) return null;
  return list.sort((a, b) => b.torrents[0].seeds - a.torrents[0].seeds)[0];
}
