import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { SubtitleCue, SubtitleEngineSettings } from '../src/types.ts';

const execFileAsync = promisify(execFile);

export const MAX_DURATION_SECONDS = 90 * 60; // 1 hour 30 minutes = 5400 seconds
export const TEMP_ROOT = path.resolve(os.tmpdir(), 'rana-ai-clips-jobs');

fs.mkdirSync(TEMP_ROOT, { recursive: true });

export interface ProbedVideoInfo {
  durationSec: number;
  width: number;
  height: number;
  hasAudio: boolean;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertValidJobId(jobId: string): string {
  if (!UUID_REGEX.test(jobId)) {
    throw new Error('Invalid job identifier.');
  }
  return jobId;
}

export function getConfinedJobDir(jobId: string): string {
  const safeId = assertValidJobId(jobId);
  const resolved = path.resolve(TEMP_ROOT, safeId);
  if (!resolved.startsWith(TEMP_ROOT + path.sep)) {
    throw new Error('Invalid workspace path.');
  }
  return resolved;
}

export async function probeVideoFile(filePath: string): Promise<ProbedVideoInfo> {
  const { stdout } = await execFileAsync(
    'ffprobe',
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath,
    ],
    { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 }
  );

  const data = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string; width?: number; height?: number; duration?: string }>;
  };

  const streams = Array.isArray(data.streams) ? data.streams : [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');

  const rawDuration =
    Number(data.format?.duration) ||
    Number(videoStream?.duration) ||
    Number(audioStream?.duration) ||
    0;

  if (!videoStream || !Number.isFinite(rawDuration) || rawDuration <= 0) {
    throw new Error('Could not read a valid video stream from this file. Please upload a valid MP4, MOV, or WEBM video.');
  }

  return {
    durationSec: Number(rawDuration.toFixed(2)),
    width: Number(videoStream.width ?? 1280),
    height: Number(videoStream.height ?? 720),
    hasAudio: Boolean(audioStream),
  };
}

export async function extractAudioTrack(videoPath: string, outputAudioPath: string): Promise<void> {
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-i',
      videoPath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-b:a',
      '32k',
      '-f',
      'mp3',
      outputAudioPath,
    ],
    { timeout: 180_000, maxBuffer: 4 * 1024 * 1024 }
  );
}

