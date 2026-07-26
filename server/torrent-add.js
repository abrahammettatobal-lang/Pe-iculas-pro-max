import fs from 'node:fs';
import path from 'node:path';
import MemoryChunkStore from 'memory-chunk-store';
import { SHARED_TRACKERS, enrichMagnet, fetchApibayTorrentBuffer } from '../trackers.js';

export { SHARED_TRACKERS, enrichMagnet, fetchApibayTorrentBuffer };

function mobileLog(msg) {
  if (!process.env.DATADIR) return;
  try {
    fs.appendFileSync(
      path.join(process.env.DATADIR, 'boot.log'),
      `[${new Date().toISOString()}] ${msg}\n`
    );
  } catch {
    // ignore
  }
}

function buildTorrentOpts(announce) {
  const opts = {
    announce,
    strategy: 'sequential',
    uploads: 10,
    maxWebConns: 8
  };

  if (process.env.DATADIR) {
    const storageDir = path.join(process.env.DATADIR, 'torrents');
    fs.mkdirSync(storageDir, { recursive: true });
    opts.path = storageDir;
    opts.addUID = true;
    // nodejs-mobile: el disco a veces falla; RAM para piezas de streaming.
    opts.store = MemoryChunkStore;
    opts.storeCacheSlots = 256;
  }

  return opts;
}

function addSource(client, source, announce) {
  return new Promise((resolve, reject) => {
    try {
      const opts = buildTorrentOpts(announce);
      const torrent = client.add(source, opts);
      torrent.on('error', (err) => {
        console.warn(`[torrent:pre-init] error en ${torrent.infoHash || 'unknown'}:`, err.message);
        mobileLog(`Torrent error ${torrent.infoHash?.slice(0, 8) || '?'}: ${err.message}`);
      });
      torrent.once('download', () => {
        mobileLog(`Primer byte descargado ${torrent.infoHash?.slice(0, 8) || '?'}`);
      });
      resolve(torrent);
    } catch (err) {
      reject(err);
    }
  });
}

export function addTorrent(client, { magnet, hash }) {
  const announce = SHARED_TRACKERS;
  const magnetUri = enrichMagnet(magnet, hash);
  const short = hash.slice(0, 8);

  return fetchApibayTorrentBuffer(hash)
    .then((buf) => {
      console.log(`[torrent:add] .torrent apibay ${short} (${buf.length} bytes)`);
      mobileLog(`Añadiendo torrent ${short} (.torrent apibay)`);
      return addSource(client, buf, announce).catch((err) => {
        console.warn(`[torrent:add] .torrent inválido ${short}: ${err.message} — magnet`);
        return addSource(client, magnetUri, announce);
      });
    })
    .catch(() => {
      console.log(`[torrent:add] magnet ${short}`);
      mobileLog(`Añadiendo torrent ${short} (magnet)`);
      return addSource(client, magnetUri, announce);
    });
}
