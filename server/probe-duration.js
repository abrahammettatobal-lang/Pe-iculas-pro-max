import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { resolveFfmpegPath } from './ffmpeg-path.js';

const durationCache = new Map();
const probing = new Set();

const HEAD_CAP = 8 * 1024 * 1024;
const TAIL_CAP = 8 * 1024 * 1024;

export function getCachedDuration(hash) {
  return durationCache.get(hash.toLowerCase()) ?? null;
}

export function clearDurationCache(hash) {
  durationCache.delete(hash.toLowerCase());
}

function readFileRange(file, start, end) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const stream = file.createReadStream({ start, end });
    stream.on('data', (chunk) => chunks.push(chunk));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

function readRangeWithTimeout(file, start, end, timeoutMs = 8000) {
  return Promise.race([
    readFileRange(file, start, end),
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error('timeout reading range')), timeoutMs);
    })
  ]);
}

function atomType(buffer, offset) {
  return buffer.toString('ascii', offset + 4, offset + 8);
}

function readAtomSize(buffer, offset) {
  const size32 = buffer.readUInt32BE(offset);
  if (size32 === 1 && offset + 16 <= buffer.length) {
    return { size: Number(buffer.readBigUInt64BE(offset + 8)), header: 16 };
  }
  return { size: size32, header: 8 };
}

function readMvhdDuration(buffer, dataStart) {
  if (dataStart + 24 > buffer.length) return null;
  const version = buffer[dataStart];
  if (version === 0) {
    const timescale = buffer.readUInt32BE(dataStart + 12);
    const duration = buffer.readUInt32BE(dataStart + 16);
    if (!timescale || !duration) return null;
    return duration / timescale;
  }
  if (version === 1 && dataStart + 36 <= buffer.length) {
    const timescale = buffer.readUInt32BE(dataStart + 20);
    const duration = buffer.readUInt32BE(dataStart + 24) * 0x100000000 + buffer.readUInt32BE(dataStart + 28);
    if (!timescale || !duration) return null;
    return duration / timescale;
  }
  return null;
}

function parseMoovMvhd(buffer, moovContentStart, moovEnd) {
  let offset = moovContentStart;
  while (offset + 8 <= moovEnd) {
    const { size, header } = readAtomSize(buffer, offset);
    if (size < header) break;
    const end = offset + size;
    if (end > moovEnd) break;
    if (atomType(buffer, offset) === 'mvhd') {
      const dur = readMvhdDuration(buffer, offset + header);
      if (dur) return dur;
    }
    offset = end;
  }

  const idx = buffer.indexOf('mvhd', moovContentStart);
  if (idx >= 4) {
    return readMvhdDuration(buffer, idx + 4);
  }
  return null;
}

function parseMp4Duration(buffer) {
  let offset = 0;
  while (offset + 8 <= buffer.length) {
    const { size, header } = readAtomSize(buffer, offset);
    if (size < header) break;
    const end = Math.min(buffer.length, offset + size);
    if (atomType(buffer, offset) === 'moov') {
      const dur = parseMoovMvhd(buffer, offset + header, end);
      if (dur) return dur;
    }
    if (end <= offset + header) break;
    offset += size;
  }

  let idx = 0;
  while (idx >= 0) {
    idx = buffer.indexOf('moov', idx);
    if (idx < 4) break;
    const moovStart = idx - 4;
    const { size, header } = readAtomSize(buffer, moovStart);
    if (size >= header) {
      const dur = parseMoovMvhd(buffer, moovStart + header, Math.min(buffer.length, moovStart + size));
      if (dur) return dur;
    }
    idx += 4;
  }
  return null;
}

function readEbmlVint(buffer, offset) {
  if (offset >= buffer.length) return null;
  const first = buffer[offset];
  if (!first) return null;
  let mask = 0x80;
  let length = 1;
  while (length <= 8 && !(first & mask)) {
    mask >>= 1;
    length += 1;
  }
  if (offset + length > buffer.length) return null;
  let value = first & (mask - 1);
  for (let i = 1; i < length; i++) {
    value = (value << 8) | buffer[offset + i];
  }
  return { length, value };
}

