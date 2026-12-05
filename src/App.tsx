import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  FileVideo,
  Film,
  Link2,
  Loader2,
  LogIn,
  LogOut,
  Moon,
  Scissors,
  Subtitles,
  Sun,
  Upload,
} from 'lucide-react';
import { ClipCard } from './components/ClipCard';
import { PipelineTracker, type PipelineStepState } from './components/PipelineTracker';
import { PrivacyPolicyModal } from './components/PrivacyPolicyModal';
import { RewardedAdModal } from './components/RewardedAdModal';
import type {
  AppConfig,
  AuthUser,
  ClipGenerationOptions,
  GeneratedClip,
  PipelineProgressEvent,
  QuotaStatus,
  SubtitleEngineSettings,
  SubtitleLanguageMode,
  SubtitlePacingMode,
  UrlInspectResponse,
  VideoJobMeta,
} from './types';
import {
  DAILY_QUOTA_LIMIT,
  formatResetCountdown,
  formatTime,
  getOrCreateGuestId,
  loadLocalGuestQuota,
  MAX_DURATION_SECONDS,
  probeLocalVideoMetadata,
  saveLocalGuestQuota,
} from './utils/format';

function createInitialSteps(): PipelineStepState[] {
  return [
    { id: 'fetch', label: '1. Fetching Video', status: 'idle' },
    { id: 'transcribe', label: '2. Transcribing Audio', status: 'idle' },
    { id: 'detect', label: '3. Detecting Viral Moments & 9:16 Framing', status: 'idle' },
    { id: 'render', label: '4. Rendering Bottom Subtitles', status: 'idle' },
  ];
}

type PendingRewardAction =
  | { type: 'generate' }
  | { type: 'download'; clip: GeneratedClip; subtitleSettings: SubtitleEngineSettings };

