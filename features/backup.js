/**
 * Copia de seguridad de los datos locales (Mi lista, historial, progreso, gustos, ajustes).
 * Exporta un .json y lo importa en otro dispositivo, fusionando sin pisar lo que ya hay.
 */
const PREFIXES = ['ppm_', 'subSync:'];
const FORMAT = 'peniculas-pro-max-backup';

function ownKeys() {
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && PREFIXES.some((p) => k.startsWith(p))) keys.push(k);
  }
  return keys;
}

export function exportBackup() {
  const data = {};
  for (const k of ownKeys()) data[k] = localStorage.getItem(k);
  return { format: FORMAT, version: 1, exportedAt: new Date().toISOString(), data };
}

function parse(v) {
  try { return JSON.parse(v); } catch { return v; }
}

/** Une listas por clave (hash / id) quedándose con la entrada más reciente. */
function mergeArrays(a, b) {
  const keyOf = (x) => (x && typeof x === 'object' ? x.hash || x.key || x.id || x.imdb_code || x.title || JSON.stringify(x) : String(x));
  const stamp = (x) => (x && typeof x === 'object' ? x.updatedAt || x.addedAt || x.at || 0 : 0);
  const map = new Map();
  for (const x of [...a, ...b]) {
    const k = keyOf(x);
    const prev = map.get(k);
    if (!prev || stamp(x) >= stamp(prev)) map.set(k, x);
  }
  return [...map.values()];
}

export function importBackup(payload) {
  if (!payload || payload.format !== FORMAT || typeof payload.data !== 'object') {
    throw new Error('El archivo no es una copia de Peñículas Pro Max.');
  }
  let count = 0;
  for (const [k, raw] of Object.entries(payload.data)) {
    if (!PREFIXES.some((p) => k.startsWith(p)) || typeof raw !== 'string') continue;
    const incoming = parse(raw);
    const existing = parse(localStorage.getItem(k));
    let next = incoming;
    if (Array.isArray(incoming) && Array.isArray(existing)) next = mergeArrays(existing, incoming);
    else if (incoming && existing && typeof incoming === 'object' && typeof existing === 'object' && !Array.isArray(incoming)) {
      next = { ...existing, ...incoming };
    }
    localStorage.setItem(k, typeof next === 'string' ? next : JSON.stringify(next));
    count += 1;
  }
  return count;
}

export function initBackup({ log } = {}) {
  const exportBtn = document.getElementById('backup-export');
  const importBtn = document.getElementById('backup-import');
  const fileInput = document.getElementById('backup-file');
  if (!exportBtn || exportBtn._bound) return;
  exportBtn._bound = true;

  exportBtn.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(exportBackup(), null, 1)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `peniculas-copia-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    log?.('Copia exportada.');
  });

  importBtn?.addEventListener('click', () => fileInput?.click());
  fileInput?.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error('Archivo demasiado grande.');
      const n = importBackup(JSON.parse(await file.text()));
      log?.(`Copia importada (${n} apartados). Recargando…`);
      setTimeout(() => window.location.reload(), 900);
    } catch (err) {
      log?.(err?.message || 'No se pudo importar la copia.', true);
    }
  });
}
