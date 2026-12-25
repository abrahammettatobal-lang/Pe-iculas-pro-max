// Empaqueta el servidor (Express + WebTorrent) en un único CommonJS para la app de escritorio.
// Los módulos nativos opcionales se sustituyen por stubs (igual que en Android);
// ffmpeg se entrega aparte (FFMPEG_BIN) porque no puede vivir dentro de app.asar.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const stub = (f) => path.join(root, 'server', 'stubs', f);

function readEnvKey(name) {
  const envPath = path.join(root, '.env');
  if (!fs.existsSync(envPath)) return '';
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq === -1 || t.slice(0, eq).trim() !== name) continue;
    let val = t.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    return val;
  }
  return '';
}

await build({
  entryPoints: [path.join(root, 'server', 'index.js')],
  outfile: path.join(root, 'electron', 'server.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  banner: { js: "var import_meta_url = require('url').pathToFileURL(__filename).href;" },
  define: {
    'import.meta.url': 'import_meta_url',
    'process.env.OPENSUBTITLES_API_KEY': JSON.stringify(readEnvKey('OPENSUBTITLES_API_KEY')),
    'process.env.OPENSUBTITLES_USER_AGENT': JSON.stringify(
      readEnvKey('OPENSUBTITLES_USER_AGENT') || 'PeniculasProMax/1.0 Desktop'
    )
  },
  alias: {
    'webrtc-polyfill': stub('webrtc-polyfill.js'),
    'ffmpeg-static': stub('ffmpeg-static.js'),
    '@silentbot1/nat-api': stub('nat-api.mjs'),
    'utp-native': stub('utp-native.js'),
    'node-datachannel': stub('node-datachannel.js'),
    'fs-native-extensions': stub('fs-native-extensions.js'),
    bufferutil: stub('bufferutil.js'),
    'utf-8-validate': stub('utf-8-validate.js')
  },
  logLevel: 'error'
});
console.log('[build-desktop-server] listo → electron/server.cjs');
