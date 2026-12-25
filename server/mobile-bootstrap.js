// Punto de entrada para Android (CJS). Carga el servidor pesado en segundo plano.
process.env.PORT = process.env.PORT || '0';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const bootLog = path.join(process.env.DATADIR || '.', 'boot.log');
let fallbackStarted = false;
let serverReady = false;
let channel = null;

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try {
    fs.appendFileSync(bootLog, `${line}\n`);
  } catch {
    // ignore
  }
}

function proxyApiRequest(reqId, method, reqPath, bodyJson) {
  const port = Number(process.env.PORT);
  const body = bodyJson ? Buffer.from(String(bodyJson)) : null;
  const normalizedPath = reqPath.startsWith('/') ? reqPath : `/${reqPath}`;
  const reqOptions = {
    hostname: '127.0.0.1',
    port,
    path: normalizedPath,
    method: method || 'GET',
    headers: {}
  };

  if (body && body.length) {
    reqOptions.headers['Content-Type'] = 'application/json';
    reqOptions.headers['Content-Length'] = body.length;
  }

  const req = http.request(reqOptions, (res) => {
    const chunks = [];
    res.on('data', (chunk) => chunks.push(chunk));
    res.on('end', () => {
      if (!channel) return;
      channel.send(
        'api-fetch-response',
        reqId,
        res.statusCode,
        Buffer.concat(chunks).toString('utf8'),
        res.headers['content-type'] || 'application/json'
      );
    });
  });

  req.on('error', (err) => {
    if (!channel) return;
    channel.send(
      'api-fetch-response',
      reqId,
      503,
      JSON.stringify({ error: err.message }),
      'application/json'
    );
  });

  if (body) req.write(body);
  req.end();
}

function setupBridgeApi() {
  if (!channel) return;
  channel.addListener('api-fetch', (reqId, method, reqPath, bodyJson) => {
    proxyApiRequest(reqId, method, reqPath, bodyJson);
  });
  log('Bridge API activo');
}

function verifyHttpHealth(onDone) {
  const port = Number(process.env.PORT);
  if (!port) {
    onDone(new Error('Puerto HTTP aún no asignado'));
    return;
  }
  http
    .get(`http://127.0.0.1:${port}/api/health`, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode >= 200 && res.statusCode < 300) {
          log(`Health OK (${res.statusCode})`);
          if (channel) channel.send('server-ready', { ok: true, port });
          onDone(null);
          return;
        }
        log(`Health respondió ${res.statusCode}: ${body.slice(0, 120)}`);
        onDone(new Error(`Health HTTP ${res.statusCode}`));
      });
    })
    .on('error', (err) => {
      log(`Health FAIL: ${err.message}`);
      onDone(err);
    });
}

log('Node arrancando…');

try {
  ({ channel } = require('bridge'));
  setupBridgeApi();
} catch (err) {
  log(`Bridge no disponible: ${err?.message || err}`);
}

function startFallbackServer(reason) {
  if (fallbackStarted) return;
  fallbackStarted = true;
  log(`Servidor P2P no disponible: ${reason?.message || reason}`);
  try {
    const fallback = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (req.url === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, engine: 'fallback', error: String(reason?.message || reason) }));
        return;
      }
      res.writeHead(503);
      res.end('Servidor P2P no iniciado');
    });
    fallback
      .listen(0, '127.0.0.1', () => {
        const bound = fallback.address();
        const actualPort = typeof bound === 'object' && bound ? bound.port : 0;
        process.env.PORT = String(actualPort);
        log(`Fallback HTTP en puerto ${actualPort}`);
        if (channel) channel.send('server-ready', { ok: false, engine: 'fallback', port: actualPort });
      })
      .on('error', (err) => {
        log(`Fallback HTTP error: ${err?.message || err}`);
      });
  } catch (err) {
    log(`Fallback HTTP falló: ${err?.message || err}`);
  }
}

setTimeout(() => {
  try {
    require('./server-app.js');
    let attempts = 0;
    const tryVerify = () => {
      attempts += 1;
      verifyHttpHealth((err) => {
        if (!err) {
          serverReady = true;
          log(`Servidor P2P listo en puerto ${process.env.PORT}`);
          return;
        }
        if (attempts < 8 && String(err?.message || err).includes('Puerto HTTP')) {
          setTimeout(tryVerify, 400);
          return;
        }
        startFallbackServer(err);
      });
    };
    tryVerify();
  } catch (err) {
    startFallbackServer(err);
  }
}, 500);

process.on('uncaughtException', (err) => {
  if (String(err?.message || err).includes('EADDRINUSE')) return;
  log(`uncaughtException: ${err?.stack || err?.message || err}`);
  // Una vez el servidor real responde, un error suelto (p. ej. de un peer) no debe
  // sustituirlo por el fallback: solo se registra.
  if (!serverReady) startFallbackServer(err);
});

process.on('unhandledRejection', (err) => {
  log(`unhandledRejection: ${err?.stack || err?.message || err}`);
});
