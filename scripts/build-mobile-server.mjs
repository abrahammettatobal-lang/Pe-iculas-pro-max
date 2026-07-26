import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');
const outDir = path.join(root, 'dist', 'nodejs');

fs.mkdirSync(outDir, { recursive: true });

function readEnvKey(name) {
  const envPath = path.join(root, '.env');
  if (!fs.existsSync(envPath)) return '';
  const text = fs.readFileSync(envPath, 'utf8');
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    if (key !== name) continue;
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    return val;
  }
  return '';
}

const OPENSUBTITLES_API_KEY = readEnvKey('OPENSUBTITLES_API_KEY');
const OPENSUBTITLES_USER_AGENT = readEnvKey('OPENSUBTITLES_USER_AGENT') || 'PeniculasProMax/1.0 Android';

const shared = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  external: ['bridge'],
  alias: {
    'webrtc-polyfill': path.join(root, 'server', 'stubs', 'webrtc-polyfill.js'),
    'ffmpeg-static': path.join(root, 'server', 'stubs', 'ffmpeg-static.js'),
    '@silentbot1/nat-api': path.join(root, 'server', 'stubs', 'nat-api.mjs'),
    'utp-native': path.join(root, 'server', 'stubs', 'utp-native.js'),
    'node-datachannel': path.join(root, 'server', 'stubs', 'node-datachannel.js'),
    'fs-native-extensions': path.join(root, 'server', 'stubs', 'fs-native-extensions.js'),
    bufferutil: path.join(root, 'server', 'stubs', 'bufferutil.js'),
    'utf-8-validate': path.join(root, 'server', 'stubs', 'utf-8-validate.js')
  },
  define: {
    'process.env.OPENSUBTITLES_API_KEY': JSON.stringify(OPENSUBTITLES_API_KEY),
    'process.env.OPENSUBTITLES_USER_AGENT': JSON.stringify(OPENSUBTITLES_USER_AGENT)
  },
  logLevel: 'info'
};

// Bootstrap pequeño (index.js) — arranca primero, carga el servidor después.
await build({
  ...shared,
  entryPoints: [path.join(root, 'server', 'mobile-bootstrap.js')],
  outfile: path.join(outDir, 'index.js')
});

// Servidor completo (server-app.js) — WebTorrent + Express.
await build({
  ...shared,
  entryPoints: [path.join(root, 'server', 'index.js')],
  outfile: path.join(outDir, 'server-app.js'),
  banner: {
    js: "var import_meta_url = require('url').pathToFileURL(__filename).href;"
  },
  define: {
    'import.meta.url': 'import_meta_url',
    'process.env.OPENSUBTITLES_API_KEY': JSON.stringify(OPENSUBTITLES_API_KEY),
    'process.env.OPENSUBTITLES_USER_AGENT': JSON.stringify(OPENSUBTITLES_USER_AGENT)
  }
});

fs.writeFileSync(
  path.join(outDir, 'package.json'),
  JSON.stringify({ name: 'peniculas-mobile-server', version: '1.0.0', main: 'index.js' }, null, 2)
);

console.log('[build-mobile-server] listo →', path.join(outDir, 'index.js'));