export default function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      const saved = window.localStorage.getItem('rana_theme');
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      // ignore
    }
    return 'dark';
  });

  const [config, setConfig] = useState<AppConfig>({
    googleAuthEnabled: false,
    maxDurationSeconds: MAX_DURATION_SECONDS,
    dailyQuotaLimit: DAILY_QUOTA_LIMIT,
  });

  const [guestId] = useState<string>(() => getOrCreateGuestId());
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [quota, setQuota] = useState<QuotaStatus>(() => loadLocalGuestQuota());
  const [resetLabel, setResetLabel] = useState<string>(() =>
    formatResetCountdown(loadLocalGuestQuota().resetsAtIso)
  );

  // Input state
  const [urlInput, setUrlInput] = useState('');
  const [isInspectingUrl, setIsInspectingUrl] = useState(false);
  const [isUploadingFile, setIsUploadingFile] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);

  // Active loaded video + preview URL
  const [activeJob, setActiveJob] = useState<VideoJobMeta | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);

  // Optional Clip Count, Clip Timing & Subtitle Engine Pre-Generation Options
  const [clipOptions, setClipOptions] = useState<ClipGenerationOptions>({
    clipCount: 'auto',
    clipDuration: 'auto',
    subtitleLanguage: 'original',
    subtitlePacing: 'phrases',
  });

  // Processing pipeline + results
  const [steps, setSteps] = useState<PipelineStepState[]>(createInitialSteps);
  const [pipelineMessage, setPipelineMessage] = useState<string>('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [clips, setClips] = useState<GeneratedClip[]>([]);
  const [fullTranscript, setFullTranscript] = useState<string>('');
  const [speechDetected, setSpeechDetected] = useState<boolean>(true);
  const [showFullTranscript, setShowFullTranscript] = useState(false);
  const [exportingClipId, setExportingClipId] = useState<string | null>(null);

  // Modals
  const [pendingRewardAction, setPendingRewardAction] = useState<PendingRewardAction | null>(null);
  const [isPrivacyOpen, setIsPrivacyOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const clipsSectionRef = useRef<HTMLElement | null>(null);

  // Sync Tailwind v4 .dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      window.localStorage.setItem('rana_theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  // Revoke local preview URL on unmount or replacement
  useEffect(() => {
    return () => {
      if (localPreviewUrl) {
        URL.revokeObjectURL(localPreviewUrl);
      }
    };
  }, [localPreviewUrl]);

  // Live daily quota reset countdown timer
  useEffect(() => {
    const updateCountdown = () => setResetLabel(formatResetCountdown(quota.resetsAtIso));
    updateCountdown();
    const id = window.setInterval(updateCountdown, 30_000);
    return () => window.clearInterval(id);
  }, [quota.resetsAtIso]);

  const buildAuthHeaders = useCallback((): Record<string, string> => {
    const headers: Record<string, string> = {
      'X-Guest-Id': guestId,
    };
    if (authToken) {
      headers.Authorization = `Bearer ${authToken}`;
    }
    return headers;
  }, [guestId, authToken]);

  const syncSessionFromServer = useCallback(async () => {
    try {
      const res = await fetch('/api/session', {
        headers: buildAuthHeaders(),
      });
      if (!res.ok) return;
      const data = (await res.json()) as { user: AuthUser | null; quota: QuotaStatus };
      if (data.user) {
        setAuthUser(data.user);
        setQuota(data.quota);
      } else {
        // Merge server guest quota with browser localStorage guest quota (take higher usage for strict daily limit)
        const local = loadLocalGuestQuota();
        const mergedUsed =
          local.dateKey === data.quota.dateKey
            ? Math.max(local.used, data.quota.used)
            : data.quota.used;
        const merged: QuotaStatus = {
          ...data.quota,
          used: mergedUsed,
          remaining: Math.max(0, data.quota.limit - mergedUsed),
        };
        saveLocalGuestQuota(merged);
        setQuota(merged);
      }
    } catch {
      // Keep local guest quota smoothly on transient errors
    }
  }, [buildAuthHeaders]);

  // Load runtime config and initial quota
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await fetch('/api/config');
        if (res.ok && active) {
          const cfg = (await res.json()) as AppConfig;
          setConfig(cfg);
        }
      } catch {
        // Guest mode default remains active
      }
    })();
    void syncSessionFromServer();
    return () => {
      active = false;
    };
  }, [syncSessionFromServer]);

  // Listen for optional Google OAuth popup completion
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const origin = event.origin;
      const isTrustedOrigin =
        origin === window.location.origin ||
        origin.endsWith('.run.app') ||
        origin.includes('localhost');
      if (!isTrustedOrigin) return;

      if (event.data?.type === 'OAUTH_AUTH_SUCCESS' && typeof event.data.token === 'string') {
        setAuthToken(event.data.token);
        if (event.data.user) {
          setAuthUser(event.data.user as AuthUser);
        }
        setInfoNotice(`Signed in as ${event.data.user?.name || 'Google user'}. Daily quota is synced to your account.`);
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  const handleGoogleSignIn = async () => {
    setErrorMessage(null);
    try {
      const res = await fetch('/api/auth/google/url');
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        setErrorMessage(data.error || 'Google Sign-In is unavailable. Continuing in Guest Mode.');
        return;
      }
      const popup = window.open(data.url, 'rana_google_oauth', 'width=520,height=640');
      if (!popup) {
        setErrorMessage('Please allow popups for this site to sign in with Google.');
      }
    } catch {
      setErrorMessage('Could not start Google Sign-In. You can continue seamlessly in Guest Mode.');
    }
  };

  const handleSignOut = () => {
    setAuthToken(null);
    setAuthUser(null);
    const local = loadLocalGuestQuota();
    setQuota(local);
    setInfoNotice('Signed out. Now running in Guest Mode.');
  };

  const resetJobResults = () => {
    setClips([]);
    setFullTranscript('');
    setSpeechDetected(true);
    setShowFullTranscript(false);
    setSteps(createInitialSteps());
    setPipelineMessage('');
  };

  const handleProcessUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setInfoNotice(null);

    const trimmed = urlInput.trim();
    if (!trimmed) {
      setErrorMessage('Paste a YouTube or Instagram video URL first, or upload a local video below.');
      return;
    }

    setIsInspectingUrl(true);
    try {
      const res = await fetch('/api/video/inspect-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...buildAuthHeaders() },
        body: JSON.stringify({ url: trimmed }),
      });
      const data = (await res.json()) as UrlInspectResponse & { error?: string };

      if (!res.ok) {
        setErrorMessage(data.error || 'Could not inspect this URL.');
        return;
      }

      if (data.job) {
        resetJobResults();
        if (localPreviewUrl) {
          URL.revokeObjectURL(localPreviewUrl);
          setLocalPreviewUrl(null);
        }
        setActiveJob(data.job);
        setInfoNotice(
          `Loaded "${data.job.title}" (${formatTime(data.job.durationSec)}). Click "Generate Clips" to unlock and process.`
        );
      } else if (data.restricted) {
        const metaSummary = data.title
          ? `"${data.title}"${data.durationSec ? ` (${formatTime(data.durationSec)})` : ''}: `
          : '';
        setInfoNotice(
          `${metaSummary}${data.reason || 'This social link is restricted from direct server download. Drop your MP4/MOV/WEBM file into the uploader below to generate clips immediately.'}`
        );
      }
    } catch {
      setErrorMessage('Network error while checking that URL. You can upload a local MP4/MOV/WEBM file below.');
    } finally {
      setIsInspectingUrl(false);
    }
  };

  const handleLocalFileSelected = async (file: File) => {
    setErrorMessage(null);
    setInfoNotice(null);

    const ext = file.name.toLowerCase().split('.').pop() || '';
    const allowedExts = ['mp4', 'mov', 'webm'];
    if (!allowedExts.includes(ext) && !file.type.startsWith('video/')) {
      setErrorMessage('Unsupported file type. Please choose an MP4, MOV, or WEBM video file.');
      return;
    }

    setIsUploadingFile(true);
    try {
      // 1. Instant client-side 90-minute maximum duration check before uploading
      const localMeta = await probeLocalVideoMetadata(file);
      if (localMeta.durationSec > config.maxDurationSeconds) {
        const mins = Math.round(localMeta.durationSec / 60);
        setErrorMessage(
          `Video duration is ${mins} minutes, which exceeds the strict 1 hour 30 minute (90-minute) maximum limit. Please select a shorter video.`
        );
        return;
      }

      // 2. Upload to server for real ffmpeg audio extraction, Gemini transcription, and MP4 export
      const formData = new FormData();
      formData.append('video', file);

      const res = await fetch('/api/video/upload', {
        method: 'POST',
        headers: buildAuthHeaders(),
        body: formData,
      });

      const data = (await res.json()) as VideoJobMeta & { error?: string };
      if (!res.ok) {
        setErrorMessage(data.error || 'Failed to upload video file.');
        return;
      }

      resetJobResults();
      const previewObjUrl = URL.createObjectURL(file);
      setLocalPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return previewObjUrl;
      });
      setActiveJob(data);
      setInfoNotice(
        `Video ready: "${data.title}" (${formatTime(data.durationSec)} · ${data.width}×${data.height}). Click "Generate Clips" below to start.`
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to load this video file.'
      );
    } finally {
      setIsUploadingFile(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const requestGenerateClips = () => {
    setErrorMessage(null);
    if (!activeJob) {
      setErrorMessage('Please fetch a video URL or upload a local video file first.');
      return;
    }
    if (activeJob.durationSec > config.maxDurationSeconds) {
      setErrorMessage('Video exceeds the 1 hour 30 minute (90-minute) maximum duration limit.');
      return;
    }
    if (quota.remaining <= 0) {
      setErrorMessage(
        `Free daily quota reached (0 / ${quota.limit} videos left today). Quota resets in ${resetLabel}.`
      );
      return;
    }
    setPendingRewardAction({ type: 'generate' });
  };

  const runProcessingPipeline = async () => {
    if (!activeJob) return;

    setIsProcessing(true);
    setErrorMessage(null);
    setInfoNotice(null);
    setClips([]);
    setFullTranscript('');
    setSteps(createInitialSteps());
    setPipelineMessage('Starting 4-step AI clipping pipeline...');

    try {
      const response = await fetch(`/api/jobs/${activeJob.jobId}/process`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...buildAuthHeaders(),
        },
        body: JSON.stringify(clipOptions),
      });

      if (!response.ok || !response.body) {
        const errPayload = (await response.json().catch(() => ({}))) as {
          error?: string;
          quota?: QuotaStatus;
        };
        if (errPayload.quota) {
          setQuota(errPayload.quota);
          if (!authUser) saveLocalGuestQuota(errPayload.quota);
        }
        throw new Error(errPayload.error || 'Failed to start AI processing pipeline.');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() ?? '';

        for (const chunk of chunks) {
          const lines = chunk.split('\n');
          let eventName = 'message';
          let dataStr = '';
          for (const line of lines) {
            if (line.startsWith('event:')) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataStr += line.slice(5).trim();
            }
          }
          if (!dataStr) continue;

          const parsed = JSON.parse(dataStr);

          if (eventName === 'progress') {
            const ev = parsed as PipelineProgressEvent;
            setPipelineMessage(ev.message);
            setSteps((prev) =>
              prev.map((s) =>
                s.id === ev.step ? { ...s, status: ev.status, detail: ev.message } : s
              )
            );
          } else if (eventName === 'complete') {
            const donePayload = parsed as {
              clips: GeneratedClip[];
              transcript: string;
              speechDetected: boolean;
              quota: QuotaStatus;
            };
            setClips(donePayload.clips);
            setFullTranscript(donePayload.transcript);
            setSpeechDetected(donePayload.speechDetected);
            if (donePayload.quota) {
              setQuota(donePayload.quota);
              if (!authUser) {
                saveLocalGuestQuota(donePayload.quota);
              }
            }
            setPipelineMessage(
              donePayload.speechDetected
                ? `Generated ${donePayload.clips.length} vertical 9:16 ${donePayload.clips.length === 1 ? 'clip' : 'clips'} with synced bottom subtitles.`
                : 'No spoken dialogue detected in the audio. Use the subtitle editor on any clip to add custom bottom captions.'
            );
            window.setTimeout(() => {
              clipsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }, 150);
          } else if (eventName === 'error') {
            throw new Error(parsed.error || 'Processing failed.');
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'An error occurred while processing the video.';
      setErrorMessage(msg);
      setPipelineMessage(msg);
      setSteps((prev) =>
        prev.map((s) => (s.status === 'running' ? { ...s, status: 'error', detail: msg } : s))
      );
    } finally {
      setIsProcessing(false);
    }
  };

  const executeMp4Download = async (
    clip: GeneratedClip,
    subtitleSettings: SubtitleEngineSettings
  ) => {
    if (!activeJob) return;
    setExportingClipId(clip.id);
    setErrorMessage(null);

    try {
      const res = await fetch(`/api/jobs/${activeJob.jobId}/export`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...buildAuthHeaders(),
        },
        body: JSON.stringify({
          startSec: clip.startSec,
          endSec: clip.endSec,
          focalX: clip.focalX,
          subtitleSettings,
          subtitles: clip.subtitles,
          clipTitle: clip.title,
        }),
      });

      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'Failed to render MP4 export.');
      }

      const blob = await res.blob();
      const downloadUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const slug =
        clip.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 44) || 'rana-clip';
      a.href = downloadUrl;
      a.download = `${slug}-9x16.mp4`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 4000);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'MP4 download failed.');
    } finally {
      setExportingClipId(null);
    }
  };

  const handleRewardEarned = () => {
    const action = pendingRewardAction;
    setPendingRewardAction(null);
    if (!action) return;

    if (action.type === 'generate') {
      void runProcessingPipeline();
    } else if (action.type === 'download') {
      void executeMp4Download(action.clip, action.subtitleSettings);
    }
  };

  const handleUpdateClip = useCallback(
    (clipId: string, updater: (prev: GeneratedClip) => GeneratedClip) => {
      setClips((prev) => prev.map((c) => (c.id === clipId ? updater(c) : c)));
    },
    []
  );

  const previewMediaUrl = useMemo(() => {
    if (localPreviewUrl) return localPreviewUrl;
    return activeJob?.mediaUrl ?? '';
  }, [localPreviewUrl, activeJob]);

  return (
    <div className="min-h-screen flex flex-col bg-[#FAFAFB] dark:bg-[#0B0D11] text-[#111318] dark:text-[#F3F4F6] transition-colors">
      {/* Top Bar Contract: Strict 3-zone single row */}
      <header className="sticky top-0 z-30 border-b border-[#E4E7EC] dark:border-[#222733] bg-[#FAFAFB]/90 dark:bg-[#0B0D11]/90 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-element Brand Wordmark */}
          <a
            href="#studio"
            className="font-display text-lg font-bold tracking-tight text-[#111318] dark:text-white whitespace-nowrap shrink-0"
          >
            Rana AI Clips
          </a>

          {/* Zone 2: 4 clean single-line navigation links */}
          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-7 text-sm font-medium text-[#606776] dark:text-[#9CA3AF]"
          >
            <a
              href="#studio"
              className="hover:text-[#111318] dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Studio
            </a>
            <a
              href="#pipeline"
              className="hover:text-[#111318] dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Pipeline
            </a>
            <a
              href="#clips"
              className="hover:text-[#111318] dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Clips
            </a>
            <button
              type="button"
              onClick={() => setIsPrivacyOpen(true)}
              className="hover:text-[#111318] dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Privacy
            </button>
          </nav>

          {/* Zone 3: 1 primary action (Optional Google Sign-In when configured, or Upload Video trigger in Guest Mode) */}
          <div className="shrink-0">
            {config.googleAuthEnabled ? (
              authUser ? (
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium border border-[#E4E7EC] dark:border-[#222733] bg-white dark:bg-[#13171F] text-[#111318] dark:text-[#F3F4F6] hover:bg-[#F4F5F7] dark:hover:bg-[#1E2430] transition-colors whitespace-nowrap shrink-0"
                >
                  <span className="max-w-[120px] truncate">{authUser.name}</span>
                  <LogOut className="w-3.5 h-3.5 shrink-0" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleGoogleSignIn}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] transition-colors whitespace-nowrap shrink-0"
                >
                  <LogIn className="w-3.5 h-3.5 shrink-0" />
                  Sign in with Google
                </button>
              )
            ) : (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] transition-colors whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5 shrink-0" />
                Upload Video
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Studio Workspace */}
      <main id="studio" className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-8">
        {/* Studio Quota & Theme Utility Strip (below header, inside workspace) */}
        <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-[#E4E7EC] dark:border-[#222733]">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs sm:text-sm">
            <span
              className={`font-mono tabular-nums font-semibold ${
                quota.remaining === 0
                  ? 'text-[#DC2626] dark:text-[#F87171]'
                  : quota.remaining === 1
                    ? 'text-[#D97706] dark:text-[#FBBF24]'
                    : 'text-[#16A34A] dark:text-[#4ADE80]'
              }`}
            >
              Free Quota: {quota.remaining} / {quota.limit} videos left today
            </span>
            <span aria-hidden="true" className="text-[#CBD5E1] dark:text-[#334155]">
              ·
            </span>
            <span className="inline-flex items-center gap-1.5 text-[#606776] dark:text-[#9CA3AF] font-mono tabular-nums text-xs">
              <Clock className="w-3.5 h-3.5 shrink-0" />
              Resets in {resetLabel}
            </span>
            <span aria-hidden="true" className="hidden sm:inline text-[#CBD5E1] dark:text-[#334155]">
              ·
            </span>
            <span className="text-xs text-[#606776] dark:text-[#9CA3AF]">
              100% Free Studio · Max 1h 30m (90 min) per video
            </span>
          </div>

          <button
            type="button"
            onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} studio theme`}
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium border border-[#E4E7EC] dark:border-[#222733] bg-white dark:bg-[#13171F] text-[#111318] dark:text-[#F3F4F6] hover:bg-[#F4F5F7] dark:hover:bg-[#1E2430] transition-colors whitespace-nowrap shrink-0"
          >
            {theme === 'dark' ? (
              <>
                <Sun className="w-3.5 h-3.5 text-[#FBBF24]" />
                Light Mode
              </>
            ) : (
              <>
                <Moon className="w-3.5 h-3.5 text-[#2563EB]" />
                Dark Mode
              </>
            )}
          </button>
        </div>

        {/* Centered URL-to-Clip Input & Local Video Upload Workspace */}
        <section className="max-w-3xl mx-auto text-center space-y-6">
          <div className="space-y-3">
            <h1 className="font-display text-3xl sm:text-4xl lg:text-[42px] font-bold tracking-tight text-[#111318] dark:text-white leading-[1.15] [text-wrap:balance]">
              Turn long videos into 9:16 vertical clips with real subtitles
            </h1>
            <p className="text-sm sm:text-base text-[#606776] dark:text-[#9CA3AF] max-w-2xl mx-auto leading-relaxed">
              Paste a YouTube or Instagram link or upload an MP4, MOV, or WEBM file up to 90 minutes.
              Get real Gemini speech-to-text bottom subtitles, editable dialogue lines, and direct 9:16 MP4 exports.
            </p>
          </div>

          {/* Primary Centered URL Input Bar */}
          <form
            onSubmit={handleProcessUrl}
            className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 p-2 rounded-xl border border-[#E4E7EC] dark:border-[#222733] bg-white dark:bg-[#13171F] shadow-xs"
          >
            <div className="flex-1 flex items-center gap-2.5 px-3 min-w-0">
              <Link2 className="w-4 h-4 text-[#606776] dark:text-[#9CA3AF] shrink-0" />
              <input
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="Paste YouTube or Instagram video URL (max 90 min)..."
                aria-label="YouTube or Instagram video URL"
                className="w-full py-2.5 bg-transparent text-sm text-[#111318] dark:text-[#F3F4F6] placeholder:text-[#9CA3AF] dark:placeholder:text-[#6B7280] focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={isInspectingUrl || isProcessing}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
            >
              {isInspectingUrl ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Checking URL...
                </>
              ) : (
                'Process URL'
              )}
            </button>
          </form>

          {/* Secondary Drag-and-Drop / File Picker Fallback */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const dropped = e.dataTransfer.files?.[0];
              if (dropped) {
                void handleLocalFileSelected(dropped);
              }
            }}
            className={`rounded-xl border border-dashed p-5 sm:p-6 transition-colors ${
              isDragging
                ? 'border-[#2563EB] bg-[#2563EB]/[0.06] dark:bg-[#2563EB]/[0.12]'
                : 'border-[#D1D5DB] dark:border-[#2A3140] bg-white/70 dark:bg-[#13171F]/60 hover:border-[#2563EB]/60'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  void handleLocalFileSelected(file);
                }
              }}
            />

            <div className="flex flex-col sm:flex-row items-center justify-between gap-4 text-left">
              <div className="flex items-center gap-3.5">
                <div className="w-10 h-10 rounded-lg bg-[#F4F5F7] dark:bg-[#1A202C] border border-[#E4E7EC] dark:border-[#222733] flex items-center justify-center text-[#2563EB] dark:text-[#60A5FA] shrink-0">
                  {isUploadingFile ? (
                    <Loader2 className="w-5 h-5 animate-spin" />
                  ) : (
                    <Upload className="w-5 h-5" />
                  )}
                </div>
                <div>
                  <p className="text-sm font-medium text-[#111318] dark:text-[#F3F4F6]">
                    Or Upload Video File (MP4 / MOV / WEBM)
                  </p>
                  <p className="text-xs text-[#606776] dark:text-[#9CA3AF] mt-0.5">
                    Drag &amp; drop a local video here or browse from your device · Up to 1h 30m (90 min)
                  </p>
                </div>
              </div>

              <button
                type="button"
                disabled={isUploadingFile || isProcessing}
                onClick={() => fileInputRef.current?.click()}
                className="px-4 py-2 rounded-lg text-xs font-medium border border-[#E4E7EC] dark:border-[#2A3140] bg-white dark:bg-[#1A202C] text-[#111318] dark:text-[#F3F4F6] hover:bg-[#F4F5F7] dark:hover:bg-[#232B3B] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
              >
                {isUploadingFile ? 'Uploading...' : 'Choose Video File'}
              </button>
            </div>
          </div>

          {/* Validation Error Banner (never color-only: icon + clear text) */}
          {errorMessage && (
            <div
              role="alert"
              className="flex items-start gap-2.5 text-left rounded-lg border border-[#DC2626]/40 bg-[#DC2626]/[0.06] dark:bg-[#DC2626]/[0.12] px-4 py-3 text-xs sm:text-sm text-[#B91C1C] dark:text-[#FCA5A5]"
            >
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Contextual Info Banner */}
          {infoNotice && !errorMessage && (
            <div
              role="status"
              className="flex items-start gap-2.5 text-left rounded-lg border border-[#2563EB]/30 bg-[#2563EB]/[0.05] dark:bg-[#2563EB]/[0.1] px-4 py-3 text-xs sm:text-sm text-[#1E3A8A] dark:text-[#BFDBFE]"
            >
              <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-[#2563EB] dark:text-[#60A5FA]" />
              <span>{infoNotice}</span>
            </div>
          )}

          {/* Loaded Source Video Ready Bar + Optional Clip Count, Clip Timing & Subtitle Engine Controls */}
          {activeJob && (
            <div className="rounded-xl border border-[#E4E7EC] dark:border-[#222733] bg-white dark:bg-[#13171F] p-4 sm:p-5 space-y-4 text-left">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-11 h-11 rounded-lg bg-[#2563EB]/10 text-[#2563EB] dark:text-[#60A5FA] flex items-center justify-center shrink-0">
                    <FileVideo className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[#111318] dark:text-white truncate">
                      {activeJob.title}
                    </p>
                    <p className="text-xs font-mono tabular-nums text-[#606776] dark:text-[#9CA3AF] mt-0.5">
                      {formatTime(activeJob.durationSec)} · {activeJob.width}×{activeJob.height} ·{' '}
                      {activeJob.hasAudio ? 'Audio track ready' : 'Silent video'}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={() => fileInputRef.current?.click()}
                    className="px-3.5 py-2.5 rounded-lg text-xs font-medium border border-[#E4E7EC] dark:border-[#222733] text-[#606776] dark:text-[#9CA3AF] hover:text-[#111318] dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
                  >
                    Change Video
                  </button>
                  <button
                    type="button"
                    disabled={isProcessing || quota.remaining <= 0}
                    onClick={requestGenerateClips}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
                  >
                    {isProcessing ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Processing...
                      </>
                    ) : (
                      <>
                        <Scissors className="w-4 h-4" />
                        Generate Clips
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Clip Options & Subtitle Engine Bar */}
              <div className="pt-4 border-t border-[#E4E7EC] dark:border-[#222733] grid grid-cols-2 lg:grid-cols-4 gap-3">
                <label className="space-y-1.5">
                  <span className="block text-[11px] font-medium text-[#606776] dark:text-[#9CA3AF]">
                    Number of Clips
                  </span>
                  <select
                    value={String(clipOptions.clipCount)}
                    disabled={isProcessing}
                    onChange={(e) => {
                      const val = e.target.value;
                      setClipOptions((prev) => ({
                        ...prev,
                        clipCount: val === 'auto' ? 'auto' : Number(val),
                      }));
                    }}
                    className="w-full px-3 py-2 rounded-lg text-xs font-medium border border-[#E4E7EC] dark:border-[#222733] bg-[#FAFAFB] dark:bg-[#0B0D11] text-[#111318] dark:text-[#F3F4F6] focus:outline-none focus:border-[#2563EB]"
                  >
                    <option value="auto">Auto (Smart)</option>
                    <option value="1">1 Clip</option>
                    <option value="2">2 Clips</option>
                    <option value="3">3 Clips</option>
                    <option value="4">4 Clips</option>
                    <option value="5">5 Clips</option>
                    <option value="6">6 Clips</option>
                    <option value="8">8 Clips</option>
                  </select>
                </label>

                <label className="space-y-1.5">
                  <span className="block text-[11px] font-medium text-[#606776] dark:text-[#9CA3AF]">
                    Each Clip Timing
                  </span>
                  <select
                    value={String(clipOptions.clipDuration)}
                    disabled={isProcessing}
                    onChange={(e) => {
                      const val = e.target.value;
                      setClipOptions((prev) => ({
                        ...prev,
                        clipDuration:
                          val === 'auto' || val === 'full' ? val : Number(val),
                      }));
                    }}
                    className="w-full px-3 py-2 rounded-lg text-xs font-medium border border-[#E4E7EC] dark:border-[#222733] bg-[#FAFAFB] dark:bg-[#0B0D11] text-[#111318] dark:text-[#F3F4F6] focus:outline-none focus:border-[#2563EB]"
                  >
                    <option value="auto">Auto (15s – 60s)</option>
                    <option value="15">~15 Seconds</option>
                    <option value="30">~30 Seconds</option>
                    <option value="45">~45 Seconds</option>
                    <option value="60">~60 Seconds</option>
                    <option value="90">~90 Seconds</option>
                    <option value="full">Full Video</option>
                  </select>
                </label>

                <label className="space-y-1.5">
                  <span className="block text-[11px] font-medium text-[#606776] dark:text-[#9CA3AF]">
                    Subtitle Language Engine
                  </span>
                  <select
                    value={clipOptions.subtitleLanguage}
                    disabled={isProcessing}
                    onChange={(e) =>
                      setClipOptions((prev) => ({
                        ...prev,
                        subtitleLanguage: e.target.value as SubtitleLanguageMode,
                      }))
                    }
                    className="w-full px-3 py-2 rounded-lg text-xs font-medium border border-[#E4E7EC] dark:border-[#222733] bg-[#FAFAFB] dark:bg-[#0B0D11] text-[#111318] dark:text-[#F3F4F6] focus:outline-none focus:border-[#2563EB]"
                  >
                    <option value="original">Original Spoken Language</option>
                    <option value="english">Translate to English</option>
                    <option value="hinglish">Hinglish (Roman Script)</option>
                  </select>
                </label>

                <label className="space-y-1.5">
                  <span className="block text-[11px] font-medium text-[#606776] dark:text-[#9CA3AF]">
                    Caption Pacing Engine
                  </span>
                  <select
                    value={clipOptions.subtitlePacing}
                    disabled={isProcessing}
                    onChange={(e) =>
                      setClipOptions((prev) => ({
                        ...prev,
                        subtitlePacing: e.target.value as SubtitlePacingMode,
                      }))
                    }
                    className="w-full px-3 py-2 rounded-lg text-xs font-medium border border-[#E4E7EC] dark:border-[#222733] bg-[#FAFAFB] dark:bg-[#0B0D11] text-[#111318] dark:text-[#F3F4F6] focus:outline-none focus:border-[#2563EB]"
                  >
                    <option value="phrases">Short Phrases (3–6 words)</option>
                    <option value="word-burst">Fast Word Burst (1–3 words)</option>
                    <option value="sentences">Full Sentences (7–12 words)</option>
                  </select>
                </label>
              </div>
            </div>
          )}
        </section>

        {/* 4-Step AI Clipping Pipeline */}
        <PipelineTracker steps={steps} activeMessage={pipelineMessage} />

        {/* Vertical 9:16 Clips Output Section */}
        <section id="clips" ref={clipsSectionRef} className="space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
            <div>
              <h2 className="text-xl font-semibold tracking-tight text-[#111318] dark:text-white">
                {clips.length > 0 ? `Generated 9:16 Vertical Clips (${clips.length})` : '9:16 Vertical Clips Workspace'}
              </h2>
              <p className="text-xs sm:text-sm text-[#606776] dark:text-[#9CA3AF] mt-0.5">
                {clips.length > 0
                  ? 'Preview live bottom-centered subtitles, edit any dialogue line, adjust 9:16 crop framing, and export directly to MP4.'
                  : 'Your vertical short clips will appear here with synced bottom subtitles and editable transcripts.'}
              </p>
            </div>

            {fullTranscript && (
              <button
                type="button"
                onClick={() => setShowFullTranscript((prev) => !prev)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium border border-[#E4E7EC] dark:border-[#222733] bg-white dark:bg-[#13171F] text-[#111318] dark:text-[#F3F4F6] hover:bg-[#F4F5F7] dark:hover:bg-[#1E2430] transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
              >
                <Subtitles className="w-3.5 h-3.5" />
                {showFullTranscript ? 'Hide Full Transcript' : 'View Full Transcript'}
              </button>
            )}
          </div>

          {/* Optional Full Verbatim Transcript Drawer */}
          {showFullTranscript && fullTranscript && (
            <div className="rounded-xl border border-[#E4E7EC] dark:border-[#222733] bg-white dark:bg-[#13171F] p-5">
              <div className="text-xs font-semibold text-[#111318] dark:text-white mb-2">
                Full Verbatim Audio Transcript (Gemini Speech-to-Text)
              </div>
              <p className="text-sm text-[#374151] dark:text-[#D1D5DB] leading-relaxed whitespace-pre-wrap max-h-48 overflow-y-auto">
                {fullTranscript}
              </p>
            </div>
          )}

          {/* Silent Audio Notice */}
          {clips.length > 0 && !speechDetected && (
            <div className="rounded-lg border border-[#D97706]/35 bg-[#D97706]/[0.06] px-4 py-3 text-xs sm:text-sm text-[#92400E] dark:text-[#FDE68A]">
              No spoken dialogue was detected in this video&rsquo;s audio track. Click &ldquo;Add Line&rdquo; inside any clip card to add custom bottom-centered subtitles before exporting MP4.
            </div>
          )}

          {/* Populated Clip Cards Grid OR Clean Studio Empty State */}
          {clips.length > 0 && previewMediaUrl && activeJob ? (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6 items-start">
              {clips.map((clip, idx) => (
                <ClipCard
                  key={clip.id}
                  clip={clip}
                  index={idx}
                  mediaUrl={previewMediaUrl}
                  sourceDurationSec={activeJob.durationSec}
                  isExporting={exportingClipId === clip.id}
                  onUpdateClip={handleUpdateClip}
                  onRequestDownload={(selectedClip, subtitleSettings) =>
                    setPendingRewardAction({
                      type: 'download',
                      clip: selectedClip,
                      subtitleSettings,
                    })
                  }
                />
              ))}
            </div>
          ) : (
            <div className="rounded-xl border border-[#E4E7EC] dark:border-[#222733] bg-white dark:bg-[#13171F] p-6 sm:p-8">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <div className="space-y-2">
                  <div className="w-9 h-9 rounded-lg bg-[#F4F5F7] dark:bg-[#1A202C] border border-[#E4E7EC] dark:border-[#222733] flex items-center justify-center text-[#2563EB] dark:text-[#60A5FA]">
                    <Subtitles className="w-4 h-4" />
                  </div>
                  <h3 className="text-sm font-semibold text-[#111318] dark:text-white">
                    Real AI Speech Subtitles
                  </h3>
                  <p className="text-xs text-[#606776] dark:text-[#9CA3AF] leading-relaxed">
                    Audio is extracted directly from your video and transcribed with Gemini speech-to-text so every bottom-centered subtitle matches the exact spoken words.
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="w-9 h-9 rounded-lg bg-[#F4F5F7] dark:bg-[#1A202C] border border-[#E4E7EC] dark:border-[#222733] flex items-center justify-center text-[#2563EB] dark:text-[#60A5FA]">
                    <Film className="w-4 h-4" />
                  </div>
                  <h3 className="text-sm font-semibold text-[#111318] dark:text-white">
                    True 9:16 Vertical Framing
                  </h3>
                  <p className="text-xs text-[#606776] dark:text-[#9CA3AF] leading-relaxed">
                    Preview your highlight clips in 9:16 vertical aspect ratio, adjust Left/Center/Right crop framing, tweak any subtitle line, and burn captions into MP4.
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="w-9 h-9 rounded-lg bg-[#F4F5F7] dark:bg-[#1A202C] border border-[#E4E7EC] dark:border-[#222733] flex items-center justify-center text-[#2563EB] dark:text-[#60A5FA]">
                    <Scissors className="w-4 h-4" />
                  </div>
                  <h3 className="text-sm font-semibold text-[#111318] dark:text-white">
                    100% Free · 4 Videos Daily
                  </h3>
                  <p className="text-xs text-[#606776] dark:text-[#9CA3AF] leading-relaxed">
                    Zero subscriptions, zero paywalls, and zero cluttered banner ads. Support the free studio with a quick opt-in rewarded ad unlock when generating or exporting.
                  </p>
                </div>
              </div>
            </div>
          )}
        </section>
      </main>

      {/* Clean Footer with AdSense / Monetag / Adsterra-ready Privacy Policy */}
      <footer className="mt-12 border-t border-[#E4E7EC] dark:border-[#222733] bg-white dark:bg-[#0E1117]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#606776] dark:text-[#9CA3AF]">
          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-x-3 gap-y-1">
            <span className="font-semibold text-[#111318] dark:text-[#F3F4F6]">Rana AI Clips</span>
            <span aria-hidden="true">·</span>
            <span>100% Free Studio · Up to 90 min videos · 4 videos/day</span>
          </div>

          <div className="flex items-center gap-5">
            <button
              type="button"
              onClick={() => setIsPrivacyOpen(true)}
              className="font-medium text-[#111318] dark:text-[#E5E7EB] hover:text-[#2563EB] dark:hover:text-[#60A5FA] underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Rana AI Clips Privacy Policy
            </button>
            <span className="tabular-nums">© 2026 Rana AI Clips</span>
          </div>
        </div>
      </footer>

      {/* Rewarded Ad Unlock Modal (Rewarded Ads ONLY) */}
      <RewardedAdModal
        isOpen={pendingRewardAction !== null}
        actionLabel={
          pendingRewardAction?.type === 'download'
            ? 'your 9:16 MP4 download'
            : 'AI clip generation'
        }
        onRewardEarned={handleRewardEarned}
        onCancel={(lockedReason) => {
          setPendingRewardAction(null);
          if (lockedReason) {
            setInfoNotice(null);
            setErrorMessage(lockedReason);
          }
        }}
      />

      {/* Privacy Policy Modal */}
      <PrivacyPolicyModal isOpen={isPrivacyOpen} onClose={() => setIsPrivacyOpen(false)} />
    </div>
  );
}
