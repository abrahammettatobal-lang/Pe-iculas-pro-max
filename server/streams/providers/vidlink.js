// VidLink (vidlink.pro) — embed por imdb_id. Sin API key. Suele traer pista latino.

export const id = 'vidlink';
export const label = 'VidLink';

const BASE = 'https://vidlink.pro/movie';

export function resolve(imdbId) {
  if (!/^tt\d{5,10}$/i.test(imdbId)) return null;
  return {
    provider: id,
    label,
    url: `${BASE}/${imdbId}`,
    kind: 'embed',
    lang: 'es',
    quality: 'auto'
  };
}
