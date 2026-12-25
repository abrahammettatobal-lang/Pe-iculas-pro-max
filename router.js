function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    // URL mal formada (p. ej. '%' suelto): usar el texto tal cual en vez de lanzar URIError
    return value;
  }
}

/** Rutas tipo /search=Star Wars IV, /browse, /watch=HASH */
export function parseRoute(pathname = '/', search = '') {
  const path = safeDecode(pathname || '/').replace(/\/+$/, '') || '/';
  let params;
  try {
    params = new URLSearchParams(search || '');
  } catch {
    params = new URLSearchParams();
  }

  if (path === '/') {
    const q = params.get('q') || params.get('search');
    if (q) return { type: 'search', query: q.trim() };
    return { type: 'home' };
  }

  if (path === '/browse') return { type: 'browse' };
  if (path === '/mi-lista') return { type: 'library' };
  if (path === '/historial') return { type: 'history' };
  if (path === '/descargas') return { type: 'downloads' };
  if (path === '/latino') return { type: 'latino' };

  let match = path.match(/^\/search=(.+)$/i);
  if (match) return { type: 'search', query: match[1].trim() };

  match = path.match(/^\/search\/(.+)$/i);
  if (match) return { type: 'search', query: safeDecode(match[1]).trim() };

  match = path.match(/^\/genre=(.+)$/i);
  if (match) return { type: 'genre', id: match[1].trim() };

  match = path.match(/^\/genre\/(.+)$/i);
  if (match) return { type: 'genre', id: safeDecode(match[1]).trim() };

  match = path.match(/^\/watch[=/]([a-f0-9]{40})$/i);
  if (match) {
    const sub = params.get('sub');
    return {
      type: 'watch',
      hash: match[1].toLowerCase(),
      sub: sub === 'off' || sub === 'es' || sub === 'en' ? sub : null
    };
  }

  return { type: 'home' };
}

export function routePath(route) {
  switch (route?.type) {
    case 'search':
      return `/search=${encodeURIComponent(route.query)}`;
    case 'browse':
      return '/browse';
    case 'library':
      return '/mi-lista';
    case 'history':
      return '/historial';
    case 'downloads':
      return '/descargas';
    case 'latino':
      return '/latino';
    case 'genre':
      return `/genre=${encodeURIComponent(route.id)}`;
    case 'watch':
      return `/watch=${route.hash}`;
    default:
      return '/';
  }
}
