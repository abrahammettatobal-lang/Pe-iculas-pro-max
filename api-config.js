import { Capacitor } from '@capacitor/core';

const STORAGE_KEY = 'peniculas_server_url';
const EMBEDDED_SERVER_KEY = 'peniculas_embedded_server';

const LOCAL_SERVER_CANDIDATES = [
  'http://127.0.0.1:3001',
  'http://localhost:3001'
];

let resolvedEmbeddedUrl = null;
let nodeJsPlugin = null;

/** Vite dev / preview en PC — nunca tratar como APK Android */
function isViteDevSession() {
  return typeof import.meta !== 'undefined' && Boolean(import.meta.env?.DEV);
}

/** Navegador normal (Chrome, Firefox, Edge) sirviendo la web app */
export function isWebBrowser() {
  if (isViteDevSession()) return true;
  if (typeof window === 'undefined') return false;

  const platform = Capacitor.getPlatform();
  if (platform === 'web') return true;
  // APK: el WebView sirve desde http://localhost (sin puerto); no es un navegador de PC
  if (Capacitor.isNativePlatform()) return false;

  const { hostname, port, protocol } = window.location;
  if (protocol === 'file:') return true;
  if (hostname === 'localhost' || hostname === '127.0.0.1') {
    // Vite, preview o express en PC — no es WebView de Android
    return port === '5173' || port === '5174' || port === '5175' || port === '4173' || port === '3001' || port === '';
  }
  return false;
}

export function isNativeApp() {
  if (isWebBrowser()) return false;
  return Capacitor.isNativePlatform();
}

export function isStandaloneApp() {
  return isNativeApp();
}

export function isDevBrowser() {
  return isWebBrowser();
}

export function getRuntimeMode() {
  if (isViteDevSession()) return 'vite-dev';
  if (Capacitor.getPlatform() === 'web') return 'web';
  return Capacitor.getPlatform();
}

async function getNodeJS() {
  if (!isNativeApp()) return null;
  const platform = Capacitor.getPlatform();
  if (platform !== 'android' && platform !== 'ios') return null;

  if (!nodeJsPlugin) {
    const mod = await import('capacitor-nodejs');
    nodeJsPlugin = mod.NodeJS;
  }
  return nodeJsPlugin;
}

function getSavedEmbeddedUrl() {
  return (localStorage.getItem(EMBEDDED_SERVER_KEY) || '').trim().replace(/\/+$/, '');
}

export function getServerUrl() {
  if (isWebBrowser()) return '';
  const saved = (localStorage.getItem(STORAGE_KEY) || '').trim().replace(/\/+$/, '');
  return saved || resolvedEmbeddedUrl || getSavedEmbeddedUrl() || LOCAL_SERVER_CANDIDATES[0];
}

export function setServerUrl(url) {
  const clean = (url || '').trim().replace(/\/+$/, '');
  if (clean) localStorage.setItem(STORAGE_KEY, clean);
  else localStorage.removeItem(STORAGE_KEY);
}

export function apiUrl(path) {
  if (/^https?:\/\//i.test(path)) return path;
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const base = getServerUrl();
  return base ? `${base}${normalized}` : normalized;
}

export function needsServerSetup() {
  return false;
}

export function normalizeServerInput(raw) {
  let url = (raw || '').trim();
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
  return url.replace(/\/+$/, '');
}

async function probeHealth(base, timeoutMs = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/api/health`, {
      cache: 'no-store',
      signal: controller.signal,
      headers: { Accept: 'application/json' }
    });
    if (!res.ok) return null;
    await res.json().catch(() => null);
    return base;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Quita un listener de capacitor-nodejs (addListener devuelve una Promise del handle). */
function releaseNodeListener(NodeJS, handlePromise) {
  Promise.resolve(handlePromise)
    .then((handle) => {
      if (!handle) return undefined;
      if (typeof NodeJS?.removeListener === 'function') return NodeJS.removeListener(handle);
      return handle.remove?.();
    })
    .catch(() => {});
}

async function bridgeApiFetch(path, options = {}) {
  const NodeJS = await getNodeJS();
  if (!NodeJS) throw new Error('Bridge Node.js no disponible');

  const reqId = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  const method = (options.method || 'GET').toUpperCase();
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const body =
    options.body && method !== 'GET' && method !== 'HEAD'
      ? typeof options.body === 'string'
        ? options.body
        : JSON.stringify(options.body)
      : '';
  const timeoutMs = options.timeoutMs ?? 120000;
  const signal = options.signal;

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let listener = null;
    let timer = null;

    const finish = () => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
      releaseNodeListener(NodeJS, listener);
      return true;
    };

    function onAbort() {
      if (finish()) reject(new DOMException('Aborted', 'AbortError'));
    }

    timer = setTimeout(() => {
      if (finish()) reject(new Error('Timeout del motor P2P'));
    }, timeoutMs);
    signal?.addEventListener?.('abort', onAbort, { once: true });

    try {
      listener = NodeJS.addListener('api-fetch-response', (event) => {
        const [id, status, bodyText, contentType] = event.args || [];
        if (id !== reqId) return;
        if (!finish()) return;
        resolve({
          ok: status >= 200 && status < 300,
          status,
          headers: new Headers({ 'Content-Type': contentType || 'application/json' }),
          async json() {
            return JSON.parse(bodyText || '{}');
          },
          async text() {
            return bodyText || '';
          },
          async arrayBuffer() {
            return new TextEncoder().encode(bodyText || '').buffer;
          }
        });
      });
    } catch (err) {
      if (finish()) reject(err);
      return;
    }

    Promise.resolve(
      NodeJS.send({
        eventName: 'api-fetch',
        args: [reqId, method, normalizedPath, body]
      })
    ).catch((err) => {
      if (finish()) reject(err);
    });
  });
}

async function probeBridgeHealth(timeoutMs = 5000) {
  try {
    const res = await bridgeApiFetch('/api/health', { timeoutMs });
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.port) {
      const base = `http://127.0.0.1:${data.port}`;
      resolvedEmbeddedUrl = base;
      localStorage.setItem(EMBEDDED_SERVER_KEY, base);
      return base;
    }
    return getServerUrl() || LOCAL_SERVER_CANDIDATES[0];
  } catch {
    return null;
  }
}

