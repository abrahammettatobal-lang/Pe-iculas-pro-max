/**
 * Perfiles de usuario estilo "¿Quién está viendo?".
 *
 * Cada perfil tiene su propia Mi lista, historial, progreso, gustos y ajustes.
 * Para no tocar los demás módulos (que leen localStorage con claves fijas 'ppm_*'),
 * el perfil activo usa las claves normales y los inactivos se guardan como
 * una "foto" en 'ppmprof_data_<id>'. Al cambiar de perfil se intercambian y se recarga.
 */

const LIST_KEY = 'ppmprof_list';
const ACTIVE_KEY = 'ppmprof_active';
const DATA_PREFIX = 'ppmprof_data_';
const SESSION_KEY = 'ppmprof_chosen';
const MAX_PROFILES = 5;

export const AVATARS = ['😀', '😎', '🦊', '🐼', '🐱', '🦁', '🐸', '🤖', '👾', '🦄', '🐙', '🐶', '🐯', '🐵', '🎬', '⚽'];
export const COLORS = ['#7ee081', '#6ec6ff', '#a66bff', '#ff6fb5', '#ff9a3c', '#ffe14d', '#3ee6c4', '#5b8cff'];

/** Huella del PIN (no es criptografía fuerte: es un candado de conveniencia local). */
export function hashPin(pin, salt = '') {
  let h = 0x811c9dc5;
  const str = `ppm:${salt}:${pin}`;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

export function checkPin(profile, pin) {
  return !!profile?.pinHash && hashPin(pin, profile.id) === profile.pinHash;
}

const isUserKey = (k) => !!k && (k.startsWith('ppm_') || k.startsWith('subSync:') || k === 'preferSpanish');

function readJson(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || 'null');
    return v ?? fallback;
  } catch {
    return fallback;
  }
}

const newId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function saveList(list) {
  localStorage.setItem(LIST_KEY, JSON.stringify(list));
}

/** Lista de perfiles; crea el perfil principal (dueño de los datos actuales) la primera vez. */
export function getProfiles() {
  let list = readJson(LIST_KEY, null);
  if (!Array.isArray(list) || !list.length) {
    list = [{ id: newId(), name: 'Principal', avatar: '😀', color: COLORS[0], kids: false, createdAt: Date.now() }];
    saveList(list);
    localStorage.setItem(ACTIVE_KEY, list[0].id);
  }
  return list;
}

export function getActiveProfile() {
  const list = getProfiles();
  const id = localStorage.getItem(ACTIVE_KEY);
  let p = list.find((x) => x.id === id);
  if (!p) {
    p = list[0];
    localStorage.setItem(ACTIVE_KEY, p.id);
  }
  return p;
}

export function isKidsProfile() {
  return !!getActiveProfile()?.kids;
}

const KID_RATINGS = new Set(['G', 'PG', 'TV-Y', 'TV-Y7', 'TV-G', 'TV-PG']);
const KID_GENRES = new Set(['animation', 'family']);
const ADULT_GENRES = new Set(['horror', 'crime', 'war', 'thriller']);

/** Para perfiles infantiles: solo títulos claramente aptos (clasificación G/PG o animación/familia). */
export function isKidFriendly(movie) {
  const genres = (movie?.genres || []).map((g) => String(g).toLowerCase());
  if (genres.some((g) => ADULT_GENRES.has(g))) return false;
  const mpa = String(movie?.mpa_rating || '').toUpperCase();
  if (mpa && KID_RATINGS.has(mpa)) return true;
  if (mpa && mpa !== 'NR' && mpa !== 'NOT RATED' && mpa !== 'UNRATED') return false;
  return genres.some((g) => KID_GENRES.has(g));
}

function userKeys() {
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (isUserKey(k)) keys.push(k);
  }
  return keys;
}

function snapshotActive(id) {
  const data = {};
  for (const k of userKeys()) data[k] = localStorage.getItem(k);
  localStorage.setItem(DATA_PREFIX + id, JSON.stringify(data));
}

function clearActiveData() {
  for (const k of userKeys()) localStorage.removeItem(k);
}

function restoreProfile(id) {
  const data = readJson(DATA_PREFIX + id, {});
  for (const [k, v] of Object.entries(data)) {
    if (isUserKey(k) && typeof v === 'string') localStorage.setItem(k, v);
  }
  localStorage.removeItem(DATA_PREFIX + id);
}

export function hasChosenThisSession() {
  try { return sessionStorage.getItem(SESSION_KEY) === '1'; } catch { return true; }
}

