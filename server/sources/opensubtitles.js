import { fetchWithRetry } from '../http-util.js';

const API_BASE = 'https://api.opensubtitles.com/api/v1';

function getApiKey() {
  return process.env.OPENSUBTITLES_API_KEY?.trim() || '';
}

function getUserAgent() {
  return process.env.OPENSUBTITLES_USER_AGENT?.trim() || 'PeniculasProMax v1.0';
}

export function isOpenSubtitlesConfigured() {
  return Boolean(getApiKey());
}

function osHeaders() {
  return {
    'Api-Key': getApiKey(),
    'User-Agent': getUserAgent(),
    Accept: 'application/json',
    'Content-Type': 'application/json'
  };
}

function normalizeImdbId(imdb) {
  if (!imdb) return null;
  const raw = String(imdb).replace(/^tt/i, '');
  return /^\d+$/.test(raw) ? raw : null;
}

async function extractSrtFromDownload(buffer) {
  if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    return buffer.toString('utf8');
  }

  const { inflateRawSync } = await import('node:zlib');
  let offset = 0;
  while (offset < buffer.length - 30) {
    if (buffer.readUInt32LE(offset) !== 0x04034b50) break;

    const compression = buffer.readUInt16LE(offset + 8);
    const compSize = buffer.readUInt32LE(offset + 18);
    const nameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const name = buffer.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    const dataStart = offset + 30 + nameLen + extraLen;

    if (name.toLowerCase().endsWith('.srt')) {
      const chunk = buffer.subarray(dataStart, dataStart + compSize);
      if (compression === 0) return chunk.toString('utf8');
      if (compression === 8) return inflateRawSync(chunk).toString('utf8');
    }

    offset = dataStart + compSize;
  }

  return null;
}

async function osFetch(path, options = {}) {
  const res = await fetchWithRetry(
    `${API_BASE}${path}`,
    { ...options, headers: { ...osHeaders(), ...options.headers } },
    { timeout: 15000, retries: 1, backoff: 600, label: 'opensubtitles' }
  );

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`OpenSubtitles ${res.status}: ${body.slice(0, 120)}`);
  }

  return res.json();
}

function pickBestSubtitle(items, lang, releaseHint = '') {
  const pool = items.filter((item) => {
    const code = (item.attributes?.language || '').toLowerCase();
    return code === lang || code.startsWith(`${lang}-`);
  });
  if (!pool.length) return null;

  const hint = (releaseHint || '').toLowerCase();
  const hintTokens = hint.match(/\b(yify|yts|web-?dl|webrip|bluray|bdrip|brrip|x264|x265|hevc|h264|h265|2160p|1080p|720p|480p|proper|repack|extended|remux)\b/gi) ?? [];

  pool.sort((a, b) => scoreSubtitle(b, hint, hintTokens) - scoreSubtitle(a, hint, hintTokens));
  return pool[0];
}

function scoreSubtitle(item, releaseHint, hintTokens) {
  const attrs = item.attributes || {};
  let score = 0;

  score += Math.min(attrs.download_count ?? 0, 50000) * 0.01;
  score += (attrs.ratings ?? 0) * 20;
  if (attrs.from_trusted) score += 15;
  if (attrs.hearing_impaired) score -= 80;
  if (attrs.foreign_parts_only) score -= 40;
  if (attrs.ai_translated) score -= 60;
  if (attrs.machine_translated) score -= 40;

  const release = `${attrs.release || ''} ${attrs.file_name || ''} ${attrs.comments || ''}`.toLowerCase();
  if (releaseHint && release) {
    for (const token of hintTokens) {
      if (release.includes(token.toLowerCase())) score += 120;
    }
    const yearMatch = releaseHint.match(/\b(19|20)\d{2}\b/);
    if (yearMatch && release.includes(yearMatch[0])) score += 25;
  }

  return score;
}

async function searchSubtitles({ imdb, title, year, languages }) {
  const params = new URLSearchParams({
    languages: languages.join(','),
    order_by: 'download_count',
    order_direction: 'desc'
  });

  const imdbId = normalizeImdbId(imdb);
  if (imdbId) {
    params.set('imdb_id', imdbId);
  } else if (title) {
    params.set('query', title);
    if (year) params.set('year', String(year));
  } else {
    return [];
  }

  const data = await osFetch(`/subtitles?${params}`);
  return data?.data ?? [];
}

async function downloadSubtitleContent(fileId) {
  const data = await osFetch('/download', {
    method: 'POST',
    body: JSON.stringify({ file_id: fileId })
  });

  const link = data?.link;
  if (!link) throw new Error('OpenSubtitles sin enlace de descarga');

  const res = await fetchWithRetry(
    link,
    { headers: { 'User-Agent': getUserAgent() } },
    { timeout: 20000, retries: 2, backoff: 500, label: 'opensubtitles:file' }
  );
  if (!res.ok) throw new Error(`Descarga subs falló (${res.status})`);

  const buf = Buffer.from(await res.arrayBuffer());
  const text = await extractSrtFromDownload(buf);
  if (!text) throw new Error('No se encontró .srt en el archivo descargado');
  return text;
}

/**
 * @returns {Promise<Array<{ lang: string, label: string, content: string }>>}
 */
export async function fetchOpenSubtitles({ imdb, title, titleEs, year, release, languages = ['es', 'en'] }) {
  if (!isOpenSubtitlesConfigured()) return [];

  const searchTitle = titleEs || title;
  if (!normalizeImdbId(imdb) && !searchTitle) return [];

  try {
    const items = await searchSubtitles({
      imdb,
      title: searchTitle,
      year,
      languages
    });

    const results = [];
    for (const lang of languages) {
      const best = pickBestSubtitle(items, lang, release || searchTitle);
      if (!best?.attributes?.files?.[0]?.file_id) continue;

      const fileId = best.attributes.files[0].file_id;
      try {
        const content = await downloadSubtitleContent(fileId);
        const label = lang === 'es' ? 'Español' : lang === 'en' ? 'Inglés' : lang.toUpperCase();
        results.push({ lang, label, content, fileId });
      } catch (err) {
        console.warn(`[opensubtitles] descarga ${lang}:`, err.message);
      }
    }

    return results;
  } catch (err) {
    console.warn('[opensubtitles] búsqueda:', err.message);
    return [];
  }
}
