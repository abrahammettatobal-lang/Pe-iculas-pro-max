// Cliente YTS con timeouts, reintentos, fallback entre hosts y preferencia
// por el último host que respondió bien.

import { getSpanishTitle } from '../catalog-es.js';
import { fetchJsonWithRetry } from '../http-util.js';

const YTS_HOSTS = ['https://yts.lt', 'https://movies-api.accel.li'];
const YTS_USER_AGENT = 'peniculas-pro-max/1.0';
export const YTS_PAGE_LIMIT = 50;
const YTS_MAX_PAGES = 10;
const HOST_COOLDOWN_MS = 2 * 60 * 1000;

const hostState = new Map(YTS_HOSTS.map((h) => [h, { failedAt: 0 }]));
let preferredHost = YTS_HOSTS[0];

function orderedHosts() {
  const now = Date.now();
  const healthy = [];
  const cooling = [];
  for (const host of [preferredHost, ...YTS_HOSTS.filter((h) => h !== preferredHost)]) {
    const st = hostState.get(host);
    (now - st.failedAt < HOST_COOLDOWN_MS ? cooling : healthy).push(host);
  }
  // Los hosts en "enfriamiento" se prueban al final, no se descartan.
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

async function ytsGet(host, endpoint, params) {
  const url = `${host}/api/v2/${endpoint}?${new URLSearchParams(params)}`;
  return fetchJsonWithRetry(
    url,
    { redirect: 'follow', headers: { 'User-Agent': YTS_USER_AGENT, Accept: 'application/json' } },
    { timeout: 9000, retries: 1, backoff: 400, label: `yts ${new URL(host).hostname}` }
  );
}

/**
 * Llama a un endpoint YTS probando hosts en orden. `accept(data)` decide si la
 * respuesta es útil. Devuelve null si ningún host responde.
 */
async function ytsRequest(endpoint, params, accept = (d) => d?.status === 'ok') {
  for (const host of orderedHosts()) {
    try {
      const data = await ytsGet(host, endpoint, params);
      if (data && data.status === 'ok') {
        markHost(host, true);
        if (accept(data)) return data;
        return null; // Host sano pero sin resultados: no tiene sentido probar el siguiente.
      }
      markHost(host, false);
    } catch (err) {
      markHost(host, false);
      console.warn(`[yts] ${host} ${endpoint}: ${err.message}`);
    }
  }
  return null;
}

/** Garantiza campos comunes en todo objeto película. */
export function normalizeMovie(movie) {
  if (!movie || typeof movie !== 'object') return movie;
  const year = Number.parseInt(movie.year, 10);
  const rating = Number(movie.rating);
  return {
    ...movie,
    genres: Array.isArray(movie.genres) ? movie.genres.filter(Boolean) : [],
    year: Number.isFinite(year) ? year : null,
    rating: Number.isFinite(rating) ? rating : 0,
    imdb_code: movie.imdb_code || null
  };
}

export function enrichMovies(movies) {
  return (movies ?? []).map((movie) => normalizeMovie({
    ...movie,
    title_es: movie.title_es ?? getSpanishTitle(movie.title)
  }));
}

export function maxSeeds(movie) {
  return Math.max(0, ...(movie?.torrents ?? []).map((t) => t?.seeds ?? 0));
}

const hasMovies = (d) => Boolean(d?.data?.movies?.length);

export async function fetchYtsPage({ query = null, page = 1, sortBy = 'seeds', genre = null, limit = YTS_PAGE_LIMIT }) {
  const params = { limit: String(limit), page: String(page), sort_by: sortBy };
  if (query) params.query_term = query;
  if (genre) params.genre = genre;
  return ytsRequest('list_movies.json', params, hasMovies);
}

/**
 * Búsqueda completa: primera página y, si hay más, el resto en paralelo
 * (hasta YTS_MAX_PAGES). Devuelve { movie_count, movies } o null.
 */
export async function fetchYtsCatalog(query, { maxPages = YTS_MAX_PAGES } = {}) {
  const first = await fetchYtsPage({ query, page: 1 });
  if (!first) return null;

  const totalCount = first.data.movie_count ?? first.data.movies.length;
  const merged = new Map(first.data.movies.map((m) => [m.id, m]));
  const pages = Math.min(maxPages, Math.ceil(totalCount / YTS_PAGE_LIMIT));

  if (pages > 1 && first.data.movies.length >= YTS_PAGE_LIMIT) {
    const rest = await Promise.allSettled(
      Array.from({ length: pages - 1 }, (_, i) => fetchYtsPage({ query, page: i + 2 }))
    );
    for (const r of rest) {
      if (r.status !== 'fulfilled' || !r.value) continue;
      for (const movie of r.value.data.movies) merged.set(movie.id, movie);
    }
  }

  const movies = enrichMovies([...merged.values()].sort((a, b) => maxSeeds(b) - maxSeeds(a)));
  return { movie_count: totalCount, movies };
}

export async function fetchYtsBrowse(page = 1, genre = null) {
  const data = await fetchYtsPage({ query: null, page, sortBy: 'download_count', genre });
  return data ? enrichMovies(data.data.movies) : null;
}

/** Detalle por id numérico de YTS o código IMDb (tt...). */
export async function fetchYtsMovieDetails(idOrImdb) {
  const key = String(idOrImdb).trim();
  const params = /^tt\d+$/i.test(key)
    ? { imdb_id: key.toLowerCase(), with_cast: 'false' }
    : { movie_id: key, with_cast: 'false' };
  if (!/^tt\d+$/i.test(key) && !/^\d+$/.test(key)) return null;
  const data = await ytsRequest('movie_details.json', params, (d) => Boolean(d?.data?.movie?.id));
  const movie = data?.data?.movie;
  return movie ? enrichMovies([movie])[0] : null;
}

/** Sugerencias de YTS (normalmente 4 películas) para un id numérico. */
export async function fetchYtsSuggestions(movieId) {
  const data = await ytsRequest('movie_suggestions.json', { movie_id: String(movieId) }, hasMovies);
  return data ? enrichMovies(data.data.movies) : [];
}