async function waitForServerPort(timeoutMs = 30000) {
  const NodeJS = await getNodeJS();
  if (!NodeJS) return null;

  return new Promise((resolve) => {
    let listener = null;
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      // Antes el listener 'server-ready' nunca se quitaba (fuga en cada arranque/reintento)
      releaseNodeListener(NodeJS, listener);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      listener = NodeJS.addListener('server-ready', (event) => {
        const [payload] = event.args || [];
        if (!payload?.ok || !payload?.port) return;
        const base = `http://127.0.0.1:${payload.port}`;
        resolvedEmbeddedUrl = base;
        localStorage.setItem(EMBEDDED_SERVER_KEY, base);
        finish(base);
      });
    } catch {
      finish(null);
    }
  });
}

let lastHealthyAt = 0;
const HEALTH_TTL_MS = 30000;

/** Olvida el último "servidor OK" (tras un fallo de red) para volver a comprobarlo. */
export function markBackendUnhealthy() {
  lastHealthyAt = 0;
}

export async function waitForDevBackend(timeoutMs = 20000) {
  if (!isWebBrowser()) return true;
  // Antes se pedía /api/health antes de CADA llamada (el doble de peticiones).
  if (Date.now() - lastHealthyAt < HEALTH_TTL_MS) return true;

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (res.ok) {
        lastHealthyAt = Date.now();
        return true;
      }
    } catch {
      // servidor aún arrancando
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

let backendReadyPromise = null;

export function ensureMobileBackend(timeoutMs = 60000, onProgress) {
  if (!isNativeApp()) return Promise.resolve();

  if (backendReadyPromise) return backendReadyPromise;

  backendReadyPromise = (async () => {
    const NodeJS = await getNodeJS().catch(() => null);
    if (NodeJS) {
      // whenReady() puede no resolverse nunca si el runtime Node falla: no bloquear para siempre
      await Promise.race([
        Promise.resolve(NodeJS.whenReady()).catch(() => {}),
        new Promise((r) => setTimeout(r, Math.min(timeoutMs, 30000)))
      ]);
    }

    const portWait = waitForServerPort(Math.min(timeoutMs, 45000));
    const saved = getSavedEmbeddedUrl();
    const candidates = saved
      ? [saved, ...LOCAL_SERVER_CANDIDATES.filter((u) => u !== saved)]
      : LOCAL_SERVER_CANDIDATES;

    const deadline = Date.now() + timeoutMs;
    let attempt = 0;

    while (Date.now() < deadline) {
      attempt += 1;
      onProgress?.(attempt);

      const fromBridgePort = resolvedEmbeddedUrl || (await Promise.race([
        portWait,
        new Promise((r) => setTimeout(() => r(null), 100))
      ]));

      if (fromBridgePort && (await probeHealth(fromBridgePort, 3000))) {
        return fromBridgePort;
      }

      const bridgeBase = await probeBridgeHealth(5000);
      if (bridgeBase) {
        return bridgeBase;
      }

      for (const base of candidates) {
        const ok = await probeHealth(base);
        if (ok) {
          resolvedEmbeddedUrl = ok;
          localStorage.setItem(EMBEDDED_SERVER_KEY, ok);
          return ok;
        }
      }

      await new Promise((r) => setTimeout(r, 800));
    }

    throw new Error('El motor P2P no respondió. Cierra la app por completo y ábrela de nuevo.');
  })();

  // Si falla por cualquier motivo, permitir reintentar en la próxima llamada
  const current = backendReadyPromise;
  current.catch(() => {
    if (backendReadyPromise === current) backendReadyPromise = null;
  });

  return backendReadyPromise;
}

export async function appApiFetch(path, options = {}) {
  const isAbsolute = /^https?:\/\//i.test(path);
  const target = isAbsolute ? path : apiUrl(path);

  if (isWebBrowser()) {
    const controller = new AbortController();
    const timeoutMs = options.timeoutMs ?? 20000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(target, {
        ...options,
        signal: options.signal ?? controller.signal,
        cache: options.cache ?? 'no-store'
      });
    } finally {
      clearTimeout(timer);
    }
  }

  if (isNativeApp() && !isAbsolute) {
    try {
      return await bridgeApiFetch(path, options);
    } catch {
      // fallback HTTP en Android
    }
  }

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 120000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(target, {
      ...options,
      signal: options.signal ?? controller.signal,
      cache: options.cache ?? 'no-store'
    });
  } finally {
    clearTimeout(timer);
  }
}