function markChosen() {
  try { sessionStorage.setItem(SESSION_KEY, '1'); } catch { /* sin sessionStorage */ }
}

/** Cambia de perfil. Devuelve true si hace falta recargar la app. */
export function switchProfile(id) {
  const list = getProfiles();
  const target = list.find((p) => p.id === id);
  if (!target) return false;
  markChosen();
  const current = getActiveProfile();
  if (current.id === id) return false;
  snapshotActive(current.id);
  clearActiveData();
  restoreProfile(id);
  localStorage.setItem(ACTIVE_KEY, id);
  return true;
}

export function upsertProfile(profile) {
  const list = getProfiles();
  const name = String(profile.name || '').trim().slice(0, 20) || 'Perfil';
  const i = list.findIndex((p) => p.id === profile.id);
  if (i >= 0) {
    const { newPin, removePin, ...rest } = profile;
    list[i] = { ...list[i], ...rest, name };
    if (removePin) delete list[i].pinHash;
    else if (newPin) list[i].pinHash = hashPin(newPin, list[i].id);
  } else {
    if (list.length >= MAX_PROFILES) throw new Error(`Máximo ${MAX_PROFILES} perfiles.`);
    list.push({
      id: newId(),
      name,
      avatar: profile.avatar || AVATARS[list.length % AVATARS.length],
      color: profile.color || COLORS[list.length % COLORS.length],
      kids: !!profile.kids,
      createdAt: Date.now()
    });
    const added = list[list.length - 1];
    if (profile.newPin) added.pinHash = hashPin(profile.newPin, added.id);
  }
  saveList(list);
  return list;
}

/** Borra un perfil y sus datos. Devuelve true si se borró el activo (hay que recargar). */
export function deleteProfile(id) {
  const list = getProfiles();
  if (list.length <= 1) throw new Error('Debe quedar al menos un perfil.');
  const active = getActiveProfile();
  const rest = list.filter((p) => p.id !== id);
  saveList(rest);
  if (active.id !== id) {
    localStorage.removeItem(DATA_PREFIX + id);
    return false;
  }
  clearActiveData();
  restoreProfile(rest[0].id);
  localStorage.setItem(ACTIVE_KEY, rest[0].id);
  return true;
}

/* ===================== UI ===================== */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function avatarHtml(p, cls = '') {
  return `<span class="pf-avatar ${cls}" style="--pf-color:${esc(p.color)}" aria-hidden="true">${esc(p.avatar)}${p.kids ? '<span class="pf-kids-tag">Niños</span>' : ''}</span>`;
}

function reloadApp() {
  document.body.classList.add('pf-leaving');
  setTimeout(() => window.location.replace('/'), 180);
}

/** Pide el PIN de un perfil bloqueado. Llama a onOk si es correcto. */
export function askPin(profile, onOk, { title } = {}) {
  if (!profile?.pinHash) { onOk(); return; }
  const wrap = document.createElement('div');
  wrap.className = 'pf-editor pf-pin';
  wrap.setAttribute('role', 'dialog');
  wrap.setAttribute('aria-modal', 'true');
  wrap.innerHTML = `
    <div class="pf-pin-card">
      ${avatarHtml(profile, 'pf-avatar--lg')}
      <p class="pf-pin-hint">${esc(title || 'El perfil está bloqueado')}</p>
      <h2 class="pf-pin-title">Ingresa el PIN de <b>${esc(profile.name)}</b></h2>
      <div class="pf-pin-boxes">
        ${[0, 1, 2, 3].map((i) => `<input type="password" inputmode="numeric" maxlength="1" autocomplete="off" aria-label="Dígito ${i + 1} del PIN">`).join('')}
      </div>
      <p class="pf-editor-error" role="alert"></p>
      <button type="button" class="pf-btn" data-cancel>Cancelar</button>
    </div>`;
  document.body.appendChild(wrap);
  const boxes = [...wrap.querySelectorAll('.pf-pin-boxes input')];
  const err = wrap.querySelector('.pf-editor-error');
  const close = () => wrap.remove();
  const reset = () => { boxes.forEach((b) => { b.value = ''; }); boxes[0].focus(); };
  const tryPin = () => {
    const pin = boxes.map((b) => b.value).join('');
    if (pin.length < 4) return;
    if (checkPin(profile, pin)) {
      close();
      onOk();
    } else {
      err.textContent = 'PIN incorrecto. Inténtalo de nuevo.';
      wrap.querySelector('.pf-pin-boxes').classList.remove('pf-shake');
      void wrap.offsetWidth;
      wrap.querySelector('.pf-pin-boxes').classList.add('pf-shake');
      reset();
    }
  };
  boxes.forEach((b, i) => {
    b.addEventListener('input', () => {
      b.value = b.value.replace(/\D/g, '').slice(-1);
      if (b.value && i < 3) boxes[i + 1].focus();
      tryPin();
    });
    b.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace' && !b.value && i > 0) boxes[i - 1].focus();
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
    });
  });
  wrap.querySelector('[data-cancel]').addEventListener('click', close);
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  boxes[0].focus();
}

