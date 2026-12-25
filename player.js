/**
 * Reproductor HTML5 para streaming P2P.
 * UX inspirada en Plyr (github.com/sampotts/plyr) y Video.js (github.com/videojs/video.js).
 * Overlay VTT propio para Safari/macOS donde <track> nativo falla.
 */

const SVG = {
  play: '<path d="M8 5v14l11-7z"/>',
  pause: '<path d="M6 5h4v14H6V5zm8 0h4v14h-4V5z"/>',
  volume: '<path d="M3 10v4h4l5 5V5L7 10H3zm13.5 2a4.5 4.5 0 0 0-2.65-4.03v8.05a4.5 4.5 0 0 0 2.65-4.02z"/>',
  muted: '<path d="M16.5 12a4.5 4.5 0 0 0-2.65-4.03v2.21l2.65 2.65V12zm2.5 0c0 1.23-.5 2.35-1.31 3.16l1.41 1.41A6.978 6.978 0 0 0 21 12c0-2.76-1.61-5.15-3.95-6.28L15.64 7.13A4.978 4.978 0 0 1 19 12zM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3z"/>',
  fullscreen: '<path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/>',
  exitFullscreen: '<path d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z"/>',
  cc: '<path d="M19 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm-1 14H6c-.55 0-1-.45-1-1V7c0-.55.45-1 1-1h12c.55 0 1 .45 1 1v10c0 .55-.45 1-1 1zm-7.06-1.94L14.4 11l1.47 1.47 1.06-1.06-2.53-2.53a.749.749 0 0 0-1.06 0l-2.53 2.53 1.06 1.06.97-.97zM8.59 9.41 10.06 11l-1.47 1.47 1.06 1.06 2.53-2.53a.749.749 0 0 0 0-1.06L8.59 8.35 7.53 9.41z"/>',
  pip: '<path d="M19 7h-8v6h8V7zm2-4H3c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H3V5h18v14z"/>',
  settings: '<path d="M19.43 12.98c.04-.32.07-.64.07-.98 0-.34-.03-.66-.07-.98l2.11-1.65a.5.5 0 0 0 .12-.64l-2-3.46a.5.5 0 0 0-.6-.22l-2.49 1a7.03 7.03 0 0 0-1.69-.98l-.38-2.65A.488.488 0 0 0 14 2h-4a.5.5 0 0 0-.49.42l-.38 2.65c-.59.24-1.15.56-1.69.98l-2.49-1a.5.5 0 0 0-.6.22l-2 3.46a.5.5 0 0 0 .12.64l2.11 1.65c-.04.32-.07.65-.07.98 0 .33.03.66.07.98l-2.11 1.65a.5.5 0 0 0-.12.64l2 3.46a.5.5 0 0 0 .6.22l2.49-1c.54.42 1.1.74 1.69.98l.38 2.65c.05.24.24.42.49.42h4c.25 0 .44-.18.49-.42l.38-2.65c.59-.24 1.15-.56 1.69-.98l2.49 1a.5.5 0 0 0 .6-.22l2-3.46a.5.5 0 0 0-.12-.64l-2.11-1.65zM12 15.5A3.5 3.5 0 1 1 12 8a3.5 3.5 0 0 1 0 7.5z"/>',
  spinner: '<circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="31.4 31.4" stroke-linecap="round"/>'
};

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const SEEK_STEP = 10;
const CONTROLS_HIDE_MS = 3000;
const DOUBLE_TAP_MS = 320;

export function parseVtt(text) {
  const cues = [];
  const normalized = String(text || '').replace(/\uFEFF/g, '').replace(/\r/g, '');
  const blocks = normalized.split(/\n\n+/);

  for (const block of blocks) {
    const lines = block.trim().split('\n').filter(Boolean);
    if (!lines.length || lines[0].startsWith('WEBVTT') || lines[0].startsWith('NOTE')) continue;

    let idx = 0;
    if (!lines[0].includes('-->')) idx = 1;
    const timing = lines[idx];
    if (!timing?.includes('-->')) continue;

    const [startRaw, endRaw] = timing.split('-->').map((s) => s.trim().split(/\s+/)[0]);
    const start = vttTimeToSeconds(startRaw);
    const end = vttTimeToSeconds(endRaw);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;

    const html = lines.slice(idx + 1)
      .map((line) => escapeHtml(stripVttTags(line)))
      .join('<br>');

    if (html) cues.push({ start, end, html });
  }

  return cues.sort((a, b) => a.start - b.start);
}

