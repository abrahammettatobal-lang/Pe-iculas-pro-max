/**
 * Reanudar reproducción + fila "Seguir viendo" — Peñículas Pro Max.
 * Las posiciones viven en 'ppm_watch_history' (ver features/history.js).
 */

import { getWatchHistory, recordWatch } from './history.js';

const MIN_RESUME = 30;        // s: por debajo no se ofrece continuar
const TAIL_MARGIN = 60;       // s: si queda menos que esto, se empieza de cero
const COMPLETE_RATIO = 0.95;
const SAVE_EVERY_MS = 5000;
const PROMPT_TIMEOUT_MS = 8000;

/* ---------------- utilidades ---------------- */

export function formatClock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

export function formatRemaining(seconds) {
  const totalMin = Math.max(1, Math.round((Number(seconds) || 0) / 60));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h && m) return `Quedan ${h} h ${m} min`;
  if (h) return `Quedan ${h} h`;
  return `Quedan ${m} min`;
}

function findEntry(hash) {
  const h = String(hash ?? '').toLowerCase();
  return getWatchHistory().find((e) => String(e.hash).toLowerCase() === h) || null;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
function svgIcon(paths, cls) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  if (cls) svg.setAttribute('class', cls);
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}
const ICON_PLAY = ['M8 5.5v13l10.5-6.5z'];
const ICON_RESTART = ['M4 12a8 8 0 1 0 2.4-5.7', 'M4 4v4.5h4.5'];
const ICON_X = ['M6 6l12 12', 'M18 6L6 18'];

/* ---------------- reanudar ---------------- */

/**
 * Engancha el guardado de posición y el aviso "Continuar desde…" a un <video>.
 * @param {HTMLVideoElement} video
 * @param {{ hash: string, movie?: { imdb?, title?, title_es?, year?, genres?, cover?, source? },
 *           container?: HTMLElement }} opts
 * @returns {() => void} detach
 */
