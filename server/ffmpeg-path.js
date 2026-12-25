import { existsSync } from 'node:fs';
import ffmpegStatic from 'ffmpeg-static';

// Memoizado: /api/health y cada petición de streaming lo consultan; evitar existsSync repetido.
let cached;
let cachedAt = 0;
const TTL_MS = 60 * 1000;

export function resolveFfmpegPath() {
  if (cachedAt && Date.now() - cachedAt < TTL_MS) return cached;
  const candidate = process.env.FFMPEG_BIN || ffmpegStatic?.default || ffmpegStatic;
  cached = typeof candidate === 'string' && candidate.length > 0 && existsSync(candidate) ? candidate : null;
  cachedAt = Date.now();
  return cached;
}

export function isFfmpegAvailable() {
  return resolveFfmpegPath() != null;
}
