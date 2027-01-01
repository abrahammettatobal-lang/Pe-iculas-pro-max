// VidSrc (vidsrc.xyz) — embed por imdb_id. Sin API key.
// Devuelve un iframe HTML que autoresuelve la película.

export const id = 'vidsrc-xyz';
export const label = 'VidSrc';

const BASE = 'https://vidsrc.xyz/embed/movie';

export function resolve(imdbId) {
  if (!/^tt\d{5,10}$/i.test(imdbId)) return null;
  return {
    provider: id,
    label,
    url: `${BASE}/${imdbId}`,
    kind: 'embed',
    lang: 'multi',
    quality: 'auto'
  };
}
