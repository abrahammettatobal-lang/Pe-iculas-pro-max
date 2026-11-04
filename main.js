import { makeMagnet } from './trackers.js';
import { parseRoute, routePath } from './router.js';
import { CustomVideoPlayer } from './player.js';
import {
  apiUrl,
  appApiFetch,
  ensureMobileBackend,
  getRuntimeMode,
  getServerUrl,
  isNativeApp,
  isStandaloneApp,
  isWebBrowser,
  needsServerSetup,
  normalizeServerInput,
  setServerUrl,
  waitForDevBackend
} from './api-config.js';

const QUALITY_ORDER = { '2160p': 4, '1080p': 3, '720p': 2, '480p': 1, '3D': 0 };

/** Temporal: reproductor HTML5 con controles nativos del navegador */
const USE_LEGACY_PLAYER = true;

class P2PStreamController {
  constructor() {
    this.activeHash = null;
    this.playbackStarted = false;
    this.playbackBooting = false;
    this.telemetryInterval = null;
    this.peerWaitTimeout = null;
    this.catalogMode = null;
    this.browsePage = 1;
    this.browseTotal = 0;
    this.activeGenreId = null;
    this.activeGenreLabel = null;

    this.preferSpanish = localStorage.getItem('preferSpanish') === 'true';
    this.playbackProfile = null;
    this.selectedAudioTrack = 0;
    this.activePlayback = null;
    this.audioProbe = null;
    this.audioFailRetries = 0;
    this.hls = null;
    this._currentHlsTrack = null;
    this.activeMagnet = null;
    this._torrent404Count = 0;
    this._stallTicks = 0;
    this._backendFailCount = 0;
    this._recoveringPlayback = false;
    this._lastPrioritizeAt = 0;
    this._lastPrioritizeTime = -1;
    this._waitingRecoveryTimer = null;
    this._waitingReloadTimer = null;
    this._streamReloadAtBytes = 0;
    this._saveInProgress = false;
    this._startupWaitSince = 0;
    this._subtitlesLoaded = false;
    this.subtitleTracks = null;
    this.subtitleOffset = 0;
    this.activeTorrentName = null;
    this._handlingRoute = false;
    this._genreButtons = new Map();
    this.activeMovie = null;

    this.ui = {
      searchInput: document.getElementById('search-input'),
      searchBtn: document.getElementById('search-btn'),
      browseBtn: document.getElementById('browse-btn'),
      latinoBtn: document.getElementById('latino-btn'),
      magnetInput: document.getElementById('magnet-input'),
      streamBtn: document.getElementById('stream-btn'),
      magnetPanel: document.getElementById('magnet-panel'),
      magnetToggle: document.getElementById('magnet-toggle'),
      menuBtn: document.getElementById('menu-btn'),
      homeView: document.getElementById('home-view'),
      homeEmpty: document.getElementById('home-empty'),
      watchView: document.getElementById('watch-view'),
      watchTitle: document.getElementById('watch-title'),
      playerContainer: document.querySelector('.player-container'),
      playerIdle: document.querySelector('.player-idle'),
      playerToolbar: document.getElementById('player-toolbar'),
      log: document.getElementById('sys-log'),
      peers: document.getElementById('peer-count'),
      dl: document.getElementById('dl-speed'),
      ul: document.getElementById('ul-speed'),
      dlProgress: document.getElementById('dl-progress'),
      resultsPanel: document.getElementById('results-panel'),
      resultsList: document.getElementById('results-list'),
      resultsTitle: document.getElementById('results-title'),
      resultsClose: document.getElementById('results-close'),
      loadMoreBtn: document.getElementById('load-more-btn'),
      torrentPanel: document.getElementById('torrent-panel'),
      torrentBackdrop: document.getElementById('torrent-backdrop'),
      torrentList: document.getElementById('torrent-list'),
      torrentTitle: document.getElementById('torrent-title'),
      torrentBack: document.getElementById('torrent-back'),
      genreBar: document.getElementById('genre-bar'),
      mountPoint: document.getElementById('video-mount'),
      serverSetup: document.getElementById('server-setup'),
      serverUrlInput: document.getElementById('server-url-input'),
      serverSaveBtn: document.getElementById('server-save-btn'),
      serverSettingsBtn: document.getElementById('server-settings-btn')
    };

    this._booted = false;

    this.bindEvents();
    this.ui.serverSetup?.classList.add('hidden');

    if (needsServerSetup()) {
      this.showServerSetup();
    } else {
      void this.bootApp();
    }
  }

  async bootApp() {
    if (this._booted) return;
    this._booted = true;

    const mode = getRuntimeMode();
    console.info('[Peñículas] modo:', mode, isWebBrowser() ? '(navegador)' : '(app nativa)');

    if (isWebBrowser()) {
      const ready = await waitForDevBackend();
      if (!ready) {
        this.log('Backend en :3001 no responde. ¿npm run dev activo?', true);
      } else {
        this.log('Modo navegador · backend OK');
      }
    }

    this.initRouter();
    void this.checkServer();
    void this.loadGenres();
  }

  showServerSetup() {
    const modal = this.ui.serverSetup;
    if (!modal) return;
    modal.classList.remove('hidden');
    const saved = getServerUrl();
    if (saved && this.ui.serverUrlInput) this.ui.serverUrlInput.value = saved;
  }

  hideServerSetup() {
    this.ui.serverSetup?.classList.add('hidden');
  }

  async saveServerUrl() {
    const raw = this.ui.serverUrlInput?.value || '';
    const url = normalizeServerInput(raw);
    if (!url) {
      this.log('Introduce la URL del servidor.', true);
      return;
    }

    setServerUrl(url);
    this.ui.serverSaveBtn.disabled = true;

    try {
      const res = await fetch(apiUrl('/api/health'));
      if (!res.ok) throw new Error('offline');
      this.hideServerSetup();
      if (!this._booted) {
        void this.bootApp();
      } else {
        window.location.reload();
      }
      this.log('Servidor conectado.');
    } catch {
      setServerUrl('');
      this.log('No se pudo conectar. ¿npm start activo y URL correcta?', true);
    } finally {
      this.ui.serverSaveBtn.disabled = false;
    }
  }

  apiFetch(path, options) {
    return appApiFetch(path, options);
  }

  initRouter() {
    window.addEventListener('popstate', () => {
      this.handleRoute(parseRoute(window.location.pathname, window.location.search));
    });
    this.handleRoute(parseRoute(window.location.pathname, window.location.search));
  }

  navigate(route, { replace = false } = {}) {
    const path = routePath(route);
    if (replace) {
      history.replaceState(route, '', path);
    } else if (path !== window.location.pathname) {
      history.pushState(route, '', path);
    }
  }

  async handleRoute(route) {
    if (this._handlingRoute) return;
    this._handlingRoute = true;
    try {
      switch (route.type) {
        case 'search':
          if (route.query) {
            this.ui.searchInput.value = route.query;
            await this.executeSearch({ fromRoute: true });
          }
          break;
        case 'browse':
          await this.browseCatalog({ fromRoute: true });
          break;
        case 'latino':
          await this.browseLatinoCatalog({ fromRoute: true });
          break;
        case 'genre':
          await this.browseGenreFromRoute(route.id);
          break;
        case 'watch':
          await this.playFromHash(route.hash);
          break;
        default:
          this.showHomeView();
          this.hideResults();
          break;
      }
    } catch (err) {
      this.log(err.message, true);
    } finally {
      this._handlingRoute = false;
    }
  }

  async browseGenreFromRoute(genreId) {
    const btn = this._genreButtons.get(genreId);
    const label = btn?.textContent || genreId;
    if (btn) {
      await this.browseGenre(genreId, label, btn, { fromRoute: true });
      return;
    }
    this.catalogMode = 'genre';
    this.activeGenreId = genreId;
    this.activeGenreLabel = label;
    this.browsePage = 1;
    this.setUIState(true, 'searching');
    this.log(`Cargando género: ${label}...`);
    try {
      await this.loadBrowsePage(true);
    } catch (err) {
      this.hideResults();
      this.log(err.message, true);
    } finally {
      this.setUIState(false);
    }
  }

  async playFromHash(hash) {
    const magnetURI = makeMagnet(hash, 'Stream');
    this.ui.magnetInput.value = magnetURI;
    await this.processMagnet(magnetURI, 'Reproducción directa', { fromRoute: true });
  }

