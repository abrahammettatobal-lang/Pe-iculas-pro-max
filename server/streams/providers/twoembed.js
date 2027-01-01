// Provider 2Embed: resuelve imdb_id a .m3u8 vía https://www.2embed.cc.
// Flujo muy similar a vidsrc: embed → iframe con servidor → m3u8.

import { fetchTextWithRetry } from '../../http-util.js';

const HOSTS = ['https://www.2embed.cc', 'https://2embed.cc'];
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36';
const TIMEOUT = 8000;
const HOST_COOLDOWN_MS = 10 * 60 * 1000;

const hostState = new Map(HOSTS.map((h) => [h, { failedAt: 0 }]));

function healthyHosts() {
  const now = Date.now();
  return HOSTS.filter((h) => now - hostState.get(h).failedAt > HOST_COOLDOWN_MS);
}
function markHost(h, ok) {
  const st = hostState.get(h);
  if (!st) return;
  st.failedAt = ok ? 0 : Date.now();
}

async function fetchHtml(url, referer) {
  return fetchTextWithRetry(
    url,
    {
      redirect: 'follow',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml',
        ...(referer ? { Referer: referer } : {})
      }
    },
    { timeout: TIMEOUT, retries: 1, backoff: 400, label: `2embed ${new URL(url).hostname}` }
  );
}

function grab(text, regex) {
  const m = text.match(regex);
  return m ? m[1] : null;
}

async function resolveFromHost(host, imdbId) {
  const embedUrl = `${host}/embed/${encodeURIComponent(imdbId)}`;
  const page = await fetchHtml(embedUrl);
  if (!page) return null;

  // 2embed monta players embed-dentro-de-embed. Buscar el primer iframe de servidor.
  const serverIframe = grab(page, /<iframe[^>]+src=["']([^"']+(?:server|player|swish|upstream)[^"']*)["']/i)
    || grab(page, /<iframe[^>]+data-src=["']([^"']+)["']/i)
    || grab(page, /<iframe[^>]+src=["']([^"']+)["']/i);
  if (!serverIframe) return null;

  const playerUrl = serverIframe.startsWith('http')
    ? serverIframe
    : serverIframe.startsWith('//') ? `https:${serverIframe}` : `${host}${serverIframe}`;

  const playerPage = await fetchHtml(playerUrl, embedUrl);
  if (!playerPage) return null;

  const m3u8 = grab(playerPage, /file:\s*["']([^"']+\.m3u8[^"']*)["']/i)
    || grab(playerPage, /["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/i);
  if (!m3u8) return null;

  return {
    type: 'hls',
    url: m3u8,
    referer: playerUrl,
    quality: '1080p',
    lang: 'en',
    source: '2embed',
    subtitles: []
  };
}

export async function resolveTwoembed(imdbId) {
  if (!/^tt\d+$/i.test(imdbId)) return null;
  for (const host of healthyHosts()) {
    try {
      const res = await resolveFromHost(host, imdbId);
      if (res) {
        markHost(host, true);
        return res;
      }
      markHost(host, false);
    } catch (err) {
      markHost(host, false);
      console.warn(`[2embed] ${host}:`, err.message);
    }
  }
  return null;
}

export function isTwoembedEnabled() {
  return healthyHosts().length > 0;
}

export const name = '2embed';
