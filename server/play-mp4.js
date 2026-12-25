import { spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveFfmpegPath } from './ffmpeg-path.js';
import { resolveAudioTrack, waitForDownload } from './transcode.js';
import { parseRange, pipeToResponse } from './http-util.js';

const jobs = new Map();

function playDir() {
  return join(tmpdir(), 'ppm-play');
}

function playPath(hash, track) {
  return join(playDir(), `${hash.toLowerCase()}-a${track}.mp4`);
}

function minPlayableBytes() {
  return 384 * 1024;
}

function buildArgs(audioTrack, outFile, reencodeVideo) {
  const videoArgs = reencodeVideo
    ? ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-crf', '26']
    : ['-c:v', 'copy'];

  return [
    '-hide_banner',
    '-loglevel',
    'warning',
    '-probesize',
    '32M',
    '-analyzeduration',
    '60M',
    '-fflags',
    '+genpts+igndts+discardcorrupt',
    '-i',
    'pipe:0',
    '-map',
    '0:v:0',
    '-map',
    `0:a:${audioTrack}?`,
    ...videoArgs,
    '-c:a',
    'aac',
    '-b:a',
    '160k',
    '-ac',
    '2',
    '-ar',
    '48000',
    '-max_muxing_queue_size',
    '4096',
    '-movflags',
    'frag_keyframe+empty_moov+default_base_moof',
    '-f',
    'mp4',
    outFile
  ];
}

export function cleanupPlayMp4(hash) {
  const key = hash.toLowerCase();
  for (const [id, job] of jobs.entries()) {
    if (id.startsWith(`${key}:`)) {
      job.stopped = true;
      job.process?.kill('SIGKILL');
      jobs.delete(id);
    }
  }
  const dir = playDir();
  if (!existsSync(dir)) return;
  try {
    for (const f of readdirSync(dir)) {
      if (f.startsWith(key)) {
        unlink(join(dir, f)).catch(() => {});
      }
    }
  } catch {
    // ignore
  }
}

export function isPlayReady(hash, track) {
  const fp = playPath(hash, track);
  try {
    return existsSync(fp) && statSync(fp).size >= minPlayableBytes();
  } catch {
    return false;
  }
}

export function getPlayFilePath(hash, track) {
  const fp = playPath(hash, track);
  return existsSync(fp) ? fp : null;
}

async function waitForPlayFile(outFile, timeoutMs, job) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (job?.failed) {
      throw new Error('No se pudo convertir el audio a AAC');
    }
    try {
      if (existsSync(outFile) && statSync(outFile).size >= minPlayableBytes()) {
        return { path: outFile, status: 'ready' };
      }
    } catch {
      // ignore
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error('Timeout generando stream con audio AAC');
}

export async function ensurePlayMp4(file, hash, { audioTrack = 0, preferSpanish = false } = {}) {
  file.select?.();
  await waitForDownload(file, 512 * 1024, 90000);

  const { track: resolvedTrack } = await resolveAudioTrack(file, hash, { audioTrack, preferSpanish });
  const track = Math.max(0, resolvedTrack);
  const jobKey = `${hash.toLowerCase()}:${track}`;
  const outFile = playPath(hash, track);
  const ffPath = resolveFfmpegPath();

  if (!ffPath) {
    throw new Error('FFmpeg no encontrado. Ejecuta: npm install');
  }

  if (isPlayReady(hash, track)) {
    return { path: outFile, audioTrack: track, status: 'ready' };
  }

  const existing = jobs.get(jobKey);
  if (existing?.failed) {
    throw new Error('No se pudo convertir el audio a AAC');
  }
  if (existing && !existing.failed) {
    return waitForPlayFile(outFile, 90000, existing);
  }

  mkdirSync(playDir(), { recursive: true });
  if (existsSync(outFile)) {
    await unlink(outFile).catch(() => {});
  }

  const job = { stopped: false, failed: false, process: null, retried: false, track };
  jobs.set(jobKey, job);

  const startEncode = (reencodeVideo) => {
    const readStream = file.createReadStream();
    const proc = spawn(ffPath, buildArgs(job.track, outFile, reencodeVideo), { windowsHide: true });
    job.process = proc;
    let stderr = '';

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    readStream.on('error', (err) => {
      console.error('[play:in]', err.message);
      proc.kill('SIGKILL');
    });
    proc.stdin.on('error', () => {});
    readStream.pipe(proc.stdin);

    proc.on('close', (code) => {
      if (job.stopped) return;
      if (code !== 0 && !job.retried) {
        job.retried = true;
        console.warn('[play] reintento con recodificación de vídeo');
        if (existsSync(outFile)) unlink(outFile).catch(() => {});
        startEncode(true);
        return;
      }
      if (code !== 0) {
        job.failed = true;
        console.error('[play] ffmpeg error', stderr.slice(-400));
      }
    });
  };

  startEncode(false);
  return waitForPlayFile(outFile, 90000, job);
}

export function servePlayFile(req, res, filePath, { onDone } = {}) {
  let stat;
  try {
    stat = statSync(filePath);
  } catch {
    res.status(404).json({ error: 'Archivo no disponible' });
    onDone?.();
    return;
  }

  const fileSize = stat.size;
  const range = parseRange(req.headers.range, fileSize);

  if (range === 'invalid') {
    res.status(416).set({ 'Content-Range': `bytes */${fileSize}` }).end();
    onDone?.();
    return;
  }

  if (range) {
    const { start, end } = range;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Content-Type': 'video/mp4',
      'Cache-Control': 'no-store'
    });
    if (req.method === 'HEAD') {
      res.end();
      onDone?.();
      return;
    }
    pipeToResponse(createReadStream(filePath, { start, end }), res, { label: 'play', onDone });
    return;
  }

  res.writeHead(200, {
    'Content-Length': fileSize,
    'Content-Type': 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store'
  });
  if (req.method === 'HEAD') {
    res.end();
    onDone?.();
    return;
  }
  pipeToResponse(createReadStream(filePath), res, { label: 'play', onDone });
}
