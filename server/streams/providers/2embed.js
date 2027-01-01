// 2Embed (2embed.cc) — embed por imdb_id. Sin API key.

export const id = '2embed';
export const label = '2Embed';

const BASE = 'https://www.2embed.cc/embed';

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