export function attachResume(video, { hash, movie = {}, container } = {}) {
  if (!video || !hash) return () => {};
  const host = container || video.closest('.player-container') || video.parentElement;

  const meta = {
    hash,
    imdb: movie.imdb ?? movie.imdb_code ?? null,
    title: movie.title_es || movie.title || null,
    year: movie.year ?? null,
    genres: Array.isArray(movie.genres) ? movie.genres : undefined,
    source: movie.source ?? null,
    cover: movie.cover ?? movie.medium_cover_image ?? movie.large_cover_image ?? null
  };

  let prompted = false;     // solo una vez por attach (recoverVideoStream recarga el src)
  let promptEl = null;
  let promptTimer = null;
  let completed = false;
  let lastSave = 0;
  let pendingSeek = null;
  let detached = false;

  const validDuration = () => {
    const d = video.duration;
    return Number.isFinite(d) && d > 0 ? d : 0;
  };

  function save(force = false) {
    if (detached) return;
    const now = Date.now();
    if (!force && now - lastSave < SAVE_EVERY_MS) return;
    const duration = validDuration();
    const position = video.currentTime || 0;
    if (!duration || pendingSeek !== null || promptEl) return; // no pisar la posición guardada aún
    lastSave = now;
    if (position / duration >= COMPLETE_RATIO) {
      completed = true;
      recordWatch({ ...meta, position: 0, duration, completed: true });
      return;
    }
    if (completed && position < MIN_RESUME) return;
    completed = false;
    recordWatch({ ...meta, position, duration, completed: false });
  }

  function seekTo(t) {
    const doSeek = () => {
      pendingSeek = null;
      try { video.currentTime = t; } catch { /* ignore */ }
    };
    pendingSeek = t;
    // Con torrent sin buffer el seek puede fallar si readyState < HAVE_METADATA;
    // esperamos a canplay en ese caso, y reintentamos si el navegador lo ignoró.
    if (video.readyState >= 1) {
      doSeek();
      const verify = () => {
        video.removeEventListener('canplay', verify);
        if (Math.abs(video.currentTime - t) > 5) { try { video.currentTime = t; } catch { /* ignore */ } }
      };
      video.addEventListener('canplay', verify);
    } else {
      const once = () => { video.removeEventListener('canplay', once); video.removeEventListener('loadedmetadata', once); if (!detached) doSeek(); };
      video.addEventListener('canplay', once);
      video.addEventListener('loadedmetadata', once);
    }
  }

  function removePrompt() {
    clearTimeout(promptTimer);
    promptTimer = null;
    if (promptEl) { promptEl.remove(); promptEl = null; }
  }

  function showPrompt(position) {
    removePrompt();
    const box = document.createElement('div');
    box.className = 'resume-prompt';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Reanudar reproducción');

    const label = document.createElement('p');
    label.className = 'resume-prompt-label';
    label.textContent = 'Lo dejaste a medias';

    const actions = document.createElement('div');
    actions.className = 'resume-prompt-actions';

    const cont = document.createElement('button');
    cont.type = 'button';
    cont.className = 'resume-btn resume-btn--primary';
    cont.appendChild(svgIcon(ICON_PLAY));
    cont.append(`Continuar desde ${formatClock(position)}`);

    const restart = document.createElement('button');
    restart.type = 'button';
    restart.className = 'resume-btn resume-btn--ghost';
    restart.appendChild(svgIcon(ICON_RESTART));
    restart.append('Empezar de nuevo');

    const bar = document.createElement('div');
    bar.className = 'resume-prompt-timer';
    bar.style.animationDuration = `${PROMPT_TIMEOUT_MS}ms`;

    const choose = (resume) => {
      removePrompt();
      if (resume) seekTo(position);
      else {
        seekTo(0);
        recordWatch({ ...meta, position: 0, duration: validDuration(), completed: false });
      }
    };
    cont.addEventListener('click', (e) => { e.stopPropagation(); choose(true); });
    restart.addEventListener('click', (e) => { e.stopPropagation(); choose(false); });
    box.addEventListener('pointerdown', (e) => e.stopPropagation());

    actions.append(cont, restart);
    box.append(label, actions, bar);
    host.appendChild(box);
    promptEl = box;
    promptTimer = setTimeout(() => choose(true), PROMPT_TIMEOUT_MS);
    try { cont.focus({ preventScroll: true }); } catch { /* ignore */ }
  }

  function onLoadedMetadata() {
    if (prompted) return;
    prompted = true;
    const entry = findEntry(hash);
    const duration = validDuration() || Number(entry?.duration) || 0;
    const pos = Number(entry?.position) || 0;
    if (entry && !entry.completed && pos > MIN_RESUME && (!duration || pos < duration - TAIL_MARGIN)) {
      showPrompt(pos);
    } else {
      // Registrar ya la película como vista (posición 0) para el historial.
      recordWatch({ ...meta, position: entry?.completed ? 0 : (entry?.position ?? 0), duration, completed: Boolean(entry?.completed) });
    }
  }

  let interval = null;
  const onPlay = () => {
    clearInterval(interval);
    interval = setInterval(() => { if (!video.paused) save(true); }, SAVE_EVERY_MS);
  };
  const onPause = () => { clearInterval(interval); interval = null; save(true); };
  const onEnded = () => {
    clearInterval(interval);
    interval = null;
    const duration = validDuration();
    completed = true;
    recordWatch({ ...meta, position: 0, duration, completed: true });
  };
  let lastHidden = 0;
  const onVisibility = () => {
    if (document.visibilityState !== 'hidden') return;
    const now = Date.now();
    if (now - lastHidden < 1000) return;
    lastHidden = now;
    save(true);
  };
  const onPageHide = () => save(true);

  video.addEventListener('loadedmetadata', onLoadedMetadata);
  video.addEventListener('play', onPlay);
  video.addEventListener('playing', onPlay);
  video.addEventListener('pause', onPause);
  video.addEventListener('ended', onEnded);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onPageHide);

  if (video.readyState >= 1) onLoadedMetadata();
  if (!video.paused) onPlay();

  return function detach() {
    if (detached) return;
    save(true);
    detached = true;
    clearInterval(interval);
    removePrompt();
    video.removeEventListener('loadedmetadata', onLoadedMetadata);
    video.removeEventListener('play', onPlay);
    video.removeEventListener('playing', onPlay);
    video.removeEventListener('pause', onPause);
    video.removeEventListener('ended', onEnded);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', onPageHide);
  };
}

/* ---------------- seguir viendo ---------------- */

