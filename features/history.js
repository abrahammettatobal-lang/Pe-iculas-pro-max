/**
 * Historial de búsquedas y de reproducción — Peñículas Pro Max.
 *
 * Contratos de localStorage (NO cambiar: otros módulos dependen de ellos):
 *   'ppm_search_history' -> [{ query: string, at: number }]          (más reciente primero, máx 20)
 *   'ppm_watch_history'  -> [{ hash, imdb, title, year, genres: [], source, cover,
 *                              position, duration, updatedAt, completed? }]  (más reciente primero, máx 100)
 */

export const SEARCH_KEY = 'ppm_search_history';
export const WATCH_KEY = 'ppm_watch_history';
const SEARCH_MAX = 20;
const WATCH_MAX = 300;

/* ---------------- utilidades ---------------- */

function readJson(key) {
  try {
    const raw = localStorage.getItem(key);
    const data = raw ? JSON.parse(raw) : [];
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch { /* cuota llena o modo privado: se ignora */ }
}

/** Minúsculas, sin acentos, espacios colapsados. */
export function normalizeText(str) {
  return String(str ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function emit(name, detail) {
  try { window.dispatchEvent(new CustomEvent(name, { detail })); } catch { /* sin window */ }
}

/* ---------------- historial de búsquedas ---------------- */

export function getSearches() {
  return readJson(SEARCH_KEY).filter((e) => e && typeof e.query === 'string' && e.query.trim());
}

export function addSearch(query) {
  const q = String(query ?? '').replace(/\s+/g, ' ').trim();
  if (!q || q.length > 120) return getSearches();
  const norm = normalizeText(q);
  const list = getSearches().filter((e) => normalizeText(e.query) !== norm);
  list.unshift({ query: q, at: Date.now() });
  const out = list.slice(0, SEARCH_MAX);
  writeJson(SEARCH_KEY, out);
  return out;
}

export function removeSearch(query) {
  const norm = normalizeText(query);
  const out = getSearches().filter((e) => normalizeText(e.query) !== norm);
  writeJson(SEARCH_KEY, out);
  return out;
}

export function clearSearches() {
  writeJson(SEARCH_KEY, []);
}

/* ---------------- historial de reproducción ---------------- */

export function getWatchHistory() {
  return readJson(WATCH_KEY).filter((e) => e && typeof e.hash === 'string' && e.hash);
}

/**
 * Inserta o actualiza (fusiona por hash, case-insensitive) y mueve al principio.
 * Los campos undefined/null del entry no pisan valores ya guardados.
 */
export function recordWatch(entry) {
  if (!entry || !entry.hash) return null;
  const hash = String(entry.hash).toLowerCase();
  const list = getWatchHistory();
  const idx = list.findIndex((e) => String(e.hash).toLowerCase() === hash);
  const prev = idx >= 0 ? list[idx] : {};
  if (idx >= 0) list.splice(idx, 1);

  const pick = (k, fallback) => (entry[k] !== undefined && entry[k] !== null ? entry[k] : (prev[k] ?? fallback));
  const genres = Array.isArray(entry.genres) && entry.genres.length ? entry.genres
    : (Array.isArray(prev.genres) ? prev.genres : []);

  const merged = {
    hash,
    imdb: pick('imdb', null),
    title: pick('title', null),
    year: pick('year', null),
    genres: genres.map(String),
    source: pick('source', null),
    cover: pick('cover', null),
    position: Math.max(0, Number(pick('position', 0)) || 0),
    duration: Math.max(0, Number(pick('duration', 0)) || 0),
    updatedAt: Number(entry.updatedAt) || Date.now(),
    completed: Boolean(pick('completed', false))
  };
  list.unshift(merged);
  writeJson(WATCH_KEY, list.slice(0, WATCH_MAX));
  emit('ppm:watch-history-changed', { hash });
  return merged;
}

export function removeWatch(hash) {
  const h = String(hash ?? '').toLowerCase();
  const out = getWatchHistory().filter((e) => String(e.hash).toLowerCase() !== h);
  writeJson(WATCH_KEY, out);
  emit('ppm:watch-history-changed', { hash: h });
  return out;
}

export function clearWatchHistory() {
  writeJson(WATCH_KEY, []);
  emit('ppm:watch-history-changed', { hash: null });
}

/* ---------------- desplegable bajo el buscador ---------------- */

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

const ICON_CLOCK = ['M12 7v5l3 2', 'M3.5 12a8.5 8.5 0 1 0 2.5-6', 'M3 4v4h4'];
const ICON_X = ['M6 6l12 12', 'M18 6L6 18'];

let uid = 0;

/**
 * Adjunta el panel de búsquedas recientes al input.
 * @param {HTMLInputElement} inputEl
 * @param {{ onPick?: (query: string) => void, max?: number }} opts
 * @returns {() => void} detach
 */
export function attachSearchHistory(inputEl, { onPick, max = 8 } = {}) {
  if (!inputEl) return () => {};
  const container = inputEl.closest('.search-form') || inputEl.parentElement;
  const id = `ppm-search-history-${++uid}`;

  const panel = document.createElement('div');
  panel.className = 'search-history hidden';
  panel.id = id;
  panel.setAttribute('role', 'listbox');
  panel.setAttribute('aria-label', 'Búsquedas recientes');
  container.appendChild(panel);

  inputEl.setAttribute('aria-controls', id);
  inputEl.setAttribute('aria-autocomplete', 'list');
  inputEl.setAttribute('aria-expanded', 'false');

  let items = [];
  let active = -1;
  let open = false;

  function setActive(i) {
    const rows = panel.querySelectorAll('.search-history-row');
    rows.forEach((r, n) => {
      const on = n === i;
      r.classList.toggle('is-active', on);
      r.setAttribute('aria-selected', on ? 'true' : 'false');
      if (on) r.scrollIntoView({ block: 'nearest' });
    });
    active = i;
    if (i >= 0 && rows[i]) inputEl.setAttribute('aria-activedescendant', rows[i].id);
    else inputEl.removeAttribute('aria-activedescendant');
  }

  function close() {
    if (!open) return;
    open = false;
    panel.classList.add('hidden');
    inputEl.setAttribute('aria-expanded', 'false');
    inputEl.removeAttribute('aria-activedescendant');
    active = -1;
  }

  function pick(query) {
    close();
    inputEl.value = query;
    if (typeof onPick === 'function') onPick(query);
  }

  function render() {
    const typed = normalizeText(inputEl.value);
    const all = getSearches();
    let list = all;
    if (typed) {
      const pre = [];
      const sub = [];
      for (const e of all) {
        const n = normalizeText(e.query);
        if (n === typed) continue; // ya está escrito tal cual
        if (n.startsWith(typed)) pre.push(e);
        else if (n.includes(typed)) sub.push(e);
      }
      list = pre.concat(sub);
    }
    items = list.slice(0, max);
    panel.textContent = '';

    if (!items.length) {
      close();
      return;
    }

    const head = document.createElement('div');
    head.className = 'search-history-head';
    const label = document.createElement('span');
    label.textContent = 'Recientes';
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'search-history-clear';
    clearBtn.textContent = 'Borrar historial';
    clearBtn.addEventListener('click', () => {
      clearSearches();
      close();
      inputEl.focus();
    });
    head.append(label, clearBtn);
    panel.appendChild(head);

    items.forEach((entry, i) => {
      const row = document.createElement('div');
      row.className = 'search-history-row';
      row.id = `${id}-opt-${i}`;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', 'false');

      const main = document.createElement('button');
      main.type = 'button';
      main.className = 'search-history-pick';
      main.tabIndex = -1;
      main.appendChild(svgIcon(ICON_CLOCK, 'search-history-icon'));
      const text = document.createElement('span');
      text.className = 'search-history-text';
      text.textContent = entry.query;
      main.appendChild(text);
      main.addEventListener('click', () => pick(entry.query));

      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'search-history-remove';
      rm.tabIndex = -1;
      rm.setAttribute('aria-label', `Quitar "${entry.query}" del historial`);
      rm.appendChild(svgIcon(ICON_X));
      rm.addEventListener('click', (ev) => {
        ev.stopPropagation();
        removeSearch(entry.query);
        render();
        inputEl.focus();
      });

      row.append(main, rm);
      row.addEventListener('mousemove', () => { if (active !== i) setActive(i); });
      panel.appendChild(row);
    });

    open = true;
    panel.classList.remove('hidden');
    inputEl.setAttribute('aria-expanded', 'true');
    setActive(-1);
  }

  const onFocus = () => render();
  const onInput = () => render();
  const onKeyDown = (ev) => {
    if (ev.key === 'ArrowDown') {
      if (!open) { render(); if (!open) return; }
      ev.preventDefault();
      setActive(active + 1 >= items.length ? 0 : active + 1);
    } else if (ev.key === 'ArrowUp') {
      if (!open) return;
      ev.preventDefault();
      setActive(active - 1 < 0 ? items.length - 1 : active - 1);
    } else if (ev.key === 'Enter') {
      if (open && active >= 0 && items[active]) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        pick(items[active].query);
      } else {
        close();
      }
    } else if (ev.key === 'Escape') {
      if (open) { ev.preventDefault(); close(); }
    } else if (ev.key === 'Tab') {
      close();
    }
  };
  // Evita que el input pierda el foco al tocar/clicar dentro del panel.
  const onPanelDown = (ev) => { ev.preventDefault(); };
  const onBlur = () => {
    setTimeout(() => {
      if (document.activeElement !== inputEl && !panel.contains(document.activeElement)) close();
    }, 120);
  };
  const onDocDown = (ev) => {
    if (!open) return;
    if (ev.target === inputEl || panel.contains(ev.target)) return;
    close();
  };

  inputEl.addEventListener('focus', onFocus);
  inputEl.addEventListener('input', onInput);
  inputEl.addEventListener('keydown', onKeyDown, true);
  inputEl.addEventListener('blur', onBlur);
  panel.addEventListener('pointerdown', onPanelDown);
  panel.addEventListener('mousedown', onPanelDown);
  document.addEventListener('pointerdown', onDocDown, true);

  return function detach() {
    inputEl.removeEventListener('focus', onFocus);
    inputEl.removeEventListener('input', onInput);
    inputEl.removeEventListener('keydown', onKeyDown, true);
    inputEl.removeEventListener('blur', onBlur);
    panel.removeEventListener('pointerdown', onPanelDown);
    panel.removeEventListener('mousedown', onPanelDown);
    document.removeEventListener('pointerdown', onDocDown, true);
    inputEl.removeAttribute('aria-controls');
    inputEl.removeAttribute('aria-autocomplete');
    inputEl.removeAttribute('aria-expanded');
    inputEl.removeAttribute('aria-activedescendant');
    panel.remove();
  };
}
