import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { resolveFfmpegPath } from './ffmpeg-path.js';

const probeCache = new Map();

const SPANISH_LANG = /spa|^es|esp|lat|cast|spanish|castellano|latino|español|espanol/;

export function clearProbeCache(hash) {
  for (const key of probeCache.keys()) {
    if (key.startsWith(`${hash}:`)) probeCache.delete(key);
  }
}

function parseAudioStreams(stderr) {
  const tracks = [];
  const re = /Stream #\d+:(\d+)(?:\(([^)]+)\))?: Audio: ([^,\n\r]+)/gi;
  let match;
  while ((match = re.exec(stderr)) !== null) {
    tracks.push({
      streamId: Number.parseInt(match[1], 10),
      language: (match[2] || '').toLowerCase().trim(),
      codec: match[3].trim().toLowerCase(),
      audioIndex: tracks.length
    });
  }
  return tracks;
}

function probeFileOnDisk(filePath, timeoutMs = 30000) {
  const ffPath = resolveFfmpegPath();
  if (!ffPath) {
    return Promise.reject(new Error('FFmpeg no disponible'));
  }
  return new Promise((resolve, reject) => {
    const ff = spawn(ffPath, [
      '-hide_banner',
      '-probesize',
      '100M',
      '-analyzeduration',
      '200M',
      '-i',
      filePath,
      '-f',
      'null',
      '-'
    ], { windowsHide: true });

    let stderr = '';
    const timer = setTimeout(() => {
      ff.kill('SIGKILL');
      reject(new Error('Timeout analizando audio'));
    }, timeoutMs);

    ff.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    ff.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    ff.on('close', () => {
      clearTimeout(timer);
      const tracks = parseAudioStreams(stderr);
      if (!tracks.length) {
        reject(new Error('No se detectaron pistas de audio'));
        return;
      }
      resolve(tracks);
    });
  });
}

async function materializeProbeSlice(file, hash) {
  const probePath = join(tmpdir(), `ppm-${hash.slice(0, 12)}.mkv`);
  const downloaded = file.downloaded ?? 0;
  const cap = 6 * 1024 * 1024;
  const sliceEnd = Math.min(downloaded, cap, file.length);
  if (sliceEnd < 512 * 1024) {
    throw new Error('Datos insuficientes para analizar audio');
  }

  const end = sliceEnd - 1;
  await Promise.race([
    pipeline(
      file.createReadStream({ start: 0, end }),
      createWriteStream(probePath)
    ),
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error('Timeout leyendo muestra de audio')), 20000);
    })
  ]);

  return probePath;
}

export function pickBestAudioTrack(tracks, { preferSpanish = false, requested = null } = {}) {
  if (!tracks.length) return 0;

  if (requested != null && tracks.some((t) => t.audioIndex === requested)) {
    return requested;
  }

  const ENGLISH_LANG = /^en|eng|english|inglés|ingles/;

  if (preferSpanish) {
    const tagged = tracks.find((t) => SPANISH_LANG.test(t.language));
    if (tagged) return tagged.audioIndex;
    if (tracks.length >= 2) return tracks[tracks.length - 1].audioIndex;
  } else {
    const english = tracks.find((t) => ENGLISH_LANG.test(t.language || ''));
    if (english) return english.audioIndex;
    if (tracks.length >= 2) return tracks[0].audioIndex;
  }

  return tracks[0].audioIndex;
}

export function formatTrackLabel(track, preferSpanish = false) {
  const lang = track.language || '';
  const codec = (track.codec || '').split(' ')[0] || track.codec;
  let isEs = SPANISH_LANG.test(lang);
  if (!isEs && preferSpanish && track.audioIndex >= 1) isEs = true;
  const langLabel = isEs
    ? 'Español'
    : lang === 'eng' || lang === 'en'
      ? 'Inglés'
      : lang
        ? lang.toUpperCase()
        : `Pista ${track.audioIndex + 1}`;
  return `${langLabel} · ${codec}`;
}

export async function probeAudioTracks(file, hash, { preferSpanish = false } = {}) {
  const cacheKey = `${hash}:${file.name}:${preferSpanish ? 'es' : 'any'}`;
  const cached = probeCache.get(cacheKey);
  if (cached) return cached;

  file.select?.();

  const downloaded = file.downloaded ?? 0;
  if (downloaded < 512 * 1024) {
    throw new Error('Datos insuficientes para analizar audio');
  }

  let probePath;
  try {
    probePath = await materializeProbeSlice(file, hash);
    const tracks = await probeFileOnDisk(probePath);
    const recommended = pickBestAudioTrack(tracks, { preferSpanish });

    const result = {
      tracks: tracks.map((t) => ({
        index: t.audioIndex,
        language: t.language || null,
        codec: t.codec,
        label: formatTrackLabel(t, preferSpanish)
      })),
      recommended,
      count: tracks.length
    };

    probeCache.set(cacheKey, result);
    return result;
  } finally {
    if (probePath) {
      unlink(probePath).catch(() => {});
    }
  }
}

export function listTrackIndices(probe) {
  if (probe?.tracks?.length) return probe.tracks.map((t) => t.index);
  return [0, 1];
}
