// SmashyStream (embed.smashystream.com) — embed por imdb_id. Sin API key.

export const id = 'smashystream';
export const label = 'SmashyStream';

const BASE = 'https://embed.smashystream.com/playere.php';

export function resolve(imdbId) {
  if (!/^tt\d{5,10}$/i.test(imdbId)) return null;
  return {
    provider: id,
    label,
    url: `${BASE}?imdb=${encodeURIComponent(imdbId)}`,
    kind: 'embed',
    lang: 'multi',
    quality: 'auto'
  };
}
