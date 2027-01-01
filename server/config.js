// Configuración centralizada del servidor. Permite apagar fuentes de torrents
// desde la variable de entorno PPM_SOURCES (lista separada por comas).
// Ejemplo: PPM_SOURCES=yts,apibay,nyaa  → apaga 1337x y tgx.

const ALL_SOURCES = ['yts', 'apibay', '1337x', 'tgx', 'nyaa'];
const DEFAULT_SOURCES = ['yts', 'apibay', '1337x', 'tgx', 'nyaa'];

function parseSources(raw) {
  if (!raw || typeof raw !== 'string') return DEFAULT_SOURCES;
  const parts = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const valid = parts.filter((p) => ALL_SOURCES.includes(p));
  return valid.length ? valid : DEFAULT_SOURCES;
}

export const ENABLED_SOURCES = parseSources(process.env.PPM_SOURCES);

export function isSourceEnabled(name) {
  return ENABLED_SOURCES.includes(String(name).toLowerCase());
}

export const SOURCES_META = {
  yts: { label: 'YTS', badge: 'YTS' },
  apibay: { label: 'The Pirate Bay (latino)', badge: 'LAT' },
  '1337x': { label: '1337x', badge: '1337x' },
  tgx: { label: 'TorrentGalaxy', badge: 'TGX' },
  nyaa: { label: 'Nyaa.si', badge: 'NYAA' }
};
