/**
 * Extras del reproductor de streaming (el <video> nativo):
 *  - Barra con velocidad, imagen en imagen, temporizador de apagado y pantalla completa.
 *  - Atajos de teclado (Espacio/K, ←/→ J/L, ↑/↓, F, M, P, < >).
 *  - Doble toque a izquierda/derecha para saltar 10 s en el móvil.
 *  - Recuerda volumen y velocidad entre películas.
 */
const PREF_KEY = 'ppm_player_prefs';
const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];
const SLEEP_OPTIONS = [
  { v: 0, label: 'Apagado' },
  { v: 15, label: '15 min' },
  { v: 30, label: '30 min' },
  { v: 45, label: '45 min' },
  { v: 60, label: '1 hora' },
  { v: -1, label: 'Al terminar' }
];

function readPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
    return p && typeof p === 'object' ? p : {};
  } catch {
    return {};
  }
}

function writePrefs(patch) {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify({ ...readPrefs(), ...patch }));
  } catch {
    // almacenamiento lleno o bloqueado
  }
}

const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const ICONS = {
  pip: '<rect x="3" y="5" width="18" height="14" rx="1.5"/><rect x="12" y="11" width="7" height="6" rx="1" fill="currentColor" stroke="none"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"/>',
  full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  keys: '<rect x="3" y="6" width="18" height="12" rx="1.5"/><path d="M7 10h.01M11 10h.01M15 10h.01M7 14h10"/>'
};

let current = null; // { video, root, cleanup }