function choose(id, onDone) {
  const target = getProfiles().find((p) => p.id === id);
  const active = getActiveProfile();
  // Al abrir la app también se pide el PIN aunque sea el perfil activo.
  const needsPin = target?.pinHash && (target.id !== active.id || !hasChosenThisSession());
  if (needsPin) {
    askPin(target, () => doChoose(id, onDone));
    return;
  }
  doChoose(id, onDone);
}

function doChoose(id, onDone) {
  if (switchProfile(id)) {
    reloadApp();
    return;
  }
  onDone?.();
}

let gateEl = null;

/** Pantalla "¿Quién está viendo?". */
export function showProfileGate({ manage = false } = {}) {
  gateEl?.remove();
  const el = document.createElement('div');
  el.className = 'pf-gate';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-labelledby', 'pf-gate-title');
  gateEl = el;
  document.body.appendChild(el);
  document.body.classList.add('pf-gate-open');

  let managing = manage;
  const close = () => {
    el.classList.add('pf-gate--out');
    document.body.classList.remove('pf-gate-open');
    setTimeout(() => el.remove(), 220);
    if (gateEl === el) gateEl = null;
  };

  const render = () => {
    const list = getProfiles();
    const canAdd = list.length < MAX_PROFILES;
    el.classList.toggle('pf-gate--manage', managing);
    el.innerHTML = `
      <div class="pf-gate-inner">
        <h1 id="pf-gate-title" class="pf-gate-title">${managing ? 'Administrar perfiles' : '¿Quién está viendo?'}</h1>
        <ul class="pf-grid">
          ${list.map((p) => `
            <li>
              <button type="button" class="pf-tile" data-id="${esc(p.id)}" aria-label="${managing ? 'Editar' : 'Entrar como'} ${esc(p.name)}">
                <span class="pf-tile-pic">
                  ${avatarHtml(p, 'pf-avatar--xl')}
                  ${managing ? '<span class="pf-edit-badge" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/></svg></span>' : ''}
                </span>
                <span class="pf-tile-name">${esc(p.name)}${p.pinHash ? ' <svg class="pf-lock" viewBox="0 0 24 24" aria-label="con PIN"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>' : ''}</span>
              </button>
            </li>`).join('')}
          ${canAdd ? `
            <li>
              <button type="button" class="pf-tile pf-tile--add" data-add aria-label="Agregar perfil">
                <span class="pf-tile-pic"><span class="pf-avatar pf-avatar--xl pf-avatar--add" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></span></span>
                <span class="pf-tile-name">Agregar perfil</span>
              </button>
            </li>` : ''}
        </ul>
        <button type="button" class="pf-manage-btn ${managing ? 'pf-manage-btn--done' : ''}" data-manage>${managing ? 'Listo' : 'Administrar perfiles'}</button>
      </div>`;

    el.querySelectorAll('.pf-tile[data-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.id;
        if (managing) {
          const prof = getProfiles().find((p) => p.id === id);
          askPin(prof, () => openProfileEditor(prof, { onSaved: render, onDeleted: render }), { title: 'Para editar este perfil' });
        } else {
          choose(id, close);
        }
      });
    });
    el.querySelector('[data-add]')?.addEventListener('click', () => openProfileEditor(null, { onSaved: render }));
    el.querySelector('[data-manage]')?.addEventListener('click', () => {
      managing = !managing;
      render();
    });
    el.querySelector('.pf-tile')?.focus();
  };

  render();
}