export function getContinueWatching(limit = 12) {
  return getWatchHistory()
    .filter((e) => !e.completed && Number(e.position) > MIN_RESUME)
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
    .slice(0, limit);
}

/**
 * Quita una película de "Seguir viendo" sin borrarla del historial
 * (el historial lo usan las recomendaciones): deja position en 0.
 */
export function removeFromContinueWatching(hash) {
  const entry = findEntry(hash);
  if (!entry) return;
  recordWatch({ hash: entry.hash, position: 0, updatedAt: entry.updatedAt });
}

/**
 * Pinta la fila "Seguir viendo". Si no hay nada, oculta el contenedor.
 * @param {HTMLElement} containerEl
 * @param {{ onPlay?: (entry) => void, onRemove?: (entry) => void, limit?: number }} opts
 * @returns {number} número de tarjetas pintadas
 */
export function renderContinueWatching(containerEl, { onPlay, onRemove, limit = 12 } = {}) {
  if (!containerEl) return 0;
  const entries = getContinueWatching(limit);
  containerEl.textContent = '';
  if (!entries.length) {
    containerEl.classList.add('hidden');
    containerEl.hidden = true;
    return 0;
  }
  containerEl.classList.remove('hidden');
  containerEl.hidden = false;
  containerEl.classList.add('continue-watching');

  const head = document.createElement('div');
  head.className = 'continue-head';
  const h = document.createElement('h2');
  h.className = 'continue-title';
  h.textContent = 'Seguir viendo';
  head.appendChild(h);

  const row = document.createElement('ul');
  row.className = 'continue-row';
  row.setAttribute('role', 'list');

  for (const entry of entries) {
    const li = document.createElement('li');
    li.className = 'continue-card';

    const play = document.createElement('button');
    play.type = 'button';
    play.className = 'continue-play';
    const name = entry.title || 'Sin título';
    const duration = Number(entry.duration) || 0;
    const position = Number(entry.position) || 0;
    const remainingText = duration ? formatRemaining(duration - position) : `Visto hasta ${formatClock(position)}`;
    play.setAttribute('aria-label', `Seguir viendo ${name}. ${remainingText}`);

    const poster = document.createElement('div');
    poster.className = 'continue-poster';
    if (entry.cover) {
      const img = document.createElement('img');
      img.src = entry.cover;
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.addEventListener('error', () => { img.remove(); poster.classList.add('is-empty'); });
      poster.appendChild(img);
    } else {
      poster.classList.add('is-empty');
    }
    const ph = document.createElement('span');
    ph.className = 'continue-placeholder';
    ph.setAttribute('aria-hidden', 'true');
    ph.textContent = name.trim().charAt(0).toUpperCase() || 'P';
    poster.appendChild(ph);

    const playBadge = document.createElement('span');
    playBadge.className = 'continue-badge';
    playBadge.appendChild(svgIcon(ICON_PLAY));
    poster.appendChild(playBadge);

    const progress = document.createElement('span');
    progress.className = 'continue-progress';
    const fill = document.createElement('span');
    const pct = duration ? Math.min(100, Math.max(2, (position / duration) * 100)) : 5;
    fill.style.width = `${pct.toFixed(1)}%`;
    progress.appendChild(fill);
    poster.appendChild(progress);

    const info = document.createElement('span');
    info.className = 'continue-info';
    const t = document.createElement('span');
    t.className = 'continue-name';
    t.textContent = name;
    const r = document.createElement('span');
    r.className = 'continue-remaining';
    r.textContent = remainingText;
    info.append(t, r);

    play.append(poster, info);
    play.addEventListener('click', () => { if (typeof onPlay === 'function') onPlay(entry); });

    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'continue-remove';
    rm.setAttribute('aria-label', `Quitar ${name} de Seguir viendo`);
    rm.appendChild(svgIcon(ICON_X));
    rm.addEventListener('click', (ev) => {
      ev.stopPropagation();
      removeFromContinueWatching(entry.hash);
      if (typeof onRemove === 'function') onRemove(entry);
      renderContinueWatching(containerEl, { onPlay, onRemove, limit });
    });

    li.append(play, rm);
    row.appendChild(li);
  }

  containerEl.append(head, row);
  return entries.length;
}
