/**
 * Peñículas Pro Max — motor de recomendaciones "Para ti".
 *
 * Todo corre en el cliente: perfil de gusto implícito (localStorage 'ppm_taste'),
 * enriquecido con 'ppm_watch_history' y 'ppm_search_history' si existen.
 *
 * API pública:
 *   recordSignal(movie, type)   type: view_details | play | watched_long | completed | dismiss | search_click
 *   getProfile() / resetProfile()
 *   scoreMovie(movie, profile?, context?) -> { score, reason, excluded }
 *   rankMovies(movies, { limit, diversity, profile, context }) -> movies con _score y _reason
 *   buildForYou(fetchPage, { pages, limit, diversity }) -> Promise<movies>
 *   renderForYouRow(containerEl, movies, { title, onPick })
 *   movieKey(movie), normalizeGenre(name), genreLabel(id)
 */

const TASTE_KEY = 'ppm_taste';
const WATCH_KEY = 'ppm_watch_history';
const SEARCH_KEY = 'ppm_search_history';

const DAY = 86_400_000;
const HALF_LIFE = 14 * DAY;
const PROFILE_VERSION = 1;

const LIMITS = { movies: 300, genres: 40, decades: 20, quality: 8 };

export const SIGNAL_WEIGHTS = {
  view_details: 1,
  search_click: 2,
  play: 3,
  watched_long: 5,
  completed: 6,
  dismiss: -4
};

/* ---------- Géneros ---------- */

const GENRE_LABELS = {
  action: 'Acción',
  adventure: 'Aventura',
  animation: 'Animación',
  biography: 'Biografía',
  comedy: 'Comedia',
  crime: 'Crimen',
  documentary: 'Documental',
  drama: 'Drama',
  family: 'Familia',
  fantasy: 'Fantasía',
  history: 'Historia',
  horror: 'Terror',
  music: 'Música',
  musical: 'Musical',
  mystery: 'Misterio',
  romance: 'Romance',
  'sci-fi': 'Ciencia ficción',
  sport: 'Deportes',
  thriller: 'Suspenso',
  war: 'Guerra',
  western: 'Western',
  'film-noir': 'Cine negro'
};

const GENRE_ALIASES = {
  'science fiction': 'sci-fi',
  scifi: 'sci-fi',
  'sci fi': 'sci-fi',
  'ciencia ficcion': 'sci-fi',
  accion: 'action',
  aventura: 'adventure',
  animacion: 'animation',
  biografia: 'biography',
  comedia: 'comedy',
  crimen: 'crime',
  documental: 'documentary',
  familia: 'family',
  fantasia: 'fantasy',
  historia: 'history',
  terror: 'horror',
  musica: 'music',
  misterio: 'mystery',
  suspenso: 'thriller',
  suspense: 'thriller',
  deportes: 'sport',
  sports: 'sport',
  guerra: 'war',
  'cine negro': 'film-noir',
  noir: 'film-noir'
};

function fold(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

export function normalizeGenre(name) {
  const f = fold(name);
  if (!f) return null;
  if (GENRE_LABELS[f]) return f;
  if (GENRE_ALIASES[f]) return GENRE_ALIASES[f];
  const dashed = f.replace(/\s+/g, '-');
  if (GENRE_LABELS[dashed]) return dashed;
  return f.slice(0, 24);
}

export function genreLabel(id) {
  return GENRE_LABELS[id] ?? (id ? id.charAt(0).toUpperCase() + id.slice(1) : '');
}

function movieGenres(movie) {
  const raw = [];
  if (Array.isArray(movie?.genres)) raw.push(...movie.genres);
  if (movie?._genreHint) raw.push(movie._genreHint);
  const out = new Set();
  for (const g of raw) {
    const id = normalizeGenre(typeof g === 'object' && g ? g.id ?? g.label : g);
    if (id) out.add(id);
  }
  return [...out];
}

/* ---------- Utilidades de película ---------- */

function normTitle(t) {
  return fold(t).replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 60);
}

