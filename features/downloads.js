/**
 * Descargas offline — cliente, botón "Descargar" y pantalla "Descargas".
 * Sin framework. Estilos en styles/downloads.css.
 *
 *   import { createDownloadsClient, renderDownloadButton, renderDownloadsView, playDownload } from './features/downloads.js';
 *   const downloads = createDownloadsClient({
 *     fetchJson: (p) => app.fetchJson(p),          // GET JSON
 *     apiFetch: (p, o) => appApiFetch(p, o),        // POST/DELETE (bridge o HTTP)
 *     apiUrl                                        // para <video src> e imágenes
 *   });
 */
import { attachResume } from './resume.js';
import { trackVideoSession } from './session-extras.js';


const ICONS = {
  download: '<path d="M12 4v11M7 10.5l5 5 5-5M5 19.5h14"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  pause: '<path d="M9 5.5v13M15 5.5v13"/>',
  play: '<path d="M8 5.5v13l10.5-6.5Z"/>',
  resume: '<path d="M12 4v11M7 10.5l5 5 5-5M5 19.5h14"/>',
  trash: '<path d="M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7M10.5 10.5v6M13.5 10.5v6"/>',
  retry: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4.5v4h4"/>',
  film: '<rect x="4" y="4" width="16" height="16" rx="1.5"/><path d="M8 4v16M16 4v16M4 9h4M4 15h4M16 9h4M16 15h4"/>'
};

function icon(name) {
  return `<svg class="dl-icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function formatEta(seconds) {
  const s = Math.round(Number(seconds) || 0);
  if (!s) return '';
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${String(m % 60).padStart(2, '0')} min`;
}

const pct = (p) => Math.max(0, Math.min(100, Math.floor((Number(p) || 0) * 100)));

// ---------------------------------------------------------------- client

