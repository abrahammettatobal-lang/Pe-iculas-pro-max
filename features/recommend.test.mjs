// node features/recommend.test.mjs
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear()
};
Object.defineProperty(globalThis, 'navigator', {
  value: { language: 'es-MX', languages: ['es-MX', 'es'] },
  configurable: true
});

const R = await import('./recommend.js');

const NOW = Date.UTC(2026, 11, 6);
const ctx = { now: NOW };
let n = 0;
const mk = (o) => ({
  title: `Movie ${++n}`,
  year: 2020,
  rating: 7,
  source: 'yts',
  imdb_code: `tt${1000 + n}`,
  genres: ['Drama'],
  torrents: [{ quality: '1080p', seeds: 100, peers: 10, hash: `h${n}` }],
  ...o
});

let passed = 0;
async function test(name, fn) {
  store.clear();
  try {
    await fn();
    passed += 1;
    console.log(`ok   ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}\n     ${err.message}`);
    process.exitCode = 1;
  }
}

await test('cold start: rating x seeds, Spanish boost, reasons', () => {
  const great = mk({ title: 'Great', rating: 8.5, torrents: [{ quality: '1080p', seeds: 800, hash: 'g' }] });
  const weak = mk({ title: 'Weak', rating: 5.0, torrents: [{ quality: '720p', seeds: 4, hash: 'w' }] });
  const latino = mk({ title: 'Latino', imdb_code: null, rating: 0, source: 'latino', language: 'es', torrents: [{ quality: '1080p', seeds: 300, hash: 'l' }] });
  const ranked = R.rankMovies([weak, latino, great], { context: ctx, diversity: 0 });
  assert.equal(ranked[ranked.length - 1].title, 'Weak');
  assert.ok(ranked.slice(0, 2).some((m) => m.title === 'Latino'), 'latino in top 2 for es device');
  assert.ok(ranked.every((m) => typeof m._score === 'number' && m._reason));
  assert.equal(ranked.find((m) => m.title === 'Latino')._reason, 'Popular en español');

  const en = R.rankMovies([latino, great], { context: { ...ctx, spanishDevice: false }, diversity: 0 });
  assert.equal(en[0].title, 'Great', 'no Spanish boost on non-es device');
});

await test('zero-seed movies are excluded', () => {
  const dead = mk({ title: 'Dead', rating: 9.9, torrents: [{ quality: '1080p', seeds: 0, hash: 'd' }] });
  const none = mk({ title: 'NoTorrents', torrents: [] });
  const ok = mk({ title: 'Alive' });
  const ranked = R.rankMovies([dead, none, ok], { context: ctx });
  assert.deepEqual(ranked.map((m) => m.title), ['Alive']);
  assert.equal(R.scoreMovie(dead, R.getProfile(), ctx).excluded, true);
});

await test('Spanish sci-fi viewer gets sci-fi / latino ranked higher', () => {
  for (let i = 0; i < 4; i += 1) {
    const seen = mk({ title: `Dune ${i}`, source: 'latino', language: 'es', imdb_code: null, genres: ['Sci-Fi', 'Adventure'] });
    R.recordSignal(seen, 'play', { now: NOW - i * 86_400_000 });
    R.recordSignal(seen, 'watched_long', { now: NOW - i * 86_400_000 });
  }
  const profile = R.getProfile({ now: NOW });
  assert.ok(profile.genres['sci-fi'].w > 0);
  assert.ok(profile.lang.latino.w > 0);

  const comedyEn = mk({ title: 'Comedy EN', genres: ['Comedy'], rating: 7.8 });
  const dramaEn = mk({ title: 'Drama EN', genres: ['Drama', 'Romance'], rating: 7.6 });
  const scifiEn = mk({ title: 'SciFi EN', genres: ['Sci-Fi', 'Action'], rating: 7.0 });
  const scifiEs = mk({ title: 'SciFi ES', genres: ['Ciencia ficción'], source: 'latino', language: 'es', rating: 6.8 });
  const ranked = R.rankMovies([comedyEn, dramaEn, scifiEn, scifiEs], { context: ctx, diversity: 0 });
  assert.equal(ranked[0].title, 'SciFi ES');
  assert.ok(ranked.findIndex((m) => m.title === 'SciFi EN') < ranked.findIndex((m) => m.title === 'Comedy EN'));
  assert.match(ranked[0]._reason, /^(Porque viste Dune|Te gusta Ciencia ficción)/);
});

