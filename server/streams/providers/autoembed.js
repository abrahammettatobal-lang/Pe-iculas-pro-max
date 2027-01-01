// AutoEmbed (autoembed.cc) — embed por imdb_id. Sin API key.

export const id = 'autoembed';
export const label = 'AutoEmbed';

const BASE = 'https://player.autoembed.cc/embed/movie';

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
