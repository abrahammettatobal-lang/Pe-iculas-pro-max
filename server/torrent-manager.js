// Gestión centralizada de WebTorrent: cliente único, registro de torrents,
// límite de concurrencia, liberación por inactividad y contadores de streams.
//
// Pensado para que otros módulos (p. ej. server/downloads.js) puedan importar
// directamente de aquí sin dependencias circulares con index.js.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebTorrent from 'webtorrent';

export const isMobileRuntime = Boolean(process.env.DATADIR);

const envInt = (name, fallback) => {
  const n = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/** Máximo de torrents simultáneos (streams + descargas registradas). */
export const MAX_TORRENTS = envInt('MAX_TORRENTS', isMobileRuntime ? 2 : 4);
/** Minutos sin streams ni consultas antes de destruir un torrent no fijado. */
export const IDLE_MINUTES = envInt('TORRENT_IDLE_MINUTES', isMobileRuntime ? 10 : 20);
const IDLE_MS = IDLE_MINUTES * 60 * 1000;

function mobileLog(msg) {
  if (!isMobileRuntime) return;
  try {
    fs.appendFileSync(
      path.join(process.env.DATADIR || '.', 'boot.log'),
      `[${new Date().toISOString()}] ${msg}\n`
    );
  } catch {
    // ignore
  }
}

let client = null;

/** Devuelve el cliente WebTorrent único del proceso (lo crea en la primera llamada). */
export function getClient() {
  if (client && !client.destroyed) return client;
  client = new WebTorrent({
    tracker: true,
    dht: true,
    lsd: !isMobileRuntime,
    utp: false,
    webSeeds: true,
    natUpnp: false,
    natPmp: false,
    maxConns: isMobileRuntime ? 50 : 80
  });
  client.on('error', (err) => {
    console.error('[webtorrent]', err?.message || err);
    mobileLog(`WebTorrent error: ${err?.message || err}`);
  });
  return client;
}

/** Cliente actual sin crearlo (null si aún no existe). */
export function peekClient() {
  return client && !client.destroyed ? client : null;
}

/**
 * Carpeta para descargas persistentes (no la caché de streaming).
 * DOWNLOADS_DIR > DATADIR/downloads (Android) > ~/Downloads/PeniculasProMax (PC).
 * No se crea hasta que se llama con { create: true }.
 */
export function getDownloadsDir({ create = false } = {}) {
  const dir = process.env.DOWNLOADS_DIR
    || (isMobileRuntime
      ? path.join(process.env.DATADIR, 'downloads')
      : path.join(os.homedir(), 'Downloads', 'PeniculasProMax'));
  if (create) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Carpeta de almacenamiento temporal de los torrents en streaming. */
export function getStreamingDir() {
  return isMobileRuntime
    ? path.join(process.env.DATADIR, 'torrents')
    : path.join(os.tmpdir(), 'webtorrent');
}

/** hash -> torrent */
export const torrents = new Map();
/** hashes que se están añadiendo */
export const pending = new Set();
/** hash -> { lastActive: number, streams: number, pinned: boolean } */
const meta = new Map();
const releaseHooks = [];

function metaFor(hash) {
  const key = hash.toLowerCase();
  let m = meta.get(key);
  if (!m) {
    m = { lastActive: Date.now(), streams: 0, pinned: false };
    meta.set(key, m);
  }
  return m;
}

export function getTorrent(hash) {
  if (!hash) return null;
  const t = torrents.get(String(hash).toLowerCase()) ?? null;
  return t && !t.destroyed ? t : null;
}

/** Registra una función (hash) => void que se ejecuta al liberar un torrent. */
export function onTorrentReleased(fn) {
  releaseHooks.push(fn);
}

function runReleaseHooks(hash) {
  for (const fn of releaseHooks) {
    try {
      fn(hash);
    } catch (err) {
      console.warn('[torrent:release-hook]', err?.message || err);
    }
  }
}

/**
 * Registra un torrent ya añadido al cliente para que cuente en el límite,
 * reciba limpieza al cerrarse y pueda ser liberado por inactividad.
 * `pinned: true` lo protege del reaper y del desalojo (útil para descargas).
 */
export function registerTorrent(torrent, { pinned = false } = {}) {
  const hash = torrent.infoHash.toLowerCase();
  torrents.set(hash, torrent);
  pending.delete(hash);
  const m = metaFor(hash);
  m.lastActive = Date.now();
  if (pinned) m.pinned = true;

  torrent.once('close', () => {
    torrents.delete(hash);
    meta.delete(hash);
    pending.delete(hash);
    runReleaseHooks(hash);
  });
  return torrent;
}

export function touchTorrent(hash) {
  if (!hash) return;
  const key = String(hash).toLowerCase();
  if (!torrents.has(key)) return;
  metaFor(key).lastActive = Date.now();
}

export function setTorrentPinned(hash, pinned = true) {
  const key = String(hash).toLowerCase();
  if (!torrents.has(key) && !pinned) return;
  metaFor(key).pinned = Boolean(pinned);
}

/** Marca un stream activo; devuelve una función para cerrarlo (idempotente). */
export function openStream(hash) {
  const key = String(hash).toLowerCase();
  const m = metaFor(key);
  m.streams++;
  m.lastActive = Date.now();
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    const cur = meta.get(key);
    if (cur) {
      cur.streams = Math.max(0, cur.streams - 1);
      cur.lastActive = Date.now();
    }
  };
}

export function torrentActivity(hash) {
  const m = meta.get(String(hash).toLowerCase());
  return m ? { ...m, idleMs: Date.now() - m.lastActive } : null;
}

/**
 * Destruye un torrent y libera memoria/disco.
 * @param {string} hash
 * @param {{ keepFiles?: boolean }} [opts] keepFiles=true conserva los datos en disco.
 * @returns {Promise<boolean>} true si existía.
 */
export function destroyTorrent(hash, { keepFiles = false } = {}) {
  const key = String(hash).toLowerCase();
  const torrent = torrents.get(key);
  pending.delete(key);
  if (!torrent) return Promise.resolve(false);

  torrents.delete(key);
  meta.delete(key);
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      runReleaseHooks(key);
      resolve(true);
    };
    try {
      if (torrent.destroyed) {
        finish();
        return;
      }
      torrent.destroy({ destroyStore: !keepFiles }, (err) => {
        if (err) console.warn(`[torrent:destroy] ${key.slice(0, 8)}:`, err.message);
        finish();
      });
      // Por si el callback nunca llega (store colgado).
      setTimeout(finish, 5000).unref?.();
    } catch (err) {
      console.warn(`[torrent:destroy] ${key.slice(0, 8)}:`, err?.message || err);
      finish();
    }
  });
}

