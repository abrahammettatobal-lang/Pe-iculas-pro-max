import { existsSync } from 'node:fs';
import ffmpegStatic from 'ffmpeg-static';

export function resolveFfmpegPath() {
  const candidate = process.env.FFMPEG_BIN || ffmpegStatic?.default || ffmpegStatic;
  if (typeof candidate === 'string' && candidate.length > 0 && existsSync(candidate)) {
    return candidate;
  }
  return null;
}

export function isFfmpegAvailable() {
  return resolveFfmpegPath() != null;
}