export function createDownloadsClient({ fetchJson, apiFetch, apiUrl } = {}) {
  const toUrl = (p) => (typeof apiUrl === 'function' ? apiUrl(p) : p);

  async function request(path, { method = 'GET', body } = {}) {
    if (method === 'GET' && typeof fetchJson === 'function') return fetchJson(path);
    const options = {
      method,
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    };
    const res = typeof apiFetch === 'function' ? await apiFetch(path, options) : await fetch(toUrl(path), options);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    return data;
  }

  const listeners = new Set();
  const emit = () => listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // ignore
    }
  });

  const client = {
    async add({ hash, title, cover, year, quality, size, sizeBytes, imdb, titleEn }) {
      const out = await request('/api/downloads', {
        method: 'POST',
        body: { hash, title, cover, year, quality, size, sizeBytes, imdb, titleEn }
      });
      emit();
      return out;
    },
    async list() {
      const out = await request('/api/downloads');
      return Array.isArray(out) ? out : [];
    },
    async get(hash) {
      const list = await client.list();
      return list.find((d) => d.hash === String(hash).toLowerCase()) || null;
    },
    async pause(hash) {
      const out = await request(`/api/downloads/${hash}/pause`, { method: 'POST' });
      emit();
      return out;
    },
    async resume(hash) {
      const out = await request(`/api/downloads/${hash}/resume`, { method: 'POST' });
      emit();
      return out;
    },
    async remove(hash, { deleteFiles = true } = {}) {
      const out = await request(`/api/downloads/${hash}${deleteFiles ? '?deleteFiles=1' : ''}`, { method: 'DELETE' });
      emit();
      return out;
    },
    fileUrl(hash) {
      return toUrl(`/api/downloads/${hash}/file`);
    },
    compatUrl(hash) {
      return toUrl(`/api/downloads/${hash}/compat`);
    },
    async subtitles(hash, { lang = 'es' } = {}) {
      return request(`/api/downloads/${hash}/subtitles?lang=${encodeURIComponent(lang)}`);
    },
    /** Texto VTT de una pista (vía bridge en Android; sin problemas de CORS en <track>). */
    async subtitleVtt(url, offset = 0) {
      const path = offset ? `${url}${url.includes('?') ? '&' : '?'}offset=${offset}` : url;
      const res = typeof apiFetch === 'function'
        ? await apiFetch(path, { method: 'GET' })
        : await fetch(toUrl(path), { cache: 'no-store' });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Error ${res.status}`);
      }
      return res.text();
    },
    coverUrl(item) {
      if (!item) return '';
      const url = item.coverUrl || item.cover || '';
      return url.startsWith('/api/') ? toUrl(url) : url;
    },
    /** Notificación local cuando cambia algo (add/pause/resume/remove). */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    }
  };
  return client;
}

// ---------------------------------------------------------------- button

function isAttached(el) {
  return Boolean(el && el.isConnected);
}

/**
 * Botón Descargar / Descargando 42% / Descargado.
 * movie: { title, title_es?, year, medium_cover_image | cover }
 * torrent: { hash, quality, size, size_bytes? }
 * Devuelve { el, refresh(), destroy() }.
 */
export function renderDownloadButton(container, { movie = {}, torrent = {}, client, onChange } = {}) {
  const hash = String(torrent.hash || '').toLowerCase();
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'dl-btn';
  btn.dataset.state = 'idle';
  container?.appendChild(btn);

  let state = null;
  let timer = null;
  let busy = false;
  let destroyed = false;

  function paint() {
    const status = state?.status;
    const p = pct(state?.progress);
    let label = 'Descargar';
    let ic = 'download';
    let key = 'idle';
    if (status === 'completed') {
      label = 'Descargado';
      ic = 'check';
      key = 'done';
    } else if (status === 'downloading') {
      label = `Descargando ${p}%`;
      key = 'active';
    } else if (status === 'queued') {
      label = 'En cola';
      key = 'active';
    } else if (status === 'paused') {
      label = `En pausa ${p}%`;
      ic = 'pause';
      key = 'paused';
    } else if (status === 'error') {
      label = 'Reintentar descarga';
      ic = 'retry';
      key = 'error';
    }
    btn.dataset.state = key;
    btn.style.setProperty('--dl-p', `${key === 'active' || key === 'paused' ? p : 0}%`);
    btn.innerHTML = `${icon(ic)}<span class="dl-btn-label">${esc(label)}</span>`;
    btn.setAttribute('aria-label', label);
    btn.title = key === 'active' ? 'Toca para pausar' : key === 'paused' ? 'Toca para reanudar' : '';
    btn.disabled = busy;
  }

  async function refresh() {
    if (destroyed || !client || !hash) return;
    try {
      state = await client.get(hash);
    } catch {
      // backend sin rutas aún
    }
    paint();
    schedule();
  }

  function schedule() {
    clearTimeout(timer);
    if (destroyed) return;
    const live = state && (state.status === 'downloading' || state.status === 'queued');
    if (!live) return;
    timer = setTimeout(() => {
      if (!isAttached(btn)) {
        destroy();
        return;
      }
      void refresh();
    }, 2000);
  }

  btn.addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!client || !hash || busy) return;
    busy = true;
    paint();
    try {
      if (!state || state.status === 'error') {
        // Pedir permiso (con el clic del usuario) para avisar cuando termine.
        try {
          if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
        } catch {
          // ignore
        }
        state = await client.add({
          hash,
          title: movie.title_es || movie.title || torrent.title || '',
          cover: movie.medium_cover_image || movie.large_cover_image || movie.cover || '',
          year: movie.year ?? null,
          quality: torrent.quality || '',
          size: torrent.size || '',
          sizeBytes: torrent.size_bytes || null,
          imdb: movie.imdb_code || movie.imdb || null,
          titleEn: movie.title || null
        });
      } else if (state.status === 'paused') {
        state = await client.resume(hash);
      } else if (state.status === 'downloading' || state.status === 'queued') {
        state = await client.pause(hash);
      }
      onChange?.(state);
    } catch (err) {
      onChange?.(state, err);
    } finally {
      busy = false;
      paint();
      schedule();
    }
  });

  function destroy() {
    destroyed = true;
    clearTimeout(timer);
  }

  paint();
  void refresh();
  return { el: btn, refresh, destroy };
}

// ---------------------------------------------------------------- view

function statusText(item) {
  const p = pct(item.progress);
  switch (item.status) {
    case 'completed':
      return 'Disponible sin conexión';
    case 'downloading': {
      if (item.waiting === 'copy') return 'Guardando en la carpeta de descargas…';
      const parts = [`${p}%`];
      if (item.downloadSpeed > 0) parts.push(`${formatBytes(item.downloadSpeed)}/s`);
      else parts.push(item.peers ? `${item.peers} peers` : 'Buscando peers…');
      const eta = formatEta(item.eta);
      if (eta) parts.push(`quedan ${eta}`);
      return parts.join(' · ');
    }
    case 'queued':
      return item.waiting === 'stream' ? 'En cola · empieza al cerrar la reproducción' : 'En cola';
    case 'paused':
      return `En pausa · ${p}%`;
    case 'error':
      return item.error ? `Error · ${item.error}` : 'Error';
    default:
      return '';
  }
}

function metaText(item) {
  const size = item.size || (item.sizeBytes ? formatBytes(item.sizeBytes) : '');
  return [item.quality, size, item.year].filter(Boolean).join(' · ');
}

function rowHtml(item, client) {
  const cover = client.coverUrl(item);
  const p = item.status === 'completed' ? 100 : pct(item.progress);
  const canPlay = item.status === 'completed' || item.playable || (item.filePath && p >= 5);
  const active = item.status === 'downloading' || item.status === 'queued';
  const toggle = active
    ? `<button type="button" class="dl-action" data-act="pause" aria-label="Pausar">${icon('pause')}</button>`
    : item.status === 'paused' || item.status === 'error'
      ? `<button type="button" class="dl-action" data-act="resume" aria-label="${item.status === 'error' ? 'Reintentar' : 'Reanudar'}">${icon(item.status === 'error' ? 'retry' : 'resume')}</button>`
      : '';
  return `
    <div class="dl-thumb">
      ${cover ? `<img src="${esc(cover)}" alt="" loading="lazy" onerror="this.remove()">` : ''}
      ${icon('film')}
    </div>
    <div class="dl-body">
      <h3 class="dl-title">${esc(item.title || item.fileName || item.hash.slice(0, 8))}</h3>
      <p class="dl-meta">${esc(metaText(item))}</p>
      <div class="dl-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p}" data-status="${esc(item.status)}">
        <span style="width:${p}%"></span>
      </div>
      <p class="dl-status" data-status="${esc(item.status)}">${esc(statusText(item))}</p>
    </div>
    <div class="dl-actions">
      ${canPlay ? `<button type="button" class="dl-action dl-action--play" data-act="play" aria-label="Reproducir">${icon('play')}</button>` : ''}
      ${toggle}
      <button type="button" class="dl-action" data-act="delete" aria-label="Eliminar">${icon('trash')}</button>
    </div>`;
}

/**
 * Pantalla "Descargas". Sondea cada 2 s mientras está montada y visible.
 * onPlay(item, url) — si no se pasa, se reproduce en un <video> a pantalla completa.
 * Devuelve detach().
 */
export function renderDownloadsView(containerEl, { client, onPlay } = {}) {
  if (!containerEl || !client) return () => {};
  containerEl.classList.add('dl-view');
  containerEl.innerHTML = `
    <header class="dl-head">
      <h2 class="dl-heading">Descargas</h2>
      <p class="dl-summary" aria-live="polite"></p>
    </header>
    <ul class="dl-list" aria-label="Películas descargadas"></ul>
    <div class="dl-empty hidden">
      ${icon('download')}
      <p class="dl-empty-title">Todavía no has descargado nada.</p>
      <p class="dl-empty-hint">Elige una película y toca «Descargar» en la hoja de calidad para verla sin conexión.</p>
    </div>
    <p class="dl-error hidden" role="alert"></p>`;

  const listEl = containerEl.querySelector('.dl-list');
  const emptyEl = containerEl.querySelector('.dl-empty');
  const summaryEl = containerEl.querySelector('.dl-summary');
  const errorEl = containerEl.querySelector('.dl-error');
  let items = [];
  let timer = null;
  let detached = false;
  let inflight = false;

  function render() {
    emptyEl.classList.toggle('hidden', items.length > 0);
    listEl.classList.toggle('hidden', items.length === 0);
    const done = items.filter((i) => i.status === 'completed');
    const total = done.reduce((s, i) => s + (i.sizeBytes || 0), 0);
    const activeCount = items.filter((i) => i.status === 'downloading').length;
    summaryEl.textContent = items.length
      ? [`${done.length} sin conexión${total ? ` · ${formatBytes(total)}` : ''}`, activeCount ? `${activeCount} descargando` : '']
          .filter(Boolean)
          .join(' · ')
      : '';

    const seen = new Set();
    items.forEach((item, index) => {
      seen.add(item.hash);
      let li = listEl.querySelector(`li[data-hash="${item.hash}"]`);
      const sig = `${item.status}|${pct(item.progress)}|${item.downloadSpeed}|${item.eta}|${item.peers}|${item.playable}|${item.coverUrl}`;
      if (!li) {
        li = document.createElement('li');
        li.className = 'dl-row';
        li.dataset.hash = item.hash;
      }
      if (li.dataset.sig !== sig) {
        li.dataset.sig = sig;
        li.dataset.status = item.status;
        li.innerHTML = rowHtml(item, client);
      }
      if (listEl.children[index] !== li) listEl.insertBefore(li, listEl.children[index] || null);
    });
    [...listEl.children].forEach((li) => {
      if (!seen.has(li.dataset.hash)) li.remove();
    });
  }

  async function load() {
    if (inflight || detached) return;
    inflight = true;
    try {
      items = await client.list();
      errorEl.classList.add('hidden');
      render();
    } catch (err) {
      errorEl.textContent = `No se pudieron cargar las descargas: ${err.message}`;
      errorEl.classList.remove('hidden');
    } finally {
      inflight = false;
    }
  }

  function visible() {
    return containerEl.isConnected && !containerEl.classList.contains('hidden') && document.visibilityState !== 'hidden';
  }

  function tick() {
    if (detached) return;
    if (!containerEl.isConnected) {
      detach();
      return;
    }
    if (visible()) void load();
    timer = setTimeout(tick, 2000);
  }

  async function onClick(e) {
    const btn = e.target.closest('button[data-act]');
    if (!btn || !containerEl.contains(btn)) return;
    const hash = btn.closest('li[data-hash]')?.dataset.hash;
    const item = items.find((i) => i.hash === hash);
    if (!item) return;
    const act = btn.dataset.act;
    try {
      if (act === 'play') {
        const url = client.fileUrl(hash);
        if (typeof onPlay === 'function') onPlay(item, url);
        else playDownload(item, client);
        return;
      }
      btn.disabled = true;
      if (act === 'pause') await client.pause(hash);
      else if (act === 'resume') await client.resume(hash);
      else if (act === 'delete') {
        const ok = window.confirm(`¿Eliminar «${item.title || 'esta película'}» del dispositivo? Se borrará el archivo descargado.`);
        if (!ok) {
          btn.disabled = false;
          return;
        }
        await client.remove(hash, { deleteFiles: true });
      }
      await load();
    } catch (err) {
      btn.disabled = false;
      errorEl.textContent = err.message;
      errorEl.classList.remove('hidden');
    }
  }

  const onVisibility = () => {
    if (visible()) void load();
  };

  containerEl.addEventListener('click', onClick);
  document.addEventListener('visibilitychange', onVisibility);
  const unsubscribe = client.subscribe?.(() => void load());

  function detach() {
    if (detached) return;
    detached = true;
    clearTimeout(timer);
    containerEl.removeEventListener('click', onClick);
    document.removeEventListener('visibilitychange', onVisibility);
    unsubscribe?.();
  }

  void load();
  timer = setTimeout(tick, 2000);
  return detach;
}

// ---------------------------------------------------------------- offline player

/**
 * Reproductor mínimo a pantalla completa, sin motor torrent: <video src=fileUrl>.
 * Devuelve close().
 */
export function playDownload(item, client, { mount = document.body } = {}) {
  const overlay = document.createElement('div');
  overlay.className = 'dl-player';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', item.title || 'Reproducción');
  overlay.innerHTML = `
    <div class="dl-player-bar">
      <button type="button" class="dl-player-close" aria-label="Cerrar">
        <svg class="dl-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>
        <span>Volver</span>
      </button>
      <span class="dl-player-title">${esc(item.title || '')}</span>
      <div class="dl-sub">
        <button type="button" class="dl-sub-btn" aria-haspopup="true" aria-expanded="false" disabled>
          <svg class="dl-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="M7 14.5h4M13 14.5h4M7 11h2M11 11h6"/></svg>
          <span class="dl-sub-label">Subtítulos</span>
        </button>
        <div class="dl-sub-menu hidden" role="menu">
          <p class="dl-sub-head">Subtítulos</p>
          <div class="dl-sub-list"></div>
          <div class="dl-sub-sync hidden">
            <span>Sincronizar</span>
            <button type="button" data-shift="-0.5" aria-label="Adelantar subtítulos medio segundo">−0,5 s</button>
            <output class="dl-sub-offset">0,0 s</output>
            <button type="button" data-shift="0.5" aria-label="Retrasar subtítulos medio segundo">+0,5 s</button>
          </div>
        </div>
      </div>
    </div>
    <video class="dl-player-video" controls autoplay playsinline preload="auto"></video>
    <p class="dl-player-error hidden" role="alert"></p>`;
  const video = overlay.querySelector('video');
  const errorEl = overlay.querySelector('.dl-player-error');
  const name = String(item.fileName || '').toLowerCase();
  // MKV/AVI casi nunca abren directo en Chromium: ir al modo compatible desde el principio.
  let mode = /\.(mkv|avi|mov)$/.test(name) ? 'compat' : 'direct';
  let closed = false;

  const showError = (msg, { retry = false } = {}) => {
    errorEl.innerHTML = '';
    errorEl.append(msg);
    if (retry) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dl-player-retry';
      btn.textContent = 'Descargar de nuevo';
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await client.resume(item.hash);
          close();
        } catch (err) {
          btn.disabled = false;
          errorEl.firstChild.textContent = err.message;
        }
      });
      errorEl.append(' ', btn);
    }
    errorEl.classList.remove('hidden');
  };

  // Reanudar + historial de reproducción (mismo hash que el streaming, así se comparte la posición).
  // En modo compatible no se puede saltar, así que ahí no se ofrece reanudar.
  let detachResume = null;
  const hookResume = () => {
    detachResume?.();
    detachResume = mode === 'direct'
      ? attachResume(video, {
        hash: item.hash,
        movie: { title: item.title, year: item.year, imdb: item.imdb, cover: item.cover || client.coverUrl(item) },
        container: overlay
      })
      : null;
  };

  const setSource = () => {
    video.src = mode === 'compat' ? client.compatUrl(item.hash) : client.fileUrl(item.hash);
    hookResume();
    video.play?.().catch(() => {});
  };

  video.addEventListener('error', async () => {
    if (closed) return;
    if (mode === 'direct') {
      // ¿Falta el archivo, o solo es un códec que el reproductor no entiende?
      try {
        const head = await fetch(client.fileUrl(item.hash), { method: 'HEAD', cache: 'no-store' });
        if (head.status === 404 || head.status === 409) {
          showError('El archivo ya no está en el disco.', { retry: true });
          return;
        }
      } catch {
        // seguir con el modo compatible
      }
      mode = 'compat';
      setSource();
      return;
    }
    showError(/\.(mkv|avi)$/.test(name)
      ? 'Este formato no se puede reproducir en el reproductor integrado.'
      : 'No se pudo reproducir el archivo.');
  });
  setSource();

  // ---------- subtítulos ----------
  const subBtn = overlay.querySelector('.dl-sub-btn');
  const subLabel = overlay.querySelector('.dl-sub-label');
  const subMenu = overlay.querySelector('.dl-sub-menu');
  const subList = overlay.querySelector('.dl-sub-list');
  const subSync = overlay.querySelector('.dl-sub-sync');
  const subOffsetEl = overlay.querySelector('.dl-sub-offset');
  const prefKey = `ppm_dl_sub_${item.hash}`;
  let tracks = [];
  let currentId = null;
  let offset = 0;
  let blobUrl = null;
  let loadToken = 0;
  const readPref = () => {
    try {
      return JSON.parse(localStorage.getItem(prefKey) || 'null');
    } catch {
      return null;
    }
  };
  const writePref = () => {
    try {
      const prev = readPref() || {};
      localStorage.setItem(prefKey, JSON.stringify({ id: currentId, offset, lastId: currentId || prev.lastId || null }));
    } catch {
      // ignore
    }
  };
  const fmtOffset = (v) => `${v > 0 ? '+' : ''}${v.toFixed(1).replace('.', ',')} s`;

  const clearTrack = () => {
    video.querySelectorAll('track').forEach((t) => t.remove());
    for (const tt of Array.from(video.textTracks || [])) tt.mode = 'disabled';
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl = null;
  };

  const renderMenu = () => {
    const opts = [{ id: null, label: 'Desactivados' }, ...tracks];
    subList.innerHTML = opts.map((t) => `
      <button type="button" role="menuitemradio" class="dl-sub-opt" data-id="${esc(t.id ?? '')}" aria-checked="${(t.id ?? null) === currentId}">
        <span>${esc(t.label)}</span>${t.source ? `<small>${esc(t.source)}</small>` : ''}
      </button>`).join('');
    subSync.classList.toggle('hidden', !currentId);
    subOffsetEl.textContent = fmtOffset(offset);
    const cur = tracks.find((t) => t.id === currentId);
    subLabel.textContent = cur ? cur.label : 'Subtítulos';
    subBtn.classList.toggle('is-on', Boolean(cur));
  };

  const selectTrack = async (id) => {
    const token = ++loadToken;
    currentId = id;
    writePref();
    renderMenu();
    clearTrack();
    const track = tracks.find((t) => t.id === id);
    if (!track) return;
    subLabel.textContent = 'Cargando…';
    try {
      const vtt = await client.subtitleVtt(track.url, offset);
      if (token !== loadToken || closed) return;
      blobUrl = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
      const el = document.createElement('track');
      el.kind = 'subtitles';
      el.label = track.label;
      el.srclang = track.lang && track.lang !== 'und' ? track.lang : 'es';
      el.src = blobUrl;
      el.default = true;
      video.appendChild(el);
      el.track.mode = 'showing';
      renderMenu();
    } catch (err) {
      if (token !== loadToken) return;
      currentId = null;
      renderMenu();
      subLabel.textContent = 'Sin subtítulos';
      console.warn('[dl-sub]', err.message);
    }
  };

  subBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = subMenu.classList.toggle('hidden') === false;
    subBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  subList.addEventListener('click', (e) => {
    const opt = e.target.closest('.dl-sub-opt');
    if (!opt) return;
    void selectTrack(opt.dataset.id || null);
  });
  subSync.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-shift]');
    if (!b || !currentId) return;
    offset = Math.round((offset + Number(b.dataset.shift)) * 10) / 10;
    void selectTrack(currentId);
  });
  const onDocClick = (e) => {
    if (!subMenu.contains(e.target) && e.target !== subBtn) {
      subMenu.classList.add('hidden');
      subBtn.setAttribute('aria-expanded', 'false');
    }
  };
  document.addEventListener('click', onDocClick);

  (async () => {
    subLabel.textContent = 'Buscando…';
    let lang = 'es';
    let subsSetting = 'auto';
    try {
      const st = JSON.parse(localStorage.getItem('ppm_settings') || '{}');
      subsSetting = st.subs || 'auto';
      lang = subsSetting === 'en' || subsSetting === 'es' ? subsSetting : st.lang === 'en' ? 'en' : 'es';
    } catch {
      // ignore
    }
    try {
      const data = await client.subtitles(item.hash, { lang });
      if (closed) return;
      tracks = (data.tracks || []).map((t) => ({ ...t }));
      subBtn.disabled = false;
      if (!tracks.length) {
        renderMenu();
        subLabel.textContent = 'Sin subtítulos';
        return;
      }
      const pref = readPref();
      offset = Number(pref?.offset) || 0;
      const byLang = (l) => tracks.find((t) => t.lang === l && !t.forced)?.id;
      const fromSetting = subsSetting === 'off' ? null : subsSetting === 'auto' ? data.defaultId : (byLang(subsSetting) || data.defaultId);
      const initial = pref && (pref.id === null || tracks.some((t) => t.id === pref.id)) ? pref.id : fromSetting;
      if (initial) await selectTrack(initial);
      else renderMenu();
    } catch (err) {
      if (closed) return;
      subBtn.disabled = false;
      renderMenu();
      subLabel.textContent = 'Sin subtítulos';
    }
  })();

  const stopSession = trackVideoSession(video, { title: item.title, year: item.year, cover: item.cover || client.coverUrl?.(item) });
  const close = () => {
    closed = true;
    stopSession();
    detachResume?.();
    detachResume = null;
    document.removeEventListener('click', onDocClick);
    clearTrack();
    try {
      video.pause();
      video.removeAttribute('src');
      video.load();
    } catch {
      // ignore
    }
    document.removeEventListener('keydown', onKey);
    overlay.remove();
  };
  const onKey = (e) => {
    if (e.target?.closest?.('input, textarea, select')) return;
    const k = e.key;
    if (k === 'Escape') {
      if (!subMenu.classList.contains('hidden')) {
        subMenu.classList.add('hidden');
        subBtn.setAttribute('aria-expanded', 'false');
      } else if (document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => {});
      } else {
        close();
      }
      return;
    }
    // Atajos: espacio/K pausa, ←/→ 10 s, J/L 10 s, ↑/↓ volumen, F pantalla completa, M silencio, C subtítulos.
    const seekable = mode === 'direct';
    let handled = true;
    if (k === ' ' || k === 'k' || k === 'K') {
      if (e.target === video && k === ' ') return; // los controles nativos ya lo hacen
      if (video.paused) video.play?.().catch(() => {});
      else video.pause();
    } else if ((k === 'ArrowRight' || k === 'l' || k === 'L') && seekable) {
      video.currentTime = Math.min((video.duration || Infinity) - 0.5, video.currentTime + 10);
    } else if ((k === 'ArrowLeft' || k === 'j' || k === 'J') && seekable) {
      video.currentTime = Math.max(0, video.currentTime - 10);
    } else if (k === 'ArrowUp') {
      video.volume = Math.min(1, Math.round((video.volume + 0.1) * 10) / 10);
      video.muted = false;
    } else if (k === 'ArrowDown') {
      video.volume = Math.max(0, Math.round((video.volume - 0.1) * 10) / 10);
    } else if (k === 'f' || k === 'F') {
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
      else overlay.requestFullscreen?.().catch(() => video.requestFullscreen?.().catch(() => {}));
    } else if (k === 'm' || k === 'M') {
      video.muted = !video.muted;
    } else if ((k === 'c' || k === 'C') && tracks.length) {
      // alterna entre desactivados y la última pista usada (o la primera)
      const next = currentId ? null : (readPref()?.lastId && tracks.some((t) => t.id === readPref().lastId) ? readPref().lastId : tracks[0].id);
      void selectTrack(next);
    } else {
      handled = false;
    }
    if (handled) e.preventDefault();
  };
  overlay.querySelector('.dl-player-close').addEventListener('click', close);
  document.addEventListener('keydown', onKey);
  mount.appendChild(overlay);
  return close;
}
