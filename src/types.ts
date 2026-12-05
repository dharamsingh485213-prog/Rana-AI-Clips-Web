export interface SubtitleCue {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
}

export type SubtitleStyle = 'classic' | 'boxed' | 'broadcast' | 'viral' | 'minimal';
export type SubtitlePosition = 'bottom' | 'lower-third' | 'center' | 'top';
export type SubtitleSize = 'sm' | 'md' | 'lg';
export type SubtitleLanguageMode = 'original' | 'english' | 'hinglish';
export type SubtitlePacingMode = 'phrases' | 'word-burst' | 'sentences';

export interface SubtitleEngineSettings {
  enabled: boolean;
  style: SubtitleStyle;
  position: SubtitlePosition;
  size: SubtitleSize;
  uppercase: boolean;
}

export interface ClipGenerationOptions {
  /** 'auto' or explicit number of clips (1..8) */
  clipCount: 'auto' | number;
  /** 'auto', 'full', or target duration per clip in seconds (15, 30, 45, 60, 90) */
  clipDuration: 'auto' | 'full' | number;
  /** Subtitle transcription language / script mode */
  subtitleLanguage: SubtitleLanguageMode;
  /** Subtitle caption pacing mode */
  subtitlePacing: SubtitlePacingMode;
}

export interface GeneratedClip {
  id: string;
  title: string;
  hookReason: string;
  startSec: number;
  endSec: number;
  viralityScore: number;
  focalX: number; // 0 = left, 0.5 = center, 1 = right
  subtitles: SubtitleCue[];
}

export interface VideoJobMeta {
  jobId: string;
  title: string;
  sourceType: 'upload' | 'youtube' | 'instagram';
  sourceUrl?: string;
  durationSec: number;
  width: number;
  height: number;
  hasAudio: boolean;
  mediaUrl: string;
}

export interface QuotaStatus {
  limit: number;
  used: number;
  remaining: number;
  dateKey: string;
  resetsAtIso: string;
}

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  picture?: string;
}

export interface AppConfig {
  googleAuthEnabled: boolean;
  maxDurationSeconds: number;
  dailyQuotaLimit: number;
}

export type PipelineStepId = 'fetch' | 'transcribe' | 'detect' | 'render';

export interface PipelineProgressEvent {
  step: PipelineStepId;
  status: 'running' | 'done' | 'error';
  message: string;
}

export interface UrlInspectResponse {
  supported: boolean;
  restricted?: boolean;
  platform: 'youtube' | 'instagram';
  title?: string;
  author?: string;
  durationSec?: number;
  reason?: string;
  job?: VideoJobMeta;
}