export function movieKey(movie) {
  if (!movie) return '';
  const imdb = movie.imdb_code || movie.imdb;
  if (imdb) return `tt:${String(imdb).toLowerCase()}`;
  const title = normTitle(movie.title_es || movie.title || movie.group_key);
  return `t:${title}:${movie.year ?? ''}`;
}

function maxSeeds(movie) {
  let max = 0;
  for (const t of movie?.torrents ?? []) {
    const s = Number(t?.seeds) || 0;
    if (s > max) max = s;
  }
  return max;
}

function movieHashes(movie) {
  return (movie?.torrents ?? []).map((t) => String(t?.hash ?? '').toLowerCase()).filter(Boolean);
}

function decadeOf(year) {
  const y = Number(year);
  return y > 1900 && y < 2100 ? String(Math.floor(y / 10) * 10) : null;
}

function bestQuality(movie) {
  const order = { '2160p': 4, '1080p': 3, '720p': 2, '480p': 1 };
  let best = null;
  for (const t of movie?.torrents ?? []) {
    if (!(Number(t?.seeds) > 0)) continue;
    if (best == null || (order[t.quality] ?? 0) > (order[best] ?? 0)) best = t.quality;
  }
  return best;
}

function displayName(movie) {
  return String(movie?.title_es || movie?.title || '').trim();
}

function isSpanishRelease(movie) {
  return movie?.source === 'latino' || movie?.language === 'es';
}

/* ---------- Almacenamiento defensivo ---------- */

