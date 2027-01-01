/**
 * Filas horizontales estilo Netflix para la portada:
 *  - "Top 10 de hoy" con números gigantes
 *  - "Mejor calificadas" y "Estrenos recientes" (del catálogo ya cargado)
 *  - Filas por género que se cargan solas al acercarse con el scroll
 *
 * renderCategoryRows(container, {
 *   pool,            // películas ya cargadas y filtradas
 *   genres,          // [{ id, label }] filas de género a mostrar
 *   fetchGenre,      // async (id) => movies[]
 *   accept,          // (movie) => boolean  (filtros / perfil infantil)
 *   onPick,          // (movie) => void
 *   onSeeAll,        // (genre) => void
 *   displayTitle,    // (movie) => { main, sub }
 *   seedsOf          // (movie) => number
 * })
 */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

const ROW_ACCENTS = ['green', 'blue', 'purple', 'pink', 'orange', 'yellow'];

let observer = null;
let renderToken = 0;

function movieKey(m) {
  return m.imdb_code || m.id || m.title;
}

function qualityOf(movie) {
  const qs = (movie.torrents || []).filter((t) => t.seeds > 0).map((t) => t.quality);
  if (qs.includes('2160p')) return '4K';
  if (qs.includes('1080p')) return 'HD';
  return qs[0] || '';
}

function buildCard(movie, opts, rank = 0) {
  const li = document.createElement('li');
  li.className = rank ? 'nx-item nx-item--top' : 'nx-item';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'nx-card';
  const { main } = opts.displayTitle(movie);
  const cover = movie.medium_cover_image || movie.large_cover_image;
  const rating = Number(movie.rating) > 0 ? `★ ${movie.rating}` : '';
  const q = qualityOf(movie);
  btn.setAttribute('aria-label', `${rank ? `Número ${rank}: ` : ''}${main}${movie.year ? ` (${movie.year})` : ''}`);
  btn.innerHTML = `
    ${rank ? `<span class="nx-rank" aria-hidden="true">${rank}</span>` : ''}
    <span class="nx-poster">
      ${cover
        ? `<img src="${esc(cover)}" alt="" loading="lazy" decoding="async">`
        : `<span class="nx-poster-fallback">${esc(main)}</span>`}
      ${q ? `<span class="nx-q">${esc(q)}</span>` : ''}
      <span class="nx-info">
        <span class="nx-title">${esc(main)}</span>
        <span class="nx-meta">${esc([movie.year, rating].filter(Boolean).join(' · '))}</span>
      </span>
    </span>`;
  btn.addEventListener('click', () => opts.onPick?.(movie));
  li.appendChild(btn);
  return li;
}

function buildRow({ title, accent, seeAll, top = false }) {
  const section = document.createElement('section');
  section.className = `nx-row nx-row--${accent}${top ? ' nx-row--top' : ''}`;
  section.setAttribute('aria-label', title);
  section.innerHTML = `
    <div class="nx-row-head">
      <h2 class="nx-row-title">${esc(title)}</h2>
      ${seeAll ? '<button type="button" class="nx-see-all">Ver todo <span aria-hidden="true">›</span></button>' : ''}
    </div>
    <div class="nx-row-body">
      <button type="button" class="nx-arrow nx-arrow--prev" aria-label="Anteriores" tabindex="-1">‹</button>
      <ul class="nx-list" role="list"></ul>
      <button type="button" class="nx-arrow nx-arrow--next" aria-label="Siguientes" tabindex="-1">›</button>
    </div>`;
  const list = section.querySelector('.nx-list');
  const prev = section.querySelector('.nx-arrow--prev');
  const next = section.querySelector('.nx-arrow--next');
  const syncArrows = () => {
    const max = list.scrollWidth - list.clientWidth - 4;
    prev.classList.toggle('is-off', list.scrollLeft <= 4);
    next.classList.toggle('is-off', list.scrollLeft >= max);
  };
  const page = (dir) => list.scrollBy({ left: dir * list.clientWidth * 0.85, behavior: 'smooth' });
  prev.addEventListener('click', () => page(-1));
  next.addEventListener('click', () => page(1));
  list.addEventListener('scroll', syncArrows, { passive: true });
  if (seeAll) section.querySelector('.nx-see-all').addEventListener('click', seeAll);
  section._sync = syncArrows;
  return { section, list };
}

