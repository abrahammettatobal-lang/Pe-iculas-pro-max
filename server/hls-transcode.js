import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { resolveFfmpegPath } from './ffmpeg-path.js';
import { waitForDownload } from './transcode.js';

const jobs = new Map();

function hlsDir(hash) {
  const h = String(hash || '').toLowerCase();
  if (!/^[a-f0-9]{40}$|^[a-z2-7]{32}$/.test(h)) throw new Error('Hash inválido');
  return join(tmpdir(), 'ppm-hls', h);
}

export function getHlsPath(hash, file) {
  let dir;
  try {
    dir = hlsDir(hash);
  } catch {
    return null;
  }
  const safe = String(file || '').replace(/[^a-zA-Z0-9._-]/g, '');
  if (!safe || safe.startsWith('.')) return null;
  const full = join(dir, safe);
  if (!full.startsWith(dir + sep)) return null;
  return full;
}

export function hlsReady(hash) {
  const dir = hlsDir(hash);
  const manifest = join(dir, 'index.m3u8');
  if (!existsSync(manifest)) return false;
  try {
    return readdirSync(dir).some((f) => f.endsWith('.ts'));
  } catch {
    return false;
  }
}

export function cleanupHls(hash) {
  const job = jobs.get(hash.toLowerCase());
  if (job) {
    job.process?.kill('SIGKILL');
    jobs.delete(hash.toLowerCase());
  }
  const dir = hlsDir(hash);
  if (existsSync(dir)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

function ffmpegSegmentPath(dir, name) {
  return join(dir, name).replace(/\\/g, '/');
}

function buildHlsArgs(audioTrack, dir) {
  const manifest = ffmpegSegmentPath(dir, 'index.m3u8');
  const segments = ffmpegSegmentPath(dir, 'seg_%05d.ts');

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
    'copy',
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
    '-f',
    'hls',
    '-hls_time',
    '3',
    '-hls_list_size',
    '0',
    '-hls_flags',
    'independent_segments+append_list+omit_endlist',
    '-hls_segment_type',
    'mpegts',
    '-hls_segment_filename',
    segments,
    manifest
  ];
}

function buildHlsArgsReencode(audioTrack, dir) {
  const manifest = ffmpegSegmentPath(dir, 'index.m3u8');
  const segments = ffmpegSegmentPath(dir, 'seg_%05d.ts');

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
    '-pix_fmt',
    'yuv420p',
    '-crf',
    '26',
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
    '-f',
    'hls',
    '-hls_time',
    '3',
    '-hls_list_size',
    '0',
    '-hls_flags',
    'independent_segments+append_list+omit_endlist',
    '-hls_segment_type',
    'mpegts',
    '-hls_segment_filename',
    segments,
    manifest
  ];
}

export async function startHlsTranscode(file, hash, { audioTrack = 0 } = {}) {
  if (!hash || typeof hash !== 'string') {
    throw new Error('Hash de torrent inválido');
  }

  const ffPath = resolveFfmpegPath();
  if (!ffPath) {
    throw new Error('FFmpeg no encontrado. Ejecuta: npm install');
  }

  const key = hash.toLowerCase();
  const existing = jobs.get(key);
  if (existing?.audioTrack === audioTrack && hlsReady(hash)) {
    return { status: 'ready', audioTrack, dir: hlsDir(hash) };
  }

  cleanupHls(hash);
  const dir = hlsDir(hash);
  mkdirSync(dir, { recursive: true });

  file.select?.();
  await waitForDownload(file, 1 * 1024 * 1024, 120000);

  const track = Math.max(0, audioTrack);

  const readStream = file.createReadStream();
  let ff = spawn(ffPath, buildHlsArgs(track, dir), { windowsHide: true });
  let stderr = '';

  const job = { process: ff, audioTrack: track, dir };
  jobs.set(key, job);

  const restartWithReencode = () => {
    if (job.stopped) return;
    console.warn('[hls] Reintentando con recodificación de vídeo...');
    ff.kill('SIGKILL');
    try {
      for (const f of readdirSync(dir)) {
        if (f.endsWith('.ts') || f === 'index.m3u8') {
          unlink(join(dir, f)).catch(() => {});
        }
      }
    } catch {
      // ignore
    }
    const stream2 = file.createReadStream();
    ff = spawn(ffPath, buildHlsArgsReencode(track, dir), { windowsHide: true });
    job.process = ff;
    wireProcess(stream2, ff);
  };

  const wireProcess = (input, process) => {
    process.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    input.on('error', (err) => {
      console.error('[hls:in]', err.message);
      process.kill('SIGKILL');
    });
    process.stdin.on('error', () => {});
    input.pipe(process.stdin);
    process.on('close', (code) => {
      if (code !== 0 && !job.stopped && !job.retried) {
        job.retried = true;
        restartWithReencode();
        return;
      }
      if (code !== 0) {
        console.error('[hls] ffmpeg exit', code, stderr.slice(-500));
      }
    });
  };

  wireProcess(readStream, ff);

  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    if (hlsReady(hash)) {
      return { status: 'ready', audioTrack: track, dir };
    }
    await new Promise((r) => setTimeout(r, 500));
  }

  throw new Error('Timeout generando stream HLS con audio');
}

export function stopHlsTranscode(hash) {
  const key = hash.toLowerCase();
  const job = jobs.get(key);
  if (job) {
    job.stopped = true;
    job.process?.kill('SIGKILL');
    jobs.delete(key);
  }
}
