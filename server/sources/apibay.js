import {
  LATINO_CURATED_BROWSE,
  franchisePartGroupKey,
  latinoApibayQueries,
  latinoRelevanceScore,
  resolveLatinoTitle
} from '../catalog-es.js';
import { fetchWithRetry } from '../http-util.js';

const APIBAY_HOSTS = ['https://apibay.org'];

const GENRE_LATINO = {
  action: 'accion latino',
  adventure: 'aventura latino',
  animation: 'animacion latino',
  comedy: 'comedia latino',
  crime: 'crimen latino',
  drama: 'drama latino',
  family: 'familia latino',
  fantasy: 'fantasia latino',
  history: 'historia latino',
  horror: 'terror latino',
  music: 'musical latino',
  mystery: 'misterio latino',
  romance: 'romance latino',
  'sci-fi': 'ciencia ficcion latino',
  sport: 'deportes latino',
  thriller: 'suspenso latino',
  war: 'guerra latino',
  western: 'western latino'
};

function decodeName(name) {
  return name
    .replace(/&amp;/g, '&')
    .replace(/&ntilde;/gi, 'ñ')
    .replace(/&aacute;/gi, 'á')
    .replace(/&eacute;/gi, 'é')
    .replace(/&iacute;/gi, 'í')
    .replace(/&oacute;/gi, 'ó')
    .replace(/&uacute;/gi, 'ú')
    .replace(/&uuml;/gi, 'ü')
    .replace(/&#39;/g, "'");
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

export function isSeriesName(name) {
  return /\bS\d{1,2}\s?E\d{1,3}\b|\b\d{1,2}x\d{2}\b|\bS\d{2}\b(?!\w)|\b(temporada|season|serie completa|complete series|episodio|episode|cap[ií]tulo)\b/i.test(name);
}

function isLatinoRelease(name) {
  return /\b(latino|castellano|español|espanol|doblado|dual.?audio|spanish|micro.?hd|hdr.?cast)\b/i.test(name);
}

function normalizeApibayItem(item) {
  const rawName = decodeName(item.name || '');
  if (!rawName || rawName === 'No results returned') return null;

  const seeds = Number.parseInt(item.seeders, 10) || 0;
  if (seeds < 3) return null;
  // Solo películas: fuera series/episodios (categorías TV de apibay y nombres SxxEyy / temporada).
  if (['205', '208'].includes(String(item.category))) return null;
  if (isSeriesName(rawName)) return null;

  const hash = (item.info_hash || '').toLowerCase();
  if (!hash) return null;

  const quality = inferQuality(rawName);
  const year = extractYear(rawName);
  const latino = isLatinoRelease(rawName);
  const { title_es, group_key } = resolveLatinoTitle(rawName);

  return {
    id: `latino-${hash}`,
    title: rawName,
    title_es,
    group_key,
    title_english: null,
    year,
    rating: 0,
    genres: [],
    imdb_code: null,
    medium_cover_image: null,
    source: 'latino',
    language: latino ? 'es' : 'multi',
    torrents: [{
      hash,
      quality,
      type: latino ? 'latino' : 'multi',
      seeds,
      peers: Number.parseInt(item.leechers, 10) || 0,
      size: item.size ? `${(Number.parseInt(item.size, 10) / (1024 ** 3)).toFixed(2)} GB` : '?',
      size_bytes: Number.parseInt(item.size, 10) || 0,
      audio_channels: /\bdual\b/i.test(rawName) ? 'dual' : 'es'
    }]
  };
}

async function fetchApibayQuery(query) {
  for (const host of APIBAY_HOSTS) {
    try {
      const url = `${host}/q.php?q=${encodeURIComponent(query)}&cat=200`;
      const res = await fetchWithRetry(
        url,
        { headers: { 'User-Agent': 'peniculas-pro-max/1.0', Accept: 'application/json' } },
        { timeout: 10000, retries: 1, backoff: 500, label: 'apibay' }
      );
      if (!res.ok) {
        res.body?.cancel?.().catch(() => {});
        continue;
      }

      const text = await res.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        continue;
      }

      if (!Array.isArray(data)) continue;
      const items = data.map(normalizeApibayItem).filter(Boolean);
      if (items.length) return items;
    } catch (err) {
      console.warn(`[apibay] ${host} "${query}": ${err.message}`);
    }
  }
  return [];
}

async function fetchApibayBatch(queries, concurrency = 4) {
  const merged = new Map();

  for (let i = 0; i < queries.length; i += concurrency) {
    const batch = queries.slice(i, i + concurrency);
    const results = await Promise.all(
      batch.map((q) => fetchApibayQuery(q).catch((err) => {
        console.warn(`[apibay] ${q}: ${err.message}`);
        return [];
      }))
    );

    for (const items of results) {
      for (const item of items) {
        const hash = item.torrents[0].hash;
        const existing = merged.get(hash);
        if (!existing || item.torrents[0].seeds > existing.torrents[0].seeds) {
          merged.set(hash, item);
        }
      }
    }
  }

  return [...merged.values()];
}

function groupLatinoMovies(movies) {
  const groups = new Map();

  for (const movie of movies) {
    const key = movie.group_key || movie.title_es || movie.title;
    const existing = groups.get(key);

    if (!existing) {
      groups.set(key, { ...movie, torrents: [...movie.torrents] });
      continue;
    }

    const knownHashes = new Set(existing.torrents.map((t) => t.hash));
    for (const torrent of movie.torrents) {
      if (!knownHashes.has(torrent.hash)) {
        existing.torrents.push(torrent);
        knownHashes.add(torrent.hash);
      }
    }

    if (!existing.year && movie.year) existing.year = movie.year;
    if (existing.torrents[0].seeds < movie.torrents[0].seeds) {
      existing.title = movie.title;
    }
  }

  return [...groups.values()].map((movie) => ({
    ...movie,
    id: `latino-${movie.group_key}`,
    torrents: movie.torrents.sort((a, b) => b.seeds - a.seeds)
  }));
}

function filterByRelevance(movies, query) {
  if (!query?.trim()) return movies;

  const partKey = franchisePartGroupKey(query);
  if (partKey) {
    const exact = movies.filter((m) => m.group_key === partKey);
    if (exact.length) return exact;
  }

  const scored = movies.map((m) => ({ movie: m, score: latinoRelevanceScore(m, query) }));
  const maxScore = Math.max(0, ...scored.map((s) => s.score));
  if (maxScore < 2) return movies;

  const threshold = Math.max(2, Math.floor(maxScore * 0.45));
  const filtered = scored.filter((s) => s.score >= threshold).map((s) => s.movie);
  return filtered.length ? filtered : movies;
}

function sortLatinoMovies(movies, query) {
  return [...movies].sort((a, b) => {
    const rel = latinoRelevanceScore(b, query) - latinoRelevanceScore(a, query);
    if (rel !== 0) return rel;
    return b.torrents[0].seeds - a.torrents[0].seeds;
  });
}

export async function searchApibayLatino(query) {
  const queries = latinoApibayQueries(query);
  const raw = await fetchApibayBatch(queries);
  const grouped = groupLatinoMovies(raw);
  const relevant = filterByRelevance(grouped, query);
  return sortLatinoMovies(relevant, query);
}

export async function browseApibayLatino(page = 1, genre = null, latinoOnly = false) {
  let queries;

  if (genre && GENRE_LATINO[genre]) {
    queries = [
      `${GENRE_LATINO[genre]} 1080p`,
      `${GENRE_LATINO[genre]} 720p`,
      GENRE_LATINO[genre]
    ];
  } else if (latinoOnly) {
    const batchSize = 5;
    const start = ((page - 1) * batchSize) % LATINO_CURATED_BROWSE.length;
    queries = [];
    for (let i = 0; i < batchSize; i++) {
      queries.push(LATINO_CURATED_BROWSE[(start + i) % LATINO_CURATED_BROWSE.length]);
    }
  } else {
    const batchSize = 4;
    const start = ((page - 1) * batchSize) % LATINO_CURATED_BROWSE.length;
    queries = [];
    for (let i = 0; i < batchSize; i++) {
      queries.push(LATINO_CURATED_BROWSE[(start + i) % LATINO_CURATED_BROWSE.length]);
    }
  }

  const raw = await fetchApibayBatch(queries);
  let grouped = groupLatinoMovies(raw);

  if (!grouped.length && latinoOnly) {
    const fallback = await fetchApibayBatch(['latino 1080p', 'castellano 1080p', 'pelicula latino']);
    grouped = groupLatinoMovies(fallback);
  }

  // Mismo formato que YTS ("Action", "Sci-Fi") para que el front pueda comparar géneros.
  const genreTag = genre && GENRE_LATINO[genre]
    ? [genre.replace(/(^|-)([a-z])/g, (_, sep, c) => sep + c.toUpperCase())]
    : null;
  if (genreTag) grouped = grouped.map((m) => ({ ...m, genres: m.genres?.length ? m.genres : genreTag }));

  return grouped.sort((a, b) => b.torrents[0].seeds - a.torrents[0].seeds);
}
