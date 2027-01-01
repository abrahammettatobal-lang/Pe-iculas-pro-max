// Embed.su — embed por imdb_id. Sin API key.

export const id = 'embedsu';
export const label = 'Embed.su';

const BASE = 'https://embed.su/embed/movie';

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
