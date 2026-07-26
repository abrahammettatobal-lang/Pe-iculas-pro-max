export const SHARED_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'http://tracker.opentrackr.org:1337/announce',
  'https://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://explodie.org:6969/announce',
  'udp://tracker-udp.gbitt.info:80/announce',
  'udp://opentracker.i2p.rocks:6969/announce',
  'udp://tracker1.bt.net.in:8080/announce',
  'udp://tracker.theoks.net:6969/announce',
  'udp://movies.zsw.ca:6969/announce',
  'udp://uploads.gamecoast.net:6969/announce',
  'udp://tracker.dler.org:6969/announce',
  'udp://tracker.moeking.me:6969/announce',
  'wss://tracker.openwebtorrent.com',
  'wss://tracker.webtorrent.dev',
  'wss://tracker.btorrent.xyz'
];

/** Trackers compatibles con WebTorrent en navegador/WebView (WebRTC + HTTP/WSS). */
export const BROWSER_TRACKERS = [
  'wss://tracker.openwebtorrent.com',
  'wss://tracker.webtorrent.dev',
  'wss://tracker.btorrent.xyz',
  'https://tracker.opentrackr.org:1337/announce',
  'http://tracker.opentrackr.org:1337/announce',
  'https://tracker.torrent.eu.org:451/announce',
  'https://tracker.dler.org:6969/announce'
];

export function enrichMagnet(magnet, hash) {
  let uri = magnet?.trim() || `magnet:?xt=urn:btih:${hash}`;
  if (!uri.includes('xt=urn:btih')) {
    uri = `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent('stream')}`;
  }
  for (const tracker of SHARED_TRACKERS) {
    const encoded = encodeURIComponent(tracker);
    if (!uri.includes(encoded) && !uri.includes(tracker)) {
      uri += `&tr=${encoded}`;
    }
  }
  return uri;
}

export function isValidTorrentBuffer(buf) {
  if (!buf || buf.length < 68) return false;
  if (buf[0] !== 0x64) return false;
  const slice = buf.subarray ? buf.subarray(0, 64) : buf.slice(0, 64);
  const head = typeof slice === 'string' ? slice : new TextDecoder('latin1').decode(slice);
  return head.includes('4:info') || head.includes('8:announce');
}

export async function fetchApibayTorrentBuffer(hash) {
  const hosts = ['https://apibay.org', 'https://thepiratebay.org'];
  for (const host of hosts) {
    try {
      const url = `${host}/t.php?hash=${hash}`;
      const res = await fetch(url, {
        headers: { 'User-Agent': 'peniculas-pro-max/1.0' },
        signal: AbortSignal.timeout(15000)
      });
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (isValidTorrentBuffer(buf)) return buf;
    } catch {
      // try next host
    }
  }
  throw new Error('No hay .torrent válido en apibay');
}

export function buildMagnet(hash, title) {
  return enrichMagnet(`magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(title)}`, hash);
}

export function makeMagnet(hash, title) {
  return buildMagnet(hash, title);
}
