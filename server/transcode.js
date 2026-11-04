import { spawn } from 'node:child_process';
import { resolveFfmpegPath } from './ffmpeg-path.js';
import { pickBestAudioTrack, probeAudioTracks } from './probe-audio.js';

export function isFfmpegAvailable() {
  return resolveFfmpegPath() != null;
}

export function needsTranscode(fileName) {
  const lower = (fileName || '').toLowerCase();
  return lower.endsWith('.mkv') || lower.endsWith('.avi') || lower.endsWith('.wmv') || lower.endsWith('.mov');
}

export function waitForDownload(file, minBytes = 8 * 1024 * 1024, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    const fileLen = file?.length ?? 0;
    const wantFull = fileLen > 0 && minBytes >= fileLen * 0.95;
    const target = wantFull
      ? fileLen
      : Math.min(
          minBytes,
          Math.max(2 * 1024 * 1024, Math.floor(fileLen * 0.08))
        );
    const deadline = Date.now() + timeoutMs;

    const tick = () => {
      const got = file.downloaded ?? 0;
      if (got >= target || (file.progress ?? 0) >= 0.999) {
        resolve();
        return;
      }
      if (Date.now() > deadline) {
        reject(new Error('Timeout esperando datos del torrent'));
        return;
      }
      setTimeout(tick, 500);
    };

    tick();
  });
}

/**
 * Perfil compatible con HTML5 (Chrome/Firefox/Edge):
 * - H.264 yuv420p + AAC estéreo en fMP4 fragmentado
 * - Basado en webtorrent-transcode / guías fMP4 pipe streaming
 */
function buildFfmpegArgs(audioTrack) {
  return [
    '-hide_banner',
    '-loglevel',
    'warning',
    '-probesize',
    '100M',
    '-analyzeduration',
    '200M',
    '-fflags',
    '+genpts+igndts+discardcorrupt',
    '-i',
    'pipe:0',
    '-map',
    '0:v:0',
    '-map',
    `0:a:${audioTrack}?`,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-tune',
    'zerolatency',
    '-crf',
    '26',
    '-pix_fmt',
    'yuv420p',
    '-maxrate',
    '3500k',
    '-bufsize',
    '7000k',
    '-g',
    '48',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-ac',
    '2',
    '-ar',
    '48000',
    '-af',
    'aresample=async=1:first_pts=0',
    '-max_muxing_queue_size',
    '4096',
    '-movflags',
    'frag_keyframe+empty_moov+default_base_moof',
    '-f',
    'mp4',
    'pipe:1'
  ];
}

export async function resolveAudioTrack(file, hash, { audioTrack = 0, preferSpanish = false } = {}) {
  try {
    const probe = await probeAudioTracks(file, hash, { preferSpanish });
    const mapped = probe.tracks.map((t) => ({
      audioIndex: t.index,
      language: t.language || '',
      codec: t.codec || ''
    }));
    const track = pickBestAudioTrack(mapped, { preferSpanish, requested: audioTrack });
    return { track, probe };
  } catch (err) {
    console.warn('[transcode:probe]', err.message);
    return { track: Math.max(0, audioTrack), probe: null };
  }
}

export async function pipeTranscodeToMp4Aac(file, res, { hash, audioTrack = 0, preferSpanish = false } = {}) {
  const ffPath = resolveFfmpegPath();
  if (!ffPath) {
    if (!res.headersSent) {
      res.status(503).json({ error: 'FFmpeg no disponible. Ejecuta: npm install' });
    }
    return;
  }

  try {
    file.select?.();
    await waitForDownload(file);
  } catch (err) {
    console.error('[transcode:wait]', err.message);
    if (!res.headersSent) {
      res.status(425).json({ error: 'Esperando más datos del torrent. Reintenta en unos segundos.' });
    }
    return;
  }

  const { track, probe } = await resolveAudioTrack(file, hash, { audioTrack, preferSpanish });

  if (probe && !probe.tracks.some((t) => t.index === track)) {
    if (!res.headersSent) {
      res.status(400).json({ error: `Pista de audio ${track} no existe en este archivo.` });
    }
    return;
  }

  const readStream = file.createReadStream();
  const ff = spawn(ffPath, buildFfmpegArgs(track), { windowsHide: true });

  let stderr = '';
  let bytesOut = 0;

  if (!res.headersSent) {
    res.writeHead(200, {
      'Content-Type': 'video/mp4; codecs="avc1.42E01E, mp4a.40.2"',
      'Transfer-Encoding': 'chunked',
      'Cache-Control': 'no-store',
      'Connection': 'keep-alive',
      'X-Audio-Track': String(track)
    });
  }

  const killAll = () => {
    readStream.destroy();
    if (ff.stdin?.writable) ff.stdin.destroy();
    ff.kill('SIGKILL');
  };

  res.on('close', killAll);
  readStream.on('error', (err) => {
    console.error('[transcode:in]', err.message);
    killAll();
  });
  ff.on('error', (err) => {
    console.error('[transcode:ffmpeg]', err.message);
    if (!res.writableEnded) res.end();
  });
  ff.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
    const line = chunk.toString().trim();
    if (line) console.warn('[ffmpeg]', line);
  });
  ff.stdin.on('error', () => {});
  readStream.pipe(ff.stdin);

  ff.stdout.on('data', (chunk) => {
    bytesOut += chunk.length;
  });
  ff.stdout.pipe(res);
  ff.stdout.on('error', () => killAll());

  ff.on('close', (code) => {
    if (code !== 0 || bytesOut < 4096) {
      console.error(`[transcode] fallo pista ${track} code=${code} bytes=${bytesOut}`, stderr.slice(-400));
      if (!res.writableEnded) res.end();
    } else {
      console.log(`[transcode] OK hash=${hash?.slice(0, 8)} pista=${track} bytes=${bytesOut}`);
    }
  });
}

export { probeAudioTracks, formatTrackLabel, listTrackIndices } from './probe-audio.js';
