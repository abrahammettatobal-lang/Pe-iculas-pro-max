/**
 * Ficha de película dentro de la hoja de calidades: póster, datos, sinopsis,
 * acciones (Mi lista, Compartir, Tráiler, No me interesa) y "Similares".
 */

const ICON = {
  heart: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10Z"/>',
  share: '<path d="M12 4v11M7.5 8.5 12 4l4.5 4.5M5 13v6h14v-6"/>',
  play: '<path d="M8 5.5v13l10.5-6.5Z"/>',
  hide: '<path d="M4 4l16 16M10.6 6.1A9.6 9.6 0 0 1 12 6c5 0 8.5 4.5 9 6-.3.8-1.2 2.3-2.6 3.6M6.6 7.6C4.6 9 3.3 11 3 12c.5 1.5 4 6 9 6 1.4 0 2.6-.3 3.7-.8M9.9 10a3 3 0 0 0 4.1 4.1"/>'
};

const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

const GENRE_ES = {
  action: 'Acción', adventure: 'Aventura', animation: 'Animación', biography: 'Biografía',
  comedy: 'Comedia', crime: 'Crimen', documentary: 'Documental', drama: 'Drama',
  family: 'Familia', fantasy: 'Fantasía', 'film-noir': 'Cine negro', history: 'Historia',
  horror: 'Terror', music: 'Música', musical: 'Musical', mystery: 'Misterio',
  romance: 'Romance', 'sci-fi': 'Ciencia ficción', sport: 'Deportes', thriller: 'Suspenso',
  war: 'Bélica', western: 'Western'
};

export function genreEs(g) {
  const k = String(g || '').toLowerCase().trim();
  return GENRE_ES[k] || g;
}

function formatRuntime(min) {
  const m = Number(min);
  if (!m || !Number.isFinite(m)) return '';
  const h = Math.floor(m / 60);
  return h ? `${h} h ${String(m % 60).padStart(2, '0')} min` : `${m} min`;
}

function metaLine(movie) {
  return [
    movie.year,
    movie.rating != null && movie.rating !== 0 ? `★ ${movie.rating}` : '',
    formatRuntime(movie.runtime),
    movie.source === 'latino' ? 'Español' : ''
  ].filter(Boolean).map(esc).join(' · ');
}

/**
 * Pinta la cabecera de la ficha. Devuelve { update(details), setFavorite(bool) }.
 */
export function renderDetails(el, movie, { title, subtitle, favorite, onFavorite, onShare, onDismiss } = {}) {
  const cover = movie.large_cover_image || movie.medium_cover_image;
  const genres = (movie.genres || []).slice(0, 4);
  el.innerHTML = `
    <div class="md-head">
      <div class="md-poster${cover ? '' : ' is-empty'}">
        ${cover ? `<img src="${esc(cover)}" alt="" loading="lazy">` : '<span>SIN PÓSTER</span>'}
      </div>
      <div class="md-info">
        <h2 class="md-title" id="torrent-title">${esc(title || movie.title)}</h2>
        ${subtitle ? `<p class="md-sub">${esc(subtitle)}</p>` : ''}
        <p class="md-meta">${metaLine(movie)}</p>
        <div class="md-genres">${genres.map((g) => `<span>${esc(genreEs(g))}</span>`).join('')}</div>
      </div>
    </div>
    <p class="md-synopsis${movie.imdb_code ? ' is-loading' : ''}">${movie.imdb_code ? 'Cargando sinopsis…' : ''}</p>
    <div class="md-actions">
      <button type="button" class="md-action md-fav" aria-pressed="${favorite ? 'true' : 'false'}">
        ${svg(ICON.heart)}<span>${favorite ? 'En Mi lista' : 'Mi lista'}</span>
      </button>
      <button type="button" class="md-action md-share">${svg(ICON.share)}<span>Compartir</span></button>
      <button type="button" class="md-action md-trailer hidden">${svg(ICON.play)}<span>Tráiler</span></button>
      <button type="button" class="md-action md-dismiss">${svg(ICON.hide)}<span>No me interesa</span></button>
    </div>
  `;

  const favBtn = el.querySelector('.md-fav');
  const setFavorite = (on) => {
    favBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    favBtn.querySelector('span').textContent = on ? 'En Mi lista' : 'Mi lista';
  };
  favBtn.addEventListener('click', () => setFavorite(onFavorite?.()));
  el.querySelector('.md-share').addEventListener('click', () => onShare?.());
  el.querySelector('.md-dismiss').addEventListener('click', () => onDismiss?.());
  const trailerBtn = el.querySelector('.md-trailer');
  trailerBtn.addEventListener('click', () => {
    if (trailerBtn.dataset.yt) openTrailer(trailerBtn.dataset.yt, title || movie.title);
  });

  const synopsis = el.querySelector('.md-synopsis');
  synopsis.addEventListener('click', () => synopsis.classList.toggle('is-open'));

  return {
    setFavorite,
    update(details) {
      if (!details) {
        synopsis.classList.remove('is-loading');
        if (synopsis.textContent === 'Cargando sinopsis…') synopsis.textContent = '';
        return;
      }
      const text = details.description_full || details.summary || details.description_intro || '';
      synopsis.classList.remove('is-loading');
      synopsis.textContent = text;
      if (details.runtime && !movie.runtime) {
        movie.runtime = details.runtime;
        el.querySelector('.md-meta').innerHTML = metaLine(movie);
      }
      if ((!movie.genres || !movie.genres.length) && details.genres?.length) {
        movie.genres = details.genres;
        el.querySelector('.md-genres').innerHTML = details.genres.slice(0, 4)
          .map((g) => `<span>${esc(genreEs(g))}</span>`).join('');
      }
      if (details.yt_trailer_code) {
        trailerBtn.dataset.yt = details.yt_trailer_code;
        trailerBtn.classList.remove('hidden');
      }
    }
  };
}

/** Reproduce el tráiler de YouTube dentro de la app, en un visor superpuesto. */
export function openTrailer(code, name = '') {
  document.querySelector('.trailer-overlay')?.remove();
  const id = encodeURIComponent(code);
  const overlay = document.createElement('div');
  overlay.className = 'trailer-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', `Tráiler${name ? ` de ${name}` : ''}`);
  overlay.innerHTML = `
    <div class="trailer-box">
      <div class="trailer-bar">
        <span class="trailer-name">${esc(name ? `Tráiler · ${name}` : 'Tráiler')}</span>
        <button type="button" class="trailer-close" aria-label="Cerrar tráiler">✕</button>
      </div>
      <div class="trailer-frame">
        <iframe src="https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0&playsinline=1&modestbranding=1"
          title="Tráiler" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen
          referrerpolicy="strict-origin-when-cross-origin"></iframe>
      </div>
    </div>
  `;
  const close = () => {
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(); }
  };
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  overlay.querySelector('.trailer-close').addEventListener('click', close);
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(overlay);
  overlay.querySelector('.trailer-close').focus();
  return close;
}

/** Comparte el título con la hoja nativa del sistema o lo copia al portapapeles. */
export async function shareMovie(movie, title) {
  const name = title || movie.title;
  const text = `${name}${movie.year ? ` (${movie.year})` : ''} — la estoy viendo en Peñículas Pro Max`;
  try {
    if (navigator.share) {
      await navigator.share({ title: name, text });
      return 'shared';
    }
  } catch (err) {
    if (err?.name === 'AbortError') return 'cancelled';
  }
  try {
    await navigator.clipboard.writeText(text);
    return 'copied';
  } catch {
    return 'failed';
  }
}
