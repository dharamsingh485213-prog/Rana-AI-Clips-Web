import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock,
  Download,
  FileText,
  Loader2,
  Pause,
  Play,
  Plus,
  Subtitles,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  GeneratedClip,
  SubtitleCue,
  SubtitleEngineSettings,
  SubtitlePosition,
  SubtitleSize,
  SubtitleStyle,
} from '../types';
import { buildSrtContent, formatPreciseTime, formatTime } from '../utils/format';

interface ClipCardProps {
  clip: GeneratedClip;
  index: number;
  mediaUrl: string;
  sourceDurationSec: number;
  isExporting: boolean;
  onUpdateClip: (clipId: string, updater: (prev: GeneratedClip) => GeneratedClip) => void;
  onRequestDownload: (clip: GeneratedClip, subtitleSettings: SubtitleEngineSettings) => void;
}

const FRAMING_PRESETS: Array<{ label: string; value: number }> = [
  { label: 'Left', value: 0.2 },
  { label: 'Center', value: 0.5 },
  { label: 'Right', value: 0.8 },
];

const SUBTITLE_STYLES: Array<{ label: string; value: SubtitleStyle }> = [
  { label: 'Classic', value: 'classic' },
  { label: 'Boxed', value: 'boxed' },
  { label: 'Broadcast', value: 'broadcast' },
  { label: 'Viral Pop', value: 'viral' },
  { label: 'Minimal', value: 'minimal' },
];

const SUBTITLE_POSITIONS: Array<{ label: string; value: SubtitlePosition }> = [
  { label: 'Bottom', value: 'bottom' },
  { label: 'Lower 3rd', value: 'lower-third' },
  { label: 'Center', value: 'center' },
  { label: 'Top', value: 'top' },
];

const SUBTITLE_SIZES: Array<{ label: string; value: SubtitleSize }> = [
  { label: 'S', value: 'sm' },
  { label: 'M', value: 'md' },
  { label: 'L', value: 'lg' },
];