function isTyping(el) {
  return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

function fmtClock(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

function flash(container, text) {
  if (!container) return;
  let el = container.querySelector('.px-flash');
  if (!el) {
    el = document.createElement('div');
    el.className = 'px-flash';
    container.appendChild(el);
  }
  el.textContent = text;
  el.classList.remove('is-on');
  void el.offsetWidth;
  el.classList.add('is-on');
}

export function detachPlayerExtras() {
  current?.cleanup();
  current = null;
}

/**
 * Engancha los extras al vídeo de streaming.
 * opts.container: elemento que envuelve el vídeo (para pantalla completa y avisos).
 * opts.toolbarHost: dónde se inserta la barra.
 */
export function attachPlayerExtras(video, { container, toolbarHost, onLeave } = {}) {
  if (!video) return;
  if (current?.video === video) return;
  detachPlayerExtras();

  const prefs = readPrefs();
  if (Number.isFinite(prefs.volume)) video.volume = Math.min(1, Math.max(0, prefs.volume));
  const applySpeed = (rate) => {
    video.playbackRate = rate;
    video.defaultPlaybackRate = rate;
  };
  if (SPEEDS.includes(prefs.rate)) applySpeed(prefs.rate);

  const bar = document.createElement('div');
  bar.className = 'player-extras';
  bar.innerHTML = `
    <label class="px-item px-speed" title="Velocidad">
      <span>Velocidad</span>
      <select aria-label="Velocidad de reproducción">
        ${SPEEDS.map((s) => `<option value="${s}"${s === (video.playbackRate || 1) ? ' selected' : ''}>${s === 1 ? 'Normal' : `${s}×`}</option>`).join('')}
      </select>
    </label>
    <label class="px-item px-sleep" title="Temporizador de apagado">
      ${svg(ICONS.moon)}
      <select aria-label="Temporizador de apagado">
        ${SLEEP_OPTIONS.map((o) => `<option value="${o.v}">${o.v === 0 ? 'Temporizador' : o.label}</option>`).join('')}
      </select>
      <span class="px-sleep-left" hidden></span>
    </label>
    <button type="button" class="px-item px-btn" data-px="pip" title="Imagen en imagen (P)">${svg(ICONS.pip)}<span>Mini</span></button>
    <button type="button" class="px-item px-btn" data-px="full" title="Pantalla completa (F)">${svg(ICONS.full)}<span>Completa</span></button>
    <button type="button" class="px-item px-btn px-keys-btn" data-px="keys" title="Atajos de teclado" aria-expanded="false">${svg(ICONS.keys)}<span>Atajos</span></button>
    <div class="px-keys" hidden>
      <span><kbd>Espacio</kbd> pausa</span><span><kbd>←</kbd><kbd>→</kbd> 10 s</span>
      <span><kbd>↑</kbd><kbd>↓</kbd> volumen</span><span><kbd>F</kbd> completa</span>
      <span><kbd>M</kbd> silencio</span><span><kbd>P</kbd> mini</span>
      <span><kbd>&lt;</kbd><kbd>&gt;</kbd> velocidad</span><span><kbd>Esc</kbd> salir</span>
    </div>`;
  if (!document.pictureInPictureEnabled) bar.querySelector('[data-px="pip"]').hidden = true;
  if (toolbarHost?.parentNode) toolbarHost.parentNode.insertBefore(bar, toolbarHost);

  const speedSel = bar.querySelector('.px-speed select');
  const sleepSel = bar.querySelector('.px-sleep select');
  const sleepLeft = bar.querySelector('.px-sleep-left');

  const setSpeed = (rate) => {
    applySpeed(rate);
    speedSel.value = String(rate);
    writePrefs({ rate });
    flash(container, rate === 1 ? 'Velocidad normal' : `${rate}×`);
  };
  speedSel.addEventListener('change', () => setSpeed(Number(speedSel.value)));

  // --- Temporizador de apagado ---
  let sleepTimer = null;
  let sleepTick = null;
  let sleepAt = 0;
  const clearSleep = () => {
    clearTimeout(sleepTimer);
    clearInterval(sleepTick);
    sleepTimer = sleepTick = null;
    sleepLeft.hidden = true;
    video.removeEventListener('ended', onEndedSleep);
  };
  const fireSleep = () => {
    clearSleep();
    sleepSel.value = '0';
    try { video.pause(); } catch { /* ignore */ }
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    flash(container, 'Temporizador: pausado');
  };
  const onEndedSleep = () => fireSleep();
  sleepSel.addEventListener('change', () => {
    clearSleep();
    const v = Number(sleepSel.value);
    if (!v) return;
    if (v === -1) {
      video.addEventListener('ended', onEndedSleep);
      flash(container, 'Se parará al terminar');
      return;
    }
    sleepAt = Date.now() + v * 60000;
    sleepTimer = setTimeout(fireSleep, v * 60000);
    sleepLeft.hidden = false;
    const tick = () => { sleepLeft.textContent = fmtClock(sleepAt - Date.now()); };
    tick();
    sleepTick = setInterval(tick, 1000);
    flash(container, `Se pausará en ${v} min`);
  });

  const togglePip = async () => {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await video.requestPictureInPicture();
    } catch {
      flash(container, 'Mini reproductor no disponible');
    }
  };
  const toggleFull = () => {
    const target = container || video;
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    else (target.requestFullscreen?.() || video.webkitEnterFullscreen?.())?.catch?.(() => {});
  };
  const keysPanel = bar.querySelector('.px-keys');
  bar.addEventListener('click', (e) => {
    const act = e.target.closest('[data-px]')?.dataset.px;
    if (act === 'pip') void togglePip();
    else if (act === 'full') toggleFull();
    else if (act === 'keys') {
      keysPanel.hidden = !keysPanel.hidden;
      e.target.closest('[data-px]').setAttribute('aria-expanded', String(!keysPanel.hidden));
    }
  });

  // --- Teclado ---
  const seek = (d) => {
    const end = Number.isFinite(video.duration) ? video.duration : Infinity;
    video.currentTime = Math.min(end, Math.max(0, (video.currentTime || 0) + d));
    flash(container, d > 0 ? `+${d} s` : `−${-d} s`);
  };
  const onKey = (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTyping(document.activeElement)) return;
    if (!video.isConnected || document.querySelector('.torrent-modal:not(.hidden), .dl-player')) return;
    const k = e.key;
    let handled = true;
    if (k === ' ' || k === 'k' || k === 'K') {
      if (video.paused) video.play().catch(() => {});
      else video.pause();
      flash(container, video.paused ? 'Pausa' : 'Reproducir');
    } else if (k === 'ArrowRight' || k === 'l' || k === 'L') seek(10);
    else if (k === 'ArrowLeft' || k === 'j' || k === 'J') seek(-10);
    else if (k === 'ArrowUp' || k === 'ArrowDown') {
      video.muted = false;
      video.volume = Math.min(1, Math.max(0, video.volume + (k === 'ArrowUp' ? 0.1 : -0.1)));
      flash(container, `Volumen ${Math.round(video.volume * 100)}%`);
    } else if (k === 'f' || k === 'F') toggleFull();
    else if (k === 'm' || k === 'M') {
      video.muted = !video.muted;
      flash(container, video.muted ? 'Silencio' : 'Sonido');
    } else if (k === 'p' || k === 'P') void togglePip();
    else if (k === '>' || k === '.') setSpeed(SPEEDS[Math.min(SPEEDS.length - 1, SPEEDS.indexOf(Number(speedSel.value)) + 1)]);
    else if (k === '<' || k === ',') setSpeed(SPEEDS[Math.max(0, SPEEDS.indexOf(Number(speedSel.value)) - 1)]);
    else if (k === 'Escape' && !document.fullscreenElement && !document.querySelector('#settings-panel:not(.hidden)')) onLeave?.();
    else handled = false;
    if (handled) e.preventDefault();
  };
  document.addEventListener('keydown', onKey);

  // --- Doble toque (móvil) ---
  let lastTap = 0;
  const onTouch = (e) => {
    if (e.changedTouches?.length !== 1) return;
    const now = Date.now();
    const t = e.changedTouches[0];
    const rect = video.getBoundingClientRect();
    const x = (t.clientX - rect.left) / rect.width;
    const y = (t.clientY - rect.top) / rect.height;
    if (y > 0.82) return; // barra de controles nativa
    if (now - lastTap < 300 && (x < 0.35 || x > 0.65)) {
      e.preventDefault();
      seek(x < 0.35 ? -10 : 10);
      lastTap = 0;
      return;
    }
    lastTap = now;
  };
  video.addEventListener('touchend', onTouch, { passive: false });

  const onVolume = () => writePrefs({ volume: video.volume });
  video.addEventListener('volumechange', onVolume);

  // Si el vídeo se desmonta (salir del reproductor), se limpia solo.
  const observer = new MutationObserver(() => {
    if (!video.isConnected) detachPlayerExtras();
  });
  observer.observe(container || document.body, { childList: true, subtree: true });

  current = {
    video,
    cleanup() {
      clearSleep();
      observer.disconnect();
      document.removeEventListener('keydown', onKey);
      video.removeEventListener('touchend', onTouch);
      video.removeEventListener('volumechange', onVolume);
      bar.remove();
      container?.querySelector('.px-flash')?.remove();
    }
  };
}
