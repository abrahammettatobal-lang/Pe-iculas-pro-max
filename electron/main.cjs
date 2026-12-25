// Peñículas Pro Max — app de escritorio (Windows y Linux).
// Arranca el servidor P2P (Express + WebTorrent) dentro del proceso principal
// y lo muestra en una ventana propia.
const { app, BrowserWindow, shell, Menu, dialog } = require('electron');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const fs = require('node:fs');

const APP_TITLE = 'Peñículas Pro Max';
let mainWindow = null;

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

function freePort(preferred) {
  return new Promise((resolve) => {
    const tryPort = (port) => {
      const srv = net.createServer();
      srv.once('error', () => (port === 0 ? resolve(0) : tryPort(0)));
      srv.listen(port, '127.0.0.1', () => {
        const { port: p } = srv.address();
        srv.close(() => resolve(p));
      });
    };
    tryPort(preferred);
  });
}

function waitForHealth(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const probe = () => {
      const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: 1500 }, (res) => {
        res.resume();
        if (res.statusCode === 200) return resolve(true);
        retry();
      });
      req.on('error', retry);
      req.on('timeout', () => req.destroy());
    };
    const retry = () => (Date.now() > deadline ? resolve(false) : setTimeout(probe, 250));
    probe();
  });
}

function resolveFfmpeg() {
  const binary = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const candidates = [
    path.join(process.resourcesPath || '', binary),
    path.join(__dirname, '..', 'node_modules', 'ffmpeg-static', binary)
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || '';
}

async function startServer() {
  const port = await freePort(3001);
  const dataDir = app.getPath('userData');
  process.env.PORT = String(port);
  process.env.PPM_DESKTOP = '1';
  process.env.PPM_CACHE_DIR = path.join(dataDir, 'cache');
  process.env.PPM_DIST_DIR = path.join(app.getAppPath(), 'dist');
  const ffmpeg = resolveFfmpeg();
  if (ffmpeg) process.env.FFMPEG_BIN = ffmpeg;
  require('./server.cjs');
  const ok = await waitForHealth(port);
  return { port, ok };
}

function createWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 380,
    minHeight: 560,
    title: APP_TITLE,
    backgroundColor: '#141415',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'icon.png'),
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('page-title-updated', (e) => e.preventDefault());

  // Enlaces externos (tráiler, etc.) en el navegador del sistema.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith(`http://127.0.0.1:${port}`)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(`http://127.0.0.1:${port}`)) {
      e.preventDefault();
      shell.openExternal(url);
    }
  });

  mainWindow.loadURL(`http://127.0.0.1:${port}/browse`);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  try {
    const { port, ok } = await startServer();
    if (!ok) {
      dialog.showErrorBox(APP_TITLE, 'El motor P2P tardó demasiado en arrancar. Se intentará abrir igualmente.');
    }
    createWindow(port);
  } catch (err) {
    dialog.showErrorBox(APP_TITLE, `No se pudo iniciar el motor P2P:\n${err?.message || err}`);
    app.quit();
  }
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  // El servidor y los torrents viven en este proceso: salir los cierra.
  setTimeout(() => process.exit(0), 1500).unref();
});
