import type { QuotaStatus } from '../types';

export const MAX_DURATION_SECONDS = 90 * 60; // 1 hour 30 minutes
export const DAILY_QUOTA_LIMIT = 4;

const GUEST_ID_KEY = 'rana_ai_clips_guest_id';
const LOCAL_QUOTA_KEY = 'rana_ai_clips_daily_quota';

export function formatTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatPreciseTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${secs.toFixed(1).padStart(4, '0')}`;
}

export function formatResetCountdown(resetsAtIso: string): string {
  const diffMs = Math.max(0, new Date(resetsAtIso).getTime() - Date.now());
  const totalMins = Math.ceil(diffMs / 60_000);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours <= 0 && mins <= 0) return 'Resetting soon';
  return `${hours}h ${String(mins).padStart(2, '0')}m`;
}

export function getUtcDateKey(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function getNextUtcMidnightIso(date = new Date()): string {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1, 0, 0, 0)
  ).toISOString();
}

export function getOrCreateGuestId(): string {
  try {
    const existing = window.localStorage.getItem(GUEST_ID_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) {
      return existing;
    }
    const bytes = new Uint8Array(12);
    window.crypto.getRandomValues(bytes);
    const id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    window.localStorage.setItem(GUEST_ID_KEY, id);
    return id;
  } catch {
    return 'guest_session_fallback';
  }
}

export function loadLocalGuestQuota(): QuotaStatus {
  const dateKey = getUtcDateKey();
  const resetsAtIso = getNextUtcMidnightIso();
  try {
    const raw = window.localStorage.getItem(LOCAL_QUOTA_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { dateKey?: string; used?: number };
      if (parsed.dateKey === dateKey && typeof parsed.used === 'number') {
        const used = Math.max(0, Math.min(DAILY_QUOTA_LIMIT, Math.floor(parsed.used)));
        return {
          limit: DAILY_QUOTA_LIMIT,
          used,
          remaining: Math.max(0, DAILY_QUOTA_LIMIT - used),
          dateKey,
          resetsAtIso,
        };
      }
    }
  } catch {
    // Ignore storage parse error
  }
  return {
    limit: DAILY_QUOTA_LIMIT,
    used: 0,
    remaining: DAILY_QUOTA_LIMIT,
    dateKey,
    resetsAtIso,
  };
}

export function saveLocalGuestQuota(quota: QuotaStatus): void {
  try {
    window.localStorage.setItem(
      LOCAL_QUOTA_KEY,
      JSON.stringify({
        dateKey: quota.dateKey,
        used: quota.used,
      })
    );
  } catch {
    // Ignore storage write error
  }
}

export function probeLocalVideoMetadata(
  file: File
): Promise<{ durationSec: number; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;

    const cleanup = () => {
      URL.revokeObjectURL(url);
      video.removeAttribute('src');
      video.load();
    };

    video.onloadedmetadata = () => {
      const durationSec = video.duration;
      const width = video.videoWidth || 1280;
      const height = video.videoHeight || 720;
      cleanup();
      if (!Number.isFinite(durationSec) || durationSec <= 0) {
        reject(new Error('Could not read video duration. Please choose a valid MP4, MOV, or WEBM file.'));
        return;
      }
      resolve({ durationSec, width, height });
    };

    video.onerror = () => {
      cleanup();
      reject(new Error('This video file could not be decoded in your browser. Please try an MP4, MOV, or WEBM file.'));
    };

    video.src = url;
  });
}

function formatSrtTimestamp(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const ms = Math.min(999, Math.round((safe - Math.floor(safe)) * 1000));
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export function buildSrtContent(
  cues: Array<{ startSec: number; endSec: number; text: string }>,
  clipStartSec: number,
  uppercase = false
): string {
  const blocks: string[] = [];
  let idx = 1;
  for (const cue of cues) {
    const clean = (uppercase ? cue.text.toUpperCase() : cue.text).trim();
    if (!clean) continue;
    const relStart = Math.max(0, cue.startSec - clipStartSec);
    const relEnd = Math.max(relStart + 0.1, cue.endSec - clipStartSec);
    blocks.push(
      `${idx}\n${formatSrtTimestamp(relStart)} --> ${formatSrtTimestamp(relEnd)}\n${clean}`
    );
    idx += 1;
  }
  return blocks.join('\n\n') + (blocks.length ? '\n' : '');
}

