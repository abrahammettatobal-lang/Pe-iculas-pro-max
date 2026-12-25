/**
 * Pósters y metadatos para resultados en español (apibay no trae carátula).
 *
 * 1. Se busca la misma película entre los resultados de YTS ya obtenidos (gratis).
 * 2. Si no aparece, se consulta YTS por el título limpio (con caché y límite de tiempo),
 *    así la mayoría de tarjetas "SIN PÓSTER" pasan a tener carátula, nota y géneros.
 */
import { fetchYtsPage } from './sources/yts.js';
import { searchVariants } from './catalog-es.js';

const lookupCache = new Map(); // título normalizado|año -> meta | null
const MAX_CACHE = 2000;
const LOOKUP_BUDGET_MS = 3500;
const MAX_LOOKUPS = 18;
const CONCURRENCY = 6;

export function normTitle(s) {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(the|a|an|el|la|los|las)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function yearOk(a, b) {
  if (!a || !b) return true;
  return Math.abs(Number(a) - Number(b)) <= 1;
}

function metaFrom(yts) {
  return {
    medium_cover_image: yts.medium_cover_image || yts.large_cover_image || null,
    large_cover_image: yts.large_cover_image || null,
    background_image: yts.background_image || null,
    imdb_code: yts.imdb_code || null,
    yts_id: yts.id ?? null,
    rating: Number(yts.rating) || 0,
    genres: Array.isArray(yts.genres) ? yts.genres : [],
    runtime: yts.runtime || 0,
    title_english: yts.title_english || yts.title || null,
    year: yts.year || null,
    summary: yts.summary || yts.description_full || ''
  };
}

function candidateTitles(movie) {
  const out = new Set();
  for (const t of [movie.title_es, movie.group_key]) {
    const n = normTitle(t);
    if (n.length >= 2) out.add(n);
  }
  return [...out];
}

function findIn(ytsMovies, movie) {
  const wanted = candidateTitles(movie);
  if (!wanted.length) return null;
  for (const y of ytsMovies) {
    if (!y?.medium_cover_image || !yearOk(y.year, movie.year)) continue;
    const names = [y.title, y.title_english, y.title_es].map(normTitle);
    if (names.some((n) => n && wanted.includes(n))) return y;
  }
  return null;
}

function apply(movie, meta) {
  if (!meta) return movie;
  return {
    ...movie,
    medium_cover_image: movie.medium_cover_image || meta.medium_cover_image,
    large_cover_image: movie.large_cover_image || meta.large_cover_image,
    background_image: movie.background_image || meta.background_image,
    imdb_code: movie.imdb_code || meta.imdb_code,
    yts_id: movie.yts_id ?? meta.yts_id,
    rating: movie.rating || meta.rating,
    genres: movie.genres?.length ? movie.genres : meta.genres,
    runtime: movie.runtime || meta.runtime,
    title_english: movie.title_english || meta.title_english,
    year: movie.year || meta.year,
    summary: movie.summary || meta.summary
  };
}

const ROMAN = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6 };

/** Número de parte: "Parte II", "Part 3", o un número/romano al final ("El Padrino I"). */
export function partOf(title) {
  const t = normTitle(title);
  let m = /\b(?:parte?|part|capitulo|chapter)\s+(vi|iv|v|i{1,3}|[1-9])\b/.exec(t);
  if (!m) m = /\s(vi|iv|v|i{1,3}|[2-9])$/.exec(t);
  if (!m) return null;
  return ROMAN[m[1]] ?? Number(m[1]);
}

function tokens(s) {
  return normTitle(s).split(' ').filter((w) => w.length > 2 && !/^(part|parte|and|del|los|las)$/.test(w));
}

function score(yts, movie, queryTokens) {
  if (!yts?.medium_cover_image) return -1;
  if (movie.year && yts.year && Math.abs(Number(yts.year) - Number(movie.year)) > 1) return -1;
  const title = `${yts.title} ${yts.title_english || ''}`;
  const tt = new Set(tokens(title));
  const overlap = queryTokens.filter((w) => tt.has(w)).length;
  if (!overlap) return -1;
  let sc = overlap;
  if (tt.size && overlap >= tokens(yts.title).length) sc += 3; // sin palabras de más: "The Godfather" > "Our Godfather"
  sc += Math.min(2, (Number(yts.download_count) || 0) / 500000);
  if (movie.year && Number(yts.year) === Number(movie.year)) sc += 5;
  const want = partOf(movie.title_es || '') ?? (/\bpart/i.test(movie.title_es || '') ? null : 1);
  const have = partOf(yts.title) ?? 1;
  if (want != null) sc += want === have ? 4 : -6;
  return sc;
}

async function lookupOnline(movie) {
  const titles = candidateTitles(movie);
  if (!titles.length) return null;
  const key = `${titles[0]}|${movie.year || ''}`;
  if (lookupCache.has(key)) return lookupCache.get(key);

  // Variantes: alias español→inglés primero (el catálogo YTS está en inglés), luego el título tal cual.
  const base = String(movie.title_es || '').replace(/\b(?:parte?|part)\s+\S+$/i, '').replace(/\s(?:vi|iv|v|i{1,3}|[1-9])$/i, '').trim();
  const variants = searchVariants(base || movie.title_es || '');
  const queries = [...new Set([...variants.slice(1, 3), variants[0]].filter(Boolean))].slice(0, 3);
  let meta = null;
  for (const q of queries) {
    const data = await fetchYtsPage({ query: q, page: 1, limit: 20, sortBy: 'download_count' }).catch(() => null);
    const list = data?.data?.movies || [];
    if (!list.length) continue;
    const exact = findIn(list, movie);
    const qt = tokens(q);
    const best = exact || list
      .map((y) => ({ y, sc: score(y, movie, qt) }))
      .filter((x) => x.sc >= 2)
      .sort((a, b) => b.sc - a.sc)[0]?.y;
    if (best) {
      meta = metaFrom(best);
      break;
    }
  }
  if (lookupCache.size > MAX_CACHE) lookupCache.delete(lookupCache.keys().next().value);
  lookupCache.set(key, meta);
  return meta;
}

/** Devuelve las películas latinas con póster/IMDb rellenados cuando se encuentran. */
export async function withPosters(latinoMovies, ytsMovies = []) {
  if (!latinoMovies?.length) return latinoMovies ?? [];
  const out = latinoMovies.map((m) => {
    if (m.medium_cover_image) return m;
    const hit = findIn(ytsMovies, m);
    return hit ? apply(m, metaFrom(hit)) : m;
  });

  const pending = out
    .map((m, i) => ({ m, i }))
    .filter(({ m }) => !m.medium_cover_image)
    .slice(0, MAX_LOOKUPS);
  if (!pending.length) return out;

  const deadline = Date.now() + LOOKUP_BUDGET_MS;
  let cursor = 0;
  const worker = async () => {
    while (cursor < pending.length && Date.now() < deadline) {
      const { m, i } = pending[cursor++];
      const meta = await lookupOnline(m);
      if (meta) out[i] = apply(out[i], meta);
    }
  };
  // Las búsquedas siguen llenando la caché aunque se agote el tiempo: la próxima vez saldrán al instante.
  await Promise.race([
    Promise.all(Array.from({ length: CONCURRENCY }, worker)),
    new Promise((r) => setTimeout(r, LOOKUP_BUDGET_MS))
  ]);
  return out.slice();
}