function vttTimeToSeconds(raw) {
  if (!raw) return NaN;
  const parts = raw.trim().split(':');
  if (parts.length === 3) {
    return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number.parseFloat(parts[2]);
  }
  if (parts.length === 2) return Number(parts[0]) * 60 + Number.parseFloat(parts[1]);
  return Number.parseFloat(raw);
}

function stripVttTags(line) {
  return line
    .replace(/<(\d{1,2}:\d{2}[.:]\d{2,3})>/g, '')
    .replace(/<\/?(?:b|i|u|c(?:\.[\w-]+)?|v[\w-]+|lang[\w-]+)>/gi, '');
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function iconBtn(svgPath, label, extraClass = '') {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `ppm-btn${extraClass ? ` ${extraClass}` : ''}`;
  btn.setAttribute('aria-label', label);
  btn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${svgPath}</svg>`;
  return btn;
}

function findCue(cues, time) {
  if (!cues?.length) return null;
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const cue = cues[mid];
    if (time < cue.start) hi = mid - 1;
    else if (time > cue.end) lo = mid + 1;
    else return cue;
  }
  return null;
}

export class CustomVideoPlayer {
  constructor() {
    this.root = document.createElement('div');
    this.root.className = 'ppm-player';

    this.video = document.createElement('video');
    this.video.className = 'ppm-player__video';
    this.video.playsInline = true;
    this.video.preload = 'auto';
    this.video.controls = false;
    this.video.setAttribute('controlsList', 'nodownload noremoteplayback');

    this.loader = document.createElement('div');
    this.loader.className = 'ppm-player__loader hidden';
    this.loader.innerHTML = `<svg class="ppm-player__spinner" viewBox="0 0 24 24">${SVG.spinner}</svg><span>Cargando…</span>`;

    this.subsEl = document.createElement('div');
    this.subsEl.className = 'ppm-player__subs';
    this.subsEl.setAttribute('aria-live', 'polite');

    this.seekFlash = document.createElement('div');
    this.seekFlash.className = 'ppm-player__seek-flash hidden';
    this.seekFlash.setAttribute('aria-hidden', 'true');

    this.centerPlay = document.createElement('button');
    this.centerPlay.type = 'button';
    this.centerPlay.className = 'ppm-player__center-play';
    this.centerPlay.setAttribute('aria-label', 'Reproducir');
    this.centerPlay.innerHTML = `<svg viewBox="0 0 24 24">${SVG.play}</svg>`;

    this.controls = document.createElement('div');
    this.controls.className = 'ppm-player__controls';

    this.progressWrap = document.createElement('div');
    this.progressWrap.className = 'ppm-player__progress-wrap';

    this.progressTooltip = document.createElement('span');
    this.progressTooltip.className = 'ppm-player__progress-tooltip hidden';
    this.progressTooltip.textContent = '0:00';

    this.progress = document.createElement('div');
    this.progress.className = 'ppm-player__progress';
    this.progressBar = document.createElement('div');
    this.progressBar.className = 'ppm-player__progress-bar';
    this.progressBar.setAttribute('role', 'slider');
    this.progressBar.setAttribute('aria-label', 'Posición');
    this.progressBar.tabIndex = 0;

    this.bufferedLayer = document.createElement('div');
    this.bufferedLayer.className = 'ppm-player__progress-buffered-layer';
    this.seekableLayer = document.createElement('div');
    this.seekableLayer.className = 'ppm-player__progress-seekable-layer';
    this.progressPlayed = document.createElement('div');
    this.progressPlayed.className = 'ppm-player__progress-played';
    this.progressThumb = document.createElement('div');
    this.progressThumb.className = 'ppm-player__progress-thumb';

    this.progressBar.append(this.bufferedLayer, this.seekableLayer, this.progressPlayed, this.progressThumb);
    this.progress.append(this.progressBar);
    this.progressWrap.append(this.progressTooltip, this.progress);

    this.controlsRow = document.createElement('div');
    this.controlsRow.className = 'ppm-player__controls-row';

    this.playBtn = iconBtn(SVG.play, 'Reproducir');
    this.timeCurrent = document.createElement('span');
    this.timeCurrent.className = 'ppm-player__time';
    this.timeCurrent.textContent = '0:00';
    this.timeSep = document.createElement('span');
    this.timeSep.className = 'ppm-player__time-sep';
    this.timeSep.textContent = '/';
    this.timeDuration = document.createElement('span');
    this.timeDuration.className = 'ppm-player__time ppm-player__time--duration';
    this.timeDuration.textContent = '0:00';

    this.controlsSpacer = document.createElement('div');
    this.controlsSpacer.className = 'ppm-player__controls-spacer';

    this.volumeWrap = document.createElement('div');
    this.volumeWrap.className = 'ppm-player__volume-wrap';
    this.volumeBtn = iconBtn(SVG.volume, 'Silenciar');
    this.volumeSlider = document.createElement('input');
    this.volumeSlider.type = 'range';
    this.volumeSlider.className = 'ppm-player__volume';
    this.volumeSlider.min = '0';
    this.volumeSlider.max = '1';
    this.volumeSlider.step = '0.05';
    this.volumeSlider.value = '1';
    this.volumeSlider.setAttribute('aria-label', 'Volumen');
    this.volumeWrap.append(this.volumeBtn, this.volumeSlider);

    this.speedBtn = document.createElement('button');
    this.speedBtn.type = 'button';
    this.speedBtn.className = 'ppm-btn ppm-btn--text';
    this.speedBtn.setAttribute('aria-label', 'Velocidad');
    this.speedBtn.textContent = '1×';

    this.speedMenu = document.createElement('div');
    this.speedMenu.className = 'ppm-player__speed-menu hidden';
    this.speedMenu.setAttribute('role', 'menu');
    for (const rate of SPEEDS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ppm-player__speed-item';
      btn.textContent = rate === 1 ? 'Normal' : `${rate}×`;
      btn.dataset.rate = String(rate);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setPlaybackRate(rate);
        this.closeSpeedMenu();
      });
      this.speedMenu.appendChild(btn);
    }

    this.subsBtn = iconBtn(SVG.cc, 'Subtítulos', 'ppm-btn--cc');
    this.subsBtn.title = 'Subtítulos (CC)';

    this.pipBtn = iconBtn(SVG.pip, 'Picture in Picture');
    if (!document.pictureInPictureEnabled) this.pipBtn.hidden = true;

    this.fsBtn = iconBtn(SVG.fullscreen, 'Pantalla completa');

    this.subsMenu = document.createElement('div');
    this.subsMenu.className = 'ppm-player__subs-menu hidden';
    this.subsMenu.setAttribute('role', 'menu');

    this.controlsRow.append(
      this.playBtn,
      this.timeCurrent,
      this.timeSep,
      this.timeDuration,
      this.controlsSpacer,
      this.volumeWrap,
      this.speedBtn,
      this.subsBtn,
      this.pipBtn,
      this.fsBtn
    );

    this.controls.append(this.progressWrap, this.controlsRow);

    this.root.append(
      this.video,
      this.loader,
      this.subsEl,
      this.seekFlash,
      this.centerPlay,
      this.controls,
      this.speedMenu,
      this.subsMenu
    );

    this.subtitleCatalog = new Map();
    this.activeSubtitleId = null;
    this.subtitleOffset = 0;
    this.subsCallbacks = null;
    this._menuActiveId = null;
    this._hideTimer = null;
    this._raf = null;
    this._destroyed = false;
    this.mediaDuration = null;
    this._booting = true;
    this._scrubbing = false;
    this._waiting = false;
    this._lastTap = 0;
    this._playbackRate = 1;
    this._onDocClick = null;
    this._onFsChange = null;
    this._seekHandler = null;
    this._previewTime = null;
    this._seekInFlight = false;
    this._skipNextClick = false;
    this._downloadComplete = false;

    this.bindEvents();
  }

  mount(container) {
    container.innerHTML = '';
    container.appendChild(this.root);
  }

  destroy() {
    this._destroyed = true;
    if (this._raf) cancelAnimationFrame(this._raf);
    if (this._hideTimer) clearTimeout(this._hideTimer);
    if (this._onDocClick) document.removeEventListener('click', this._onDocClick);
    if (this._onFsChange) {
      document.removeEventListener('fullscreenchange', this._onFsChange);
      document.removeEventListener('webkitfullscreenchange', this._onFsChange);
    }
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl && (fsEl === this.root || this.root.contains(fsEl))) {
      try {
        const p = (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
        p?.catch?.(() => {});
      } catch { /* ignore */ }
    }
    this.video.pause();
    this.video.removeAttribute('src');
    this.video.load();
    this.root.remove();
  }

  setSeekHandler(handler) {
    this._seekHandler = typeof handler === 'function' ? handler : null;
  }

  getSeekableEnd() {
    const v = this.video;
    let end = 0;
    try {
      if (v.seekable?.length) {
        end = v.seekable.end(v.seekable.length - 1);
      }
      if (v.buffered?.length) {
        end = Math.max(end, v.buffered.end(v.buffered.length - 1));
      }
    } catch {
      // ignore
    }
    return end;
  }

  getDisplayTime() {
    if (this._previewTime != null) return this._previewTime;
    return this.video.currentTime;
  }

  bindEvents() {
    const showControls = (persist = false) => {
      this.root.classList.add('ppm-player--active');
      clearTimeout(this._hideTimer);
      if (!persist && !this._scrubbing && !this.video.paused && !this._waiting) {
        this._hideTimer = setTimeout(() => {
          if (this._scrubbing || this.video.paused || this._waiting) return;
          if (!this.subsMenu.classList.contains('hidden')) return;
          if (!this.speedMenu.classList.contains('hidden')) return;
          this.root.classList.remove('ppm-player--active');
        }, CONTROLS_HIDE_MS);
      }
    };

    this.root.addEventListener('mousemove', () => showControls());
    this.root.addEventListener('touchstart', () => showControls(true), { passive: true });

    this.root.addEventListener('click', (e) => {
      if (e.target.closest('.ppm-player__controls, .ppm-player__center-play, .ppm-player__subs-menu, .ppm-player__speed-menu')) return;
      this.closeMenus();
      if (!('ontouchstart' in window)) this.togglePlay();
    });

    this.root.addEventListener('touchend', (e) => this.onTouchEnd(e, showControls));

    this.playBtn.addEventListener('click', (e) => { e.stopPropagation(); this.togglePlay(); });
    this.centerPlay.addEventListener('click', (e) => { e.stopPropagation(); this.togglePlay(); });

    this.video.addEventListener('play', () => {
      this.root.classList.add('ppm-player--playing');
      this.playBtn.querySelector('svg').innerHTML = SVG.pause;
      this.centerPlay.classList.add('hidden');
      showControls();
      this.startSubtitleLoop();
      this.setWaiting(false);
    });

    this.video.addEventListener('pause', () => {
      this.root.classList.remove('ppm-player--playing');
      this.playBtn.querySelector('svg').innerHTML = SVG.play;
      if (!this._waiting) this.centerPlay.classList.remove('hidden');
      this.root.classList.add('ppm-player--active');
      clearTimeout(this._hideTimer);
    });

    this.video.addEventListener('waiting', () => this.setWaiting(true));
    this.video.addEventListener('stalled', () => this.setWaiting(true));
    this.video.addEventListener('canplay', () => this.setWaiting(false));
    this.video.addEventListener('playing', () => this.setWaiting(false));
    this.video.addEventListener('seeking', () => this.setWaiting(true));
    this.video.addEventListener('seeked', () => this.setWaiting(false));

    this.video.addEventListener('timeupdate', () => {
      if (this._previewTime == null && !this._scrubbing) this.updateProgress();
    });
    this.video.addEventListener('progress', () => {
      this.updateBuffered();
      this.updateSeekable();
    });
    this.video.addEventListener('loadedmetadata', () => {
      this.syncDurationUi();
      this.updateSeekable();
    });
    this.video.addEventListener('durationchange', () => {
      this.syncDurationUi();
      this.updateSeekable();
    });
    this.video.addEventListener('seeked', () => {
      this._previewTime = null;
      this.updateProgress();
    });

    this.bindScrubEvents();
    this.bindVolumeEvents();
    this.bindUtilityButtons(showControls);

    this._onDocClick = (e) => {
      if (!this.root.isConnected) return;
      if (!e.target.closest('.ppm-player')) this.closeMenus();
    };
    document.addEventListener('click', this._onDocClick);

    this._onFsChange = () => this.syncFullscreenUi();
    document.addEventListener('fullscreenchange', this._onFsChange);
    document.addEventListener('webkitfullscreenchange', this._onFsChange);

    this.root.addEventListener('keydown', (e) => this.onKeydown(e));
    this.root.tabIndex = 0;
  }

  bindScrubEvents() {
    const seekFromPointer = (clientX) => {
      const rect = this.progressBar.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const duration = this.getTimelineDuration();
      if (duration <= 0) return 0;
      return ratio * duration;
    };

    const showTooltip = (clientX) => {
      const time = seekFromPointer(clientX);
      const rect = this.progressBar.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      this.progressTooltip.textContent = formatTime(typeof time === 'number' && time > 1 ? time : 0);
      this.progressTooltip.style.left = `${ratio * 100}%`;
      this.progressTooltip.classList.remove('hidden');
    };

    const hideTooltip = () => this.progressTooltip.classList.add('hidden');

    const startScrub = (clientX) => {
      this._scrubbing = true;
      this.root.classList.add('ppm-player--scrubbing', 'ppm-player--active');
      clearTimeout(this._hideTimer);
      this.previewSeek(seekFromPointer(clientX));
    };

    const moveScrub = (clientX) => {
      if (!this._scrubbing) return;
      this.previewSeek(seekFromPointer(clientX));
    };

    const endScrub = (clientX) => {
      if (!this._scrubbing) return;
      this._scrubbing = false;
      this._skipNextClick = true;
      this.root.classList.remove('ppm-player--scrubbing');
      hideTooltip();
      void this.commitSeek(seekFromPointer(clientX));
    };

    this.progressBar.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this._skipNextClick) {
        this._skipNextClick = false;
        return;
      }
      void this.commitSeek(seekFromPointer(e.clientX));
    });

    this.progressBar.addEventListener('mousemove', (e) => {
      if (this._scrubbing) return;
      showTooltip(e.clientX);
    });
    this.progressBar.addEventListener('mouseleave', hideTooltip);

    this.progressBar.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      startScrub(e.clientX);
      showTooltip(e.clientX);
      const onMove = (ev) => {
        moveScrub(ev.clientX);
        showTooltip(ev.clientX);
      };
      const onUp = (ev) => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        endScrub(ev.clientX);
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });

    this.progressBar.addEventListener('touchstart', (e) => {
      e.stopPropagation();
      startScrub(e.changedTouches[0].clientX);
    }, { passive: true });

    this.progressBar.addEventListener('touchmove', (e) => {
      moveScrub(e.changedTouches[0].clientX);
    }, { passive: true });

    this.progressBar.addEventListener('touchend', (e) => {
      endScrub(e.changedTouches[0].clientX);
    });

    this.progressBar.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); this.seekBy(-5); }
      if (e.key === 'ArrowRight') { e.preventDefault(); this.seekBy(5); }
    });
  }

  bindVolumeEvents() {
    this.volumeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.video.muted = !this.video.muted;
      if (!this.video.muted && this.video.volume === 0) this.video.volume = 0.5;
      this.syncVolumeUi();
    });

    this.volumeSlider.addEventListener('input', (e) => {
      e.stopPropagation();
      this.video.volume = Number(this.volumeSlider.value);
      this.video.muted = this.video.volume === 0;
      this.syncVolumeUi();
    });

    this.video.addEventListener('volumechange', () => this.syncVolumeUi());
  }

  bindUtilityButtons(showControls) {
    this.fsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleFullscreen();
    });

    this.pipBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (document.pictureInPictureElement) {
        document.exitPictureInPicture?.().catch(() => {});
      } else {
        this.video.requestPictureInPicture?.().catch(() => {});
      }
    });

    this.speedBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleSpeedMenu();
      showControls(true);
    });

    this.subsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleSubsMenu();
      showControls(true);
    });
  }

  onTouchEnd(e, showControls) {
    if (e.target.closest('.ppm-player__controls, .ppm-player__progress, .ppm-player__subs-menu, .ppm-player__speed-menu')) return;

    const touch = e.changedTouches[0];
    const rect = this.root.getBoundingClientRect();
    const x = (touch.clientX - rect.left) / rect.width;
    const now = Date.now();

    if (now - this._lastTap < DOUBLE_TAP_MS) {
      if (x < 0.35) this.flashSeek(-SEEK_STEP);
      else if (x > 0.65) this.flashSeek(SEEK_STEP);
      else this.togglePlay();
    } else {
      showControls(true);
      if (this.root.classList.contains('ppm-player--active')) {
        // segundo toque simple tras mostrar controles: play/pause
      }
    }
    this._lastTap = now;
  }

  onKeydown(e) {
    if (e.target.matches('input[type="range"]')) return;
    switch (e.key) {
      case ' ':
      case 'k':
        e.preventDefault();
        this.togglePlay();
        break;
      case 'K':
        e.preventDefault();
        this.togglePlay();
        break;
      case 'f':
        this.toggleFullscreen();
        break;
      case 'c':
        this.toggleSubsMenu();
        break;
      case 'm':
        this.video.muted = !this.video.muted;
        this.syncVolumeUi();
        break;
      case 'ArrowLeft':
      case 'j':
        e.preventDefault();
        this.seekBy(-SEEK_STEP);
        break;
      case 'ArrowRight':
      case 'l':
        e.preventDefault();
        this.seekBy(SEEK_STEP);
        break;
      case 'ArrowUp':
        e.preventDefault();
        this.video.volume = Math.min(1, this.video.volume + 0.1);
        this.syncVolumeUi();
        break;
      case 'ArrowDown':
        e.preventDefault();
        this.video.volume = Math.max(0, this.video.volume - 0.1);
        this.syncVolumeUi();
        break;
      case 'Home':
        e.preventDefault();
        this.seekTo(0);
        break;
      case 'End': {
        e.preventDefault();
        const d = this.getTimelineDuration();
        if (d > 0) this.seekTo(d);
        break;
      }
      default:
        if (e.key >= '0' && e.key <= '9') {
          e.preventDefault();
          const d = this.getTimelineDuration();
          if (d > 0) this.seekTo((Number(e.key) / 10) * d);
        }
        break;
    }
  }

  setBooting(booting) {
    this._booting = Boolean(booting);
    if (booting) this.setWaiting(false);
  }

  setWaiting(waiting) {
    if (this._booting && waiting) return;
    this._waiting = waiting;
    this.loader.classList.toggle('hidden', !waiting);
    if (waiting) {
      this.centerPlay.classList.add('hidden');
      this.root.classList.add('ppm-player--waiting');
    } else {
      this.root.classList.remove('ppm-player--waiting');
      if (this.video.paused) this.centerPlay.classList.remove('hidden');
    }
  }

  flashSeek(delta) {
    this.seekBy(delta);
    this.seekFlash.textContent = delta > 0 ? `+${delta}s` : `${delta}s`;
    this.seekFlash.classList.remove('hidden', 'ppm-player__seek-flash--left', 'ppm-player__seek-flash--right');
    this.seekFlash.classList.add(delta > 0 ? 'ppm-player__seek-flash--right' : 'ppm-player__seek-flash--left');
    clearTimeout(this._flashTimer);
    this._flashTimer = setTimeout(() => this.seekFlash.classList.add('hidden'), 700);
    this.root.classList.add('ppm-player--active');
  }

  setPlaybackRate(rate) {
    this._playbackRate = rate;
    this.video.playbackRate = rate;
    this.speedBtn.textContent = rate === 1 ? '1×' : `${rate}×`;
    this.speedMenu.querySelectorAll('.ppm-player__speed-item').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.rate) === rate);
    });
  }

  closeMenus() {
    this.closeSubsMenu();
    this.closeSpeedMenu();
  }

  closeSpeedMenu() {
    this.speedMenu.classList.add('hidden');
  }

  toggleSpeedMenu() {
    this.closeSubsMenu();
    this.speedMenu.classList.toggle('hidden');
  }

  setDownloadComplete(complete) {
    this._downloadComplete = Boolean(complete);
    this.syncDurationUi();
    this.updateProgress();
    this.updateBuffered();
    this.updateSeekable();
  }

  setMediaDuration(seconds) {
    const value = Number(seconds);
    if (!Number.isFinite(value) || value <= 0) return;
    if (!this.mediaDuration || value > this.mediaDuration + 1) {
      this.mediaDuration = value;
      this.syncDurationUi();
      this.updateProgress();
      this.updateBuffered();
    }
  }

  isNativeDurationReliable(native) {
    return Number.isFinite(native) && native > 30 && native < 86400 * 48;
  }

  getTimelineDuration() {
    const native = this.video.duration;
    const known = this.mediaDuration;
    const nativeOk = this.isNativeDurationReliable(native);

    if (Number.isFinite(known) && known > 0) {
      if (!nativeOk) return known;
      // Stream parcial (/play) o metadata incompleta: confiar en duración del catálogo/servidor
      if (known > native * 1.05) return known;
      return Math.max(known, native);
    }

    if (nativeOk) return native;
    return 0;
  }

  syncDurationUi() {
    const duration = this.getTimelineDuration();
    if (duration > 0) this.timeDuration.textContent = formatTime(duration);
  }

  togglePlay() {
    if (this.video.paused) this.video.play().catch(() => {});
    else this.video.pause();
  }

  previewSeek(time) {
    const duration = this.getTimelineDuration();
    if (duration <= 0) return;
    this._previewTime = Math.max(0, Math.min(duration, time));
    this.updateProgress();
  }

  async commitSeek(time) {
    if (this._seekInFlight) return;
    const duration = this.getTimelineDuration();
    if (duration <= 0) return;

    const target = Math.max(0, Math.min(duration, time));
    this._previewTime = null;
    this._seekInFlight = true;
    this.root.classList.add('ppm-player--active');

    try {
      if (this._seekHandler) {
        await this._seekHandler(target, duration);
      } else {
        this.applyNativeSeek(target);
      }
    } finally {
      this._seekInFlight = false;
      this._previewTime = null;
      this.updateProgress();
      this.updateBuffered();
      this.updateSeekable();
      if (!this.video.paused && !this._waiting) this.setWaiting(false);
    }
  }

  applyNativeSeek(time) {
    const duration = this.getTimelineDuration();
    const target = Math.max(0, Math.min(duration, time));
    try {
      this.video.currentTime = target;
    } catch {
      // ignore
    }
    this.updateProgress();
    this.renderSubtitle();
  }

  seekTo(time) {
    void this.commitSeek(time);
  }

  seekBy(delta) {
    const base = this._previewTime ?? this.video.currentTime;
    void this.commitSeek(base + delta);
  }

  updateProgress() {
    const duration = this.getTimelineDuration();
    const currentTime = this.getDisplayTime();
    this.timeCurrent.textContent = formatTime(currentTime);
    const pct = duration > 0 ? (currentTime / duration) * 100 : 0;
    this.progressPlayed.style.width = `${pct}%`;
    this.progressThumb.style.left = `${pct}%`;
    this.progressBar.setAttribute('aria-valuenow', String(Math.round(currentTime)));
    this.progressBar.setAttribute('aria-valuemax', String(Math.round(duration || 0)));
  }

  updateSeekable() {
    const duration = this.getTimelineDuration();
    if (duration <= 0) return;

    this.seekableLayer.innerHTML = '';
    const seekEnd = this.getSeekableEnd();
    if (seekEnd <= 0) return;

    const el = document.createElement('div');
    el.className = 'ppm-player__progress-seekable';
    el.style.width = `${Math.min(100, (seekEnd / duration) * 100)}%`;
    this.seekableLayer.appendChild(el);
  }

  updateBuffered() {
    const duration = this.getTimelineDuration();
    if (!this.video.buffered.length || duration <= 0) return;

    this.bufferedLayer.innerHTML = '';
    for (let i = 0; i < this.video.buffered.length; i++) {
      const start = this.video.buffered.start(i);
      const end = this.video.buffered.end(i);
      const el = document.createElement('div');
      el.className = 'ppm-player__progress-buffered';
      el.style.left = `${(start / duration) * 100}%`;
      el.style.width = `${((end - start) / duration) * 100}%`;
      this.bufferedLayer.appendChild(el);
    }
  }

  syncVolumeUi() {
    const muted = this.video.muted || this.video.volume === 0;
    this.volumeBtn.querySelector('svg').innerHTML = muted ? SVG.muted : SVG.volume;
    if (!muted) this.volumeSlider.value = String(this.video.volume);
    this.volumeWrap.classList.toggle('ppm-player__volume-wrap--muted', muted);
  }

  toggleFullscreen() {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl) {
      (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
    } else {
      (this.root.requestFullscreen || this.root.webkitRequestFullscreen)?.call(this.root);
    }
  }

  syncFullscreenUi() {
    const fs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
    this.fsBtn.querySelector('svg').innerHTML = fs ? SVG.exitFullscreen : SVG.fullscreen;
    this.root.classList.toggle('ppm-player--fullscreen', fs);
  }

  async addSubtitleTrack(track, fetchText) {
    const text = await fetchText();
    const cues = parseVtt(text);
    this.subtitleCatalog.set(track.id, { ...track, cues });
    return cues.length;
  }

  setSubtitleOffset(seconds) {
    this.updateSubtitleOffset(seconds);
  }

  setActiveSubtitle(trackId) {
    this.activeSubtitleId = trackId || null;
    this._menuActiveId = trackId || null;
    this.syncSubsMenuUi();
    this.renderSubtitle();
    this.subsBtn.classList.toggle('ppm-btn--cc-active', Boolean(trackId));
  }

  closeSubsMenu() {
    this.subsMenu.classList.add('hidden');
  }

  toggleSubsMenu() {
    this.closeSpeedMenu();
    const isHidden = this.subsMenu.classList.toggle('hidden');
    if (!isHidden) {
      this.root.classList.add('ppm-player--active');
      clearTimeout(this._hideTimer);
    }
  }

  formatOffsetLabel(offset) {
    const sign = offset > 0 ? '+' : '';
    return `${sign}${offset.toFixed(1)}s`;
  }

  setSubtitleMenu({ tracks = [], activeId = null, offset = 0, onSelect, onOffsetChange } = {}) {
    this.subsCallbacks = { onSelect, onOffsetChange };
    this._menuActiveId = activeId;
    this.subtitleOffset = offset;
    this.subsMenu.innerHTML = '';

    if (!tracks.length) {
      this.subsBtn.disabled = false;
      const empty = document.createElement('p');
      empty.className = 'ppm-player__subs-empty';
      empty.textContent = 'Buscando subtítulos…';
      this.subsMenu.appendChild(empty);
      return;
    }

    this.subsBtn.disabled = false;

    const title = document.createElement('p');
    title.className = 'ppm-player__subs-menu-title';
    title.textContent = 'Subtítulos';
    this.subsMenu.appendChild(title);

    const list = document.createElement('div');
    list.className = 'ppm-player__subs-list';

    const offBtn = document.createElement('button');
    offBtn.type = 'button';
    offBtn.className = 'ppm-player__subs-item';
    offBtn.textContent = 'Desactivados';
    offBtn.dataset.trackId = 'off';
    offBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.subsCallbacks?.onSelect?.(null);
      this.closeSubsMenu();
    });
    list.appendChild(offBtn);

    for (const track of tracks) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ppm-player__subs-item';
      btn.textContent = track.label;
      btn.dataset.trackId = track.id;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.subsCallbacks?.onSelect?.(track.id);
        this.closeSubsMenu();
      });
      list.appendChild(btn);
    }

    this.subsMenu.appendChild(list);

    const sync = document.createElement('div');
    sync.className = 'ppm-player__subs-sync';
    sync.innerHTML = '<span>Sincronía</span>';
    const syncVal = document.createElement('span');
    syncVal.className = 'ppm-player__subs-sync-val';
    syncVal.textContent = this.formatOffsetLabel(offset);
    sync.appendChild(syncVal);

    for (const { label, delta } of [
      { label: '−5s', delta: -5 },
      { label: '−1s', delta: -1 },
      { label: '0', delta: null },
      { label: '+1s', delta: 1 },
      { label: '+5s', delta: 5 }
    ]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ppm-player__subs-sync-btn';
      btn.textContent = label;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (delta === null) this.subsCallbacks?.onOffsetChange?.(0, true);
        else this.subsCallbacks?.onOffsetChange?.(delta, false);
      });
      sync.appendChild(btn);
    }

    this.subsMenu.appendChild(sync);
    this.syncSubsMenuUi();
  }

  syncSubsMenuUi() {
    const active = this._menuActiveId || 'off';
    this.subsMenu.querySelectorAll('.ppm-player__subs-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.trackId === active);
    });
    const syncVal = this.subsMenu.querySelector('.ppm-player__subs-sync-val');
    if (syncVal) syncVal.textContent = this.formatOffsetLabel(this.subtitleOffset);
    this.subsBtn.classList.toggle('ppm-btn--cc-active', Boolean(this._menuActiveId));
  }

  updateSubtitleOffset(offset) {
    this.subtitleOffset = Number(offset) || 0;
    this.syncSubsMenuUi();
    this.renderSubtitle();
  }

  clearSubtitles() {
    this.subtitleCatalog.clear();
    this.activeSubtitleId = null;
    this.subsEl.innerHTML = '';
  }

  startSubtitleLoop() {
    if (this._raf) cancelAnimationFrame(this._raf);
    const tick = () => {
      if (this._destroyed) return;
      this.renderSubtitle();
      if (!this.video.paused) this._raf = requestAnimationFrame(tick);
    };
    this._raf = requestAnimationFrame(tick);
  }

  renderSubtitle() {
    if (!this.activeSubtitleId) {
      this.subsEl.innerHTML = '';
      return;
    }
    const track = this.subtitleCatalog.get(this.activeSubtitleId);
    if (!track?.cues?.length) {
      this.subsEl.innerHTML = '';
      return;
    }

    const t = this.video.currentTime - this.subtitleOffset;
    const cue = findCue(track.cues, t);
    if (cue) {
      if (this.subsEl.dataset.cue !== cue.html) {
        this.subsEl.innerHTML = cue.html;
        this.subsEl.dataset.cue = cue.html;
      }
    } else {
      this.subsEl.innerHTML = '';
      delete this.subsEl.dataset.cue;
    }
  }
}