function parseMkvDuration(buffer) {
  let timecodeScale = 1_000_000;
  let durationValue = null;

  for (let i = 0; i < buffer.length - 4; i++) {
    if (buffer[i] === 0x2a && buffer[i + 1] === 0xd7 && buffer[i + 2] === 0xb1) {
      const size = readEbmlVint(buffer, i + 3);
      if (size && i + 3 + size.length + size.value <= buffer.length) {
        const dataStart = i + 3 + size.length;
        if (size.value === 4) timecodeScale = buffer.readUInt32BE(dataStart);
        else if (size.value === 8) timecodeScale = Number(buffer.readBigUInt64BE(dataStart));
      }
    }
    if (buffer[i] === 0x44 && buffer[i + 1] === 0x89) {
      const size = readEbmlVint(buffer, i + 2);
      if (!size) continue;
      const dataStart = i + 2 + size.length;
      const dataEnd = dataStart + size.value;
      if (dataEnd > buffer.length) continue;
      if (size.value === 4) durationValue = buffer.readFloatBE(dataStart);
      else if (size.value === 8) durationValue = buffer.readDoubleBE(dataStart);
    }
  }

  if (!Number.isFinite(durationValue) || durationValue <= 0) return null;
  return (durationValue * timecodeScale) / 1_000_000_000;
}

function normalizeDuration(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n < 30 || n > 86400) return null;
  return Math.round(n * 10) / 10;
}

async function materializeSlice(file, hash, start, end, suffix) {
  const outPath = join(tmpdir(), `ppm-dur-${hash.slice(0, 12)}-${suffix}`);
  await pipeline(
    file.createReadStream({ start, end }),
    createWriteStream(outPath)
  );
  return outPath;
}

async function ffprobeDuration(filePath) {
  const ffPath = resolveFfmpegPath();
  if (!ffPath) return null;

  return new Promise((resolve) => {
    const proc = spawn(ffPath, [
      '-hide_banner',
      '-v',
      'error',
      '-probesize',
      '50M',
      '-analyzeduration',
      '100M',
      '-i',
      filePath,
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1'
    ], { windowsHide: true });

    let out = '';
    proc.stdout.on('data', (chunk) => {
      out += chunk.toString();
    });
    proc.on('error', () => resolve(null));
    proc.on('close', () => {
      resolve(normalizeDuration(Number.parseFloat(out.trim())));
    });
  });
}

async function probeBufferWithFfmpeg(file, hash, start, end, suffix) {
  let probePath;
  try {
    probePath = await materializeSlice(file, hash, start, end, suffix);
    return await ffprobeDuration(probePath);
  } catch {
    return null;
  } finally {
    if (probePath) unlink(probePath).catch(() => {});
  }
}

export async function probeVideoDuration(file, hash) {
  const key = hash.toLowerCase();
  const cached = durationCache.get(key);
  if (cached) return cached;

  if (!file?.length) return null;

  file.select?.();
  const downloaded = file.downloaded ?? 0;
  if (downloaded < 256 * 1024) return null;

  const lower = (file.name || '').toLowerCase();
  const isMp4 = lower.endsWith('.mp4') || lower.endsWith('.m4v') || lower.endsWith('.mov');
  const isMkv = lower.endsWith('.mkv') || lower.endsWith('.webm');

  let duration = null;

  const headEnd = Math.min(downloaded, HEAD_CAP, file.length) - 1;
  if (headEnd >= 512 * 1024) {
    try {
      const head = await readRangeWithTimeout(file, 0, headEnd, 6000);
      if (isMp4) duration = parseMp4Duration(head);
      else if (isMkv) duration = parseMkvDuration(head);

      if (!duration) {
        duration = await probeBufferWithFfmpeg(file, hash, 0, headEnd, 'head');
      }
    } catch {
      // head not ready yet
    }
  }

  if (!duration && isMp4 && file.length > TAIL_CAP) {
    const tailStart = file.length - TAIL_CAP;
    try {
      const tail = await readRangeWithTimeout(file, tailStart, file.length - 1, 6000);
      duration = parseMp4Duration(tail);
      if (!duration) {
        duration = await probeBufferWithFfmpeg(file, hash, tailStart, file.length - 1, 'tail');
      }
    } catch {
      // tail not downloaded yet
    }
  }

  duration = normalizeDuration(duration);
  if (duration) durationCache.set(key, duration);
  return duration;
}

export function scheduleDurationProbe(torrent, { prioritizeRange, pickVideoFile }) {
  const hash = torrent.infoHash.toLowerCase();
  if (getCachedDuration(hash) || probing.has(hash)) return;

  const file = pickVideoFile(torrent.files);
  if (!file?.length) return;

  probing.add(hash);

  if (file.length > TAIL_CAP) {
    const tailStart = Math.max(0, file.length - TAIL_CAP);
    prioritizeRange(torrent, file, tailStart, file.length - 1);
  }

  void probeVideoDuration(file, hash).finally(() => {
    probing.delete(hash);
  });
}
