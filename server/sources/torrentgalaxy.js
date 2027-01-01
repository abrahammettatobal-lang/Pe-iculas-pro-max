// Cliente TorrentGalaxy (TGX): usa el feed RSS de búsqueda con magnet=1.
// Mismo patrón que yts.js: fallback entre espejos, cooldown por fallo,
// timeouts y reintentos.

import { getSpanishTitle } from '../catalog-es.js';
import { fetchTextWithRetry } from '../http-util.js';
import { makeMagnet } from '../../trackers.js';

const HOSTS = [
  'https://tgx.rs',
  'https://torrentgalaxy.to',
  'https://tgx.sb',
  'https://tgx.ac',
  'https://tgx.proxyninja.org'
];
const USER_AGENT = 'Mozilla/5.0 (peniculas-pro-max) Safari/605.1.15';
const HOST_COOLDOWN_MS = 2 * 60 * 1000;

// Categorías TGX (heurística, el feed a veces no las expone; para movies
// typicamente aparece en el título o en categoría "Movies/…").
const CATEGORY_MOVIES_RE = /(movies?|film|pel[ií]cula)/i;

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
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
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

function stripTags(s) {
  return decodeEntities(String(s).replace(/<[^>]+>/g, '')).trim();
}

function tagValue(block, tag) {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = block.match(re);
  return m ? m[1] : '';
}

function parseSizeText(text) {
  const match = String(text).match(/([\d.,]+)\s*(KB|MB|GB|TB)/i);
  if (!match) return { display: '?', bytes: 0 };
  const num = Number.parseFloat(match[1].replace(',', '.'));
  const unit = match[2].toUpperCase();
  const mult = { KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 }[unit] || 0;
  return { display: `${num.toFixed(2)} ${unit}`, bytes: Math.round(num * mult) };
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

function extractImdb(text) {
  const m = String(text).match(/\b(tt\d{6,10})\b/i);
  return m ? m[1].toLowerCase() : null;
}

function extractSeedsPeers(description) {
  // El RSS de TGX suele incluir "Seeders: 123" / "Leechers: 45" en description.
  const seedsMatch = description.match(/seed(?:er)?s?\s*[:=]?\s*(\d{1,6})/i);
  const peersMatch = description.match(/(?:leech|peer)(?:er|s)?\s*[:=]?\s*(\d{1,6})/i);
  return {
    seeds: seedsMatch ? Number.parseInt(seedsMatch[1], 10) : 0,
    peers: peersMatch ? Number.parseInt(peersMatch[1], 10) : 0
  };
}

function extractSizeFromDescription(description) {
  const sizeMatch = description.match(/size\s*[:=]?\s*([\d.,]+\s*(?:KB|MB|GB|TB))/i);
  if (sizeMatch) return parseSizeText(sizeMatch[1]);
  const anyMatch = description.match(/([\d.,]+\s*(?:GB|MB))/i);
  return parseSizeText(anyMatch?.[1] ?? '');
}

function extractMagnet(block) {
  const re = /magnet:\?xt=urn:btih:[a-zA-Z0-9]{32,40}[^"'<\s]*/;
  const inDesc = block.match(re);
  if (inDesc) return decodeEntities(inDesc[0]);
  // Algunos feeds meten el magnet en <enclosure url="..." type="application/x-bittorrent" />
  const enc = block.match(/<enclosure[^>]*url="([^"]+magnet[^"]+)"/i);
  return enc ? decodeEntities(enc[1]) : null;
}

function extractCategory(block) {
  const raw = tagValue(block, 'category');
  return raw ? stripTags(raw) : '';
}

function parseRssItems(xml) {
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml)) !== null) items.push(m[1]);
  return items;
}

function toEntry(block) {
  const title = stripTags(tagValue(block, 'title'));
  if (!title) return null;
  if (isSeriesName(title)) return null;

  const descriptionRaw = tagValue(block, 'description');
  const description = decodeEntities(descriptionRaw);

  const magnet = extractMagnet(descriptionRaw) || extractMagnet(block);
  if (!magnet) return null;
  const hashMatch = magnet.match(/btih:([a-fA-F0-9]{40}|[a-zA-Z2-7]{32})/i);
  if (!hashMatch) return null;
  const hash = hashMatch[1].toLowerCase();

  const category = extractCategory(block);
  // Si hay categoría explícita y no es de películas, descartamos.
  if (category && !CATEGORY_MOVIES_RE.test(category) && !CATEGORY_MOVIES_RE.test(title)) return null;

  const { seeds, peers } = extractSeedsPeers(description);
  const size = extractSizeFromDescription(description);
  const imdb = extractImdb(description) || extractImdb(block);

  return {
    hash,
    title,
    seeds,
    peers,
    sizeDisplay: size.display,
    sizeBytes: size.bytes,
    imdb
  };
}

async function requestXml(pathAndQuery) {
  const opts = {
    redirect: 'follow',
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/rss+xml, application/xml, text/xml'
    }
  };
  for (const host of orderedHosts()) {
    try {
      const text = await fetchTextWithRetry(
        `${host}${pathAndQuery}`,
        opts,
        { timeout: 9000, retries: 1, backoff: 400, label: `tgx ${new URL(host).hostname}` }
      );
      if (text && /<rss|<channel/i.test(text)) {
        markHost(host, true);
        return text;
      }
      markHost(host, false);
    } catch (err) {
      markHost(host, false);
      console.warn(`[tgx] ${host}${pathAndQuery}: ${err.message}`);
    }
  }
  return null;
}

function toMovieShape(entry) {
  const magnet = makeMagnet(entry.hash, entry.title);
  return {
    id: entry.imdb ? `tgx-${entry.imdb}` : `tgx-${entry.hash}`,
    title: entry.title,
    title_es: getSpanishTitle(entry.title) || null,
    year: extractYear(entry.title),
    rating: 0,
    genres: [],
    imdb_code: entry.imdb,
    medium_cover_image: null,
    large_cover_image: null,
    background_image: null,
    summary: null,
    source: 'tgx',
    language: /\b(latino|castellano|español|espanol|spanish|dual)\b/i.test(entry.title) ? 'es' : 'multi',
    torrents: [{
      hash: entry.hash,
      quality: inferQuality(entry.title),
      type: 'tgx',
      seeds: entry.seeds,
      peers: entry.peers,
      size: entry.sizeDisplay,
      size_bytes: entry.sizeBytes,
      magnet,
      url: magnet
    }]
  };
}

export async function fetchCatalog(query) {
  const q = String(query ?? '').trim();
  if (!q) return null;
  console.info('[source:tgx]', 'search', { query: q });
  const path = `/rss?magnet=1&search=${encodeURIComponent(q)}`;
  const xml = await requestXml(path);
  if (!xml) return null;
  const items = parseRssItems(xml)
    .map(toEntry)
    .filter(Boolean)
    .filter((e) => e.seeds >= 1);
  return items
    .sort((a, b) => b.seeds - a.seeds)
    .map(toMovieShape);
}

export async function fetchBrowse(_page = 1, _genre = null) {
  console.info('[source:tgx]', 'browse');
  // TGX expone /rss con el feed de novedades; lo usamos como "browse".
  const xml = await requestXml(`/rss?magnet=1`);
  if (!xml) return null;
  const items = parseRssItems(xml)
    .map(toEntry)
    .filter(Boolean)
    .filter((e) => e.seeds >= 1);
  return items
    .sort((a, b) => b.seeds - a.seeds)
    .map(toMovieShape);
}

export async function fetchMovieDetails(query) {
  const list = await fetchCatalog(query);
  if (!list?.length) return null;
  return list[0];
}