/**
 * Libera hueco para un torrent nuevo desalojando el menos usado recientemente
 * (primero los que no tienen streams activos; nunca los fijados).
 * @returns {Promise<boolean>} false si no se pudo liberar hueco.
 */
export async function ensureCapacity(incoming = 1) {
  const used = () => torrents.size + pending.size;
  while (used() + incoming > MAX_TORRENTS) {
    const candidates = [...torrents.keys()]
      .map((hash) => ({ hash, m: metaFor(hash) }))
      .filter(({ m }) => !m.pinned)
      .sort((a, b) => (a.m.streams > 0) - (b.m.streams > 0) || a.m.lastActive - b.m.lastActive);
    if (!candidates.length) return false;
    const victim = candidates[0].hash;
    console.log(`[torrent:cap] límite ${MAX_TORRENTS} alcanzado — liberando ${victim.slice(0, 8)}`);
    mobileLog(`Liberando torrent ${victim.slice(0, 8)} (límite ${MAX_TORRENTS})`);
    await destroyTorrent(victim);
  }
  return true;
}

let reaperTimer = null;

/** Inicia el temporizador que destruye torrents inactivos. */
export function startIdleReaper(intervalMs = 60 * 1000) {
  if (reaperTimer) return;
  reaperTimer = setInterval(() => {
    const now = Date.now();
    for (const [hash, torrent] of torrents) {
      if (torrent.destroyed) {
        torrents.delete(hash);
        meta.delete(hash);
        continue;
      }
      const m = metaFor(hash);
      if (m.pinned || m.streams > 0) continue;
      if (now - m.lastActive >= IDLE_MS) {
        console.log(`[torrent:idle] ${hash.slice(0, 8)} inactivo ${IDLE_MINUTES} min — liberando`);
        mobileLog(`Torrent ${hash.slice(0, 8)} liberado por inactividad`);
        destroyTorrent(hash).catch(() => {});
      }
    }
  }, intervalMs);
  reaperTimer.unref?.();
}

export function stopIdleReaper() {
  if (reaperTimer) clearInterval(reaperTimer);
  reaperTimer = null;
}

/** Destruye el cliente (apagado). */
export function destroyClient(cb) {
  stopIdleReaper();
  if (!client) {
    cb?.();
    return;
  }
  const c = client;
  client = null;
  try {
    c.destroy(() => cb?.());
  } catch {
    cb?.();
  }
}
