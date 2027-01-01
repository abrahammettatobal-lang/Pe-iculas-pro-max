// Resolver unificado de streams HTTP directos por imdb_id.
// Segunda vía de reproducción hermana de `server/sources/` (torrents).
// Cada provider vive en `./providers/` y expone { id, label, resolve(imdbId, opts) }.

import { TtlCache } from '../cache.js';
import * as vidsrcXyz from './providers/vidsrc-xyz.js';
import * as vidsrcTo from './providers/vidsrc-to.js';
import * as vidlink from './providers/vidlink.js';
import * as twoEmbed from './providers/2embed.js';
import * as autoembed from './providers/autoembed.js';
import * as smashystream from './providers/smashystream.js';
import * as superembed from './providers/superembed.js';
import * as embedsu from './providers/embedsu.js';

const ALL_PROVIDERS = {
  [vidsrcXyz.id]: vidsrcXyz,
  [vidlink.id]: vidlink,
  [vidsrcTo.id]: vidsrcTo,
  [twoEmbed.id]: twoEmbed,
  [autoembed.id]: autoembed,
  [smashystream.id]: smashystream,
  [superembed.id]: superembed,
  [embedsu.id]: embedsu
};

// Orden por defecto: fiabilidad y soporte latino primero. Sobreescribible con env.
const DEFAULT_ORDER = [
  vidsrcXyz.id,
  vidlink.id,
  embedsu.id,
  autoembed.id,
  vidsrcTo.id,
  smashystream.id,
  twoEmbed.id,
  superembed.id
];

function enabledProviders() {
  const raw = (process.env.PPM_STREAM_PROVIDERS || '').trim();
  const order = raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : DEFAULT_ORDER;
  return order.map((id) => ALL_PROVIDERS[id]).filter(Boolean);
}

const KIND_RANK = { mp4: 0, hls: 1, embed: 2 };
const streamCache = new TtlCache({ ttlMs: 2 * 60 * 1000, maxEntries: 200 });

/**
 * Normaliza un IMDb id aceptando "tt1234567" o "1234567".
 * @returns {string|null}
 */
function normalizeImdbId(raw) {
  if (!raw) return null;
  const s = String(raw).trim().toLowerCase();
  if (/^tt\d{5,10}$/.test(s)) return s;
  if (/^\d{5,10}$/.test(s)) return `tt${s}`;
  return null;
}

async function withTimeout(promise, ms, label) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(() => promise),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timeout ${ms}ms (${label})`)), ms);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Devuelve las URLs de stream candidatas para un imdb_id.
 * No hace HEAD: los providers embed suelen rechazarlo y el iframe del front
 * ya detecta fallos por `onerror`/timeout.
 *
 * @param {string} imdbRaw
 * @param {{ timeoutMs?: number, preferLang?: 'es'|'en'|'multi' }} [opts]
 * @returns {Promise<{ status: 'ok'|'empty'|'error', streams: object[], tried: string[] }>}
 */
export async function resolveStreams(imdbRaw, opts = {}) {
  const imdbId = normalizeImdbId(imdbRaw);
  if (!imdbId) return { status: 'error', streams: [], tried: [] };

  const { timeoutMs = 4000, preferLang } = opts;
  const cacheKey = `${imdbId}:${preferLang ?? ''}`;
  const cached = streamCache.get(cacheKey);
  if (cached) return cached;

  const providers = enabledProviders();
  const tried = providers.map((p) => p.id);

  const results = await Promise.allSettled(
    providers.map(async (p) => {
      try {
        return await withTimeout(p.resolve(imdbId, opts), timeoutMs, p.id);
      } catch (err) {
        console.warn(`[streams:${p.id}]`, err?.message || err);
        return null;
      }
    })
  );

  const streams = [];
  results.forEach((r, i) => {
    if (r.status !== 'fulfilled' || !r.value) return;
    const stream = r.value;
    streams.push({
      ...stream,
      provider: stream.provider ?? providers[i].id,
      label: stream.label ?? providers[i].label
    });
  });

  streams.sort((a, b) => {
    const rankA = KIND_RANK[a.kind] ?? 9;
    const rankB = KIND_RANK[b.kind] ?? 9;
    if (rankA !== rankB) return rankA - rankB;
    if (preferLang && a.lang !== b.lang) {
      if (a.lang === preferLang) return -1;
      if (b.lang === preferLang) return 1;
    }
    return tried.indexOf(a.provider) - tried.indexOf(b.provider);
  });

  const payload = {
    status: streams.length ? 'ok' : 'empty',
    streams,
    tried
  };
  if (streams.length) streamCache.set(cacheKey, payload);
  return payload;
}

export function clearStreamCache() {
  streamCache.clear();
}