/** Editor de perfil (crear / editar / borrar). */
export function openProfileEditor(profile, { onSaved, onDeleted } = {}) {
  const isNew = !profile;
  const list = getProfiles();
  const draft = profile
    ? { ...profile }
    : { name: '', avatar: AVATARS[list.length % AVATARS.length], color: COLORS[list.length % COLORS.length], kids: false };

  const wrap = document.createElement('div');
  wrap.className = 'pf-editor';
  wrap.setAttribute('role', 'dialog');
  wrap.setAttribute('aria-modal', 'true');
  wrap.setAttribute('aria-labelledby', 'pf-editor-title');
  document.body.appendChild(wrap);

  const close = () => wrap.remove();

  const render = () => {
    wrap.innerHTML = `
      <div class="pf-editor-card">
        <h2 id="pf-editor-title" class="pf-editor-title">${isNew ? 'Agregar perfil' : 'Editar perfil'}</h2>
        <p class="pf-editor-sub">${isNew ? 'Crea un perfil para otra persona que vea Peñículas.' : 'Cada perfil tiene su propia lista, historial y recomendaciones.'}</p>
        <div class="pf-editor-row">
          ${avatarHtml(draft, 'pf-avatar--lg')}
          <div class="pf-editor-fields">
            <input type="text" class="pf-name-input" maxlength="20" placeholder="Nombre" value="${esc(draft.name)}" aria-label="Nombre del perfil" autocomplete="off">
            <label class="pf-kids-toggle">
              <input type="checkbox" ${draft.kids ? 'checked' : ''}>
              <span class="pf-switch" aria-hidden="true"></span>
              <span><b>Perfil infantil</b><small>Solo muestra películas para niños y familia.</small></span>
            </label>
          </div>
        </div>
        <span class="pf-section-label">Ícono</span>
        <div class="pf-pick pf-pick--avatars" role="radiogroup" aria-label="Ícono">
          ${AVATARS.map((a) => `<button type="button" role="radio" aria-checked="${a === draft.avatar}" class="pf-pick-item ${a === draft.avatar ? 'is-on' : ''}" data-avatar="${esc(a)}">${esc(a)}</button>`).join('')}
        </div>
        <span class="pf-section-label">Color</span>
        <div class="pf-pick pf-pick--colors" role="radiogroup" aria-label="Color">
          ${COLORS.map((c) => `<button type="button" role="radio" aria-checked="${c === draft.color}" aria-label="Color ${esc(c)}" class="pf-pick-color ${c === draft.color ? 'is-on' : ''}" style="--pf-color:${esc(c)}" data-color="${esc(c)}"></button>`).join('')}
        </div>
        <span class="pf-section-label">Bloqueo con PIN</span>
        <div class="pf-pin-setting">
          ${draft.pinHash && !draft.removePin && !draft.editingPin
            ? `<span class="pf-pin-state">🔒 Este perfil tiene PIN</span>
               <button type="button" class="pf-btn pf-btn--small" data-pin-change>Cambiar PIN</button>
               <button type="button" class="pf-btn pf-btn--small" data-pin-remove>Quitar PIN</button>`
            : `<input type="password" inputmode="numeric" maxlength="4" class="pf-name-input pf-pin-input" placeholder="4 dígitos (opcional)" value="${esc(draft.newPin || '')}" aria-label="PIN de 4 dígitos" autocomplete="new-password">
               <small class="pf-pin-help">${draft.removePin ? 'Se quitará el PIN al guardar.' : 'Pide el PIN para entrar o editar este perfil.'}</small>`}
        </div>
        <p class="pf-editor-error" role="alert"></p>
        <div class="pf-editor-actions">
          <button type="button" class="pf-btn pf-btn--primary" data-save>Guardar</button>
          <button type="button" class="pf-btn" data-cancel>Cancelar</button>
          ${!isNew && list.length > 1 ? '<button type="button" class="pf-btn pf-btn--danger" data-delete>Eliminar perfil</button>' : ''}
        </div>
      </div>`;

    const nameInput = wrap.querySelector('.pf-name-input');
    const err = wrap.querySelector('.pf-editor-error');
    nameInput.addEventListener('input', () => { draft.name = nameInput.value; });
    nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') wrap.querySelector('[data-save]').click(); });
    wrap.querySelector('.pf-kids-toggle input').addEventListener('change', (e) => {
      draft.kids = e.target.checked;
      render();
    });
    wrap.querySelectorAll('[data-avatar]').forEach((b) => b.addEventListener('click', () => { draft.avatar = b.dataset.avatar; render(); }));
    wrap.querySelectorAll('[data-color]').forEach((b) => b.addEventListener('click', () => { draft.color = b.dataset.color; render(); }));
    const pinInput = wrap.querySelector('.pf-pin-input');
    pinInput?.addEventListener('input', () => {
      pinInput.value = pinInput.value.replace(/\D/g, '').slice(0, 4);
      draft.newPin = pinInput.value;
    });
    wrap.querySelector('[data-pin-change]')?.addEventListener('click', () => { draft.editingPin = true; render(); wrap.querySelector('.pf-pin-input')?.focus(); });
    wrap.querySelector('[data-pin-remove]')?.addEventListener('click', () => { draft.removePin = true; draft.newPin = ''; render(); });
    wrap.querySelector('[data-cancel]').addEventListener('click', close);
    wrap.querySelector('[data-save]').addEventListener('click', () => {
      if (!draft.name.trim()) {
        err.textContent = 'Escribe un nombre.';
        nameInput.focus();
        return;
      }
      if (draft.newPin && draft.newPin.length !== 4) {
        err.textContent = 'El PIN debe tener 4 dígitos.';
        wrap.querySelector('.pf-pin-input')?.focus();
        return;
      }
      delete draft.editingPin;
      try {
        upsertProfile(draft);
        const wasActive = !isNew && draft.id === getActiveProfile().id;
        close();
        onSaved?.();
        if (wasActive) refreshHeaderProfile();
      } catch (e) {
        err.textContent = e.message;
      }
    });
    wrap.querySelector('[data-delete]')?.addEventListener('click', () => {
      if (!window.confirm(`¿Eliminar el perfil "${draft.name}"? Se borrarán su lista, historial y recomendaciones.`)) return;
      try {
        const reload = deleteProfile(draft.id);
        close();
        if (reload) { reloadApp(); return; }
        onDeleted?.();
      } catch (e) {
        err.textContent = e.message;
      }
    });
    const len = nameInput.value.length;
    nameInput.focus();
    nameInput.setSelectionRange(len, len);
  };

  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  wrap.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  render();
}

