/**
 * Pantalla "Historial": todo lo que se ha reproducido, agrupado por día,
 * con progreso, "Seguir viendo" / "Ver de nuevo" y quitar entradas.
 */
import { getWatchHistory, removeWatch } from './history.js';
import { formatRemaining } from './resume.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

const ICON = {
  play: '<path d="M8 5.5v13l10.5-6.5Z"/>',
  replay: '<path d="M4 12a8 8 0 1 0 2.6-5.9M4 4v5h5"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  film: '<rect x="3.5" y="5" width="17" height="14" rx="1.5"/><path d="M7.5 5v14M16.5 5v14M3.5 9.5h4M3.5 14.5h4M16.5 9.5h4M16.5 14.5h4"/>'
};
const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;

function startOfDay(t) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function groupLabel(ts, now = Date.now()) {
  const today = startOfDay(now);
  const day = startOfDay(ts);
  const diff = Math.round((today - day) / 86400000);
  if (diff <= 0) return 'Hoy';
  if (diff === 1) return 'Ayer';
  if (diff < 7) return 'Esta semana';
  if (diff < 31) return 'Este mes';
  return new Date(ts).toLocaleDateString('es', { month: 'long', year: 'numeric' }).replace(/^./, (c) => c.toUpperCase());
}

function timeLabel(ts, now = Date.now()) {
  const mins = Math.round((now - ts) / 60000);
  if (mins < 1) return 'ahora';
  if (mins < 60) return `hace ${mins} min`;
  const d = new Date(ts);
  const hm = d.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });
  if (startOfDay(ts) === startOfDay(now)) return hm;
  const diff = Math.round((startOfDay(now) - startOfDay(ts)) / 86400000);
  if (diff === 1) return `ayer, ${hm}`;
  if (diff < 7) return `${d.toLocaleDateString('es', { weekday: 'long' })}, ${hm}`;
  return d.toLocaleDateString('es', { day: 'numeric', month: 'short' });
}

function progressOf(e) {
  if (e.completed) return 1;
  if (!e.duration) return 0;
  return Math.min(1, Math.max(0, e.position / e.duration));
}

function statusOf(e) {
  const p = progressOf(e);
  if (e.completed || p >= 0.95) return 'Vista';
  if (e.duration && e.position > 0) return formatRemaining(e.duration - e.position);
  return 'Empezada';
}

function rowHtml(e) {
  const p = progressOf(e);
  const done = e.completed || p >= 0.95;
  const meta = [e.year, e.source === 'latino' ? 'Español' : '', timeLabel(e.updatedAt || 0)].filter(Boolean).map(esc).join(' · ');
  return `
    <li class="wh-row" data-hash="${esc(e.hash)}">
      <button type="button" class="wh-main" data-act="play" aria-label="${done ? 'Ver de nuevo' : 'Seguir viendo'} ${esc(e.title || '')}">
        <span class="wh-thumb">
          ${e.cover ? `<img src="${esc(e.cover)}" alt="" loading="lazy" onerror="this.remove()">` : ''}
          ${svg(ICON.film)}
          <span class="wh-bar"><span style="width:${Math.round(p * 100)}%"></span></span>
        </span>
        <span class="wh-body">
          <span class="wh-title">${esc(e.title || 'Sin título')}</span>
          <span class="wh-meta">${meta}</span>
          <span class="wh-status${done ? ' is-done' : ''}">${esc(statusOf(e))}</span>
        </span>
        <span class="wh-cta">${svg(done ? ICON.replay : ICON.play)}<span>${done ? 'Ver de nuevo' : 'Seguir'}</span></span>
      </button>
      <button type="button" class="wh-remove" data-act="remove" aria-label="Quitar del historial">${svg(ICON.close)}</button>
    </li>`;
}

/**
 * Pinta el historial en listEl. onPlay(entry) al pulsar una fila.
 * Devuelve el número de entradas.
 */
export function renderWatchHistory(listEl, { onPlay, query = '' } = {}) {
  if (!listEl) return 0;
  const q = query.trim().toLowerCase();
  const all = getWatchHistory()
    .slice()
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .filter((e) => !q || String(e.title || '').toLowerCase().includes(q));

  let html = '';
  let current = null;
  for (const e of all) {
    const label = groupLabel(e.updatedAt || 0);
    if (label !== current) {
      if (current !== null) html += '</ul></section>';
      current = label;
      html += `<section class="wh-group"><h3 class="wh-day">${esc(label)}</h3><ul class="wh-list">`;
    }
    html += rowHtml(e);
  }
  if (current !== null) html += '</ul></section>';
  listEl.innerHTML = html;

  if (!listEl._whBound) {
    listEl._whBound = true;
    listEl.addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-act]');
      if (!btn) return;
      const hash = btn.closest('li[data-hash]')?.dataset.hash;
      const entry = getWatchHistory().find((x) => x.hash === hash);
      if (!entry) return;
      if (btn.dataset.act === 'remove') {
        const row = btn.closest('li');
        row.classList.add('is-leaving');
        setTimeout(() => removeWatch(hash), 160); // ppm:watch-history-changed vuelve a pintar
        return;
      }
      listEl._whOnPlay?.(entry);
    });
  }
  listEl._whOnPlay = onPlay;
  return all.length;
}

export function watchHistoryStats() {
  const list = getWatchHistory();
  const done = list.filter((e) => e.completed || progressOf(e) >= 0.95).length;
  const seconds = list.reduce((acc, e) => acc + (e.completed ? (e.duration || 0) : (e.position || 0)), 0);
  return { total: list.length, done, hours: Math.round(seconds / 360) / 10 };
}
