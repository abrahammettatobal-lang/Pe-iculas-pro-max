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

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      listener.remove();
      reject(new Error('Timeout del motor P2P'));
    }, timeoutMs);

    const listener = NodeJS.addListener('api-fetch-response', (event) => {
      const [id, status, bodyText, contentType] = event.args || [];
      if (id !== reqId) return;
      clearTimeout(timer);
      listener.remove();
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

    NodeJS.send({
      eventName: 'api-fetch',
      args: [reqId, method, normalizedPath, body]
    }).catch((err) => {
      clearTimeout(timer);
      listener.remove();
      reject(err);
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
    const timer = setTimeout(() => resolve(null), timeoutMs);
    NodeJS.addListener('server-ready', (event) => {
      const [payload] = event.args || [];
      if (!payload?.ok || !payload?.port) return;
      clearTimeout(timer);
      const base = `http://127.0.0.1:${payload.port}`;
      resolvedEmbeddedUrl = base;
      localStorage.setItem(EMBEDDED_SERVER_KEY, base);
      resolve(base);
    });
  });
}

export async function waitForDevBackend(timeoutMs = 20000) {
  if (!isWebBrowser()) return true;

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (res.ok) return true;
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
    const NodeJS = await getNodeJS();
    if (NodeJS) {
      await NodeJS.whenReady();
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

    backendReadyPromise = null;
    throw new Error('El motor P2P no respondió. Cierra la app por completo y ábrela de nuevo.');
  })();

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
