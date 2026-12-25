/**
 * Mejoras de sesión que funcionan con cualquier <video> de la app:
 *  - Pantalla siempre encendida mientras se reproduce (Wake Lock).
 *  - Controles en la pantalla de bloqueo / notificación / teclas multimedia (Media Session).
 *  - Aviso de "Sin conexión" / "Conexión recuperada".
 *  - Tecla "/" o Ctrl+K para ir al buscador.
 */
let wakeLock = null;
let wantWake = false;

async function requestWake() {
  wantWake = true;
  if (!('wakeLock' in navigator) || wakeLock || document.visibilityState !== 'visible') return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch {
    wakeLock = null;
  }
}

function releaseWake() {
  wantWake = false;
  wakeLock?.release().catch(() => {});
  wakeLock = null;
}

function setMediaSession(video, { title, cover, year } = {}) {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: title || 'Peñículas Pro Max',
      artist: year ? String(year) : 'Peñículas Pro Max',
      album: 'Peñículas Pro Max',
      artwork: cover ? [{ src: cover, sizes: '230x345', type: 'image/jpeg' }] : [{ src: '/icon.png', sizes: '512x512', type: 'image/png' }]
    });
    const ms = navigator.mediaSession;
    const seek = (d) => {
      const end = Number.isFinite(video.duration) ? video.duration : Infinity;
      video.currentTime = Math.min(end, Math.max(0, (video.currentTime || 0) + d));
    };
    ms.setActionHandler('play', () => video.play().catch(() => {}));
    ms.setActionHandler('pause', () => video.pause());
    ms.setActionHandler('seekbackward', (e) => seek(-(e.seekOffset || 10)));
    ms.setActionHandler('seekforward', (e) => seek(e.seekOffset || 10));
    try {
      ms.setActionHandler('seekto', (e) => { if (Number.isFinite(e.seekTime)) video.currentTime = e.seekTime; });
    } catch { /* no soportado */ }
  } catch {
    // MediaMetadata no disponible
  }
}

function clearMediaSession() {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.metadata = null;
    for (const a of ['play', 'pause', 'seekbackward', 'seekforward', 'seekto']) navigator.mediaSession.setActionHandler(a, null);
  } catch { /* ignore */ }
}

let bound = null;

/** Engancha wake lock + media session a un vídeo. Devuelve una función para soltarlo. */
export function trackVideoSession(video, meta = {}) {
  bound?.();
  if (!video) return () => {};
  const onPlay = () => {
    void requestWake();
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
  };
  const onPause = () => {
    releaseWake();
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
  };
  video.addEventListener('playing', onPlay);
  video.addEventListener('pause', onPause);
  video.addEventListener('ended', onPause);
  setMediaSession(video, meta);
  if (!video.paused) onPlay();

  const stop = () => {
    video.removeEventListener('playing', onPlay);
    video.removeEventListener('pause', onPause);
    video.removeEventListener('ended', onPause);
    releaseWake();
    clearMediaSession();
    if (bound === stop) bound = null;
  };
  bound = stop;
  return stop;
}

export function untrackVideoSession() {
  bound?.();
}

function showNetBanner(online) {
  let el = document.getElementById('net-banner');
  if (!el) {
    el = document.createElement('div');
    el.id = 'net-banner';
    el.className = 'net-banner';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.textContent = online ? 'Conexión recuperada' : 'Sin conexión: solo funcionan las películas descargadas';
  el.classList.toggle('is-offline', !online);
  el.classList.add('is-on');
  clearTimeout(el._t);
  if (online) el._t = setTimeout(() => el.classList.remove('is-on'), 2600);
}

export function initSessionExtras({ searchInput } = {}) {
  if (initSessionExtras._done) return;
  initSessionExtras._done = true;

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && wantWake) void requestWake();
  });

  window.addEventListener('offline', () => showNetBanner(false));
  window.addEventListener('online', () => showNetBanner(true));
  if (navigator.onLine === false) showNetBanner(false);

  document.addEventListener('keydown', (e) => {
    const el = document.activeElement;
    const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
    const isSlash = e.key === '/' && !typing && !e.ctrlKey && !e.metaKey;
    const isCtrlK = (e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K');
    if (!isSlash && !isCtrlK) return;
    if (!searchInput || document.querySelector('.dl-player')) return;
    e.preventDefault();
    searchInput.focus();
    searchInput.select();
  });
}
