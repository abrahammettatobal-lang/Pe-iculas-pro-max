// Caché en memoria con TTL y límite de entradas (LRU por orden de inserción del Map).

export class TtlCache {
  /**
   * @param {{ ttlMs?: number, maxEntries?: number }} [opts]
   */
  constructor({ ttlMs = 10 * 60 * 1000, maxEntries = 100 } = {}) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.map = new Map();
    this.inflight = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  get(key) {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (entry.expires <= Date.now()) {
      this.map.delete(key);
      return undefined;
    }
    // Refrescar posición LRU.
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key, value, ttlMs = this.ttlMs) {
    this.map.delete(key);
    this.map.set(key, { value, expires: Date.now() + ttlMs });
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
  }

  delete(key) {
    this.map.delete(key);
  }

  clear() {
    this.map.clear();
  }

  prune() {
    const now = Date.now();
    for (const [key, entry] of this.map) {
      if (entry.expires <= now) this.map.delete(key);
    }
  }

  get size() {
    return this.map.size;
  }

  /**
   * Devuelve el valor cacheado o lo calcula una sola vez (deduplica peticiones concurrentes).
   * `shouldCache(value)` permite no guardar resultados vacíos / fallidos.
   */
  async wrap(key, producer, { ttlMs = this.ttlMs, shouldCache = (v) => v != null } = {}) {
    const cached = this.get(key);
    if (cached !== undefined) {
      this.hits++;
      return cached;
    }
    this.misses++;
    if (this.inflight.has(key)) return this.inflight.get(key);

    const promise = (async () => {
      try {
        const value = await producer();
        if (shouldCache(value)) this.set(key, value, ttlMs);
        return value;
      } finally {
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, promise);
    return promise;
  }
}
