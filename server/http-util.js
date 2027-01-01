// Utilidades HTTP compartidas: fetch con timeout + reintentos, parseo de Range,
// y pipe de streams que libera recursos cuando el cliente se desconecta.

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * fetch() con timeout por intento y reintentos con backoff exponencial + jitter.
 * Reintenta errores de red/timeout y estados 408/429/5xx. Devuelve la última Response
 * (aunque no sea ok) para que el llamador decida; lanza solo si todos los intentos fallan por red.
 *
 * @param {string} url
 * @param {RequestInit} [options]
 * @param {{ timeout?: number, retries?: number, backoff?: number, label?: string }} [cfg]
 */
export async function fetchWithRetry(url, options = {}, cfg = {}) {
  const { timeout = 10000, retries = 2, backoff = 400, label = 'fetch' } = cfg;
  let lastErr = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { ...options, signal: AbortSignal.timeout(timeout) });
      if (res.ok || !RETRYABLE_STATUS.has(res.status) || attempt === retries) return res;
      // Liberar el body antes de reintentar.
      res.body?.cancel?.().catch(() => {});
      lastErr = new Error(`HTTP ${res.status}`);
      const retryAfter = Number.parseInt(res.headers.get('retry-after') ?? '', 10);
      if (Number.isFinite(retryAfter) && retryAfter > 0 && retryAfter <= 5) {
        await sleep(retryAfter * 1000);
        continue;
      }
    } catch (err) {
      lastErr = err?.name === 'TimeoutError' ? new Error(`timeout ${timeout}ms`) : err;
      if (attempt === retries) break;
    }
    const delay = backoff * 2 ** attempt + Math.floor(Math.random() * backoff);
    await sleep(delay);
  }

  const err = new Error(`[${label}] ${lastErr?.message || 'fallo de red'}`);
  err.cause = lastErr;
  throw err;
}

/** fetchWithRetry + JSON. Devuelve null si la respuesta no es ok o no es JSON válido. */
export async function fetchJsonWithRetry(url, options = {}, cfg = {}) {
  const res = await fetchWithRetry(url, options, cfg);
  if (!res.ok) {
    res.body?.cancel?.().catch(() => {});
    return null;
  }
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * fetchWithRetry + texto plano (HTML, RSS/XML). Devuelve null si la respuesta no es ok.
 * Usado por fuentes que no exponen JSON (1337x, Nyaa RSS, TGX RSS).
 */
export async function fetchTextWithRetry(url, options = {}, cfg = {}) {
  const res = await fetchWithRetry(url, options, cfg);
  if (!res.ok) {
    res.body?.cancel?.().catch(() => {});
    return null;
  }
  return res.text();
}

/**
 * Parsea una cabecera Range de un solo rango (bytes=a-b, bytes=a-, bytes=-n).
 * @returns {{ start: number, end: number } | null | 'invalid'} null = sin Range; 'invalid' = 416.
 */
export function parseRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)(?:,.*)?$/.exec(String(header).trim());
  if (!match || size <= 0) return 'invalid';
  const [, startStr, endStr] = match;
  let start;
  let end;
  if (startStr === '' && endStr === '') return 'invalid';
  if (startStr === '') {
    // Sufijo: últimos N bytes.
    const suffix = Number.parseInt(endStr, 10);
    if (!suffix) return 'invalid';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number.parseInt(startStr, 10);
    end = endStr === '' ? size - 1 : Math.min(Number.parseInt(endStr, 10), size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= size || start > end) return 'invalid';
  return { start, end };
}

/**
 * Pipe de un ReadStream a la respuesta. Destruye el stream si el cliente cierra
 * y llama a onDone exactamente una vez (útil para contar streams activos).
 */
export function pipeToResponse(readStream, res, { label = 'stream', onDone } = {}) {
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    res.off('close', onClose);
    try {
      onDone?.();
    } catch {
      // ignore
    }
  };
  const onClose = () => {
    if (!readStream.destroyed) readStream.destroy();
    done();
  };

  res.on('close', onClose);
  readStream.on('error', (err) => {
    if (err?.message && !/premature close|destroyed/i.test(err.message)) {
      console.warn(`[${label}]`, err.message);
    }
    if (!res.headersSent) {
      res.status(500).json({ error: 'Error leyendo el archivo' });
    } else {
      res.destroy();
    }
    done();
  });
  readStream.on('end', done);
  readStream.pipe(res);
}
