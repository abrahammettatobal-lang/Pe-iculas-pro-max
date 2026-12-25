/**
 * Mi lista (favoritos) y ajustes del usuario — todo en localStorage.
 *
 *   'ppm_favorites' : [{ key, movie, addedAt }]  (más reciente primero, máx. 300)
 *   'ppm_settings'  : { quality: 'auto'|'2160p'|'1080p'|'720p', lang: 'auto'|'es'|'en' }
 */

const FAV_KEY = 'ppm_favorites';
const SETTINGS_KEY = 'ppm_settings';
const MAX_FAVS = 300;

const DEFAULT_SETTINGS = { quality: 'auto', lang: 'auto', sound: 'on', subs: 'auto' };

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const val = JSON.parse(raw);
    return val ?? fallback;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // almacenamiento lleno o bloqueado: ignorar
  }
}

export function movieId(movie) {
  if (!movie) return '';
  if (movie.imdb_code) return String(movie.imdb_code).toLowerCase();
  const title = String(movie.title_es || movie.title || '').toLowerCase().trim();
  return `${title}|${movie.year ?? ''}`;
}

/** Copia ligera de la película (sin campos internos ni datos enormes). */
function snapshot(movie) {
  const {
    title, title_es, year, rating, genres, source, imdb_code, medium_cover_image, runtime, torrents
  } = movie;
  return {
    title, title_es, year, rating, genres, source, imdb_code, medium_cover_image, runtime,
    torrents: (torrents || []).map((t) => ({
      quality: t.quality, seeds: t.seeds, peers: t.peers, size: t.size, type: t.type,
      audio_channels: t.audio_channels, video_codec: t.video_codec, hash: t.hash
    }))
  };
}

export function getFavorites() {
  const list = read(FAV_KEY, []);
  return Array.isArray(list) ? list : [];
}

export function isFavorite(movie) {
  const id = movieId(movie);
  return Boolean(id) && getFavorites().some((f) => f.key === id);
}

/** Alterna favorito; devuelve el nuevo estado (true = en Mi lista). */
export function toggleFavorite(movie) {
  const id = movieId(movie);
  if (!id) return false;
  const list = getFavorites();
  const idx = list.findIndex((f) => f.key === id);
  let added;
  if (idx >= 0) {
    list.splice(idx, 1);
    added = false;
  } else {
    list.unshift({ key: id, movie: snapshot(movie), addedAt: Date.now() });
    added = true;
  }
  write(FAV_KEY, list.slice(0, MAX_FAVS));
  window.dispatchEvent(new CustomEvent('ppm:favorites-changed', { detail: { key: id, added } }));
  return added;
}

export function clearFavorites() {
  write(FAV_KEY, []);
  window.dispatchEvent(new CustomEvent('ppm:favorites-changed', { detail: { cleared: true } }));
}

export function getSettings() {
  const s = read(SETTINGS_KEY, {});
  return { ...DEFAULT_SETTINGS, ...(s && typeof s === 'object' ? s : {}) };
}

export function setSettings(patch) {
  const next = { ...getSettings(), ...patch };
  write(SETTINGS_KEY, next);
  window.dispatchEvent(new CustomEvent('ppm:settings-changed', { detail: next }));
  return next;
}
