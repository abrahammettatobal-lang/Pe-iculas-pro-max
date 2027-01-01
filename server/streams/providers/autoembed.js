// Provider Autoembed: JSON directo, el más limpio de los tres.
// Endpoint conocido: https://player.autoembed.cc/embed/movie/{imdb_id}
// Y una variante JSON: https://autoembed.cc/api/getlink/{imdb_id}

import { fetchJsonWithRetry, fetchTextWithRetry } from '../../http-util.js';

const JSON_HOSTS = ['https://autoembed.cc/api/getlink', 'https://player.autoembed.cc/api/getlink'];
const EMBED_HOSTS = ['https://player.autoembed.cc/embed/movie', 'https://autoembed.cc/embed/movie'];
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36';
const TIMEOUT = 8000;
const HOST_COOLDOWN_MS = 10 * 60 * 1000;

const hostState = new Map();
function healthy(url) {
  const st = hostState.get(url);
  return !st || Date.now() - st.failedAt > HOST_COOLDOWN_MS;
}
function mark(url, ok) {
  hostState.set(url, { failedAt: ok ? 0 : Date.now() });
}

function grab(text, regex) {
  const m = text.match(regex);
  return m ? m[1] : null;
}

/** Intenta la API JSON directa (la más estable cuando existe). */
async function tryJsonApi(imdbId) {
  for (const base of JSON_HOSTS) {
    if (!healthy(base)) continue;
    try {
      const url = `${base}/${encodeURIComponent(imdbId)}`;
      const data = await fetchJsonWithRetry(
        url,
        { headers: { 'User-Agent': USER_AGENT } },
        { timeout: TIMEOUT, retries: 1, backoff: 400, label: `autoembed ${new URL(base).hostname}` }
      );
      const m3u8 = data?.source || data?.url || data?.file || data?.sources?.[0]?.file;
      if (!m3u8) {
        mark(base, false);
        continue;
      }
      mark(base, true);
      const subs = Array.isArray(data?.tracks)
        ? data.tracks.map((t) => ({ url: t.file, label: t.label || 'sub', lang: /span|latino|esp/i.test(t.label || '') ? 'es' : 'en' }))
        : [];
      return { type: 'hls', url: m3u8, referer: base, quality: '1080p', lang: 'en', source: 'autoembed', subtitles: subs };
    } catch (err) {
      mark(base, false);
      console.warn(`[autoembed json] ${base}:`, err.message);
    }
  }
  return null;
}

/** Fallback: scraping del embed HTML. */
async function tryEmbed(imdbId) {
  for (const base of EMBED_HOSTS) {
    if (!healthy(base)) continue;
    try {
      const url = `${base}/${encodeURIComponent(imdbId)}`;
      const html = await fetchTextWithRetry(
        url,
        { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' } },
        { timeout: TIMEOUT, retries: 1, backoff: 400, label: `autoembed ${new URL(base).hostname}` }
      );
      if (!html) {
        mark(base, false);
        continue;
      }
      const m3u8 = grab(html, /file:\s*["']([^"']+\.m3u8[^"']*)["']/i)
        || grab(html, /["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/i);
      if (!m3u8) {
        mark(base, false);
        continue;
      }
      mark(base, true);
      return { type: 'hls', url: m3u8, referer: url, quality: '1080p', lang: 'en', source: 'autoembed', subtitles: [] };
    } catch (err) {
      mark(base, false);
      console.warn(`[autoembed embed] ${base}:`, err.message);
    }
  }
  return null;
}

export async function resolveAutoembed(imdbId) {
  if (!/^tt\d+$/i.test(imdbId)) return null;
  return (await tryJsonApi(imdbId)) || (await tryEmbed(imdbId));
}

export function isAutoembedEnabled() {
  return [...JSON_HOSTS, ...EMBED_HOSTS].some(healthy);
}

export const name = 'autoembed';
