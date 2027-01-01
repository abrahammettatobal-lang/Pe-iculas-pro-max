// SuperEmbed (multiembed.mov) — embed por imdb_id. Sin API key (modo público).

export const id = 'superembed';
export const label = 'SuperEmbed';

const BASE = 'https://multiembed.mov';

export function resolve(imdbId) {
  if (!/^tt\d{5,10}$/i.test(imdbId)) return null;
  return {
    provider: id,
    label,
    url: `${BASE}/?video_id=${encodeURIComponent(imdbId)}`,
    kind: 'embed',
    lang: 'multi',
    quality: 'auto'
  };
}