export function ClipCard({
  clip,
  index,
  mediaUrl,
  sourceDurationSec,
  isExporting,
  onUpdateClip,
  onRequestDownload,
}: ClipCardProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(clip.startSec);

  const [subtitleSettings, setSubtitleSettings] = useState<SubtitleEngineSettings>({
    enabled: true,
    style: 'classic',
    position: 'bottom',
    size: 'md',
    uppercase: false,
  });

  const clipDuration = Math.max(0.5, clip.endSec - clip.startSec);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const handleLoaded = () => {
      video.currentTime = clip.startSec;
      setCurrentTime(clip.startSec);
    };
    if (video.readyState >= 1) {
      handleLoaded();
    } else {
      video.addEventListener('loadedmetadata', handleLoaded, { once: true });
      return () => video.removeEventListener('loadedmetadata', handleLoaded);
    }
  }, [clip.startSec, mediaUrl]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const handleTimeUpdate = () => {
      const t = video.currentTime;
      if (t >= clip.endSec) {
        video.currentTime = clip.startSec;
        setCurrentTime(clip.startSec);
        if (!video.paused) {
          void video.play().catch(() => {});
        }
        return;
      }
      if (t < clip.startSec - 0.25) {
        video.currentTime = clip.startSec;
        setCurrentTime(clip.startSec);
        return;
      }
      setCurrentTime(t);
    };

    const handlePlay = () => setIsPlaying(true);
    const handlePause = () => setIsPlaying(false);

    video.addEventListener('timeupdate', handleTimeUpdate);
    video.addEventListener('play', handlePlay);
    video.addEventListener('pause', handlePause);
    return () => {
      video.removeEventListener('timeupdate', handleTimeUpdate);
      video.removeEventListener('play', handlePlay);
      video.removeEventListener('pause', handlePause);
    };
  }, [clip.startSec, clip.endSec]);

  const activeCue = useMemo(() => {
    if (!subtitleSettings.enabled) return undefined;
    return clip.subtitles.find(
      (cue) => currentTime >= cue.startSec - 0.08 && currentTime <= cue.endSec + 0.08
    );
  }, [clip.subtitles, currentTime, subtitleSettings.enabled]);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      if (video.currentTime < clip.startSec || video.currentTime >= clip.endSec) {
        video.currentTime = clip.startSec;
      }
      void video.play().catch(() => {});
    } else {
      video.pause();
    }
  };

  const toggleMute = () => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setIsMuted(video.muted);
  };

  const handleSeek = (relSeconds: number) => {
    const video = videoRef.current;
    if (!video) return;
    const clamped = Math.max(clip.startSec, Math.min(clip.endSec, clip.startSec + relSeconds));
    video.currentTime = clamped;
    setCurrentTime(clamped);
  };

  const jumpToCue = (cue: SubtitleCue) => {
    const video = videoRef.current;
    if (!video) return;
    const target = Math.max(clip.startSec, Math.min(clip.endSec, cue.startSec));
    video.currentTime = target;
    setCurrentTime(target);
  };

  const handleClipStartChange = (nextStartRaw: number) => {
    if (!Number.isFinite(nextStartRaw)) return;
    const clampedStart = Math.max(0, Math.min(clip.endSec - 1, Number(nextStartRaw.toFixed(1))));
    onUpdateClip(clip.id, (prev) => ({ ...prev, startSec: clampedStart }));
    if (videoRef.current) {
      videoRef.current.currentTime = clampedStart;
      setCurrentTime(clampedStart);
    }
  };

  const handleClipEndChange = (nextEndRaw: number) => {
    if (!Number.isFinite(nextEndRaw)) return;
    const maxEnd = Math.min(sourceDurationSec, clip.startSec + 180);
    const clampedEnd = Math.max(
      clip.startSec + 1,
      Math.min(maxEnd, Number(nextEndRaw.toFixed(1)))
    );
    onUpdateClip(clip.id, (prev) => ({ ...prev, endSec: clampedEnd }));
  };

  const handleCueChange = (
    cueId: string,
    patch: Partial<Pick<SubtitleCue, 'text' | 'startSec' | 'endSec'>>
  ) => {
    onUpdateClip(clip.id, (prev) => ({
      ...prev,
      subtitles: prev.subtitles.map((cue) => (cue.id === cueId ? { ...cue, ...patch } : cue)),
    }));
  };

  const handleDeleteCue = (cueId: string) => {
    onUpdateClip(clip.id, (prev) => ({
      ...prev,
      subtitles: prev.subtitles.filter((cue) => cue.id !== cueId),
    }));
  };

  const handleAddCue = () => {
    const lastCue = clip.subtitles[clip.subtitles.length - 1];
    const startSec = lastCue
      ? Math.min(clip.endSec - 0.5, Number((lastCue.endSec + 0.05).toFixed(2)))
      : clip.startSec;
    const endSec = Math.min(clip.endSec, Number((startSec + 2.5).toFixed(2)));
    const newCue: SubtitleCue = {
      id: `${clip.id}-cue-${Date.now()}`,
      startSec: Math.max(clip.startSec, startSec),
      endSec: Math.max(startSec + 0.5, endSec),
      text: '',
    };
    onUpdateClip(clip.id, (prev) => ({
      ...prev,
      subtitles: [...prev.subtitles, newCue],
    }));
  };

  const handleDownloadSrt = () => {
    const srt = buildSrtContent(clip.subtitles, clip.startSec, subtitleSettings.uppercase);
    const blob = new Blob([srt], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const slug =
      clip.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 44) || `rana-clip-${index + 1}`;
    a.href = url;
    a.download = `${slug}.srt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
  };

  const handleFocalChange = (focalX: number) => {
    onUpdateClip(clip.id, (prev) => ({
      ...prev,
      focalX,
    }));
  };

  const relativeTime = Math.max(0, Math.min(clipDuration, currentTime - clip.startSec));

  const sizeClass =
    subtitleSettings.size === 'sm'
      ? 'text-xs sm:text-[13px]'
      : subtitleSettings.size === 'lg'
        ? 'text-lg sm:text-[19px]'
        : 'text-sm sm:text-[16px]';

  const positionClass =
    subtitleSettings.position === 'top'
      ? 'top-8'
      : subtitleSettings.position === 'center'
        ? 'top-1/2 -translate-y-1/2'
        : subtitleSettings.position === 'lower-third'
          ? 'bottom-28'
          : 'bottom-14';

  const styleClass =
    subtitleSettings.style === 'boxed'
      ? 'bg-black/80 text-white px-3 py-1.5 rounded-md font-semibold leading-snug'
      : subtitleSettings.style === 'broadcast'
        ? 'text-[#FFD71C] font-bold leading-snug [text-shadow:0_2px_6px_rgba(0,0,0,0.95),0_0_2px_rgba(0,0,0,1)]'
        : subtitleSettings.style === 'viral'
          ? 'text-[#7DF75B] font-extrabold tracking-tight leading-snug [text-shadow:0_2px_8px_rgba(0,0,0,1),0_0_3px_rgba(0,0,0,1)]'
          : subtitleSettings.style === 'minimal'
            ? 'text-white/95 font-medium leading-snug [text-shadow:0_1px_4px_rgba(0,0,0,0.9)]'
            : 'text-white font-bold leading-snug [text-shadow:0_2px_6px_rgba(0,0,0,0.95),0_0_2px_rgba(0,0,0,1)]';

  const displayedCueText = activeCue
    ? subtitleSettings.uppercase
      ? activeCue.text.toUpperCase()
      : activeCue.text
    : '';

  return (
    <article className="flex flex-col rounded-xl border border-[#E4E7EC] dark:border-[#222733] bg-white dark:bg-[#13171F] overflow-hidden">
      {/* Header Metadata */}
      <div className="px-5 pt-4 pb-3 border-b border-[#E4E7EC] dark:border-[#222733]">
        <div className="flex items-center justify-between gap-2 text-xs font-mono tabular-nums text-[#606776] dark:text-[#9CA3AF]">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-semibold text-[#111318] dark:text-[#F3F4F6]">
              Clip {index + 1}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {formatTime(clip.startSec)} – {formatTime(clip.endSec)}
            </span>
            <span aria-hidden="true">·</span>
            <span>{Math.round(clipDuration)}s</span>
          </div>
          <span className="font-semibold text-[#16A34A] dark:text-[#4ADE80] shrink-0">
            {clip.viralityScore}/100 Score
          </span>
        </div>

        <h3 className="mt-1.5 text-base font-semibold text-[#111318] dark:text-[#F3F4F6] leading-snug line-clamp-2">
          {clip.title}
        </h3>
        <p className="mt-1 text-xs text-[#606776] dark:text-[#9CA3AF] line-clamp-2">
          {clip.hookReason}
        </p>
      </div>

      {/* 9:16 Vertical Preview Viewport */}
      <div className="p-4 bg-[#F4F5F7] dark:bg-[#0B0D11] flex justify-center">
        <div className="relative w-full max-w-[270px] aspect-[9/16] rounded-lg overflow-hidden bg-black shadow-sm">
          <video
            ref={videoRef}
            src={mediaUrl}
            playsInline
            preload="metadata"
            onClick={togglePlay}
            className="w-full h-full object-cover cursor-pointer"
            style={{ objectPosition: `${Math.round(clip.focalX * 100)}% 50%` }}
          />

          {/* Measured contrast scrim */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-2/5 bg-gradient-to-t from-black/85 via-black/35 to-transparent"
          />

          {/* Live Subtitle Engine Overlay */}
          <div
            className={`pointer-events-none absolute inset-x-3 flex justify-center text-center ${positionClass}`}
          >
            {displayedCueText.trim() ? (
              <span className={`inline-block max-w-full break-words ${sizeClass} ${styleClass}`}>
                {displayedCueText}
              </span>
            ) : null}
          </div>

          {/* Play Overlay */}
          {!isPlaying && (
            <button
              type="button"
              onClick={togglePlay}
              aria-label={`Play Clip ${index + 1}`}
              className="absolute inset-0 flex items-center justify-center bg-black/20 hover:bg-black/30 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
            >
              <span className="w-12 h-12 rounded-full bg-white/90 text-[#111318] flex items-center justify-center shadow-md">
                <Play className="w-5 h-5 fill-current ml-0.5" />
              </span>
            </button>
          )}

          {/* Compact Player Controls */}
          <div className="absolute inset-x-0 bottom-0 px-3 py-2 flex items-center gap-2 bg-black/65 backdrop-blur-xs">
            <button
              type="button"
              onClick={togglePlay}
              aria-label={isPlaying ? 'Pause clip' : 'Play clip'}
              className="text-white hover:text-[#93C5FD] transition-colors shrink-0 p-1"
            >
              {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            </button>

            <input
              type="range"
              min={0}
              max={clipDuration}
              step={0.1}
              value={relativeTime}
              onChange={(e) => handleSeek(Number(e.target.value))}
              aria-label={`Seek within Clip ${index + 1}`}
              className="flex-1 h-1 accent-[#2563EB] cursor-pointer"
            />

            <span className="text-[11px] font-mono tabular-nums text-white/85 shrink-0">
              {formatTime(relativeTime)}/{formatTime(clipDuration)}
            </span>

            <button
              type="button"
              onClick={toggleMute}
              aria-label={isMuted ? 'Unmute clip' : 'Mute clip'}
              className="text-white hover:text-[#93C5FD] transition-colors shrink-0 p-1"
            >
              {isMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
      </div>

      {/* Per-Clip Timing & 9:16 Framing Controls */}
      <div className="px-4 py-3 border-t border-[#E4E7EC] dark:border-[#222733] space-y-2.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-medium text-[#111318] dark:text-[#F3F4F6]">
            <Clock className="w-3.5 h-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
            Clip Timing (sec)
          </span>
          <div className="flex items-center gap-1.5 font-mono tabular-nums">
            <label className="inline-flex items-center gap-1 text-[#606776] dark:text-[#9CA3AF]">
              <span>Start</span>
              <input
                type="number"
                min={0}
                max={Math.max(0, clip.endSec - 1)}
                step={0.5}
                value={clip.startSec}
                onChange={(e) => handleClipStartChange(Number(e.target.value))}
                className="w-16 px-2 py-1 rounded border border-[#E4E7EC] dark:border-[#222733] bg-[#FAFAFB] dark:bg-[#0B0D11] text-[#111318] dark:text-white text-xs"
              />
            </label>
            <span className="text-[#9CA3AF]">–</span>
            <label className="inline-flex items-center gap-1 text-[#606776] dark:text-[#9CA3AF]">
              <span>End</span>
              <input
                type="number"
                min={clip.startSec + 1}
                max={sourceDurationSec}
                step={0.5}
                value={clip.endSec}
                onChange={(e) => handleClipEndChange(Number(e.target.value))}
                className="w-16 px-2 py-1 rounded border border-[#E4E7EC] dark:border-[#222733] bg-[#FAFAFB] dark:bg-[#0B0D11] text-[#111318] dark:text-white text-xs"
              />
            </label>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-[#606776] dark:text-[#9CA3AF]">9:16 Crop Focus</span>
          <div className="inline-flex items-center rounded-md bg-[#F4F5F7] dark:bg-[#0B0D11] p-0.5 border border-[#E4E7EC] dark:border-[#222733]">
            {FRAMING_PRESETS.map((preset) => {
              const active = Math.abs(clip.focalX - preset.value) < 0.15;
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => handleFocalChange(preset.value)}
                  className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-white dark:bg-[#1E2430] text-[#111318] dark:text-white shadow-xs'
                      : 'text-[#606776] dark:text-[#9CA3AF] hover:text-[#111318] dark:hover:text-white'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Complete Subtitle Engine Panel */}
      <div className="px-4 py-3 border-t border-b border-[#E4E7EC] dark:border-[#222733] bg-[#FAFAFB]/60 dark:bg-[#0E1117]/60 space-y-2.5 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-semibold text-[#111318] dark:text-[#F3F4F6]">
            <Subtitles className="w-3.5 h-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
            Subtitle Engine
          </span>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                setSubtitleSettings((prev) => ({ ...prev, uppercase: !prev.uppercase }))
              }
              className={`px-2 py-1 rounded text-[11px] font-medium border transition-colors whitespace-nowrap shrink-0 ${
                subtitleSettings.uppercase
                  ? 'border-[#2563EB] bg-[#2563EB]/10 text-[#2563EB] dark:text-[#60A5FA]'
                  : 'border-[#E4E7EC] dark:border-[#222733] text-[#606776] dark:text-[#9CA3AF]'
              }`}
            >
              ALL CAPS
            </button>
            <button
              type="button"
              onClick={() =>
                setSubtitleSettings((prev) => ({ ...prev, enabled: !prev.enabled }))
              }
              className={`px-2 py-1 rounded text-[11px] font-medium border transition-colors whitespace-nowrap shrink-0 ${
                subtitleSettings.enabled
                  ? 'border-[#16A34A]/40 bg-[#16A34A]/10 text-[#15803D] dark:text-[#4ADE80]'
                  : 'border-[#E4E7EC] dark:border-[#222733] text-[#606776] dark:text-[#9CA3AF]'
              }`}
            >
              {subtitleSettings.enabled ? 'Subtitles On' : 'Subtitles Off'}
            </button>
          </div>
        </div>

        {/* Style Presets */}
        <div className="flex flex-wrap gap-1">
          {SUBTITLE_STYLES.map((opt) => {
            const active = subtitleSettings.style === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setSubtitleSettings((prev) => ({ ...prev, style: opt.value }))}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium border transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'border-[#2563EB] bg-[#2563EB] text-white'
                    : 'border-[#E4E7EC] dark:border-[#222733] bg-white dark:bg-[#13171F] text-[#606776] dark:text-[#9CA3AF] hover:text-[#111318] dark:hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Position & Size Row */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center rounded-md bg-white dark:bg-[#13171F] p-0.5 border border-[#E4E7EC] dark:border-[#222733]">
            {SUBTITLE_POSITIONS.map((pos) => {
              const active = subtitleSettings.position === pos.value;
              return (
                <button
                  key={pos.value}
                  type="button"
                  onClick={() =>
                    setSubtitleSettings((prev) => ({ ...prev, position: pos.value }))
                  }
                  className={`px-2 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-[#2563EB]/12 text-[#2563EB] dark:text-[#60A5FA]'
                      : 'text-[#606776] dark:text-[#9CA3AF] hover:text-[#111318] dark:hover:text-white'
                  }`}
                >
                  {pos.label}
                </button>
              );
            })}
          </div>

          <div className="inline-flex items-center rounded-md bg-white dark:bg-[#13171F] p-0.5 border border-[#E4E7EC] dark:border-[#222733]">
            {SUBTITLE_SIZES.map((sz) => {
              const active = subtitleSettings.size === sz.value;
              return (
                <button
                  key={sz.value}
                  type="button"
                  onClick={() => setSubtitleSettings((prev) => ({ ...prev, size: sz.value }))}
                  className={`px-2 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-[#2563EB]/12 text-[#2563EB] dark:text-[#60A5FA]'
                      : 'text-[#606776] dark:text-[#9CA3AF] hover:text-[#111318] dark:hover:text-white'
                  }`}
                >
                  {sz.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Editable Subtitle Transcript Box */}
      <div className="p-4 flex-1 flex flex-col">
        <div className="flex items-center justify-between gap-2 mb-2.5">
          <h4 className="text-xs font-semibold text-[#111318] dark:text-[#F3F4F6]">
            Editable Subtitles ({clip.subtitles.length})
          </h4>
          <div className="flex items-center gap-3">
            {clip.subtitles.length > 0 && (
              <button
                type="button"
                onClick={handleDownloadSrt}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#606776] dark:text-[#9CA3AF] hover:text-[#111318] dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
              >
                <FileText className="w-3.5 h-3.5" />
                Export SRT
              </button>
            )}
            <button
              type="button"
              onClick={handleAddCue}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#2563EB] hover:text-[#1D4ED8] dark:text-[#60A5FA] dark:hover:text-[#93C5FD] transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Line
            </button>
          </div>
        </div>

        <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
          {clip.subtitles.length === 0 ? (
            <p className="text-xs text-[#606776] dark:text-[#9CA3AF] py-3 text-center border border-dashed border-[#E4E7EC] dark:border-[#222733] rounded-lg">
              No spoken dialogue cues in this clip. Click &ldquo;Add Line&rdquo; to write custom subtitles.
            </p>
          ) : (
            clip.subtitles.map((cue) => {
              const isCueActive = activeCue?.id === cue.id;
              return (
                <div
                  key={cue.id}
                  className={`rounded-lg border px-2.5 py-2 space-y-1.5 transition-colors ${
                    isCueActive
                      ? 'border-[#2563EB] bg-[#2563EB]/[0.05] dark:bg-[#2563EB]/[0.12]'
                      : 'border-[#E4E7EC] dark:border-[#222733] bg-[#FAFAFB] dark:bg-[#0E1117]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-mono tabular-nums text-[11px] text-[#606776] dark:text-[#9CA3AF]">
                      <button
                        type="button"
                        onClick={() => jumpToCue(cue)}
                        title="Jump preview to this timestamp"
                        className="hover:text-[#2563EB] dark:hover:text-[#60A5FA] font-medium"
                      >
                        {formatPreciseTime(cue.startSec)}
                      </button>
                      <span>–</span>
                      <input
                        type="number"
                        step={0.1}
                        min={clip.startSec}
                        max={clip.endSec}
                        value={cue.startSec}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v)) {
                            handleCueChange(cue.id, {
                              startSec: Math.max(clip.startSec, Math.min(cue.endSec - 0.1, v)),
                            });
                          }
                        }}
                        aria-label="Cue start seconds"
                        className="w-14 px-1 py-0.5 rounded border border-[#E4E7EC] dark:border-[#222733] bg-white dark:bg-[#13171F] text-[#111318] dark:text-[#F3F4F6] text-[11px]"
                      />
                      <span>to</span>
                      <input
                        type="number"
                        step={0.1}
                        min={clip.startSec}
                        max={clip.endSec}
                        value={cue.endSec}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v)) {
                            handleCueChange(cue.id, {
                              endSec: Math.min(clip.endSec, Math.max(cue.startSec + 0.1, v)),
                            });
                          }
                        }}
                        aria-label="Cue end seconds"
                        className="w-14 px-1 py-0.5 rounded border border-[#E4E7EC] dark:border-[#222733] bg-white dark:bg-[#13171F] text-[#111318] dark:text-[#F3F4F6] text-[11px]"
                      />
                    </div>

                    <button
                      type="button"
                      onClick={() => handleDeleteCue(cue.id)}
                      aria-label="Remove subtitle line"
                      className="text-[#9CA3AF] hover:text-[#DC2626] transition-colors shrink-0 p-0.5"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <input
                    type="text"
                    value={cue.text}
                    onChange={(e) => handleCueChange(cue.id, { text: e.target.value })}
                    placeholder="Type dialogue subtitle..."
                    aria-label={`Subtitle text at ${formatPreciseTime(cue.startSec)}`}
                    className="w-full bg-transparent text-xs text-[#111318] dark:text-[#F3F4F6] focus:outline-none"
                  />
                </div>
              );
            })
          )}
        </div>

        {/* Direct Download MP4 Button */}
        <div className="mt-4 pt-3 border-t border-[#E4E7EC] dark:border-[#222733]">
          <button
            type="button"
            disabled={isExporting}
            onClick={() => onRequestDownload(clip, subtitleSettings)}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
          >
            {isExporting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Rendering 9:16 MP4...
              </>
            ) : (
              <>
                <Download className="w-4 h-4" />
                Download MP4
              </>
            )}
          </button>
        </div>
      </div>
    </article>
  );
}
