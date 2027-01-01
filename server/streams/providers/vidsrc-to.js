// VidSrc Pro (vidsrc.to) — embed por imdb_id. Sin API key.
// Backup de la familia vidsrc.

export const id = 'vidsrc-to';
export const label = 'VidSrc Pro';

const BASE = 'https://vidsrc.to/embed/movie';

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