function formatAssTimestamp(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const secs = Math.floor(clamped % 60);
  const centisecs = Math.min(99, Math.round((clamped - Math.floor(clamped)) * 100));
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centisecs).padStart(2, '0')}`;
}

function sanitizeAssText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .replace(/\r?\n/g, '\\N')
    .trim();
}

function buildAssContent(
  subtitles: SubtitleCue[],
  clipStartSec: number,
  clipDurationSec: number,
  settings: SubtitleEngineSettings
): string {
  const fontSize = settings.size === 'sm' ? 28 : settings.size === 'lg' ? 44 : 36;

  // ASS Alignment numpad: 2 = bottom-center, 5 = middle-center, 8 = top-center
  const alignment =
    settings.position === 'top' ? 8 : settings.position === 'center' ? 5 : 2;
  const marginV =
    settings.position === 'top'
      ? 110
      : settings.position === 'center'
        ? 40
        : settings.position === 'lower-third'
          ? 270
          : 140;

  // ASS colors use &HAABBGGRR (alpha, blue, green, red)
  let primary = '&H00FFFFFF';
  let outlineColour = '&H000A0A0A';
  let backColour = '&H75000000';
  let borderStyle = 1;
  let outline = 3.5;
  let shadow = 2;
  let bold = -1;

  if (settings.style === 'boxed') {
    borderStyle = 3;
    outline = 10;
    shadow = 0;
    outlineColour = '&H00000000';
    backColour = '&HA6000000';
  } else if (settings.style === 'broadcast') {
    primary = '&H001CD7FF'; // Bright broadcast gold
    outline = 3.8;
    shadow = 2.2;
  } else if (settings.style === 'viral') {
    primary = '&H005BF77D'; // Crisp high-contrast neon mint-green viral caption
    outline = 4.2;
    shadow = 2.5;
  } else if (settings.style === 'minimal') {
    bold = 0;
    outline = 1.6;
    shadow = 1.5;
    backColour = '&H55000000';
  }

  const styleLine = `Style: Default,DejaVu Sans,${fontSize},${primary},&H00FFFFFF,${outlineColour},${backColour},${bold},0,0,0,100,100,0,0,${borderStyle},${outline},${shadow},${alignment},44,44,${marginV},1`;

  const header = [
    '[Script Info]',
    'Title: Rana AI Clips',
    'ScriptType: v4.00+',
    'PlayResX: 720',
    'PlayResY: 1280',
    'WrapStyle: 1',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    styleLine,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const events: string[] = [];
  for (const cue of subtitles) {
    const raw = settings.uppercase ? cue.text.toUpperCase() : cue.text;
    const cleanText = sanitizeAssText(raw);
    if (!cleanText) continue;
    const relStart = Math.max(0, cue.startSec - clipStartSec);
    const relEnd = Math.min(clipDurationSec, cue.endSec - clipStartSec);
    if (relEnd <= relStart + 0.05) continue;
    events.push(
      `Dialogue: 0,${formatAssTimestamp(relStart)},${formatAssTimestamp(relEnd)},Default,,0,0,0,,${cleanText}`
    );
  }

  return [...header, ...events, ''].join('\n');
}

export async function renderVerticalClipMp4(params: {
  jobDir: string;
  inputVideoPath: string;
  startSec: number;
  endSec: number;
  focalX: number;
  subtitleSettings: SubtitleEngineSettings;
  subtitles: SubtitleCue[];
  hasAudio: boolean;
}): Promise<{ outputPath: string; assPath: string }> {
  const exportId = crypto.randomUUID();
  const assPath = path.resolve(params.jobDir, `${exportId}.ass`);
  const outputPath = path.resolve(params.jobDir, `${exportId}.mp4`);

  if (!assPath.startsWith(TEMP_ROOT + path.sep) || !outputPath.startsWith(TEMP_ROOT + path.sep)) {
    throw new Error('Confined path check failed.');
  }

  const clipDuration = Math.max(1, Math.min(180, params.endSec - params.startSec));
  const clampedFocalX = Math.max(0, Math.min(1, Number.isFinite(params.focalX) ? params.focalX : 0.5));

  const assContent = buildAssContent(
    params.subtitles,
    params.startSec,
    clipDuration,
    params.subtitleSettings
  );
  await fsp.writeFile(assPath, assContent, 'utf8');

  // Escape path safely for ffmpeg ass filter
  const escapedAssPath = assPath
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'");

  const hasVisibleCues =
    params.subtitleSettings.enabled && params.subtitles.some((c) => c.text.trim().length > 0);
  const cropChain = `scale=w='if(gt(iw/ih,9/16),-2,720)':h='if(gt(iw/ih,9/16),1280,-2)',crop=720:1280:x='max(0,min(iw-720,(iw-720)*${clampedFocalX.toFixed(3)}))':y='max(0,(ih-1280)/2)'`;
  const vf = hasVisibleCues ? `${cropChain},ass='${escapedAssPath}'` : cropChain;

  const args: string[] = [
    '-y',
    '-ss',
    params.startSec.toFixed(2),
    '-i',
    params.inputVideoPath,
    '-t',
    clipDuration.toFixed(2),
    '-vf',
    vf,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '22',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
  ];

  if (params.hasAudio) {
    args.push('-c:a', 'aac', '-b:a', '128k', '-ac', '2');
  } else {
    args.push('-an');
  }

  args.push(outputPath);

  await execFileAsync('ffmpeg', args, { timeout: 240_000, maxBuffer: 8 * 1024 * 1024 });

  return { outputPath, assPath };
}

// Strict SSRF-safe allowlist for YouTube and Instagram URLs
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtu.be',
]);

const INSTAGRAM_HOSTS = new Set([
  'instagram.com',
  'www.instagram.com',
  'm.instagram.com',
]);

export function parseAllowedSocialUrl(
  rawUrl: string
): { platform: 'youtube' | 'instagram'; normalizedUrl: string; videoId?: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Please paste a valid YouTube or Instagram video URL.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only HTTP/HTTPS YouTube or Instagram URLs are allowed.');
  }

  const host = parsed.hostname.toLowerCase();

  if (YOUTUBE_HOSTS.has(host)) {
    let videoId: string | undefined;
    if (host === 'youtu.be') {
      videoId = parsed.pathname.split('/').filter(Boolean)[0];
    } else if (parsed.pathname.startsWith('/shorts/')) {
      videoId = parsed.pathname.split('/').filter(Boolean)[1];
    } else if (parsed.pathname.startsWith('/live/')) {
      videoId = parsed.pathname.split('/').filter(Boolean)[1];
    } else {
      videoId = parsed.searchParams.get('v') ?? undefined;
    }

    if (!videoId || !/^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) {
      throw new Error('Could not find a valid YouTube video ID in that link.');
    }

    return {
      platform: 'youtube',
      normalizedUrl: `https://www.youtube.com/watch?v=${videoId}`,
      videoId,
    };
  }

  if (INSTAGRAM_HOSTS.has(host)) {
    const segments = parsed.pathname.split('/').filter(Boolean);
    const kind = segments[0];
    const shortcode = segments[1];
    if (!['reel', 'reels', 'p', 'tv'].includes(kind) || !shortcode || !/^[a-zA-Z0-9_-]{5,30}$/.test(shortcode)) {
      throw new Error('Please paste a direct Instagram Reel or video post link (e.g. instagram.com/reel/...).');
    }
    return {
      platform: 'instagram',
      normalizedUrl: `https://www.instagram.com/${kind}/${shortcode}/`,
      videoId: shortcode,
    };
  }

  throw new Error('Only YouTube and Instagram video URLs are supported. For other videos, use the local uploader below.');
}

