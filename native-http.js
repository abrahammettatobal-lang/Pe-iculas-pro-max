import { Capacitor, CapacitorHttp } from '@capacitor/core';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function isEmbeddedServerUrl(url) {
  try {
    const u = new URL(String(url));
    const port = u.port || (u.protocol === 'https:' ? '443' : '80');
    return LOCAL_HOSTS.has(u.hostname) && port === '3001';
  } catch {
    return false;
  }
}

function decodeBody(result, responseType) {
  const body = result.data;
  if (responseType === 'arraybuffer') {
    if (body instanceof ArrayBuffer) return body;
    if (body instanceof Uint8Array) return body.buffer;
    if (typeof body === 'string') {
      const binary = atob(body);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return bytes.buffer;
    }
  }
  return body ?? '';
}

function toFetchResponse(result, responseType) {
  const body = decodeBody(result, responseType);
  const headers = new Headers(result.headers || {});

  return {
    ok: result.status >= 200 && result.status < 300,
    status: result.status,
    headers,
    async json() {
      if (typeof body === 'object' && body !== null && !(body instanceof ArrayBuffer)) return body;
      const text = typeof body === 'string' ? body : new TextDecoder().decode(new Uint8Array(body));
      return JSON.parse(text || '{}');
    },
    async text() {
      if (typeof body === 'string') return body;
      if (body instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(body));
      return JSON.stringify(body ?? '');
    },
    async arrayBuffer() {
      if (body instanceof ArrayBuffer) return body;
      if (typeof body === 'string') return new TextEncoder().encode(body).buffer;
      return new TextEncoder().encode(JSON.stringify(body ?? '')).buffer;
    }
  };
}

async function capacitorHttpFetch(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const headers = {};
  if (options.headers) {
    if (options.headers instanceof Headers) {
      options.headers.forEach((value, key) => {
        headers[key] = value;
      });
    } else {
      Object.assign(headers, options.headers);
    }
  }

  const accept = (headers.Accept || headers.accept || '').toLowerCase();
  const responseType = options.responseType ||
    (accept.includes('json') || accept.includes('javascript') ? 'json' : 'text');

  const request = {
    url: String(url),
    method,
    headers,
    responseType,
    connectTimeout: 30000,
    readTimeout: 120000
  };

  if (options.body && method !== 'GET' && method !== 'HEAD') {
    request.data = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
  }

  const result = await CapacitorHttp.request(request);
  return toFetchResponse(result, responseType);
}

/**
 * En Android/iOS:
 * - Servidor local (127.0.0.1:3001): fetch del WebView (CapacitorHttp rompe con "Unexpected end of stream").
 * - URLs externas: CapacitorHttp nativo.
 */
export async function nativeFetch(url, options = {}) {
  if (!Capacitor.isNativePlatform()) {
    return fetch(url, options);
  }

  if (isEmbeddedServerUrl(url)) {
    return fetch(String(url), { ...options, cache: options.cache ?? 'no-store' });
  }

  return capacitorHttpFetch(url, options);
}