await test('watch history alone builds a profile', () => {
  store.set('ppm_watch_history', JSON.stringify([
    { hash: 'x1', imdb: 'tt9001', title: 'Alien', year: 1979, genres: ['Horror', 'Sci-Fi'], source: 'yts', position: 6000, duration: 6500, completed: true, updatedAt: NOW - 3600e3 },
    { hash: 'x2', imdb: 'tt9002', title: 'Aliens', year: 1986, genres: ['Horror', 'Action'], source: 'yts', position: 4000, duration: 8000, updatedAt: NOW - 7200e3 }
  ]));
  const horror = mk({ title: 'Horror New', genres: ['Horror'], rating: 6.5 });
  const comedy = mk({ title: 'Comedy New', genres: ['Comedy'], rating: 7.2 });
  const alien = mk({ title: 'Alien', imdb_code: 'tt9001', year: 1979, genres: ['Horror', 'Sci-Fi'], rating: 8.5 });
  const ranked = R.rankMovies([comedy, alien, horror], { context: ctx, diversity: 0 });
  assert.equal(ranked[0].title, 'Horror New');
  assert.equal(ranked[ranked.length - 1].title, 'Alien', 'completed movie demoted to the end');
  assert.equal(ranked[ranked.length - 1]._reason, 'Ya la viste');
});

await test('completed and dismissed movies are demoted', () => {
  const a = mk({ title: 'Watched', rating: 8.8, torrents: [{ quality: '1080p', seeds: 900, hash: 'a' }] });
  const b = mk({ title: 'Disliked', rating: 8.7, torrents: [{ quality: '1080p', seeds: 900, hash: 'b' }] });
  const c = mk({ title: 'Fresh', rating: 6.5, torrents: [{ quality: '1080p', seeds: 60, hash: 'c' }] });
  R.recordSignal(a, 'completed', ctx);
  R.recordSignal(b, 'dismiss', ctx);
  const ranked = R.rankMovies([a, b, c], { context: ctx, diversity: 0 });
  assert.deepEqual(ranked.map((m) => m.title), ['Fresh', 'Watched', 'Disliked']);
});

await test('diversity (MMR) re-ranking interleaves genres', () => {
  for (let i = 0; i < 3; i += 1) R.recordSignal(mk({ genres: ['Action'] }), 'completed', ctx);
  const actions = Array.from({ length: 6 }, (_, i) => mk({ title: `Action ${i}`, genres: ['Action'], rating: 7.5 - i * 0.05 }));
  const others = [mk({ title: 'Romance', genres: ['Romance'], rating: 7.2, year: 2001 }), mk({ title: 'Docu', genres: ['Documentary'], rating: 7.3, year: 2012, source: 'latino', imdb_code: null })];
  const plain = R.rankMovies([...actions, ...others], { context: ctx, diversity: 0, limit: 5 });
  const diverse = R.rankMovies([...actions, ...others], { context: ctx, diversity: 0.6, limit: 5 });
  const nonAction = (list) => list.filter((m) => !m.genres.includes('Action')).length;
  assert.equal(nonAction(plain), 0, 'without diversity top-5 is all Action');
  assert.ok(nonAction(diverse) >= 1, 'diversity brings other genres into top-5');
  assert.equal(diverse[0].genres[0], 'Action', 'best item stays first');
});

await test('signals decay over time and profile is bounded', () => {
  const m = mk({ genres: ['Western'] });
  R.recordSignal(m, 'completed', { now: NOW - 28 * 86_400_000 });
  const p = R.getProfile({ now: NOW });
  const entry = p.genres.western;
  assert.ok(entry && entry.w > 0);
  for (let i = 0; i < 350; i += 1) R.recordSignal(mk({ genres: ['Drama'] }), 'view_details', { now: NOW });
  assert.ok(Object.keys(R.getProfile({ now: NOW }).movies).length <= 300);
  R.resetProfile();
  assert.equal(Object.keys(R.getProfile({ now: NOW }).movies).length, 0);
});

await test('buildForYou merges pages, dedupes and tolerates failures', async () => {
  const dup = mk({ title: 'Dup', imdb_code: 'tt5555' });
  const pages = {
    1: [dup, mk({ title: 'P1' })],
    2: { data: { movies: [{ ...dup, torrents: [{ quality: '720p', seeds: 5, hash: 'dup2' }] }, mk({ title: 'P2' })] } }
  };
  const out = await R.buildForYou(async (p) => {
    if (p === 3) throw new Error('boom');
    return pages[p];
  }, { pages: 3, context: ctx });
  assert.equal(out.length, 3);
  assert.equal(out.filter((m) => m.title === 'Dup')[0].torrents.length, 2);
});

await test('genre normalization', () => {
  assert.equal(R.normalizeGenre('Science Fiction'), 'sci-fi');
  assert.equal(R.normalizeGenre('Ciencia ficción'), 'sci-fi');
  assert.equal(R.normalizeGenre('Sci-Fi'), 'sci-fi');
  assert.equal(R.genreLabel('thriller'), 'Suspenso');
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