export async function inspectAndAttemptSocialFetch(params: {
  platform: 'youtube' | 'instagram';
  normalizedUrl: string;
}): Promise<{
  title: string;
  author?: string;
  durationSec?: number;
  downloadedFilePath?: string;
  jobId?: string;
  restrictedReason?: string;
}> {
  if (params.platform === 'instagram') {
    return {
      title: 'Instagram Reel Video',
      restrictedReason:
        'Instagram restricts unauthenticated server downloads for Reels and posts. Save the video as MP4 and drop it into the local uploader below for instant AI transcription, 9:16 reframing, and bottom subtitles.',
    };
  }

  // YouTube: check oEmbed first for verified title & author
  let title = 'YouTube Video';
  let author: string | undefined;
  let durationSec: number | undefined;

  const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(params.normalizedUrl)}&format=json`;
  const oembedRes = await fetch(oembedUrl, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RanaAIClips/1.0)' },
    signal: AbortSignal.timeout(10_000),
  });

  if (!oembedRes.ok) {
    throw new Error('Could not access that YouTube video. Make sure the video is public and the URL is correct.');
  }

  const oembedData = (await oembedRes.json()) as { title?: string; author_name?: string };
  if (oembedData.title) title = oembedData.title;
  if (oembedData.author_name) author = oembedData.author_name;

  // Inspect public watch page for exact lengthSeconds and any direct non-cipher progressive stream
  try {
    const pageRes = await fetch(params.normalizedUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(12_000),
    });

    if (pageRes.ok) {
      const html = await pageRes.text();
      const lengthMatch = html.match(/"lengthSeconds":"(\d+)"/);
      if (lengthMatch) {
        durationSec = Number(lengthMatch[1]);
      }

      if (durationSec && durationSec > MAX_DURATION_SECONDS) {
        const mins = Math.round(durationSec / 60);
        throw new Error(
          `This video is ${mins} minutes long, which exceeds our 1 hour 30 minute (90-minute) maximum limit.`
        );
      }

      // Check for direct progressive MP4 stream URL strictly on googlevideo.com
      const playerMatch = html.match(/ytInitialPlayerResponse\s*=\s*(\{.+?\});/s);
      if (playerMatch) {
        try {
          const playerJson = JSON.parse(playerMatch[1]) as {
            streamingData?: {
              formats?: Array<{ url?: string; mimeType?: string }>;
            };
          };
          const formats = playerJson.streamingData?.formats ?? [];
          const directMp4 = formats.find(
            (f) =>
              typeof f.url === 'string' &&
              typeof f.mimeType === 'string' &&
              f.mimeType.includes('video/mp4')
          );

          if (directMp4?.url) {
            const mediaUrl = new URL(directMp4.url);
            if (
              mediaUrl.protocol === 'https:' &&
              (mediaUrl.hostname.endsWith('.googlevideo.com') || mediaUrl.hostname === 'googlevideo.com')
            ) {
              const streamRes = await fetch(mediaUrl.toString(), {
                headers: {
                  'User-Agent':
                    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
                },
                signal: AbortSignal.timeout(45_000),
              });

              if (streamRes.ok && streamRes.body) {
                const jobId = crypto.randomUUID();
                const jobDir = getConfinedJobDir(jobId);
                await fsp.mkdir(jobDir, { recursive: true });
                const videoPath = path.resolve(jobDir, 'source.mp4');

                const maxBytes = 250 * 1024 * 1024;
                let received = 0;
                const writer = fs.createWriteStream(videoPath);
                const reader = streamRes.body.getReader();

                try {
                  while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    received += value.byteLength;
                    if (received > maxBytes) {
                      throw new Error('Video stream exceeds 250 MB fetch cap.');
                    }
                    writer.write(Buffer.from(value));
                  }
                  writer.end();
                  await new Promise<void>((resolve, reject) => {
                    writer.on('finish', () => resolve());
                    writer.on('error', reject);
                  });

                  if (received > 10_000) {
                    return {
                      title,
                      author,
                      durationSec,
                      downloadedFilePath: videoPath,
                      jobId,
                    };
                  }
                } catch {
                  writer.destroy();
                  await fsp.rm(jobDir, { recursive: true, force: true }).catch(() => {});
                }
              }
            }
          }
        } catch {
          // Stream parsing failed; fall back to clean local-upload guidance below
        }
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('90-minute')) {
      throw err;
    }
  }

  return {
    title,
    author,
    durationSec,
    restrictedReason:
      'YouTube blocked direct cloud media extraction for this link. Upload the video file (MP4, MOV, or WEBM) right below to process it with full AI audio transcription, 9:16 framing, and bottom-centered subtitles.',
  };
}

export async function cleanupOldJobs(maxAgeMs = 2 * 60 * 60 * 1000): Promise<void> {
  try {
    const entries = await fsp.readdir(TEMP_ROOT, { withFileTypes: true });
    const now = Date.now();
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const fullPath = path.resolve(TEMP_ROOT, entry.name);
      if (!fullPath.startsWith(TEMP_ROOT + path.sep)) continue;
      const stat = await fsp.stat(fullPath).catch(() => null);
      if (stat && now - stat.mtimeMs > maxAgeMs) {
        await fsp.rm(fullPath, { recursive: true, force: true }).catch(() => {});
      }
    }
  } catch {
    // Ignore cleanup errors
  }
}
