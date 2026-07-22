import { SHARED_TRACKERS, enrichMagnet, fetchApibayTorrentBuffer } from '../trackers.js';

export { SHARED_TRACKERS, enrichMagnet, fetchApibayTorrentBuffer };

function addSource(client, source, { announce }) {
  return new Promise((resolve, reject) => {
    try {
      const torrent = client.add(source, { announce });
      torrent.on('error', (err) => {
        console.warn(`[torrent:pre-init] error en ${torrent.infoHash || 'unknown'}:`, err.message);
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
      return addSource(client, buf, { announce }).catch((err) => {
        console.warn(`[torrent:add] .torrent inválido ${short}: ${err.message} — magnet`);
        return addSource(client, magnetUri, { announce });
      });
    })
    .catch(() => {
      console.log(`[torrent:add] magnet ${short}`);
      return addSource(client, magnetUri, { announce });
    });
}