function storage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function readJson(key, fallback) {
  const ls = storage();
  if (!ls) return fallback;
  try {
    const raw = ls.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  const ls = storage();
  if (!ls) return;
  try {
    ls.setItem(key, JSON.stringify(value));
  } catch {
    /* cuota llena o modo privado: ignorar */
  }
}

/* ---------- Decaimiento temporal ---------- */

function decayed(entry, now) {
  if (!entry || typeof entry.w !== 'number') return 0;
  const age = Math.max(0, now - (entry.t || now));
  return entry.w * Math.pow(0.5, age / HALF_LIFE);
}

function bump(bucket, key, delta, now) {
  if (key == null || key === '') return;
  const prev = bucket[key];
  bucket[key] = { w: decayed(prev, now) + delta, t: now };
}

function prune(bucket, max, now) {
  const keys = Object.keys(bucket);
  if (keys.length <= max) return;
  keys
    .sort((a, b) => Math.abs(decayed(bucket[a], now)) - Math.abs(decayed(bucket[b], now)))
    .slice(0, keys.length - max)
    .forEach((k) => delete bucket[k]);
}

function emptyProfile() {
  return { v: PROFILE_VERSION, genres: {}, lang: {}, decades: {}, quality: {}, movies: {}, signals: 0, updatedAt: 0 };
}

function loadTaste() {
  const p = readJson(TASTE_KEY, null);
  if (!p || typeof p !== 'object' || p.v !== PROFILE_VERSION) return emptyProfile();
  const base = emptyProfile();
  for (const k of ['genres', 'lang', 'decades', 'quality', 'movies']) {
    base[k] = p[k] && typeof p[k] === 'object' ? p[k] : {};
  }
  base.signals = Number(p.signals) || 0;
  base.updatedAt = Number(p.updatedAt) || 0;
  return base;
}

function applySignal(profile, movie, type, now) {
  const weight = SIGNAL_WEIGHTS[type];
  if (weight == null || !movie) return false;

  const key = movieKey(movie);
  const genres = movieGenres(movie);
  const prev = profile.movies[key] ?? {};
  const prevMax = prev.max ?? 0;

  // Las señales de una misma película no se acumulan sin límite: sólo cuenta
  // el incremento sobre la señal más fuerte ya registrada (salvo dismiss).
  let delta = weight;
  if (weight > 0) delta = Math.max(0, weight - Math.max(0, prevMax)) || weight * 0.15;

  const share = genres.length ? delta / Math.sqrt(genres.length) : 0;
  for (const g of genres) bump(profile.genres, g, share, now);

  const lang = isSpanishRelease(movie) ? 'latino' : 'yts';
  bump(profile.lang, lang, delta * 0.6, now);
  bump(profile.decades, decadeOf(movie.year), delta * 0.5, now);
  if (weight > 0 && type !== 'view_details') {
    const q = movie._quality || bestQuality(movie);
    bump(profile.quality, q, delta * 0.5, now);
  }

  profile.movies[key] = {
    w: decayed(prev, now) + delta,
    t: now,
    max: weight > 0 ? Math.max(prevMax, weight) : prevMax,
    title: displayName(movie).slice(0, 80) || prev.title || '',
    genres: genres.length ? genres.slice(0, 6) : prev.genres ?? [],
    hashes: [...new Set([...(prev.hashes ?? []), ...movieHashes(movie)])].slice(0, 6),
    completed: prev.completed || type === 'completed',
    dismissed: type === 'dismiss' ? true : weight > 1 ? false : prev.dismissed || false
  };

  profile.signals += 1;
  profile.updatedAt = now;
  prune(profile.movies, LIMITS.movies, now);
  prune(profile.genres, LIMITS.genres, now);
  prune(profile.decades, LIMITS.decades, now);
  prune(profile.quality, LIMITS.quality, now);
  return true;
}

/** Registra una señal implícita del usuario. */
export function recordSignal(movie, type, { now = Date.now() } = {}) {
  if (!movie || !(type in SIGNAL_WEIGHTS)) return false;
  const profile = loadTaste();
  const ok = applySignal(profile, movie, type, now);
  if (ok) writeJson(TASTE_KEY, profile);
  return ok;
}

export function resetProfile() {
  const ls = storage();
  try {
    ls?.removeItem(TASTE_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * Perfil efectivo: el gusto guardado + el historial de reproducción
 * (para películas que todavía no tienen señales propias) + búsquedas recientes.
 */
export function getProfile({ now = Date.now() } = {}) {
  const profile = loadTaste();

  const history = readJson(WATCH_KEY, []);
  if (Array.isArray(history)) {
    const knownHashes = new Set();
    for (const m of Object.values(profile.movies)) (m.hashes ?? []).forEach((h) => knownHashes.add(h));
    for (const entry of history.slice(0, 60)) {
      if (!entry || typeof entry !== 'object') continue;
      const asMovie = {
        imdb_code: entry.imdb || null,
        title: entry.title,
        year: entry.year,
        genres: Array.isArray(entry.genres) ? entry.genres : [],
        source: entry.source,
        torrents: entry.hash ? [{ hash: entry.hash, seeds: 1 }] : []
      };
      const key = movieKey(asMovie);
      const hash = String(entry.hash ?? '').toLowerCase();
      const existing = profile.movies[key];
      const ratio = entry.duration > 0 ? (Number(entry.position) || 0) / entry.duration : 0;
      const completed = Boolean(entry.completed) || ratio >= 0.92;
      if (existing || (hash && knownHashes.has(hash))) {
        if (existing && completed) existing.completed = true;
        if (existing && !completed && ratio > 0.02) existing.inProgress = true;
        continue;
      }
      const type = completed ? 'completed' : ratio > 0.5 ? 'watched_long' : 'play';
      const at = Number(entry.updatedAt) || now;
      applySignal(profile, asMovie, type, Math.min(at, now));
      if (!completed && ratio > 0.02) profile.movies[key].inProgress = true;
    }
  }

  const searches = readJson(SEARCH_KEY, []);
  profile.searches = Array.isArray(searches)
    ? searches
        .filter((s) => s && typeof s.query === 'string' && s.query.trim())
        .filter((s) => !s.at || now - Number(new Date(s.at)) < 21 * DAY)
        .slice(0, 8)
        .map((s) => s.query.trim())
    : [];

  return profile;
}

/* ---------- Scoring ---------- */

function positiveNorm(bucket, now) {
  const vals = {};
  let sumSq = 0;
  for (const [k, e] of Object.entries(bucket ?? {})) {
    const w = decayed(e, now);
    vals[k] = w;
    if (w > 0) sumSq += w * w;
  }
  return { vals, norm: Math.sqrt(sumSq) };
}

function deviceIsSpanish(context) {
  if (typeof context?.spanishDevice === 'boolean') return context.spanishDevice;
  try {
    const langs = typeof navigator !== 'undefined' ? [navigator.language, ...(navigator.languages ?? [])] : [];
    return langs.some((l) => /^es\b/i.test(String(l ?? '')));
  } catch {
    return false;
  }
}

function stableNoise(key, now) {
  // Exploración determinista: cambia una vez al día, estable durante la sesión.
  const s = `${key}|${Math.floor(now / DAY)}`;
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

/** Precalcula lo que no depende de la película (se reutiliza en rankMovies). */
function prepare(profile, context = {}) {
  const now = context.now ?? Date.now();
  const p = profile ?? emptyProfile();
  const genres = positiveNorm(p.genres, now);
  const decades = positiveNorm(p.decades, now);
  const quality = positiveNorm(p.quality, now);
  const lang = positiveNorm(p.lang, now);

  let mass = 0;
  for (const e of Object.values(p.movies ?? {})) {
    const w = decayed(e, now);
    if (w > 0) mass += w;
  }
  const confidence = 1 - Math.exp(-mass / 8);

  const latinoW = Math.max(0, lang.vals.latino ?? 0);
  const ytsW = Math.max(0, lang.vals.yts ?? 0);
  const latinoShare = latinoW + ytsW > 0 ? latinoW / (latinoW + ytsW) : 0.5;

  const maxDecade = Math.max(0, ...Object.values(decades.vals));
  let prefQuality = null;
  let prefQualityW = 0;
  for (const [q, w] of Object.entries(quality.vals)) {
    if (w > prefQualityW) {
      prefQuality = q;
      prefQualityW = w;
    }
  }

  // Películas "ancla" (vistas con gusto) para razones tipo "Porque viste X".
  const anchors = Object.values(p.movies ?? {})
    .map((m) => ({ ...m, eff: decayed(m, now) }))
    .filter((m) => m.eff >= 2.5 && !m.dismissed && m.title && (m.genres ?? []).length)
    .sort((a, b) => b.t - a.t)
    .slice(0, 12);

  const hashIndex = new Map();
  for (const [key, m] of Object.entries(p.movies ?? {})) {
    for (const h of m.hashes ?? []) hashIndex.set(h, key);
  }

  const searchTokens = (p.searches ?? []).map((q) => ({
    query: q,
    tokens: normTitle(q).split(' ').filter((t) => t.length > 2)
  }));

  return {
    now,
    profile: p,
    genres,
    decades,
    maxDecade,
    prefQuality,
    latinoShare,
    langMass: latinoW + ytsW,
    confidence,
    anchors,
    hashIndex,
    searchTokens,
    spanishDevice: deviceIsSpanish(context),
    year: new Date(now).getFullYear()
  };
}

function scoreWith(movie, prep) {
  const seeds = maxSeeds(movie);
  if (seeds <= 0) return { score: -Infinity, reason: '', excluded: true };

  const key = movieKey(movie);
  const genres = movieGenres(movie);
  const p = prep.profile;

  let own = p.movies?.[key];
  if (!own) {
    for (const h of movieHashes(movie)) {
      const k = prep.hashIndex.get(h);
      if (k) {
        own = p.movies[k];
        break;
      }
    }
  }

  /* Componentes base, todos en [0, 1] */
  const rating = Number(movie.rating) || 0;
  const R = rating > 0 ? Math.min(1, Math.max(0, (rating - 4) / 5)) : 0.45;
  const A = Math.min(1, Math.log10(1 + seeds) / Math.log10(1 + 500));
  const y = Number(movie.year);
  const Rc = y > 1900 ? Math.exp(-Math.max(0, prep.year - y) / 15) : 0.3;
  const spanish = isSpanishRelease(movie);

  /* Arranque en frío: calidad = rating × log(seeds) + idioma del dispositivo */
  let esBoost = 0;
  if (prep.spanishDevice) esBoost = spanish ? 0.12 : movie.title_es ? 0.03 : 0;
  const cold = 0.45 * R * (0.4 + 0.6 * A) + 0.35 * A + 0.12 * Rc + esBoost;

  /* Personalizado */
  let G = 0;
  let Gneg = 0;
  let topGenre = null;
  let topGenreW = 0;
  if (genres.length && prep.genres.norm > 0) {
    let dot = 0;
    for (const g of genres) {
      const w = prep.genres.vals[g] ?? 0;
      if (w > 0) {
        dot += w;
        if (w > topGenreW) {
          topGenreW = w;
          topGenre = g;
        }
      } else if (w < 0) {
        Gneg += -w;
      }
    }
    G = dot / (prep.genres.norm * Math.sqrt(genres.length));
    Gneg = Math.min(1, Gneg / (prep.genres.norm + 4));
  }

  const langPref = spanish ? prep.latinoShare : 1 - prep.latinoShare;
  const L = (langPref - 0.5) * 2 * Math.min(1, prep.langMass / 6);

  const dec = decadeOf(movie.year);
  const D = dec && prep.maxDecade > 0 ? Math.max(0, prep.decades.vals[dec] ?? 0) / prep.maxDecade : 0;

  const Q = prep.prefQuality && (movie.torrents ?? []).some((t) => t.quality === prep.prefQuality && t.seeds > 0) ? 1 : 0;

  let searchHit = null;
  if (prep.searchTokens.length) {
    const hay = ` ${normTitle(`${movie.title ?? ''} ${movie.title_es ?? ''}`)} `;
    for (const s of prep.searchTokens) {
      if (s.tokens.length && s.tokens.every((t) => hay.includes(` ${t}`))) {
        searchHit = s.query;
        break;
      }
    }
  }

  const novelty = genres.length && !genres.some((g) => (prep.genres.vals[g] ?? 0) > 0) ? 1 : 0;
  const explore = 0.025 * stableNoise(key, prep.now) + 0.03 * novelty;

  const personal =
    0.36 * G +
    0.12 * L +
    0.07 * D +
    0.04 * Q +
    0.15 * R * (0.4 + 0.6 * A) +
    0.16 * A +
    0.05 * Rc +
    esBoost * 0.5 +
    explore -
    0.25 * Gneg;

  const c = prep.confidence;
  let score = (1 - c) * cold + c * personal;

  /* Penalizaciones / ajustes */
  if (seeds < 3) score *= 0.6;
  if (searchHit) score += 0.1;
  let state = null;
  if (own) {
    if (own.dismissed) {
      score -= 1.5;
      state = 'dismissed';
    } else if (own.completed) {
      score -= 0.8;
      state = 'completed';
    } else if (own.inProgress || (own.max ?? 0) >= SIGNAL_WEIGHTS.play) {
      score -= 0.15; // ya está en "Seguir viendo"
      state = 'started';
    } else if ((own.max ?? 0) > 0) {
      score += 0.03; // la abrió pero no la vio: recordatorio suave
    }
  }

  return {
    score,
    excluded: false,
    reason: explain({ movie, prep, genres, topGenre, G, L, R, A, Rc, rating, spanish, searchHit, state, c, key }),
    _sim: { genres, source: spanish ? 'latino' : 'yts', decade: dec }
  };
}

function explain({ movie, prep, genres, topGenre, G, L, R, A, Rc, rating, spanish, searchHit, state, c, key }) {
  if (state === 'completed') return 'Ya la viste';
  if (state === 'started') return 'Sigue donde la dejaste';
  if (searchHit) return `Porque buscaste "${searchHit.slice(0, 28)}"`;

  if (c > 0.25) {
    if (G > 0.35 && genres.length) {
      const anchor = prep.anchors.find(
        (a) => movieKey({ title: a.title }) !== key && a.title !== displayName(movie) && a.genres.some((g) => genres.includes(g))
      );
      if (anchor && G > 0.5) return `Porque viste ${anchor.title.slice(0, 32)}`;
      if (topGenre) return `Te gusta ${genreLabel(topGenre)}`;
    }
    if (L > 0.4 && spanish) return 'Porque ves cine en español';
  }

  if (spanish && (prep.spanishDevice || L > 0.2)) return A > 0.6 ? 'Popular en español' : 'En español latino';
  if (rating >= 7.5 && R > 0) return `Muy valorada · ${rating.toFixed(1)}`;
  if (Rc > 0.9) return 'Estreno reciente';
  if (A > 0.75) return 'Popular ahora';
  if (movie.title_es && prep.spanishDevice) return 'Disponible con título en español';
  return 'Buena disponibilidad';
}

/** Puntúa una película. Devuelve { score, reason, excluded }. */
export function scoreMovie(movie, profile = getProfile(), context = {}) {
  const { score, reason, excluded } = scoreWith(movie, prepare(profile, context));
  return { score, reason, excluded };
}

/* ---------- Ranking con re-ranking MMR ---------- */

function similarity(a, b) {
  let jac = 0;
  if (a.genres.length && b.genres.length) {
    const setB = new Set(b.genres);
    const inter = a.genres.filter((g) => setB.has(g)).length;
    jac = inter / (a.genres.length + b.genres.length - inter);
  }
  return 0.7 * jac + 0.15 * (a.source === b.source ? 1 : 0) + 0.15 * (a.decade && a.decade === b.decade ? 1 : 0);
}

export function rankMovies(movies, { limit = 20, diversity = 0.3, profile, context = {} } = {}) {
  const prep = prepare(profile ?? getProfile({ now: context.now }), context);
  const seen = new Set();
  const scored = [];
  for (const movie of movies ?? []) {
    if (!movie) continue;
    const key = movieKey(movie);
    if (seen.has(key)) continue;
    seen.add(key);
    const r = scoreWith(movie, prep);
    if (r.excluded) continue;
    scored.push({ movie, ...r });
  }
  if (!scored.length) return [];

  scored.sort((a, b) => b.score - a.score);
  const hi = scored[0].score;
  const lo = scored[scored.length - 1].score;
  const span = hi - lo || 1;
  for (const s of scored) s.rel = (s.score - lo) / span;

  const lambda = 1 - Math.min(1, Math.max(0, diversity));
  const max = Math.min(limit ?? scored.length, scored.length);
  const picked = [];
  const pool = scored.slice();

  while (picked.length < max && pool.length) {
    let bestIdx = 0;
    let bestVal = -Infinity;
    for (let i = 0; i < pool.length; i += 1) {
      const cand = pool[i];
      let maxSim = 0;
      for (const p of picked) {
        const sim = similarity(cand._sim, p._sim);
        if (sim > maxSim) maxSim = sim;
      }
      const val = lambda * cand.rel - (1 - lambda) * maxSim;
      if (val > bestVal) {
        bestVal = val;
        bestIdx = i;
      }
    }
    picked.push(pool.splice(bestIdx, 1)[0]);
  }

  return picked.map((s) => ({ ...s.movie, _score: Math.round(s.score * 1000) / 1000, _reason: s.reason }));
}

/* ---------- Construcción de la fila ---------- */

function extractMovies(result) {
  if (Array.isArray(result)) return result;
  if (Array.isArray(result?.data?.movies)) return result.data.movies;
  if (Array.isArray(result?.movies)) return result.movies;
  return [];
}

function mergeMovie(a, b) {
  const torrents = [...(a.torrents ?? [])];
  const hashes = new Set(torrents.map((t) => t.hash));
  for (const t of b.torrents ?? []) if (!hashes.has(t.hash)) torrents.push(t);
  const genres = [...new Set([...(a.genres ?? []), ...(b.genres ?? [])])];
  return {
    ...b,
    ...a,
    title_es: a.title_es || b.title_es || null,
    medium_cover_image: a.medium_cover_image || b.medium_cover_image || null,
    rating: Number(a.rating) || Number(b.rating) || 0,
    genres: genres.length ? genres : a.genres ?? b.genres,
    torrents
  };
}

/**
 * fetchPage(page) -> movies[] | { data: { movies } } | Promise de lo anterior.
 * Las páginas que fallen se ignoran.
 */
export async function buildForYou(fetchPage, { pages = 2, limit = 20, diversity = 0.3, profile, context } = {}) {
  if (typeof fetchPage !== 'function') return [];
  const requests = [];
  for (let page = 1; page <= Math.max(1, pages); page += 1) {
    requests.push(Promise.resolve().then(() => fetchPage(page)));
  }
  const results = await Promise.allSettled(requests);
  const byKey = new Map();
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    for (const movie of extractMovies(r.value)) {
      if (!movie || typeof movie !== 'object') continue;
      const key = movieKey(movie);
      const prev = byKey.get(key);
      byKey.set(key, prev ? mergeMovie(prev, movie) : movie);
    }
  }
  return rankMovies([...byKey.values()], { limit, diversity, profile, context });
}

/* ---------- Render ---------- */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function renderForYouRow(containerEl, movies, { title = 'Para ti', onPick } = {}) {
  if (!containerEl) return;
  containerEl.textContent = '';
  const list = Array.isArray(movies) ? movies.filter(Boolean) : [];
  if (!list.length) {
    containerEl.hidden = true;
    containerEl.classList.add('hidden');
    return;
  }
  containerEl.hidden = false;
  containerEl.classList.remove('hidden');
  containerEl.classList.add('rec-row');
  containerEl.setAttribute('aria-label', title);

  const head = el('div', 'rec-row-head');
  head.appendChild(el('h2', 'rec-row-title', title));
  head.appendChild(el('span', 'rec-row-count', `${list.length} títulos`));
  containerEl.appendChild(head);

  const ul = el('ul', 'rec-row-list');
  ul.setAttribute('role', 'list');

  for (const movie of list) {
    const li = el('li', 'rec-item');
    const btn = el('button', 'rec-card');
    btn.type = 'button';
    const name = displayName(movie) || 'Sin título';
    btn.setAttribute('aria-label', `${name}${movie._reason ? `. ${movie._reason}` : ''}`);

    const poster = el('div', 'rec-poster');
    if (movie.medium_cover_image) {
      const img = el('img');
      img.src = movie.medium_cover_image;
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.addEventListener('error', () => {
        img.remove();
        poster.appendChild(el('span', 'rec-poster-fallback', name));
      });
      poster.appendChild(img);
    } else {
      poster.appendChild(el('span', 'rec-poster-fallback', name));
    }
    if (isSpanishRelease(movie)) poster.appendChild(el('span', 'rec-badge', 'ES'));
    const q = bestQuality(movie);
    if (q) poster.appendChild(el('span', 'rec-quality', q));
    btn.appendChild(poster);

    const body = el('div', 'rec-body');
    body.appendChild(el('p', 'rec-title', name));
    if (movie._reason) body.appendChild(el('p', 'rec-reason', movie._reason));
    const meta = [movie.year, Number(movie.rating) > 0 ? `★ ${movie.rating}` : null].filter(Boolean).join(' · ');
    if (meta) body.appendChild(el('p', 'rec-meta', meta));
    btn.appendChild(body);

    btn.addEventListener('click', () => {
      if (typeof onPick === 'function') onPick(movie);
    });
    li.appendChild(btn);
    ul.appendChild(li);
  }
  containerEl.appendChild(ul);
}
