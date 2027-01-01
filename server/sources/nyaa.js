// Cliente Nyaa.si (anime) vía RSS. Solo categoría 1_2 (anime subs en inglés)
// por defecto. Mismo patrón que yts.js: fallback entre espejos, cooldown por
// fallo, timeouts y reintentos.

import { fetchTextWithRetry } from '../http-util.js';
import { makeMagnet } from '../../trackers.js';

const HOSTS = ['https://nyaa.si', 'https://nyaa.iss.ink'];
const USER_AGENT = 'peniculas-pro-max/1.0';
const HOST_COOLDOWN_MS = 2 * 60 * 1000;

// Categorías de anime de Nyaa (todas empiezan con 1_).
const ANIME_CATEGORIES = new Set(['1_1', '1_2', '1_3', '1_4']);
const DEFAULT_CATEGORY = '1_2'; // English-translated.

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
    .replace(/&#39;/g, "'");
}

function stripTags(s) {
  return decodeEntities(String(s).replace(/<[^>]+>/g, '')).trim();
}

function tagValue(block, tag) {
  const re = new RegExp(`<${tag.replace(/:/g, '\\:')}[^>]*>([\\s\\S]*?)<\\/${tag.replace(/:/g, '\\:')}>`, 'i');
  const m = block.match(re);
  return m ? m[1] : '';
}

function parseSizeText(text) {
  const match = String(text).match(/([\d.,]+)\s*(KiB|MiB|GiB|TiB|KB|MB|GB|TB)/i);
  if (!match) return { display: '?', bytes: 0 };
  const num = Number.parseFloat(match[1].replace(',', '.'));
  const unit = match[2].replace(/i/i, '').toUpperCase(); // MiB → MB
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

  const hashRaw = stripTags(tagValue(block, 'nyaa:infoHash'));
  if (!/^[a-f0-9]{40}$/i.test(hashRaw)) return null;
  const hash = hashRaw.toLowerCase();

  const category = stripTags(tagValue(block, 'nyaa:categoryId')) || '';
  // Sin categoryId: miramos si el texto de categoría empieza por "Anime".
  const catText = stripTags(tagValue(block, 'nyaa:category')) || stripTags(tagValue(block, 'category'));
  const isAnime = ANIME_CATEGORIES.has(category) || /^anime\b/i.test(catText);
  if (!isAnime) return null;

  const seeds = Number.parseInt(stripTags(tagValue(block, 'nyaa:seeders')), 10) || 0;
  const peers = Number.parseInt(stripTags(tagValue(block, 'nyaa:leechers')), 10) || 0;
  const size = parseSizeText(stripTags(tagValue(block, 'nyaa:size')));

  return {
    hash,
    title,
    seeds,
    peers,
    category,
    sizeDisplay: size.display,
    sizeBytes: size.bytes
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
        { timeout: 9000, retries: 1, backoff: 400, label: `nyaa ${new URL(host).hostname}` }
      );
      if (text && /<rss|<channel/i.test(text)) {
        markHost(host, true);
        return text;
      }
      markHost(host, false);
    } catch (err) {
      markHost(host, false);
      console.warn(`[nyaa] ${host}${pathAndQuery}: ${err.message}`);
    }
  }
  return null;
}

function toMovieShape(entry) {
  const magnet = makeMagnet(entry.hash, entry.title);
  return {
    id: `nyaa-${entry.hash}`,
    title: entry.title,
    title_es: null,
    year: extractYear(entry.title),
    rating: 0,
    genres: ['Animation'],
    imdb_code: null,
    medium_cover_image: null,
    large_cover_image: null,
    background_image: null,
    summary: null,
    source: 'nyaa',
    language: /\b(jpn|japanese|raw)\b/i.test(entry.title) ? 'ja' : 'multi',
    torrents: [{
      hash: entry.hash,
      quality: inferQuality(entry.title),
      type: 'nyaa',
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
  console.info('[source:nyaa]', 'search', { query: q });
  const path = `/?page=rss&c=${DEFAULT_CATEGORY}&q=${encodeURIComponent(q)}`;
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
  console.info('[source:nyaa]', 'browse');
  const path = `/?page=rss&c=${DEFAULT_CATEGORY}`;
  const xml = await requestXml(path);
  if (!xml) return null;
  const items = parseRssItems(xml)
    .map(toEntry)
    .filter(Boolean)
    .filter((e) => e.seeds >= 1);
  return items
    .sort((a, b) => b.seeds - a.seeds)
    .slice(0, 50)
    .map(toMovieShape);
}

export async function fetchMovieDetails(query) {
  const list = await fetchCatalog(query);
  if (!list?.length) return null;
  return list[0];
}