function fill(row, movies, opts, { top = false } = {}) {
  row.list.textContent = '';
  movies.forEach((m, i) => row.list.appendChild(buildCard(m, opts, top ? i + 1 : 0)));
  requestAnimationFrame(() => row.section._sync?.());
}

function skeleton(row, n = 8) {
  row.list.innerHTML = Array.from({ length: n }, () => '<li class="nx-item"><span class="nx-poster nx-skel"></span></li>').join('');
}

export function clearCategoryRows(container) {
  renderToken += 1;
  observer?.disconnect();
  observer = null;
  if (container) {
    container.textContent = '';
    container.classList.add('hidden');
  }
}

export function renderCategoryRows(container, opts) {
  if (!container) return;
  clearCategoryRows(container);
  const token = renderToken;
  const pool = (opts.pool || []).filter((m) => opts.accept(m));
  const seeds = opts.seedsOf || (() => 0);
  let accentIdx = 0;
  const nextAccent = () => ROW_ACCENTS[accentIdx++ % ROW_ACCENTS.length];

  // Top 10 por actividad (seeds) del catálogo cargado
  const top = [...pool].sort((a, b) => seeds(b) - seeds(a)).slice(0, 10);
  if (top.length >= 5) {
    const row = buildRow({ title: 'Top 10 de hoy', accent: nextAccent(), top: true });
    fill(row, top, opts, { top: true });
    container.appendChild(row.section);
  }

  const rated = pool.filter((m) => Number(m.rating) >= 7)
    .sort((a, b) => Number(b.rating) - Number(a.rating)).slice(0, 20);
  if (rated.length >= 5) {
    const row = buildRow({ title: 'Mejor calificadas', accent: nextAccent() });
    fill(row, rated, opts);
    container.appendChild(row.section);
  }

  const minYear = new Date().getFullYear() - 2;
  const recent = pool.filter((m) => Number(m.year) >= minYear)
    .sort((a, b) => Number(b.year) - Number(a.year) || seeds(b) - seeds(a)).slice(0, 20);
  if (recent.length >= 5) {
    const row = buildRow({ title: 'Estrenos recientes', accent: nextAccent() });
    fill(row, recent, opts);
    container.appendChild(row.section);
  }

  // Filas por género: se piden al servidor solo cuando quedan cerca de la pantalla
  const pending = new Map();
  for (const genre of opts.genres || []) {
    const row = buildRow({ title: genre.label, accent: nextAccent(), seeAll: () => opts.onSeeAll?.(genre) });
    skeleton(row);
    container.appendChild(row.section);
    pending.set(row.section, { row, genre });
  }

  const load = async (section) => {
    const job = pending.get(section);
    if (!job) return;
    pending.delete(section);
    observer?.unobserve(section);
    try {
      const seen = new Set();
      const movies = (await opts.fetchGenre(job.genre.id))
        .filter((m) => opts.accept(m))
        .filter((m) => { const k = movieKey(m); if (seen.has(k)) return false; seen.add(k); return true; })
        .slice(0, 20);
      if (token !== renderToken) return;
      if (movies.length < 3) { section.remove(); return; }
      fill(job.row, movies, opts);
    } catch {
      if (token === renderToken) section.remove();
    }
  };

  if (pending.size) {
    if ('IntersectionObserver' in window) {
      observer = new IntersectionObserver((entries) => {
        entries.filter((e) => e.isIntersecting).forEach((e) => void load(e.target));
      }, { root: document.querySelector('.app-main'), rootMargin: '0px 0px 500px 0px' });
      pending.forEach((_, section) => observer.observe(section));
    } else {
      pending.forEach((_, section) => void load(section));
    }
  }

  container.classList.toggle('hidden', !container.children.length);
}
