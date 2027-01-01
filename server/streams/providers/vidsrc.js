// Provider VidSrc: resuelve un imdb_id a una URL .m3u8 directa.
//
// Flujo:
//   1. GET https://vidsrc.xyz/embed/movie?imdb={id}  → HTML con iframe rcp
//   2. GET del iframe (data-hash extraído)           → HTML con src="/prorcp/..."
//   3. GET de /prorcp/...                            → HTML con "file":"<m3u8>"
//
// La web cambia cada 2–3 meses. Si deja de funcionar: abrir DevTools en el
// navegador al reproducir una peli en vidsrc.xyz y actualizar los selectores.

import { fetchTextWithRetry } from '../../http-util.js';

const HOSTS = ['https://vidsrc.xyz', 'https://vidsrc.to', 'https://vidsrc.me'];
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36';
const TIMEOUT = 8000;
const HOST_COOLDOWN_MS = 10 * 60 * 1000;

const hostState = new Map(HOSTS.map((h) => [h, { failedAt: 0 }]));

function healthyHosts() {
  const now = Date.now();
  return HOSTS.filter((h) => now - hostState.get(h).failedAt > HOST_COOLDOWN_MS);
}

function markHost(host, ok) {
  const st = hostState.get(host);
  if (!st) return;
  st.failedAt = ok ? 0 : Date.now();
}

/** Extrae el primer grupo de un regex en texto; null si no match. */
function grab(text, regex) {
  const m = text.match(regex);
  return m ? m[1] : null;
}

async function fetchHtml(url, referer) {
  return fetchTextWithRetry(
    url,
    {
      redirect: 'follow',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9,es;q=0.8',
        ...(referer ? { Referer: referer } : {})
      }
    },
    { timeout: TIMEOUT, retries: 1, backoff: 400, label: `vidsrc ${new URL(url).hostname}` }
  );
}

/** Intenta resolver el m3u8 desde un host concreto. */
async function resolveFromHost(host, imdbId) {
  // Paso 1: página embed
  const embedUrl = `${host}/embed/movie?imdb=${encodeURIComponent(imdbId)}`;
  const page = await fetchHtml(embedUrl);
  if (!page) return null;

  // El iframe rcp tiene un data-hash o un src a rcp/<hash>
  const iframeSrc = grab(page, /<iframe[^>]+src=["']([^"']*rcp[^"']*)["']/i)
    || grab(page, /data-hash=["']([a-zA-Z0-9]+)["']/i);
  if (!iframeSrc) return null;

  const rcpUrl = iframeSrc.startsWith('http')
    ? iframeSrc
    : iframeSrc.startsWith('/')
      ? `${host}${iframeSrc}`
      : `${host}/rcp/${iframeSrc}`;

  // Paso 2: página rcp → busca /prorcp/... o directamente src del player
  const rcpPage = await fetchHtml(rcpUrl, embedUrl);
  if (!rcpPage) return null;

  let playerUrl = grab(rcpPage, /src:\s*['"]([^'"]*\/prorcp\/[^'"]+)['"]/i)
    || grab(rcpPage, /<iframe[^>]+src=["']([^"']*prorcp[^"']*)["']/i)
    || grab(rcpPage, /src=["']([^"']*prorcp[^"']*)["']/i);
  if (playerUrl && !playerUrl.startsWith('http')) {
    playerUrl = playerUrl.startsWith('//') ? `https:${playerUrl}` : `${host}${playerUrl}`;
  }

  // Paso 3: página prorcp → el m3u8 vive en file:"..."
  const targetPage = playerUrl ? await fetchHtml(playerUrl, rcpUrl) : rcpPage;
  if (!targetPage) return null;

  const m3u8 = grab(targetPage, /file:\s*["']([^"']+\.m3u8[^"']*)["']/i)
    || grab(targetPage, /source\s+src=["']([^"']+\.m3u8[^"']*)["']/i)
    || grab(targetPage, /["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/i);

  if (!m3u8) return null;

  // Subtítulos opcionales: "tracks": [{ file, label, kind: "captions" }]
  const subs = [];
  const tracksBlock = grab(targetPage, /tracks\s*:\s*(\[[\s\S]*?\])/i);
  if (tracksBlock) {
    const re = /\{[^}]*file\s*:\s*["']([^"']+)["'][^}]*label\s*:\s*["']([^"']+)["'][^}]*\}/g;
    let mm;
    while ((mm = re.exec(tracksBlock))) {
      subs.push({ url: mm[1], label: mm[2], lang: guessLang(mm[2]) });
    }
  }

  return {
    type: 'hls',
    url: m3u8,
    referer: playerUrl || rcpUrl,
    quality: '1080p',
    lang: 'en',
    source: 'vidsrc',
    subtitles: subs
  };
}

function guessLang(label = '') {
  const s = label.toLowerCase();
  if (/spanish|espa|castell|latino/.test(s)) return 'es';
  if (/portug/.test(s)) return 'pt';
  if (/french/.test(s)) return 'fr';
  if (/german/.test(s)) return 'de';
  return 'en';
}

export async function resolveVidsrc(imdbId) {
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
      console.warn(`[vidsrc] ${host}:`, err.message);
    }
  }
  return null;
}

export function isVidsrcEnabled() {
  return healthyHosts().length > 0;
}

export const name = 'vidsrc';