  bindEvents() {
    this.ui.searchBtn?.addEventListener('click', () => this.executeSearch());
    this.ui.browseBtn?.addEventListener('click', () => this.browseCatalog());
    this.ui.latinoBtn?.addEventListener('click', () => this.browseLatinoCatalog());
    this.ui.streamBtn?.addEventListener('click', () => {
      this.playbackProfile = null;
      this.processMagnet(this.ui.magnetInput.value.trim());
    });

    this.ui.searchInput?.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') this.executeSearch();
    });

    this.ui.resultsClose?.addEventListener('click', () => this.hideResults());
    this.ui.torrentBack?.addEventListener('click', () => this.hideTorrentPicker());
    this.ui.torrentBackdrop?.addEventListener('click', () => this.hideTorrentPicker());
    this.ui.loadMoreBtn?.addEventListener('click', () => this.loadMoreBrowse());

    this.ui.magnetToggle?.addEventListener('click', () => {
      const panel = this.ui.magnetPanel;
      if (!panel) return;
      panel.classList.toggle('hidden');
      this.ui.magnetToggle.classList.toggle('active', !panel.classList.contains('hidden'));
      if (!panel.classList.contains('hidden')) this.ui.magnetInput?.focus();
    });

    this.ui.serverSaveBtn?.addEventListener('click', () => this.saveServerUrl());
    this.ui.serverUrlInput?.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') this.saveServerUrl();
    });
    this.ui.serverSettingsBtn?.addEventListener('click', () => this.showServerSetup());

    this.ui.menuBtn?.addEventListener('click', () => {
      document.body.classList.toggle('sidebar-toggled');
    });

    window.addEventListener('beforeunload', () => this.cleanup());
  }

  showHomeView() {
    this.ui.watchView?.classList.add('hidden');
    this.ui.homeView?.classList.remove('hidden');
    document.body.classList.remove('is-watching');
  }

  showWatchView() {
    this.ui.homeView?.classList.add('hidden');
    this.ui.watchView?.classList.remove('hidden');
    document.body.classList.add('is-watching');
  }

  hideResults() {
    this.ui.resultsPanel.classList.add('hidden');
    this.ui.resultsList.innerHTML = '';
    this.ui.loadMoreBtn.classList.add('hidden');
    this.ui.homeEmpty?.classList.remove('hidden');
    this.catalogMode = null;
  }

  hideTorrentPicker() {
    this.ui.torrentPanel.classList.add('hidden');
    this.ui.torrentList.innerHTML = '';
    this.ui.torrentPanel.querySelector('.torrent-audio-slot')?.remove();
  }

  hideAllPanels() {
    this.hideTorrentPicker();
    this.hideResults();
  }

  titleHtml(movie) {
    const { main, sub } = this.displayTitle(movie);
    const subLine = sub ? `<p class="video-card-sub">${this.escapeHtml(sub)}</p>` : '';
    return `<h3 class="video-card-title">${this.escapeHtml(main)}</h3>${subLine}`;
  }

  sourceBadge(movie) {
    if (movie.source === 'latino') return '<span class="thumb-lang latino">ES</span>';
    return '<span class="thumb-lang yts">EN</span>';
  }

  displayTitle(movie) {
    if (movie.source === 'latino') {
      const main = movie.title_es || movie.title;
      const sub = movie.title_es ? 'Latino / castellano' : 'Release latino / multi-idioma';
      return { main, sub };
    }
    const es = movie.title_es;
    if (es && es !== movie.title) {
      return { main: movie.title, sub: es };
    }
    return { main: movie.title, sub: 'Inglés (YTS)' };
  }

  async loadGenres() {
    try {
      const data = await this.fetchJson('/api/genres');
      for (const genre of data.genres ?? []) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'genre-btn';
        btn.textContent = genre.label;
        btn.addEventListener('click', () => this.browseGenre(genre.id, genre.label, btn));
        this._genreButtons.set(genre.id, btn);
        this.ui.genreBar.appendChild(btn);
      }
    } catch (err) {
      this.log(`No se cargaron géneros: ${err.message}`, true);
    }
  }

  setCatalogButtons(mode) {
    this.ui.browseBtn.classList.toggle('active', mode === 'browse');
    this.ui.latinoBtn.classList.toggle('active', mode === 'latino');
  }

  setActiveGenre(activeBtn) {
    this.ui.genreBar.querySelectorAll('.genre-btn').forEach((btn) => {
      btn.classList.toggle('active', btn === activeBtn);
    });
  }

  async browseGenre(genreId, label, btn, { fromRoute = false } = {}) {
    this.catalogMode = 'genre';
    this.setCatalogButtons(null);
    this.activeGenreId = genreId;
    this.activeGenreLabel = label;
    this.browsePage = 1;
    this.setActiveGenre(btn);
    if (!fromRoute) this.navigate({ type: 'genre', id: genreId });
    this.setUIState(true, 'searching');
    this.log(`Cargando género: ${label}...`);

    try {
      await this.loadBrowsePage(true);
    } catch (err) {
      this.hideResults();
      this.log(err.message, true);
    } finally {
      this.setUIState(false);
    }
  }

  getViableTorrents(movie) {
    return (movie.torrents ?? [])
      .filter((t) => t.seeds > 0)
      .sort((a, b) => {
        const q = (QUALITY_ORDER[b.quality] ?? 0) - (QUALITY_ORDER[a.quality] ?? 0);
        return q !== 0 ? q : b.seeds - a.seeds;
      });
  }

  hasAnySeeds(movie) {
    return this.getViableTorrents(movie).length > 0;
  }

  formatAudio(torrent) {
    const channels = torrent.audio_channels || '?';
    const codec = torrent.video_codec ? ` · ${torrent.video_codec}` : '';
    return `${channels}${codec}`;
  }

  appendResults(movies) {
    movies.forEach((movie) => {
      const torrents = this.getViableTorrents(movie);
      const best = torrents[0];
      const li = document.createElement('li');
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'video-card';

      const cover = movie.medium_cover_image;
      const thumb = cover
        ? `<img class="thumb-bg" src="${cover}" alt="" aria-hidden="true" loading="lazy">
           <img class="thumb-poster" src="${cover}" alt="" loading="lazy">`
        : `<div class="thumb-placeholder">${movie.source === 'latino' ? 'SIN PÓSTER · ES' : 'SIN PÓSTER'}</div>`;

      const year = movie.year ? `${movie.year}` : '';
      const rating = movie.rating != null ? `★ ${movie.rating}` : '';
      const meta = [year, rating].filter(Boolean).join(' · ');
      const qualities = [...new Set(torrents.map((t) => t.quality))];
      const topQuality = qualities[0] ?? '';

      item.innerHTML = `
        <div class="video-card-thumb">
          ${thumb}
          ${this.sourceBadge(movie)}
          ${topQuality ? `<span class="thumb-quality">${topQuality}</span>` : ''}
        </div>
        <div class="video-card-body">
          ${this.titleHtml(movie)}
          ${meta ? `<p class="video-card-meta">${meta}</p>` : ''}
          <p class="video-card-seeds">${torrents.length} versión(es) · ${qualities.join(', ')} · máx. ${best.seeds} seeds</p>
        </div>
      `;
      item.addEventListener('click', () => this.showTorrentPicker(movie));
      li.appendChild(item);
      this.ui.resultsList.appendChild(li);
    });
  }

  renderResults(movies, title, { showLoadMore = false } = {}) {
    this.showHomeView();
    this.ui.homeEmpty?.classList.add('hidden');
    this.ui.resultsTitle.textContent = title;
    this.ui.resultsList.innerHTML = '';
    this.appendResults(movies);
    this.ui.loadMoreBtn.classList.toggle('hidden', !showLoadMore);
    this.ui.resultsPanel.classList.remove('hidden');
    this.ui.torrentPanel.classList.add('hidden');
  }

  showTorrentPicker(movie) {
    const display = this.displayTitle(movie);
    const torrents = this.getViableTorrents(movie);
    if (!torrents.length) {
      this.log(`Sin seeds activos para: ${display.main}`, true);
      return;
    }

    this.ui.torrentTitle.textContent = display.main;
    this.ui.torrentList.innerHTML = '';
    this.ui.torrentPanel.querySelector('.torrent-audio-slot')?.remove();

    torrents.forEach((torrent) => {
      const li = document.createElement('li');
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'torrent-item';

      const dualHint = torrent.type === 'latino' ? ' · latino' : torrent.audio_channels === 'dual' ? ' · dual EN/ES' : '';

      item.innerHTML = `
        <span class="torrent-badge">${torrent.quality}</span>
        <div class="torrent-info">
          <div class="torrent-title">${torrent.type || 'web'} · ${torrent.size || '?'}</div>
          <div class="torrent-meta">Audio ${this.formatAudio(torrent)}${dualHint}</div>
          <div class="torrent-seeds">${torrent.seeds} seeds · ${torrent.peers ?? 0} peers</div>
        </div>
      `;

      item.addEventListener('click', () => this.selectTorrent(movie, torrent));
      li.appendChild(item);
      this.ui.torrentList.appendChild(li);
    });

    this.ui.torrentPanel.classList.remove('hidden');
  }

  async selectTorrent(movie, torrent) {
    this.hideAllPanels();
    const display = this.displayTitle(movie);
    const wantsSpanish = this.wantsSpanishAudio(movie, torrent);
    this.preferSpanish = wantsSpanish;
    this.activeMovie = {
      imdb: movie.imdb_code ?? null,
      title: movie.title,
      title_es: movie.title_es ?? null,
      year: movie.year ?? null,
      runtime: movie.runtime ?? null
    };
    const audioTrack = this.initialAudioTrack(torrent, wantsSpanish);
    this.selectedAudioTrack = audioTrack;
    this.playbackProfile = {
      dualAudio: torrent.audio_channels === 'dual',
      preferSpanish: wantsSpanish,
      audioTrack
    };
    this.log(`Seleccionado: ${display.main} (${torrent.quality}, audio ${torrent.audio_channels}) — ${torrent.seeds} seeds.`);
    if (!this._handlingRoute) this.navigate({ type: 'watch', hash: torrent.hash });

    const magnetURI = makeMagnet(torrent.hash, `${movie.title} ${torrent.quality}`);
    await this.processMagnet(magnetURI, display.main);
  }

  deriveMovieFromTorrentName(name) {
    if (!name) return { imdb: null, title: null, title_es: null, year: null };
    const yearMatch = name.match(/\b(19|20)\d{2}\b/);
    const year = yearMatch ? Number.parseInt(yearMatch[0], 10) : null;
    const title = name
      .replace(/\b(19|20)\d{2}\b/g, '')
      .replace(/\b(1080p|720p|2160p|480p|4k|web-?dl|bluray|bdrip|x264|h264|h265|hevc|yts|yify)\b/gi, ' ')
      .replace(/[._[\]()]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return { imdb: null, title: title || name, title_es: null, year };
  }

  getSubtitlePreference() {
    const sub = new URLSearchParams(window.location.search).get('sub');
    if (sub === 'off' || sub === 'es' || sub === 'en') return sub;
    return null;
  }

  subtitleOffsetKey(hash) {
    return `subSync:${(hash || '').toLowerCase()}`;
  }

  loadSubtitleOffset(hash) {
    const raw = localStorage.getItem(this.subtitleOffsetKey(hash));
    const value = Number.parseFloat(raw);
    return Number.isFinite(value) ? value : 0;
  }

  saveSubtitleOffset(hash, offset) {
    localStorage.setItem(this.subtitleOffsetKey(hash), String(offset));
  }

  formatSubtitleOffset(offset) {
    const sign = offset > 0 ? '+' : '';
    return `${sign}${offset.toFixed(1)}s`;
  }

  buildSubtitleQuery(hash) {
    const movie = this.activeMovie || {};
    const params = new URLSearchParams();
    if (movie.imdb) params.set('imdb', movie.imdb);
    if (movie.title) params.set('title', movie.title);
    if (movie.title_es) params.set('titleEs', movie.title_es);
    if (movie.year) params.set('year', String(movie.year));
    if (this.activeTorrentName) params.set('release', this.activeTorrentName);
    if (this.preferSpanish) params.set('preferEs', '1');
    const qs = params.toString();
    return apiUrl(`/api/torrent/${hash}/subtitles${qs ? `?${qs}` : ''}`);
  }

  buildSubtitleTrackUrl(baseUrl, offset = this.subtitleOffset) {
    if (baseUrl.startsWith('blob:')) return baseUrl;
    const absolute = apiUrl(baseUrl);
    const url = absolute.startsWith('http')
      ? new URL(absolute)
      : new URL(absolute, window.location.origin);
    if (Math.abs(offset) >= 0.05) url.searchParams.set('offset', offset.toFixed(2));
    url.searchParams.set('t', String(Date.now()));
    return isNativeApp() ? url.href : `${url.pathname}${url.search}`;
  }

  getActivePlayer() {
    return this.activePlayback?.player ?? null;
  }

  applyKnownDuration(player, status = null) {
    if (!player) return;
    const fromStatus = status?.durationSeconds ?? this.activePlayback?.status?.durationSeconds;
    if (fromStatus && fromStatus > 0) {
      player.setMediaDuration(fromStatus);
      return;
    }
    const runtimeMin = this.activeMovie?.runtime;
    if (runtimeMin && runtimeMin > 0) {
      player.setMediaDuration(runtimeMin * 60);
    }
  }

  isDownloadComplete(status = {}) {
    return Boolean(
      status.downloadComplete
      || (status.progress ?? 0) >= 0.999
      || ((status.fileLength ?? 0) > 0 && (status.downloadedBytes ?? 0) >= status.fileLength * 0.999)
    );
  }

  waitSeeked(video, timeoutMs = 2000) {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      video.addEventListener('seeked', () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
    });
  }

  async switchToDirectStream(video, resumeAt = 0) {
    const hash = this.activeHash;
    if (!hash || !video) return false;
    if (video.src.includes('/stream') && !video.src.includes('aac=1')) return true;
    if (this.needsTranscodedContainer(this.activePlayback?.status ?? {})) return false;

    const wasPaused = video.paused;
    const muted = video.muted;
    const volume = video.volume;
    const track = this.playbackProfile?.audioTrack ?? this.selectedAudioTrack ?? 0;
    const preferSpanish = this.preferSpanish || this.playbackProfile?.preferSpanish;
    const url = this.buildStreamUrl(hash, {
      audioTrack: track,
      probe: this.audioProbe,
      preferSpanish,
      status: this.activePlayback?.status
    });

    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        video.muted = muted;
        video.volume = volume;
        if (resumeAt > 0) {
          try { video.currentTime = resumeAt; } catch { /* ignore */ }
        }
        if (!wasPaused) video.play().catch(() => {});
        this.getActivePlayer()?.setDownloadComplete(true);
        this.applyKnownDuration(this.getActivePlayer(), this.activePlayback?.status);
        resolve(true);
      };

      video.addEventListener('loadedmetadata', done, { once: true });
      video.addEventListener('canplay', done, { once: true });
      video.src = url;
      video.load();
      setTimeout(done, 10000);
    });
  }

  async handlePlayerSeek(time, duration) {
    const video = this.activePlayback?.video;
    const hash = this.activeHash;
    const status = this.activePlayback?.status ?? {};
    if (!video || !hash) return;

    const target = Math.max(0, Math.min(duration, time));
    const complete = this.isDownloadComplete(status);

    if (!complete) {
      await this.prioritizeTorrentSeek(hash, target, duration);
    }

    try {
      video.currentTime = target;
    } catch {
      // ignore
    }
    await this.waitSeeked(video, 2000);
  }

  async onDownloadComplete(video, status) {
    if (this.playbackBooting || !this.playbackStarted) return;

    const player = this.getActivePlayer();
    player?.setDownloadComplete(true);

    const canUseDirectStream = !this.needsTranscodedContainer(status);

    if (canUseDirectStream && (video?.src.includes('aac=1') || video?.src.includes('/play'))) {
      const t = video.currentTime || 0;
      this.log('Descarga completa — usando archivo directo del torrent.');
      await this.switchToDirectStream(video, t);
      this.setupAudioControls(video, this.activeHash, status, this.audioProbe);
    } else {
      this.log('Descarga completa — pulsa "Guardar en dispositivo" para conservar el archivo.');
    }
    this.updateSaveButton(status);
    this.applyKnownDuration(this.getActivePlayer(), status);
  }

  async handleMidPlaybackError(video, hash, status) {
    if (this._recoveringPlayback || !video || !hash) return;
    this._recoveringPlayback = true;

    const resumeAt = video.currentTime || 0;
    const wasPaused = video.paused;
    const muted = video.muted;
    const volume = video.volume;

    try {
      if (this._noAudioInStream) {
        if (this.tryNextAudioTrack(video, hash, status)) return;
      }

      if (video.src.includes('/play') || video.src.includes('aac=1')) {
        this.log(`Reconectando stream en ${this.formatClock(resumeAt)}...`);
        const track = this.playbackProfile?.audioTrack ?? this.selectedAudioTrack ?? 0;
        const preferSpanish = this.preferSpanish || this.playbackProfile?.preferSpanish;
        video.src = this.buildStreamUrl(hash, {
          audioTrack: track,
          probe: this.audioProbe,
          preferSpanish,
          status
        });
        video.load();
        video.addEventListener('loadedmetadata', () => {
          try {
            if (resumeAt > 1) video.currentTime = resumeAt;
          } catch { /* ignore */ }
        }, { once: true });
        video.muted = muted;
        video.volume = volume;
        if (!wasPaused) await video.play().catch(() => {});
        return;
      }

      this.recoverVideoStream();
    } finally {
      setTimeout(() => { this._recoveringPlayback = false; }, 4000);
    }
  }

  async fetchSubtitleVtt(url) {
    const normalized = url.startsWith('/') ? url : `/${url}`;
    const base = apiUrl(normalized);
    const sep = base.includes('?') ? '&' : '?';
    const res = await this.apiFetch(`${base}${sep}t=${Date.now()}`);
    if (!res.ok) throw new Error('No se pudo cargar subtítulo');
    return res.text();
  }

  buildPlayUrl(hash, audioTrack = 0) {
    const params = new URLSearchParams({ audio: String(audioTrack), t: String(Date.now()) });
    return apiUrl(`/api/torrent/${hash}/play?${params}`);
  }

  mountSubtitleTracks(video, tracks, activeId) {
    video.querySelectorAll('track').forEach((el) => el.remove());

    for (const track of tracks) {
      const el = document.createElement('track');
      el.kind = 'subtitles';
      el.label = track.label;
      el.srclang = track.lang;
      el.dataset.trackId = track.id;
      el.src = this.buildSubtitleTrackUrl(track.url);
      el.default = track.id === activeId;
      video.appendChild(el);
    }
  }

  applySubtitleTrack(video, tracks, trackId, btnsContainer) {
    const textTracks = video.textTracks;
    for (let i = 0; i < textTracks.length; i++) {
      textTracks[i].mode = 'hidden';
    }

    if (trackId) {
      const trackEls = [...video.querySelectorAll('track[data-track-id]')];
      const idx = trackEls.findIndex((el) => el.dataset.trackId === trackId);
      if (idx >= 0 && textTracks[idx]) {
        textTracks[idx].mode = 'showing';
      }
    }

    btnsContainer?.querySelectorAll('button[data-track-id]').forEach((btn) => {
      const active = trackId ? btn.dataset.trackId === trackId : btn.dataset.trackId === 'off';
      btn.classList.toggle('active', active);
    });
  }

  reloadSubtitleTracks(video, hash, tracks, activeId) {
    if (!video || !tracks?.length) return;
    this.mountSubtitleTracks(video, tracks, activeId);

    const activate = () => this.applySubtitleTrack(
      video,
      tracks,
      activeId,
      this.ui.playerToolbar?.querySelector('.subtitle-track-btns')
    );
    if (video.textTracks?.length) {
      activate();
    } else {
      video.addEventListener('loadedmetadata', activate, { once: true });
      video.addEventListener('addtrack', activate, { once: true });
    }
  }

  async adjustSubtitleOffset(video, hash, delta) {
    if (!this.subtitleTracks?.length) return;
    this.subtitleOffset = Math.round((this.subtitleOffset + delta) * 10) / 10;
    this.saveSubtitleOffset(hash, this.subtitleOffset);

    const activeBtn = this.ui.playerToolbar?.querySelector('.subtitle-track-btns button.active[data-track-id]');
    const activeId = activeBtn?.dataset.trackId;
    const trackId = activeId && activeId !== 'off' ? activeId : null;

    this.reloadSubtitleTracks(video, hash, this.subtitleTracks, trackId);
    const syncVal = this.ui.playerToolbar?.querySelector('.subtitle-sync-val');
    if (syncVal) syncVal.textContent = this.formatSubtitleOffset(this.subtitleOffset);
    this.log(`Sincronía subtítulos: ${this.formatSubtitleOffset(this.subtitleOffset)}`);
  }

  removeSubtitlePicker() {
    this.ui.playerToolbar?.querySelector('.subtitle-picker')?.remove();
  }

  setupSubtitleControls(video, tracks, activeId, hash) {
    const toolbar = this.ui.playerToolbar;
    if (!toolbar || !tracks.length) return;

    this.removeSubtitlePicker();
    toolbar.classList.add('visible');

    const picker = document.createElement('div');
    picker.className = 'audio-picker subtitle-picker';

    const label = document.createElement('span');
    label.className = 'audio-picker-label';
    label.textContent = 'SUBTÍTULOS';
    picker.appendChild(label);

    const btns = document.createElement('div');
    btns.className = 'audio-track-btns subtitle-track-btns';

    const offBtn = document.createElement('button');
    offBtn.type = 'button';
    offBtn.className = 'audio-track-btn';
    offBtn.textContent = 'Off';
    offBtn.dataset.trackId = 'off';
    offBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.applySubtitleTrack(video, tracks, null, btns);
      this.log('Subtítulos desactivados.');
    });
    btns.appendChild(offBtn);

    for (const track of tracks) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'audio-track-btn';
      btn.textContent = track.label;
      btn.dataset.trackId = track.id;
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.applySubtitleTrack(video, tracks, track.id, btns);
        this.log(`Subtítulos: ${track.label}`);
      });
      btns.appendChild(btn);
    }

    picker.appendChild(btns);

    const sync = document.createElement('div');
    sync.className = 'subtitle-sync';

    const syncLabel = document.createElement('span');
    syncLabel.className = 'subtitle-sync-label';
    syncLabel.textContent = 'SINCRONÍA';
    sync.appendChild(syncLabel);

    const syncVal = document.createElement('span');
    syncVal.className = 'subtitle-sync-val';
    syncVal.textContent = this.formatSubtitleOffset(this.subtitleOffset);
    sync.appendChild(syncVal);

    for (const { label: btnLabel, delta } of [
      { label: '−5s', delta: -5 },
      { label: '−1s', delta: -1 },
      { label: '−0.5s', delta: -0.5 },
      { label: '0', delta: null },
      { label: '+0.5s', delta: 0.5 },
      { label: '+1s', delta: 1 },
      { label: '+5s', delta: 5 }
    ]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'audio-track-btn subtitle-sync-btn';
      btn.textContent = btnLabel;
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const activeBtn = btns.querySelector('button.active[data-track-id]');
        const currentId = activeBtn?.dataset.trackId;
        const trackId = currentId && currentId !== 'off' ? currentId : null;
        if (delta === null) {
          this.subtitleOffset = 0;
          this.saveSubtitleOffset(hash, 0);
          this.reloadSubtitleTracks(video, hash, tracks, trackId);
          syncVal.textContent = this.formatSubtitleOffset(0);
          this.log('Sincronía subtítulos restablecida.');
          return;
        }
        void this.adjustSubtitleOffset(video, hash, delta);
        syncVal.textContent = this.formatSubtitleOffset(this.subtitleOffset);
      });
      sync.appendChild(btn);
    }

    picker.appendChild(sync);
    toolbar.appendChild(picker);

    const activate = () => {
      const textTracks = video.textTracks;
      for (let i = 0; i < textTracks.length; i++) {
        textTracks[i].mode = 'hidden';
      }
      this.applySubtitleTrack(video, tracks, activeId, btns);
    };
    if (video.textTracks?.length) {
      activate();
    } else {
      video.addEventListener('loadedmetadata', activate, { once: true });
    }
    video.addEventListener('addtrack', activate, { once: true });
  }

  async loadSubtitles(video, hash, { retry = 0 } = {}) {
    if (this.activeHash !== hash || !video) return;

    try {
      const res = await this.apiFetch(this.buildSubtitleQuery(hash));
      if (!res.ok || this.activeHash !== hash) {
        if (retry < 8 && res.status === 404) {
          await new Promise((r) => setTimeout(r, 2000));
          return this.loadSubtitles(video, hash, { retry: retry + 1 });
        }
        return;
      }

      const data = await res.json();
      const tracks = data.tracks ?? [];
      if (!tracks.length) {
        if (retry < 8) {
          await new Promise((r) => setTimeout(r, 2500));
          return this.loadSubtitles(video, hash, { retry: retry + 1 });
        }
        return;
      }

      if (this.activeHash !== hash) return;

      this.subtitleTracks = tracks;
      this.subtitleOffset = this.loadSubtitleOffset(hash);

      const pref = this.getSubtitlePreference();
      let activeId = data.defaultId ?? null;
      if (pref === 'off') activeId = null;
      else if (pref === 'es' || pref === 'en') {
        const match = tracks.find((t) => t.lang === pref);
        if (match) activeId = match.id;
      }

      this.mountSubtitleTracks(video, tracks, activeId);
      this.setupSubtitleControls(video, tracks, activeId, hash);
      this._subtitlesLoaded = true;
      const active = tracks.find((t) => t.id === activeId);
      if (active) {
        this.log(`Subtítulos listos: ${active.label} (${active.source}).`);
        if (active.source === 'opensubtitles') {
          this.log('Si van desfasados, ajusta SINCRONÍA (+/− segundos) en la barra de subtítulos.');
        }
      } else if (tracks.length) {
        this.log(`${tracks.length} pista(s) de subtítulos disponibles.`);
      }
    } catch {
      if (retry < 6) {
        await new Promise((r) => setTimeout(r, 2500));
        return this.loadSubtitles(video, hash, { retry: retry + 1 });
      }
    }
  }

  escapeHtml(text) {
    const el = document.createElement('span');
    el.textContent = text;
    return el.innerHTML;
  }

  async checkServer() {
    if (isStandaloneApp()) {
      this.log('Iniciando motor P2P integrado...');
      let tick = 0;
      const progressTimer = setInterval(() => {
        tick += 1;
        this.log(`Esperando motor P2P… (${tick})`);
      }, 2500);

      try {
        await ensureMobileBackend(60000, () => {});
        clearInterval(progressTimer);
        const res = await this.apiFetch('/api/health');
        const data = await res.json();
        const subHint = data.features?.openSubtitles ? ' · subtítulos OpenSubtitles' : '';
        this.log(`Motor P2P listo (${data.engine}) — descarga TCP/UDP en el teléfono${subHint}.`);
      } catch (err) {
        clearInterval(progressTimer);
        this.log(err.message, true);
      }
      return;
    }
    try {
      const res = await this.apiFetch('/api/health');
      if (!res.ok) throw new Error('offline');
      const data = await res.json();
      if (!data.features?.latinoBrowse) {
        this.log('Backend desactualizado — reinicia con: npm run dev', true);
        return;
      }
      const aacHint = data.features?.aacTranscode ? ' · conversión AAC activa' : '';
      const subHint = data.features?.openSubtitles ? ' · subtítulos automáticos' : '';
      this.log(`Modo navegador · catálogo español e inglés${aacHint}${subHint}.`);
    } catch {
      this.log('Backend offline — ejecuta: npm run dev y abre http://localhost:5173', true);
    }
  }

  destroyHls() {
    if (this.hls) {
      this.hls.destroy();
      this.hls = null;
    }
    this._currentHlsTrack = null;
  }

  cleanup() {
    this.clearPeerWait();
    this.destroyHls();
    this.activePlayback?.player?.destroy();
    this.activePlayback = null;
    if (this._audioWatchInterval) clearInterval(this._audioWatchInterval);
    if (this.telemetryInterval) clearInterval(this.telemetryInterval);
  }

  clearPeerWait() {
    if (this.peerWaitTimeout) {
      clearTimeout(this.peerWaitTimeout);
      this.peerWaitTimeout = null;
    }
  }

  setPlayerOverlay(message, mode = 'info') {
    const container = this.ui.playerContainer;
    if (!container) return;

    this.ui.playerContainer?.classList.add('player-active');
    if (this.ui.playerIdle) this.ui.playerIdle.classList.add('hidden');

    let overlay = container.querySelector('.player-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 'player-overlay';
      container.appendChild(overlay);
    }
    overlay.textContent = message;
    overlay.className = `player-overlay ${mode}`;
    overlay.classList.remove('hidden');
  }

  clearPlayerOverlay() {
    const container = this.ui.playerContainer;
    container?.querySelector('.player-overlay')?.classList.add('hidden');
    if (this.ui.playerIdle) this.ui.playerIdle.classList.add('hidden');
  }

  resetPlayerOverlay() {
    this.ui.playerContainer?.classList.remove('player-active');
    this.ui.playerContainer?.querySelector('.player-overlay')?.remove();
    if (this.ui.playerIdle) this.ui.playerIdle.classList.remove('hidden');
  }

  log(msg, isError = false) {
    const el = this.ui.log;
    if (!el) return;
    el.textContent = msg;
    el.className = `status-toast visible${isError ? ' error' : ''}`;
    clearTimeout(this._logTimer);
    this._logTimer = setTimeout(() => el.classList.remove('visible'), isError ? 6000 : 4000);
  }

  async fetchJson(url, { retries = 2 } = {}) {
    if (isNativeApp()) {
      await ensureMobileBackend().catch(() => {});
    } else if (isWebBrowser()) {
      await waitForDevBackend(8000);
    }

    let lastError;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        const res = await this.apiFetch(url, { headers: { Accept: 'application/json' } });
        const contentType = res.headers.get('content-type') ?? '';

        if (!contentType.includes('application/json')) {
          const preview = await res.text().catch(() => '');
          throw new Error(
            preview?.includes('Unexpected end of stream')
              ? 'Servidor local desconectado.'
              : 'Backend offline. Usa http://localhost:5173 con npm run dev'
          );
        }

        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || `Request failed (${res.status})`);
        }

        return res.json();
      } catch (err) {
        lastError = err;
        if (attempt < retries && isWebBrowser()) {
          await waitForDevBackend(5000);
          continue;
        }
        throw err;
      }
    }

    throw lastError;
  }

  async fetchYtsMovies(query) {
    return this.fetchJson(`/api/search?q=${encodeURIComponent(query)}`);
  }

  async fetchBrowsePage(page, genre = null, latinoOnly = false) {
    const genreParam = genre ? `&genre=${encodeURIComponent(genre)}` : '';
    const latinoParam = latinoOnly ? '&latino=1' : '';
    return this.fetchJson(`/api/browse?page=${page}${genreParam}${latinoParam}`);
  }

  async executeSearch({ fromRoute = false } = {}) {
    const query = this.ui.searchInput.value.trim();
    if (!query) return;

    if (!fromRoute) this.navigate({ type: 'search', query });

    this.catalogMode = 'search';
    this.setUIState(true, 'searching');
    this.log(`Buscando en catálogo: ${query}...`);

    try {
      const data = await this.fetchYtsMovies(query);
      const movies = this.filterBrowseBatch(data.data.movies ?? [], false)
        .sort((a, b) => (this.getViableTorrents(b)[0]?.seeds ?? 0) - (this.getViableTorrents(a)[0]?.seeds ?? 0));

      if (!movies.length) {
        throw new Error('Se encontraron títulos pero todos tienen 0 seeds.');
      }

      const total = data.data.movie_count ?? movies.length;
      const latinoCount = data.data.latino_count ?? movies.filter((m) => m.source === 'latino').length;
      const ytsCount = movies.length - latinoCount;
      this.renderResults(
        movies,
        `${movies.length} resultado(s) · ${latinoCount} ES · ${ytsCount} EN`
      );
      this.log(`${latinoCount} en español/latino + ${ytsCount} en inglés (YTS). Ordenados por seeds.`);
    } catch (err) {
      this.hideResults();
      this.log(err.message, true);
    } finally {
      this.setUIState(false);
    }
  }

  async browseCatalog({ fromRoute = false } = {}) {
    this.catalogMode = 'browse';
    this.setCatalogButtons('browse');
    if (!fromRoute) this.navigate({ type: 'browse' });
    this.activeGenreId = null;
    this.activeGenreLabel = null;
    this.browsePage = 1;
    this.setActiveGenre(null);
    this.ui.resultsList.innerHTML = '';
    this.setUIState(true, 'searching');
    this.log('Cargando catálogo popular (español + inglés)...');

    try {
      await this.loadBrowsePage(true);
    } catch (err) {
      this.hideResults();
      this.log(err.message, true);
    } finally {
      this.setUIState(false);
    }
  }

  async browseLatinoCatalog({ fromRoute = false } = {}) {
    this.preferSpanish = true;
    this.catalogMode = 'latino';
    this.setCatalogButtons('latino');
    if (!fromRoute) this.navigate({ type: 'latino' });
    this.activeGenreId = null;
    this.activeGenreLabel = null;
    this.browsePage = 1;
    this.setActiveGenre(null);
    this.ui.resultsList.innerHTML = '';
    this.setUIState(true, 'searching');
    this.log('Cargando catálogo latino / castellano...');

    try {
      await this.loadBrowsePage(true);
    } catch (err) {
      this.hideResults();
      this.log(err.message, true);
    } finally {
      this.setUIState(false);
    }
  }

  async loadMoreBrowse() {
    if (this.catalogMode !== 'browse' && this.catalogMode !== 'genre' && this.catalogMode !== 'latino') return;
    this.browsePage += 1;
    this.ui.loadMoreBtn.disabled = true;
    try {
      await this.loadBrowsePage(false);
    } catch (err) {
      this.log(err.message, true);
      this.browsePage -= 1;
    } finally {
      this.ui.loadMoreBtn.disabled = false;
    }
  }

  filterBrowseBatch(movies, latinoOnly) {
    let batch = movies.filter((m) => this.hasAnySeeds(m));
    if (latinoOnly) {
      batch = batch.filter((m) => m.source === 'latino');
    }
    return batch;
  }

  async loadBrowsePage(reset) {
    const genre = this.catalogMode === 'genre' ? this.activeGenreId : null;
    const latinoOnly = this.catalogMode === 'latino';
    const data = await this.fetchBrowsePage(this.browsePage, genre, latinoOnly);
    const batch = this.filterBrowseBatch(data.data.movies ?? [], latinoOnly);
    const latinoCount = data.data.latino_count ?? batch.filter((m) => m.source === 'latino').length;
    this.browseTotal = data.data.movie_count ?? 0;

    if (!batch.length && reset) {
      throw new Error(
        latinoOnly
          ? 'Sin releases latino/castellano. Busca una película concreta o reinicia con npm run dev.'
          : 'Catálogo vacío o no disponible.'
      );
    }

    const browseLabel = this.catalogMode === 'genre'
      ? `Género: ${this.activeGenreLabel}`
      : this.catalogMode === 'latino'
        ? 'Catálogo latino / castellano'
        : 'Catálogo popular (ES + EN)';

    const titleSuffix = latinoOnly
      ? ` · ${latinoCount} en español`
      : ` · ${latinoCount} ES · ${batch.length - latinoCount} EN`;

    if (reset) {
      this.renderResults(batch, `${browseLabel} · pág. ${this.browsePage}${titleSuffix}`, {
        showLoadMore: true
      });
    } else {
      this.appendResults(batch);
      const shown = this.ui.resultsList.querySelectorAll('.video-card').length;
      this.ui.resultsTitle.textContent = `${browseLabel} · ${shown} cargadas (pág. ${this.browsePage})${titleSuffix}`;
      this.ui.loadMoreBtn.classList.remove('hidden');
    }

    this.log(`Página ${this.browsePage} cargada (${latinoCount} ES, ${batch.length - latinoCount} EN).`);
  }

  buildMagnet(hash, title) {
    return makeMagnet(hash, title);
  }

  parseInfoHash(magnet) {
    const match = magnet.match(/btih:([a-fA-F0-9]{40}|[a-zA-Z2-7]{32})/i);
    return match?.[1]?.toLowerCase() ?? null;
  }

  async ensureTorrentOnServer(magnet) {
    const hash = this.parseInfoHash(magnet);
    if (!hash) throw new Error('Enlace magnet inválido');

    const addRes = await this.apiFetch('/api/torrent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ magnet })
    });

    if (!addRes.ok && addRes.status !== 202) {
      const err = await addRes.json().catch(() => ({}));
      throw new Error(err.error || `Server error (${addRes.status})`);
    }

    if (addRes.ok) {
      const data = await addRes.json().catch(() => null);
      if (data?.ready) {
        return { hash, immediate: data };
      }
    }

    return { hash };
  }

  async waitForTorrent(magnet) {
    const { hash, immediate } = await this.ensureTorrentOnServer(magnet);
    if (immediate?.fileName) {
      return { ...immediate, hash };
    }

    const deadline = Date.now() + 120000;

    while (Date.now() < deadline) {
      const res = await this.apiFetch(`/api/torrent/${hash}`);

      if (res.status === 202) {
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }

      if (res.status === 404) {
        await this.ensureTorrentOnServer(magnet);
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }

      if (res.status >= 500) {
        throw new Error('Backend desconectado. Ejecuta: npm run dev');
      }

      if (res.ok) {
        const status = await res.json();
        if (status.ready && status.fileName) {
          return { ...status, hash };
        }
        
        // Actualizar métricas de conexión en tiempo real
        this.updateMetrics(status);
        const headBytes = status.startupBytes ?? status.downloadedHeadBytes ?? 0;
        const dlSpeed = status.downloadSpeed ?? 0;
        const pct = Math.round((status.progress ?? 0) * 100);
        const peers = status.peers ?? 0;

        this.setPlayerOverlay(
          `Conectando… ${pct}% · ${this.formatBytes(headBytes)} del inicio · ${peers} peers` +
          (dlSpeed > 0 ? ` · ${this.formatBytes(dlSpeed)}/s` : ''),
          peers === 0 && dlSpeed === 0 ? 'loading' : 'info'
        );
      }

      await new Promise((r) => setTimeout(r, 1000));
    }

    throw new Error(isStandaloneApp()
      ? 'Tiempo agotado — prueba Populares (YTS) en MP4 720p/1080p.'
      : 'Tiempo agotado esperando el torrent en el servidor.');
  }

  isSpanishTrack(track) {
    const lang = (track.language || '').toLowerCase();
    const label = (track.label || '').toLowerCase();
    if (['es', 'spa', 'es-mx', 'es-es', 'es-419', 'es-la', 'esp'].some((c) => lang === c || lang.startsWith(`${c}-`))) {
      return true;
    }
    return /\b(español|espanol|castellano|latino|latina|doblado|spanish|esp|mx)\b/.test(label);
  }

  isEnglishTrack(track) {
    const lang = (track.language || '').toLowerCase();
    const label = (track.label || '').toLowerCase();
    if (['en', 'eng', 'en-us', 'en-gb'].some((c) => lang === c || lang.startsWith(`${c}-`))) {
      return true;
    }
    return /\b(english|inglés|ingles|eng)\b/.test(label);
  }

  formatTrackLabel(track, index) {
    const lang = track.language || '';
    const raw = track.label || '';
    if (this.isSpanishTrack(track)) return `Español${lang ? ` (${lang})` : ''}`;
    if (this.isEnglishTrack(track)) return `Inglés${lang ? ` (${lang})` : ''}`;
    if (raw) return raw;
    if (lang) return lang;
    return `Pista ${index + 1}`;
  }

  findPreferredTrackIndex(tracks) {
    if (this.preferSpanish) {
      for (let i = 0; i < tracks.length; i++) {
        if (this.isSpanishTrack(tracks[i])) return i;
      }
      if (tracks.length === 2) return 1;
    } else {
      for (let i = 0; i < tracks.length; i++) {
        if (this.isEnglishTrack(tracks[i])) return i;
      }
      if (tracks.length === 2) return 0;
    }

    return 0;
  }

  setAudioTrack(video, index) {
    const tracks = video.audioTracks;
    if (!tracks || index < 0 || index >= tracks.length) return;
    for (let i = 0; i < tracks.length; i++) {
      tracks[i].enabled = i === index;
    }
  }

  wantsSpanishAudio(movie, torrent) {
    return movie?.source === 'latino'
      || torrent?.type === 'latino'
      || torrent?.audio_channels === 'dual'
      || torrent?.audio_channels === 'es'
      || this.catalogMode === 'latino';
  }

  initialAudioTrack(torrent, wantsSpanish) {
    if (wantsSpanish && torrent?.audio_channels === 'dual') return 1;
    return 0;
  }

  availableAudioTrackIndices() {
    if (this.audioProbe?.tracks?.length) {
      return this.audioProbe.tracks.map((t) => t.index);
    }
    return [0];
  }

  normalizeAudioTrack(track) {
    const indices = this.availableAudioTrackIndices();
    if (indices.includes(track)) return track;
    if (this.audioProbe?.recommended != null && indices.includes(this.audioProbe.recommended)) {
      return this.audioProbe.recommended;
    }
    return indices[0] ?? 0;
  }

  needsTranscodedContainer(status = {}) {
    const fileName = (status.fileName || '').toLowerCase();
    return fileName.endsWith('.mkv') || fileName.endsWith('.avi') || fileName.endsWith('.wmv');
  }

  isBrowserAudioCodec(codec = '') {
    const base = String(codec).toLowerCase().split(/[\s(/]/)[0];
    return ['aac', 'mp3', 'opus', 'vorbis', 'mp2'].includes(base);
  }

  trackNeedsStreamAac(trackInfo) {
    if (!trackInfo?.codec || trackInfo.codec === 'unknown') return false;
    return !this.isBrowserAudioCodec(trackInfo.codec);
  }

  buildStreamUrl(hash, { audioTrack = 0, probe = null, preferSpanish = false, status = null } = {}) {
    const tracks = probe?.tracks ?? this.audioProbe?.tracks ?? [];
    const trackInfo = tracks.find((t) => t.index === audioTrack) ?? tracks[0];
    const params = new URLSearchParams();
    const wantsSpanish = preferSpanish || this.preferSpanish || this.playbackProfile?.preferSpanish;
    const fileStatus = status ?? this.activePlayback?.status ?? {};
    const needsAac = this.needsTranscodedContainer(fileStatus)
      || (trackInfo && this.trackNeedsStreamAac(trackInfo))
      || (wantsSpanish && probe?.fallback);

    if (needsAac) {
      params.set('aac', '1');
      params.set('audio', String(trackInfo?.index ?? audioTrack));
      if (wantsSpanish) params.set('lang', 'es');
    }
    params.set('t', String(Date.now()));
    return apiUrl(`/api/torrent/${hash}/stream?${params}`);
  }

  buildDownloadUrl(hash) {
    return apiUrl(`/api/torrent/${hash}/download?t=${Date.now()}`);
  }

  updateSaveButton(status = {}) {
    const toolbar = this.ui.playerToolbar;
    if (!toolbar || !this.activeHash) return;

    let btn = toolbar.querySelector('.save-device-btn');
    const ready = this.isDownloadComplete(status);

    if (!ready) {
      btn?.remove();
      return;
    }

    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'save-device-btn';
      btn.textContent = isStandaloneApp() ? '💾 Guardar en el teléfono' : '💾 Guardar en dispositivo';
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        void this.saveToDevice();
      });
      toolbar.insertBefore(btn, toolbar.firstChild);
    }

    btn.disabled = this._saveInProgress;
    btn.textContent = this._saveInProgress
      ? '⏳ Guardando…'
      : (isStandaloneApp() ? '💾 Guardar en el teléfono' : '💾 Guardar en dispositivo');
    toolbar.classList.add('visible');
  }

  async saveToDevice() {
    const hash = this.activeHash;
    const status = this.activePlayback?.status ?? {};
    if (!hash) return;

    if (!this.isDownloadComplete(status)) {
      const pct = Math.round((status.progress ?? 0) * 100);
      this.log(`Descarga al ${pct}% — espera al 100% para guardar.`, true);
      return;
    }

    if (this._saveInProgress) return;
    this._saveInProgress = true;
    this.updateSaveButton(status);

    const fileName = status.fileName || 'pelicula.mp4';
    let url = this.buildDownloadUrl(hash);
    if (isNativeApp()) {
      const base = getServerUrl();
      if (base && !url.startsWith('http')) {
        url = `${base}${url.startsWith('/') ? url : `/${url}`}`;
      }
    }

    try {
      this.log(`Guardando ${fileName}…`);

      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      link.rel = 'noopener';
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();

      this.log(isStandaloneApp()
        ? 'Descarga iniciada — revisa Descargas o Notificaciones.'
        : 'Descarga iniciada — elige carpeta en tu navegador.');
    } catch (err) {
      this.log(`No se pudo guardar: ${err.message}`, true);
    } finally {
      this._saveInProgress = false;
      this.updateSaveButton(status);
    }
  }

  getVideoSeekableEnd(video) {
    if (!video) return 0;
    let end = 0;
    try {
      if (video.seekable?.length) {
        end = video.seekable.end(video.seekable.length - 1);
      }
      if (video.buffered?.length) {
        end = Math.max(end, video.buffered.end(video.buffered.length - 1));
      }
    } catch {
      // ignore
    }
    return end;
  }

  formatClock(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  async prioritizeTorrentSeek(hash, time, duration) {
    try {
      await this.apiFetch(`/api/torrent/${hash}/seek`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ time, duration })
      });
    } catch {
      // ignore
    }
  }

  async startAacPlayback(video, hash, status, audioTrack, { resumeAt = 0, btnsContainer = null } = {}) {
    this.destroyHls();
    let track = this.normalizeAudioTrack(audioTrack);
    this.log(`Convirtiendo audio a AAC (pista ${track + 1})...`);
    this.setPlayerOverlay('Convirtiendo audio a AAC...\nEspera 30-90 segundos', 'loading');

    const params = new URLSearchParams({ audio: String(track) });
    if (this.preferSpanish || this.playbackProfile?.preferSpanish) {
      params.set('lang', 'es');
    }

    let prepRes;
    let payload = {};
    try {
      prepRes = await this.fetchWithTimeout(`/api/torrent/${hash}/play/prepare?${params}`, 120000);
      payload = await prepRes.json().catch(() => ({}));
    } catch {
      throw new Error('Timeout convirtiendo audio. Espera más descarga e inténtalo de nuevo.');
    }

    if (!prepRes.ok && track > 0) {
      this.log('Pista de audio no disponible — probando pista 1...', true);
      track = 0;
      const retryParams = new URLSearchParams({ audio: '0' });
      if (this.preferSpanish || this.playbackProfile?.preferSpanish) retryParams.set('lang', 'es');
      prepRes = await this.fetchWithTimeout(`/api/torrent/${hash}/play/prepare?${retryParams}`, 120000);
      payload = await prepRes.json().catch(() => ({}));
    }

    if (!prepRes.ok) {
      throw new Error(payload.error || `No se pudo preparar audio (${prepRes.status})`);
    }

    track = payload.audioTrack ?? track;
    this.selectedAudioTrack = track;
    if (this.playbackProfile) this.playbackProfile.audioTrack = track;

    this._currentHlsTrack = track;
    btnsContainer?.querySelectorAll('.audio-track-btn').forEach((btn) => {
      btn.disabled = false;
    });

    video.src = payload.playUrl || this.buildPlayUrl(hash, track);
    video.load();
    if (resumeAt > 1) {
      video.addEventListener('loadedmetadata', () => {
        try { video.currentTime = resumeAt; } catch { /* ignore */ }
      }, { once: true });
    }
    await video.play().catch(() => {});

    this.clearPlayerOverlay();
    this.log(`Stream listo — pista ${track + 1}. Pulsa "PULSA AQUÍ PARA ESCUCHAR".`);
  }

  removeAudioPicker() {
    const toolbar = this.ui.playerToolbar;
    if (toolbar) {
      toolbar.querySelectorAll('.unmute-btn, .audio-picker:not(.subtitle-picker)').forEach((el) => el.remove());
      if (!toolbar.querySelector('.subtitle-picker')) {
        toolbar.classList.remove('visible');
      }
    }
    document.querySelectorAll('.audio-picker:not(.subtitle-picker)').forEach((el) => el.remove());
  }

  syncAudioUi(video) {
    const btn = this.ui.playerToolbar?.querySelector('.unmute-btn');
    if (!btn) return;

    if (this._noAudioInStream) {
      btn.textContent = '⚠ Sin audio — prueba otra pista abajo';
      btn.classList.add('muted-flash');
      return;
    }

    if (video.muted) {
      btn.textContent = '🔇 PULSA AQUÍ PARA ESCUCHAR';
      btn.classList.add('muted-flash');
    } else {
      btn.textContent = '🔊 Sonido activo';
      btn.classList.remove('muted-flash');
    }
  }

  watchAudioOutput(video, hash, status) {
    if (this._audioWatchInterval) clearInterval(this._audioWatchInterval);
    this._noAudioInStream = false;
    let ticks = 0;

    this._audioWatchInterval = setInterval(() => {
      ticks += 1;
      if (video.paused && ticks > 4) return;

      const decoded = video.webkitAudioDecodedByteCount ?? 0;
      const mozHas = typeof video.mozHasAudio === 'boolean' ? video.mozHasAudio : null;

      if (!video.muted && (decoded > 0 || mozHas === true)) {
        this._noAudioInStream = false;
        this.syncAudioUi(video);
        clearInterval(this._audioWatchInterval);
        return;
      }

      if (ticks >= 16 && !video.muted && decoded === 0 && mozHas !== true) {
        if ((video.currentTime || 0) > 120) return;
        clearInterval(this._audioWatchInterval);
        this._noAudioInStream = true;
        this.syncAudioUi(video);
        this.log('No hay audio en esta pista — probando otra...', true);
        this.tryNextAudioTrack(video, hash, status);
      }
    }, 500);
  }

  addUnmuteButton(toolbar, video) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'unmute-btn muted-flash';
    btn.textContent = '🔇 PULSA AQUÍ PARA ESCUCHAR';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      video.muted = false;
      video.volume = 1;
      video.play().then(() => {
        this.syncAudioUi(video);
        this.log('Sonido activado — si no oyes nada, cambia la pista de audio.');
      }).catch(() => {
        video.muted = true;
        this.syncAudioUi(video);
        this.log('No se pudo activar el audio. Vuelve a pulsar el botón.', true);
      });
    });
    toolbar.appendChild(btn);
  }

  async fetchWithTimeout(url, ms = 20000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    try {
      return await this.apiFetch(url, { signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async loadAudioTracks(hash) {
    const params = new URLSearchParams();
    if (this.preferSpanish || this.playbackProfile?.preferSpanish) {
      params.set('lang', 'es');
    }
    const qs = params.toString();
    const path = `/api/torrent/${hash}/audio${qs ? `?${qs}` : ''}`;

    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await this.fetchWithTimeout(path, 35000);
        if (res.ok) return res.json();
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    return null;
  }

  refreshAudioProbeInBackground(hash, video, status) {
    this.loadAudioTracks(hash).then((probe) => {
      if (!probe || this.activeHash !== hash) return;
      this.audioProbe = probe;
      const wantsSpanish = this.preferSpanish || this.playbackProfile?.preferSpanish;
      if (probe.recommended != null && !probe.fallback && wantsSpanish) {
        this.selectedAudioTrack = probe.recommended;
        if (this.playbackProfile) this.playbackProfile.audioTrack = probe.recommended;
      }
      this.setupAudioControls(video, hash, status, probe);
    }).catch(() => {});
  }

  setupAudioControls(video, hash, status, probe = null) {
    const toolbar = this.ui.playerToolbar;
    if (!toolbar) return;

    toolbar.querySelectorAll('.unmute-btn, .audio-picker:not(.subtitle-picker)').forEach((el) => el.remove());
    toolbar.classList.add('visible');
    this.addUnmuteButton(toolbar, video);

    const applyProbe = (p) => {
      if (p?.tracks?.length > 1) {
        this.bindProbeAudioTracks(video, hash, status, p, toolbar);
      } else if (video.audioTracks?.length > 1) {
        this.bindNativeAudioTracks(video, toolbar);
      }
    };

    if (probe) {
      applyProbe(probe);
      return;
    }

    void this.loadAudioTracks(hash).then((p) => {
      if (p && this.activeHash === hash) {
        this.audioProbe = p;
        applyProbe(p);
      } else if (video.audioTracks?.length > 1) {
        this.bindNativeAudioTracks(video, toolbar);
      }
    });

    video.addEventListener('loadedmetadata', () => {
      if (!toolbar.querySelector('.audio-picker:not(.subtitle-picker)') && video.audioTracks?.length > 1) {
        this.bindNativeAudioTracks(video, toolbar);
      }
    }, { once: true });
  }

  bindProbeAudioTracks(video, hash, status, probe, toolbar) {
    toolbar.querySelectorAll('.audio-picker:not(.subtitle-picker)').forEach((el) => el.remove());

    const picker = document.createElement('div');
    picker.className = 'audio-picker';

    const label = document.createElement('span');
    label.className = 'audio-picker-label';
    label.textContent = 'PISTA DE AUDIO';
    picker.appendChild(label);

    const btns = document.createElement('div');
    btns.className = 'audio-track-btns';

    const current = this.playbackProfile?.audioTrack ?? this.selectedAudioTrack ?? probe.recommended ?? 0;
    for (const opt of probe.tracks) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'audio-track-btn';
      btn.textContent = opt.label;
      btn.dataset.track = String(opt.index);
      btn.classList.toggle('active', opt.index === current);
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._triedAudioTracks = new Set();
        void this.switchAudioTrack(video, hash, status, opt.index, btns);
      });
      btns.appendChild(btn);
    }

    picker.appendChild(btns);
    toolbar.appendChild(picker);

    const active = probe.tracks.find((o) => o.index === current);
    this.log(`Pista: ${active?.label ?? `pista ${current + 1}`}. Usa la barra de audio debajo del reproductor.`);
  }

  async switchAudioTrack(video, hash, status, trackIndex, btnsContainer) {
    const probe = this.audioProbe;
    const track = this.normalizeAudioTrack(trackIndex);
    const preferSpanish = this.preferSpanish || this.playbackProfile?.preferSpanish;
    const trackInfo = probe?.tracks?.find((t) => t.index === track);
    const needsAac = this.needsTranscodedContainer(status)
      || (trackInfo && this.trackNeedsStreamAac(trackInfo));

    this.selectedAudioTrack = track;
    if (this.playbackProfile) this.playbackProfile.audioTrack = track;

    btnsContainer?.querySelectorAll('.audio-track-btn').forEach((btn) => {
      btn.classList.toggle('active', Number.parseInt(btn.dataset.track, 10) === track);
      btn.disabled = true;
    });

    if (!needsAac && video.audioTracks?.length > 1) {
      const nativeIdx = probe?.tracks?.length
        ? probe.tracks.findIndex((t) => t.index === track)
        : track;
      if (nativeIdx >= 0 && nativeIdx < video.audioTracks.length) {
        this.setAudioTrack(video, nativeIdx);
        btnsContainer?.querySelectorAll('.audio-track-btn').forEach((btn) => {
          btn.disabled = false;
        });
        this.syncAudioUi(video);
        video.muted = false;
        video.play().catch(() => {});
        this.log(`Audio: ${trackInfo?.label ?? `pista ${track + 1}`}`);
        return;
      }
    }

    const resumeAt = video.currentTime || 0;
    video.pause();
    video.muted = true;

    if (needsAac) {
      this.log(`Preparando audio AAC (pista ${track + 1})...`);
      this.setPlayerOverlay('Preparando audio AAC...\nEspera unos segundos', 'loading');
    }

    video.src = this.buildStreamUrl(hash, { audioTrack: track, probe, preferSpanish, status });
    video.load();

    if (resumeAt > 1) {
      video.addEventListener('loadedmetadata', () => {
        try { video.currentTime = resumeAt; } catch { /* ignore */ }
      }, { once: true });
    }

    try {
      await video.play();
      this.clearPlayerOverlay();
    } catch {
      // ignore
    }

    btnsContainer?.querySelectorAll('.audio-track-btn').forEach((btn) => {
      btn.disabled = false;
    });
    this._triedAudioTracks = new Set([track]);
    this.watchAudioOutput(video, hash, status);
  }

  tryNextAudioTrack(video, hash, status) {
    const nativeTracks = video.audioTracks;
    if (nativeTracks && nativeTracks.length > 1) {
      if (!this._triedAudioTracks) this._triedAudioTracks = new Set();
      let current = 0;
      for (let i = 0; i < nativeTracks.length; i++) {
        if (nativeTracks[i].enabled) current = i;
      }
      for (let i = 0; i < nativeTracks.length; i++) {
        if (i !== current && !this._triedAudioTracks.has(i)) {
          this._triedAudioTracks.add(i);
          this.setAudioTrack(video, i);
          this.syncAudioUi(video);
          video.muted = false;
          video.play().catch(() => {});
          this.log(`Probando pista de audio ${i + 1} (${this.formatTrackLabel(nativeTracks[i], i)})...`);
          return true;
        }
      }
    }

    const indices = this.availableAudioTrackIndices();
    if (indices.length <= 1) return false;

    if (!this._triedAudioTracks) this._triedAudioTracks = new Set();
    const current = this.playbackProfile?.audioTrack ?? this.selectedAudioTrack ?? 0;
    this._triedAudioTracks.add(current);

    const next = indices.find((i) => !this._triedAudioTracks.has(i));
    if (next === undefined) return false;

    this._triedAudioTracks.add(next);
    this.log(`Reintentando audio — pista ${next + 1} de ${indices.length}...`);
    const btns = this.ui.playerToolbar?.querySelector('.audio-track-btns');
    void this.switchAudioTrack(video, hash, status, next, btns);
    return true;
  }

  bindNativeAudioTracks(video, toolbar) {
    const init = () => {
      const tracks = video.audioTracks;
      if (!tracks || tracks.length <= 1) return;

      toolbar.querySelectorAll('.audio-picker:not(.subtitle-picker)').forEach((el) => el.remove());

      const picker = document.createElement('div');
      picker.className = 'audio-picker';
      const label = document.createElement('span');
      label.className = 'audio-picker-label';
      label.textContent = 'PISTA DE AUDIO';
      picker.appendChild(label);

      const btns = document.createElement('div');
      btns.className = 'audio-track-btns';
      const preferred = this.playbackProfile?.audioTrack ?? this.findPreferredTrackIndex(tracks);
      this.setAudioTrack(video, preferred);
      if (this.playbackProfile) this.playbackProfile.audioTrack = preferred;

      for (let i = 0; i < tracks.length; i++) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'audio-track-btn';
        btn.textContent = this.formatTrackLabel(tracks[i], i);
        btn.classList.toggle('active', i === preferred);
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.setAudioTrack(video, i);
          if (this.playbackProfile) this.playbackProfile.audioTrack = i;
          btns.querySelectorAll('.audio-track-btn').forEach((b, j) => b.classList.toggle('active', j === i));
          this.syncAudioUi(video);
          video.muted = false;
          video.play().catch(() => {});
          this.log(`Audio: ${btn.textContent}`);
        });
        btns.appendChild(btn);
      }
      picker.appendChild(btns);
      toolbar.appendChild(picker);
      this.log(`Pista: ${this.formatTrackLabel(tracks[preferred], preferred)}. Cambia el audio en la barra inferior.`);
    };

    if (video.audioTracks?.length > 1) {
      init();
    } else {
      video.addEventListener('loadedmetadata', init, { once: true });
    }
  }

  minStreamBytes() {
    return 256 * 1024;
  }

  canStartStream(status = {}) {
    const head = status.startupBytes ?? status.downloadedHeadBytes ?? 0;
    const total = status.downloadedBytes ?? 0;
    return head >= this.minStreamBytes() || total >= this.minStreamBytes();
  }

  async tryDirectStreamFallback(video, hash) {
    this.log('Stream con AAC falló — probando archivo directo...', true);
    video.src = apiUrl(`/api/torrent/${hash}/stream?t=${Date.now()}`);
    video.load();
    await video.play().catch(() => {});
    this.setupAudioControls(video, hash, this.activePlayback?.status ?? {}, this.audioProbe);
  }

  async startPlayback(hash, titleDisplay, status = {}) {
    if (this.playbackBooting || this.playbackStarted) return false;
    this.playbackBooting = true;

    this.showWatchView();
    if (this.ui.watchTitle && titleDisplay) this.ui.watchTitle.textContent = titleDisplay;

    const mountPoint = this.ui.mountPoint;
    mountPoint.innerHTML = '';
    this.activePlayback?.player?.destroy();
    this.removeAudioPicker();
    this._triedAudioTracks = new Set();
    this._subtitlesLoaded = false;
    this.subtitleTracks = null;
    this._handledDownloadComplete = false;
    this.subtitleOffset = this.loadSubtitleOffset(hash);
    this.activeTorrentName = status.name || null;

    this.clearPlayerOverlay();

    let player = null;
    let video;
    let wrap;

    let initialTrack = this.playbackProfile?.audioTrack ?? this.selectedAudioTrack ?? 0;
    const preferSpanish = this.preferSpanish || this.playbackProfile?.preferSpanish;

    if (USE_LEGACY_PLAYER) {
      wrap = document.createElement('div');
      wrap.className = 'player-wrap';
      video = document.createElement('video');
      video.muted = true;
      video.volume = 1;
      video.preload = 'auto';
      video.autoplay = true;
      video.controls = true;
      video.playsInline = true;
      video.style.maxWidth = '100%';
      video.style.maxHeight = '100%';
      video.setAttribute('controlsList', 'nodownload');
      wrap.appendChild(video);
      mountPoint.appendChild(wrap);
      this.activePlayback = { player: null, hash, status, titleDisplay, wrap, video };
    } else {
      player = new CustomVideoPlayer();
      video = player.video;
      video.muted = true;
      video.volume = 1;
      video.preload = 'auto';
      video.autoplay = true;
      this.activePlayback = { player, hash, status, titleDisplay, wrap: player.root, video };
      player.mount(mountPoint);
      this.applyKnownDuration(player, status);
      player.setSeekHandler((time, duration) => this.handlePlayerSeek(time, duration));
      player.setSubtitleMenu({
        tracks: [],
        activeId: null,
        offset: this.subtitleOffset,
        onSelect: () => {},
        onOffsetChange: () => {}
      });
    }

    this.loadSubtitles(video, hash).catch(() => {});

    const markPlaybackReady = () => {
      if (video.readyState < 2) return;
      player?.setBooting?.(false);
      player?.setWaiting?.(false);
      this.clearPlayerOverlay();
      this.clearPeerWait();
      this.playbackBooting = false;
      if (!this.playbackStarted) {
        this.playbackStarted = true;
        this.syncAudioUi(video);
        this.watchAudioOutput(video, hash, status);
        this._triedAudioTracks = new Set([this.playbackProfile?.audioTrack ?? initialTrack]);
        this.log(`Reproduciendo: ${titleDisplay} — pulsa "PULSA AQUÍ PARA ESCUCHAR"`);
        this.setUIState(false);
        if (player) this.applyKnownDuration(player, status);
        if (!this._subtitlesLoaded) {
          this.loadSubtitles(video, hash).catch(() => {});
        }
      }
    };

    const bootTimeout = setTimeout(() => {
      if (!this.playbackStarted) {
        player?.setBooting?.(false);
        this.playbackBooting = false;
        this.log('El video tarda en arrancar — sigue descargando, no recargues la pagina.', true);
        this.setPlayerOverlay('Esperando datos del torrent…\nSigue conectando peers', 'loading');
      }
    }, 45000);

    video.addEventListener('canplay', () => {
      clearTimeout(bootTimeout);
      markPlaybackReady();
    }, { once: true });

    video.addEventListener('loadeddata', markPlaybackReady);

    video.addEventListener('volumechange', () => this.syncAudioUi(video));

    video.addEventListener('error', () => {
      clearTimeout(bootTimeout);
      const resumeAt = video.currentTime || 0;

      if (this.playbackStarted && resumeAt > 30) {
        void this.handleMidPlaybackError(video, hash, status);
        return;
      }

      this.playbackBooting = false;
      this.playbackStarted = false;
      if (this.tryNextAudioTrack(video, hash, status)) return;
      const code = video.error?.code;
      this.log(`Error de reproducción (${code ?? '?'}). Prueba otra calidad MP4 H264/AAC.`, true);
      this.setUIState(false);
    });

    if (this.needsTranscodedContainer(status)) {
      this.log('Convirtiendo MKV/AVI a MP4/AAC en el stream...');
    } else if (isStandaloneApp()) {
      this.log('Descargando inicio del video en el dispositivo...');
    } else {
      this.log('Reproduciendo stream del archivo.');
    }

    const probe = await this.loadAudioTracks(hash);
    if (probe) {
      this.audioProbe = probe;
      if (probe.recommended != null && !probe.fallback) {
        initialTrack = this.normalizeAudioTrack(probe.recommended);
        this.selectedAudioTrack = initialTrack;
        if (this.playbackProfile) this.playbackProfile.audioTrack = initialTrack;
      }
    }

    const trackInfo = probe?.tracks?.find((t) => t.index === initialTrack);
    if (this.needsTranscodedContainer(status)) {
      this.setPlayerOverlay('Preparando stream compatible...\nEspera unos segundos', 'loading');
    } else if (trackInfo && this.trackNeedsStreamAac(trackInfo)) {
      this.log(`Audio ${trackInfo.codec} — preparando stream AAC compatible.`);
    }

    const streamUrl = this.buildStreamUrl(hash, { audioTrack: initialTrack, probe, preferSpanish, status });
    if (!streamUrl) {
      this.playbackBooting = false;
      this.setPlayerOverlay('No se pudo iniciar el stream — espera más peers o prueba otra calidad.', 'error');
      return false;
    }
    video.src = streamUrl;
    video.load();
    video.play().catch(() => {});
    this.setupAudioControls(video, hash, status, probe);
    if (this.isDownloadComplete(status)) {
      player?.setDownloadComplete?.(true);
    }
    this.refreshAudioProbeInBackground(hash, video, status);

    if (video.readyState >= 2) {
      clearTimeout(bootTimeout);
      markPlaybackReady();
    }

    return true;
  }

  recoverVideoStream() {
    const playback = this.activePlayback;
    if (!playback?.video || !this.activeHash) return;
    const { video } = playback;
    if (!video.error && video.networkState !== 3) return;

    const resumeAt = video.currentTime || 0;
    const wasPaused = video.paused;
    const muted = video.muted;
    const volume = video.volume;

    let streamUrl;
    const track = this.playbackProfile?.audioTrack ?? this.selectedAudioTrack ?? 0;
    const preferSpanish = this.preferSpanish || this.playbackProfile?.preferSpanish;
    if (video.src.includes('/play')) {
      streamUrl = this.buildPlayUrl(this.activeHash, track);
    } else {
      streamUrl = this.buildStreamUrl(this.activeHash, {
        audioTrack: track,
        probe: this.audioProbe,
        preferSpanish,
        status: playback.status
      });
    }

    video.src = streamUrl;
    video.load();
    video.addEventListener('loadedmetadata', () => {
      if (resumeAt > 1) {
        try { video.currentTime = resumeAt; } catch { /* ignore */ }
      }
      video.muted = muted;
      video.volume = volume;
    }, { once: true });
    if (!wasPaused) video.play().catch(() => {});
    this.loadSubtitles(video, this.activeHash).catch(() => {});
    this.log(isStandaloneApp() ? 'Stream reconectado.' : 'Stream reconectado tras reinicio del servidor.');
  }

  async pollStatus(titleDisplay) {
    if (this.telemetryInterval) clearInterval(this.telemetryInterval);
    this._backendFailCount = 0;

    this.telemetryInterval = setInterval(async () => {
      try {
        let res;
        try {
          res = await this.apiFetch(`/api/torrent/${this.activeHash}`);
        } catch {
          this._backendFailCount += 1;
          if (this._backendFailCount === 1 || this._backendFailCount % 8 === 0) {
            this.log('Servidor reiniciando — reintentando conexión...');
          }
          if (this._backendFailCount >= 4 && this.activeMagnet) {
            await this.ensureTorrentOnServer(this.activeMagnet).catch(() => {});
          }
          return;
        }

        if (res.status >= 500) {
          this._backendFailCount += 1;
          if (this._backendFailCount <= 2 || this._backendFailCount % 8 === 0) {
            this.log('Servidor ocupado o reiniciando — reintentando...');
          }
          if (this._backendFailCount >= 3 && this.activeMagnet) {
            await this.ensureTorrentOnServer(this.activeMagnet).catch(() => {});
          }
          return;
        }

        const wasRecovering = this._backendFailCount > 0 || this._torrent404Count > 0;
        this._backendFailCount = 0;

        if (res.status === 202) return;

        if (res.status === 404) {
          this._torrent404Count += 1;
          if (this.activeMagnet) {
            if (this._torrent404Count === 1) {
              this.log('Torrent no encontrado — reconectando al servidor...');
            }
            await this.ensureTorrentOnServer(this.activeMagnet).catch(() => {});
          }
          if (this._torrent404Count >= 20) {
            this.log('No se pudo recuperar el torrent. Vuelve a elegir la película.', true);
            this.setPlayerOverlay('Torrent perdido — elige la película otra vez', 'error');
            clearInterval(this.telemetryInterval);
          }
          return;
        }

        this._torrent404Count = 0;

        if (!res.ok) return;

        const status = await res.json();
        this.updateMetrics(status);
        if (this.activePlayback?.status) {
          this.activePlayback.status = { ...this.activePlayback.status, ...status };
        }
        if (this.getActivePlayer()) {
          this.applyKnownDuration(this.getActivePlayer(), status);
        }

        if (wasRecovering) {
          const v = this.activePlayback?.video;
          if (v && (v.error || v.networkState === 3)) {
            this.recoverVideoStream();
          }
        }

        if (status.peers > 0) {
          this.clearPeerWait();
          this._stallTicks = 0;
        }

        const pct = Math.round((status.progress ?? 0) * 100);
        const headBytes = status.startupBytes ?? status.downloadedHeadBytes ?? 0;
        const totalDl = status.downloadedBytes ?? 0;
        const displayPct = pct > 0 ? pct : headBytes > 0 ? Math.max(1, Math.round((headBytes / Math.max(status.fileLength || 1, 1)) * 100)) : 0;
        const speed = this.formatBytes(status.downloadSpeed ?? 0);
        const peers = status.peers ?? 0;

        const video = this.activePlayback?.video;
        const hasFrames = video && video.readyState >= 2;

        if (video && this.playbackStarted && hasFrames) {
          this.clearPlayerOverlay();
        } else if (video && this.playbackBooting && hasFrames) {
          this.clearPlayerOverlay();
        } else if (!this.playbackStarted && !this.playbackBooting) {
          const minBytes = this.minStreamBytes();
          const waitingMs = this._startupWaitSince ? Date.now() - this._startupWaitSince : 0;
          const dlSpeed = status.downloadSpeed ?? 0;

          if (isStandaloneApp() && (dlSpeed > 0 || headBytes >= minBytes || totalDl >= minBytes)) {
            this.setPlayerOverlay(
              `Descargando… ${displayPct}% · ${this.formatBytes(Math.max(headBytes, totalDl))} · ${this.formatBytes(dlSpeed)}/s`,
              'info'
            );
          } else if (waitingMs > 45000 && peers === 0 && headBytes < minBytes && dlSpeed < 2048) {
            this.setPlayerOverlay(
              isStandaloneApp()
                ? 'Sin fuentes activas\nPrueba Populares (YTS) en MP4 720p/1080p'
                : 'Este torrent no entrega el inicio del video\nPrueba otra calidad (720p/1080p YTS)',
              'error'
            );
          } else {
            this.setPlayerOverlay(
              `${isStandaloneApp() ? 'Descargando' : 'Conectando'}… ${displayPct}% · ${this.formatBytes(Math.max(headBytes, totalDl))} · ${peers} peers` +
              (dlSpeed > 0 ? ` · ${this.formatBytes(dlSpeed)}/s` : ''),
              peers === 0 && dlSpeed === 0 ? 'loading' : 'info'
            );
          }
        } else if (hasFrames) {
          this.clearPlayerOverlay();
        }

        if ((status.peers ?? 0) === 0 && (status.progress ?? 0) < 0.005 && (status.downloadSpeed ?? 0) < 2048) {
          this._stallTicks += 1;
          if (this._stallTicks === 20) {
            this.log('Sin fuentes activas — buscando web seeds y trackers...', true);
            this.apiFetch(`/api/torrent/${this.activeHash}/reannounce`, { method: 'POST' }).catch(() => {});
          }
          if (this._stallTicks === 50) {
            this.log('Este torrent no tiene fuentes activas. Prueba Populares (YTS) en MP4.', true);
            this.setPlayerOverlay(
              'Sin fuentes de descarga\nElige Populares (YTS) · MP4 720p/1080p',
              'error'
            );
          }
        } else {
          this._stallTicks = 0;
        }

        if (status.ready && status.fileName && !this.playbackStarted && !this.playbackBooting) {
          const canPlay = status.canStream || this.canStartStream(status);
          if (!canPlay && isStandaloneApp()) {
            if (status.paused) {
              this.apiFetch(`/api/torrent/${this.activeHash}/reannounce`, { method: 'POST' }).catch(() => {});
            }
            // Esperar a tener buffer mínimo en móvil
          } else {
          if (!this.activeMovie || !this.activeMovie.title) {
            this.activeMovie = this.deriveMovieFromTorrentName(status.name);
          }
          this.log(`Metadatos listos: ${status.fileName}. Iniciando reproductor...`);
          const ok = await this.startPlayback(this.activeHash, titleDisplay, status);
          if (!ok) this.playbackStarted = false;
          }
        }

        if (this.getActivePlayer()) {
          this.applyKnownDuration(this.getActivePlayer(), status);
        }

        if (this.isDownloadComplete(status) && !this._handledDownloadComplete) {
          this._handledDownloadComplete = true;
          if (this.activePlayback) {
            this.activePlayback.status = { ...this.activePlayback.status, ...status };
          }
          if (this.playbackStarted && !this.playbackBooting) {
            const video = this.activePlayback?.video;
            if (video) void this.onDownloadComplete(video, status);
          }
        } else if (status.progress >= 1 && !this._handledDownloadComplete) {
          this._handledDownloadComplete = true;
          this.log('Descarga completa — ya puedes guardar la película en tu dispositivo.');
        }

        this.updateSaveButton(status);
      } catch {
        // ignore transient poll errors
      }
    }, 1000);
  }

  async processMagnet(magnetURI, titleDisplay = 'Manual Payload', { fromRoute = false } = {}) {
    if (!magnetURI) return;

    this.showWatchView();
    if (this.ui.watchTitle) this.ui.watchTitle.textContent = titleDisplay;
    this.log(isStandaloneApp() ? 'Iniciando descarga en el teléfono...' : 'Enviando magnet al puente Node...');
    this.setPlayerOverlay(isStandaloneApp() ? 'Preparando descarga…' : 'Conectando al swarm P2P...', 'loading');
    this.setUIState(true);
    this.clearPeerWait();
    if (this.telemetryInterval) clearInterval(this.telemetryInterval);

    const hash = this.parseInfoHash(magnetURI);
    if (hash && !fromRoute) this.navigate({ type: 'watch', hash }, { replace: true });

    if (this.activeHash && this.activeHash !== hash) {
      await this.apiFetch(`/api/torrent/${this.activeHash}`, { method: 'DELETE' }).catch(() => {});
    }

    this.activeMagnet = magnetURI;
    this._torrent404Count = 0;
    this._streamReloadAtBytes = 0;
    this._handledDownloadComplete = false;
    this._saveInProgress = false;
    this._startupWaitSince = Date.now();
    this.playbackStarted = false;
    this.playbackBooting = false;
    this.activeHash = null;

    try {
      await ensureMobileBackend();
      const status = await this.waitForTorrent(magnetURI);
      this.activeHash = status.hash;
      if (!this.activeMovie) {
        this.activeMovie = this.deriveMovieFromTorrentName(status.name);
      }
      this.log(isStandaloneApp() ? `Torrent añadido: ${titleDisplay}` : `Swarm conectado (TCP/UDP). ${titleDisplay}`);
      this.pollStatus(titleDisplay);

      if (status.ready && status.fileName && (status.canStream || this.canStartStream(status))) {
        await this.startPlayback(this.activeHash, titleDisplay, status);
      }

      this.peerWaitTimeout = setTimeout(async () => {
        const res = await this.apiFetch(`/api/torrent/${this.activeHash}`);
        if (!res.ok) return;
        const current = await res.json();
        if (current.peers === 0 && current.progress < 0.01 && (current.downloadSpeed ?? 0) < 2048 && !this.playbackStarted) {
          this.log('Sin fuentes aún. Prueba Populares (YTS) en MP4.', true);
        }
      }, 45000);
    } catch (err) {
      this.log(err.message, true);
      this.setUIState(false);
    }
  }

  setUIState(isProcessing, mode = 'streaming') {
    // Nunca bloquear navegación lateral (Populares / Latino / géneros)
    this.ui.searchBtn && (this.ui.searchBtn.disabled = isProcessing && mode === 'searching');
    this.ui.streamBtn && (this.ui.streamBtn.disabled = isProcessing && mode === 'streaming');
  }

  updateMetrics(status) {
    this.ui.peers.textContent = status.peers ?? 0;
    this.ui.dl.textContent = this.formatBytes(status.downloadSpeed ?? 0) + '/s';
    this.ui.ul.textContent = this.formatBytes(status.uploadSpeed ?? 0) + '/s';
    if (this.ui.dlProgress) {
      const pct = Math.round((status.progress ?? 0) * 100);
      this.ui.dlProgress.textContent = `${pct}%`;
    }
  }

  formatBytes(bytes) {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  }
}

document.addEventListener('DOMContentLoaded', () => {
  try {
    window.streamEngine = new P2PStreamController();
  } catch (err) {
    console.error('[Peñículas] error al iniciar:', err);
    const toast = document.getElementById('sys-log');
    if (toast) {
      toast.textContent = `Error al iniciar: ${err.message}`;
      toast.className = 'status-toast visible error';
    }
  }
});