/* ---------- Menú del avatar en la cabecera ---------- */

function refreshHeaderProfile() {
  const btn = document.getElementById('profile-btn');
  if (!btn) return;
  const p = getActiveProfile();
  btn.innerHTML = `${avatarHtml(p, 'pf-avatar--sm')}<svg class="pf-caret" viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg>`;
  btn.setAttribute('aria-label', `Perfil: ${p.name}. Cambiar perfil`);
  btn.title = p.name;
  document.body.classList.toggle('is-kids', !!p.kids);
}

function buildMenu(menu) {
  const active = getActiveProfile();
  const others = getProfiles().filter((p) => p.id !== active.id);
  menu.innerHTML = `
    <div class="pf-menu-head">${avatarHtml(active, 'pf-avatar--sm')}<span>${esc(active.name)}</span></div>
    ${others.map((p) => `<button type="button" class="pf-menu-item" role="menuitem" data-id="${esc(p.id)}">${avatarHtml(p, 'pf-avatar--sm')}<span>${esc(p.name)}</span></button>`).join('')}
    <div class="pf-menu-sep"></div>
    <button type="button" class="pf-menu-item" role="menuitem" data-act="manage">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4Z"/></svg><span>Administrar perfiles</span>
    </button>
    <button type="button" class="pf-menu-item" role="menuitem" data-act="switch">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M3 19c.8-3.2 3.2-5 6-5s5.2 1.8 6 5M16 5.5a3.5 3.5 0 0 1 0 6M18 14c1.6.6 2.6 2.2 3 5"/></svg><span>Cambiar de perfil</span>
    </button>`;
}

export function initProfiles() {
  getProfiles();
  const actions = document.querySelector('.header-actions');
  if (actions && !document.getElementById('profile-btn')) {
    const holder = document.createElement('div');
    holder.className = 'pf-header';
    holder.innerHTML = '<button id="profile-btn" class="pf-header-btn" type="button" aria-haspopup="menu" aria-expanded="false"></button><div class="pf-menu hidden" role="menu"></div>';
    actions.appendChild(holder);
    const btn = holder.querySelector('#profile-btn');
    const menu = holder.querySelector('.pf-menu');
    const setOpen = (open) => {
      if (open) buildMenu(menu);
      menu.classList.toggle('hidden', !open);
      btn.setAttribute('aria-expanded', String(open));
    };
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      setOpen(menu.classList.contains('hidden'));
    });
    document.addEventListener('click', (e) => { if (!holder.contains(e.target)) setOpen(false); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setOpen(false); });
    menu.addEventListener('click', (e) => {
      const item = e.target.closest('.pf-menu-item');
      if (!item) return;
      setOpen(false);
      if (item.dataset.id) choose(item.dataset.id);
      else if (item.dataset.act === 'manage' && getActiveProfile().pinHash) askPin(getActiveProfile(), () => showProfileGate({ manage: true }), { title: 'Para administrar perfiles' });
      else if (item.dataset.act === 'manage') showProfileGate({ manage: true });
      else if (item.dataset.act === 'switch') showProfileGate();
    });
  }
  refreshHeaderProfile();
  if (!hasChosenThisSession()) showProfileGate();
}
