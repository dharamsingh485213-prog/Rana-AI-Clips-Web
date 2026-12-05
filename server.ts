import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import multer from 'multer';
import type {
  ClipGenerationOptions,
  PipelineProgressEvent,
  SubtitleCue,
  SubtitleEngineSettings,
  SubtitleLanguageMode,
  SubtitlePacingMode,
  SubtitlePosition,
  SubtitleSize,
  SubtitleStyle,
  VideoJobMeta,
} from './src/types.ts';
import {
  consumeQuotaCredit,
  createGoogleAuthUrl,
  DAILY_QUOTA_LIMIT,
  exchangeGoogleCodeForUser,
  getAuthUserFromRequest,
  getQuotaStatus,
  isGoogleAuthConfigured,
  resolveQuotaActorKey,
  signSessionToken,
  verifyAndConsumeOAuthState,
} from './server/auth.ts';
import {
  cleanupUploadedAudio,
  detectClipsAndAlignSubtitles,
  formatReadableGeminiError,
  prepareAudioPayload,
  transcribeAudioWithGemini,
} from './server/gemini.ts';
import {
  assertValidJobId,
  cleanupOldJobs,
  extractAudioTrack,
  getConfinedJobDir,
  inspectAndAttemptSocialFetch,
  MAX_DURATION_SECONDS,
  parseAllowedSocialUrl,
  probeVideoFile,
  renderVerticalClipMp4,
  TEMP_ROOT,
} from './server/video.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface StoredJob extends VideoJobMeta {
  jobDir: string;
  videoPath: string;
  mimeType: string;
  createdAt: number;
}

const jobs = new Map<string, StoredJob>();

const ALLOWED_VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm']);
const ALLOWED_VIDEO_MIMES = new Set([
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'application/octet-stream',
]);

const uploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const jobId = crypto.randomUUID();
    const jobDir = getConfinedJobDir(jobId);
    fs.mkdirSync(jobDir, { recursive: true });
    cb(null, jobDir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const safeExt = ALLOWED_VIDEO_EXTENSIONS.has(ext) ? ext : '.mp4';
    cb(null, `source${safeExt}`);
  },
});

const upload = multer({
  storage: uploadStorage,
  limits: {
    fileSize: 500 * 1024 * 1024, // 500 MB max upload size
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_VIDEO_EXTENSIONS.has(ext) && !ALLOWED_VIDEO_MIMES.has(file.mimetype)) {
      cb(new Error('Unsupported file format. Please upload an MP4, MOV, or WEBM video file.'));
      return;
    }
    cb(null, true);
  },
});

function getMimeForExt(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.webm') return 'video/webm';
  if (ext === '.mov') return 'video/quicktime';
  return 'video/mp4';
}

function escapeHtmlJson(obj: unknown): string {
  return JSON.stringify(obj).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));

  // Periodic temp workspace cleanup
  setInterval(() => {
    void cleanupOldJobs();
  }, 30 * 60 * 1000).unref();

  // 1. Public runtime config (no secrets ever returned)
  app.get('/api/config', (_req, res) => {
    res.json({
      googleAuthEnabled: isGoogleAuthConfigured(),
      maxDurationSeconds: MAX_DURATION_SECONDS,
      dailyQuotaLimit: DAILY_QUOTA_LIMIT,
    });
  });

  // 2. Current user & daily quota status
  app.get('/api/session', (req, res) => {
    const user = getAuthUserFromRequest(req);
    const actorKey = resolveQuotaActorKey(req);
    const quota = getQuotaStatus(actorKey);
    res.json({ user, quota });
  });

  // 3. Optional Google OAuth popup endpoints
  app.get('/api/auth/google/url', (_req, res) => {
    if (!isGoogleAuthConfigured()) {
      res.status(503).json({ error: 'Google Sign-In is not configured. Running in Guest Mode.' });
      return;
    }
    try {
      const url = createGoogleAuthUrl();
      res.json({ url });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to start sign-in.' });
    }
  });

  app.get(['/api/auth/google/callback', '/api/auth/google/callback/'], async (req, res) => {
    if (!isGoogleAuthConfigured()) {
      res.status(503).send('<p>Google Sign-In is not enabled on this deployment.</p>');
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';

    if (!code || !state || !verifyAndConsumeOAuthState(state)) {
      res.status(400).send('<p>Invalid or expired sign-in session. Please close this window and try again.</p>');
      return;
    }

    try {
      const user = await exchangeGoogleCodeForUser(code);
      const token = signSessionToken(user);
      const payload = escapeHtmlJson({ type: 'OAUTH_AUTH_SUCCESS', token, user });

      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(`<!doctype html>
<html>
  <body style="font-family:sans-serif;padding:24px;background:#0b0d11;color:#f3f4f6;">
    <p>Signed in to Rana AI Clips. Closing window...</p>
    <script>
      if (window.opener) {
        window.opener.postMessage(${payload}, '*');
        window.close();
      } else {
        window.location.href = '/';
      }
    </script>
  </body>
</html>`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Authentication failed.';
      res.status(500).send(`<p>${msg.replace(/</g, '&lt;')}</p>`);
    }
  });

  // 4. Inspect YouTube / Instagram URL (strict allowlist + 90 min check)
  app.post('/api/video/inspect-url', async (req, res) => {
    try {
      const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
      if (!rawUrl.trim()) {
        res.status(400).json({ error: 'Please paste a YouTube or Instagram video URL.' });
        return;
      }

      const parsed = parseAllowedSocialUrl(rawUrl);
      const inspected = await inspectAndAttemptSocialFetch({
        platform: parsed.platform,
        normalizedUrl: parsed.normalizedUrl,
      });

      if (inspected.downloadedFilePath && inspected.jobId) {
        const jobDir = getConfinedJobDir(inspected.jobId);
        const probed = await probeVideoFile(inspected.downloadedFilePath);

        if (probed.durationSec > MAX_DURATION_SECONDS) {
          await fsp.rm(jobDir, { recursive: true, force: true }).catch(() => {});
          const mins = Math.round(probed.durationSec / 60);
          res.status(400).json({
            error: `Video is ${mins} minutes long, exceeding the 1 hour 30 minute (90-minute) maximum limit.`,
          });
          return;
        }

        const storedJob: StoredJob = {
          jobId: inspected.jobId,
          title: inspected.title,
          sourceType: parsed.platform,
          sourceUrl: parsed.normalizedUrl,
          durationSec: probed.durationSec,
          width: probed.width,
          height: probed.height,
          hasAudio: probed.hasAudio,
          mediaUrl: `/api/media/${inspected.jobId}`,
          jobDir,
          videoPath: inspected.downloadedFilePath,
          mimeType: 'video/mp4',
          createdAt: Date.now(),
        };

        jobs.set(inspected.jobId, storedJob);
        res.json({
          supported: true,
          restricted: false,
          platform: parsed.platform,
          title: inspected.title,
          author: inspected.author,
          durationSec: probed.durationSec,
          job: {
            jobId: storedJob.jobId,
            title: storedJob.title,
            sourceType: storedJob.sourceType,
            sourceUrl: storedJob.sourceUrl,
            durationSec: storedJob.durationSec,
            width: storedJob.width,
            height: storedJob.height,
            hasAudio: storedJob.hasAudio,
            mediaUrl: storedJob.mediaUrl,
          },
        });
        return;
      }

      res.json({
        supported: true,
        restricted: true,
        platform: parsed.platform,
        title: inspected.title,
        author: inspected.author,
        durationSec: inspected.durationSec,
        reason: inspected.restrictedReason,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to inspect that URL.',
      });
    }
  });

  // 5. Upload Local Video (MP4 / MOV / WEBM) + Server-side 90-minute enforcement
  app.post('/api/video/upload', (req, res) => {
    upload.single('video')(req, res, async (uploadErr) => {
      if (uploadErr) {
        const message =
          uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE'
            ? 'File exceeds the 500 MB upload limit. Please compress or trim the video first.'
            : uploadErr instanceof Error
              ? uploadErr.message
              : 'Video upload failed.';
        res.status(400).json({ error: message });
        return;
      }

      if (!req.file) {
        res.status(400).json({ error: 'No video file received. Please choose an MP4, MOV, or WEBM file.' });
        return;
      }

      const videoPath = path.resolve(req.file.path);
      const jobDir = path.dirname(videoPath);
      const jobId = path.basename(jobDir);

      try {
        if (!videoPath.startsWith(TEMP_ROOT + path.sep)) {
          throw new Error('Invalid upload storage destination.');
        }
        assertValidJobId(jobId);

        const probed = await probeVideoFile(videoPath);
        if (probed.durationSec > MAX_DURATION_SECONDS) {
          await fsp.rm(jobDir, { recursive: true, force: true }).catch(() => {});
          const mins = Math.round(probed.durationSec / 60);
          res.status(400).json({
            error: `Video is ${mins} minutes long, exceeding the 1 hour 30 minute (90-minute) maximum limit.`,
          });
          return;
        }

        const cleanTitle = path
          .basename(req.file.originalname || 'Uploaded Video', path.extname(req.file.originalname || ''))
          .replace(/[_-]+/g, ' ')
          .trim()
          .slice(0, 90);

        const storedJob: StoredJob = {
          jobId,
          title: cleanTitle || 'Uploaded Video',
          sourceType: 'upload',
          durationSec: probed.durationSec,
          width: probed.width,
          height: probed.height,
          hasAudio: probed.hasAudio,
          mediaUrl: `/api/media/${jobId}`,
          jobDir,
          videoPath,
          mimeType: getMimeForExt(videoPath),
          createdAt: Date.now(),
        };

        jobs.set(jobId, storedJob);

        res.json({
          jobId: storedJob.jobId,
          title: storedJob.title,
          sourceType: storedJob.sourceType,
          durationSec: storedJob.durationSec,
          width: storedJob.width,
          height: storedJob.height,
          hasAudio: storedJob.hasAudio,
          mediaUrl: storedJob.mediaUrl,
        });
      } catch (err) {
        await fsp.rm(jobDir, { recursive: true, force: true }).catch(() => {});
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to process uploaded video.',
        });
      }
    });
  });

  // 6. Stream uploaded/fetched source video with HTTP Range support for smooth 9:16 preview playback
  app.get('/api/media/:jobId', async (req, res) => {
    try {
      const jobId = assertValidJobId(req.params.jobId);
      const job = jobs.get(jobId);
      if (!job) {
        res.status(404).json({ error: 'Video session expired or not found. Please re-upload your video.' });
        return;
      }

      const stat = await fsp.stat(job.videoPath);
      const fileSize = stat.size;
      const range = req.headers.range;

      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (!match) {
          res.status(416).end();
          return;
        }
        const start = match[1] ? Number(match[1]) : 0;
        const end = match[2] ? Math.min(Number(match[2]), fileSize - 1) : fileSize - 1;
        if (start >= fileSize || start > end) {
          res.status(416).end();
          return;
        }
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
          'Content-Type': job.mimeType,
          'Cache-Control': 'private, max-age=3600',
        });
        fs.createReadStream(job.videoPath, { start, end }).pipe(res);
      } else {
        res.writeHead(200, {
          'Content-Length': fileSize,
          'Content-Type': job.mimeType,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'private, max-age=3600',
        });
        fs.createReadStream(job.videoPath).pipe(res);
      }
    } catch {
      res.status(400).json({ error: 'Invalid media request.' });
    }
  });

  // 7. Full 4-Step AI Clipping Pipeline via Server-Sent Events (SSE)
  app.post('/api/jobs/:jobId/process', async (req, res) => {
    const actorKey = resolveQuotaActorKey(req);
    let job: StoredJob | undefined;

    try {
      const jobId = assertValidJobId(req.params.jobId);
      job = jobs.get(jobId);
      if (!job) {
        res.status(404).json({ error: 'Video session not found. Please upload or fetch your video again.' });
        return;
      }

      const quotaStatus = getQuotaStatus(actorKey);
      if (quotaStatus.remaining <= 0) {
        res.status(429).json({
          error: `Free daily quota reached (${quotaStatus.limit} / ${quotaStatus.limit} videos used today). Resets automatically at midnight UTC.`,
          quota: quotaStatus,
        });
        return;
      }

      if (job.durationSec > MAX_DURATION_SECONDS) {
        res.status(400).json({
          error: 'Video exceeds the 1 hour 30 minute (90-minute) maximum duration limit.',
        });
        return;
      }
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid processing request.' });
      return;
    }

    const rawClipCount = req.body?.clipCount;
    const clipCount: 'auto' | number =
      typeof rawClipCount === 'number' && Number.isFinite(rawClipCount)
        ? Math.max(1, Math.min(8, Math.round(rawClipCount)))
        : 'auto';

    const rawClipDuration = req.body?.clipDuration;
    const clipDuration: 'auto' | 'full' | number =
      rawClipDuration === 'full'
        ? 'full'
        : typeof rawClipDuration === 'number' && Number.isFinite(rawClipDuration)
          ? Math.max(5, Math.min(180, Math.round(rawClipDuration)))
          : 'auto';

    const rawLang = req.body?.subtitleLanguage;
    const subtitleLanguage: SubtitleLanguageMode =
      rawLang === 'english' || rawLang === 'hinglish' ? rawLang : 'original';

    const rawPacing = req.body?.subtitlePacing;
    const subtitlePacing: SubtitlePacingMode =
      rawPacing === 'word-burst' || rawPacing === 'sentences' ? rawPacing : 'phrases';

    const generationOptions: ClipGenerationOptions = {
      clipCount,
      clipDuration,
      subtitleLanguage,
      subtitlePacing,
    };

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (eventName: string, data: unknown) => {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const emitStep = (payload: PipelineProgressEvent) => {
      sendEvent('progress', payload);
    };

    let uploadedFileName: string | undefined;

    try {
      // Step 1: Fetching Video
      emitStep({
        step: 'fetch',
        status: 'running',
        message: 'Verifying source video stream and duration limits...',
      });
      await fsp.access(job.videoPath, fs.constants.R_OK);
      emitStep({
        step: 'fetch',
        status: 'done',
        message: `Video verified (${Math.round(job.durationSec)}s · ${job.width}×${job.height}).`,
      });

      // Step 2: Transcribing Audio
      emitStep({
        step: 'transcribe',
        status: 'running',
        message: job.hasAudio
          ? 'Extracting audio track and transcribing spoken words with Gemini...'
          : 'No audio track detected; preparing silent clip timeline...',
      });

      let transcript = '';
      let speechDetected = false;
      let clips;

      if (job.hasAudio) {
        const audioPath = path.resolve(job.jobDir, 'extracted.mp3');
        if (!audioPath.startsWith(TEMP_ROOT + path.sep)) {
          throw new Error('Confined audio path error.');
        }
        await extractAudioTrack(job.videoPath, audioPath);

        const audioPayload = await prepareAudioPayload(audioPath);
        uploadedFileName = audioPayload.uploadedFileName;

        const transcribed = await transcribeAudioWithGemini({
          payload: audioPayload,
          subtitleLanguage: generationOptions.subtitleLanguage,
        });
        transcript = transcribed.transcript;
        speechDetected = transcribed.speechDetected;

        emitStep({
          step: 'transcribe',
          status: 'done',
          message: speechDetected
            ? `Audio transcribed (${transcript.split(/\s+/).filter(Boolean).length} words detected).`
            : 'Audio scanned — no spoken dialogue detected.',
        });

        // Step 3: Detecting Viral Moments & 9:16 Framing
        emitStep({
          step: 'detect',
          status: 'running',
          message: 'Detecting viral moments, 9:16 framing, and syncing subtitle timings...',
        });

        clips = await detectClipsAndAlignSubtitles({
          payload: audioPayload,
          transcript,
          speechDetected,
          durationSec: job.durationSec,
          videoTitle: job.title,
          options: generationOptions,
        });

        emitStep({
          step: 'detect',
          status: 'done',
          message: `Created ${clips.length} vertical highlight ${clips.length === 1 ? 'clip' : 'clips'}.`,
        });
      } else {
        emitStep({
          step: 'transcribe',
          status: 'done',
          message: 'Silent video verified. You can type custom captions in the subtitle engine.',
        });

        emitStep({
          step: 'detect',
          status: 'running',
          message: 'Calculating 9:16 vertical crop framing...',
        });

        const count =
          generationOptions.clipCount === 'auto' ? 1 : generationOptions.clipCount;
        const targetDur =
          generationOptions.clipDuration === 'full' || generationOptions.clipDuration === 'auto'
            ? Math.min(Math.max(job.durationSec, 1), 45)
            : Math.min(job.durationSec, generationOptions.clipDuration);

        const stepSec = Math.max(1, job.durationSec / count);
        clips = Array.from({ length: count }, (_, idx) => {
          const startSec = Number(
            Math.min(Math.max(0, job.durationSec - 1), idx * stepSec).toFixed(2)
          );
          const endSec = Number(
            Math.max(startSec + 1, Math.min(job.durationSec, startSec + targetDur)).toFixed(2)
          );
          return {
            id: `clip-${idx + 1}`,
            title: `${job.title.slice(0, 50) || 'Vertical Clip'} — Part ${idx + 1}`,
            hookReason: '9:16 reframed vertical clip ready for custom captions.',
            startSec,
            endSec,
            viralityScore: 78,
            focalX: 0.5,
            subtitles: [],
          };
        });

        emitStep({
          step: 'detect',
          status: 'done',
          message: `Vertical 9:16 framing ready (${clips.length} ${clips.length === 1 ? 'clip' : 'clips'}).`,
        });
      }

      // Step 4: Rendering Bottom Subtitles
      emitStep({
        step: 'render',
        status: 'running',
        message: 'Preparing live subtitle engine tracks and 9:16 previews...',
      });

      const updatedQuota = consumeQuotaCredit(actorKey);

      emitStep({
        step: 'render',
        status: 'done',
        message: 'All vertical clips and synced bottom subtitles are ready.',
      });

      sendEvent('complete', {
        clips,
        transcript,
        speechDetected,
        quota: updatedQuota,
      });
      res.end();
    } catch (err) {
      const message = formatReadableGeminiError(err);
      sendEvent('error', { error: message });
      res.end();
    } finally {
      await cleanupUploadedAudio(uploadedFileName);
    }
  });

  // 8. Export 9:16 Vertical MP4 with Burned-In Subtitles (Full Subtitle Engine)
  app.post('/api/jobs/:jobId/export', async (req, res) => {
    let outputPath = '';
    let assPath = '';

    try {
      const jobId = assertValidJobId(req.params.jobId);
      const job = jobs.get(jobId);
      if (!job) {
        res.status(404).json({ error: 'Video session expired. Please re-upload your video to export.' });
        return;
      }

      const startSec = Number(req.body?.startSec);
      const endSec = Number(req.body?.endSec);
      const focalX = Number(req.body?.focalX ?? 0.5);

      const rawSettings = req.body?.subtitleSettings ?? {};
      const rawStyle = rawSettings.style ?? req.body?.subtitleStyle;
      const style: SubtitleStyle =
        rawStyle === 'boxed' ||
        rawStyle === 'broadcast' ||
        rawStyle === 'viral' ||
        rawStyle === 'minimal'
          ? rawStyle
          : 'classic';

      const rawPos = rawSettings.position;
      const position: SubtitlePosition =
        rawPos === 'lower-third' || rawPos === 'center' || rawPos === 'top'
          ? rawPos
          : 'bottom';

      const rawSize = rawSettings.size;
      const size: SubtitleSize = rawSize === 'sm' || rawSize === 'lg' ? rawSize : 'md';

      const subtitleSettings: SubtitleEngineSettings = {
        enabled: rawSettings.enabled !== false,
        style,
        position,
        size,
        uppercase: Boolean(rawSettings.uppercase),
      };

      const rawTitle = typeof req.body?.clipTitle === 'string' ? req.body.clipTitle : 'rana-clip';
      const rawSubtitles = Array.isArray(req.body?.subtitles) ? req.body.subtitles : [];

      if (
        !Number.isFinite(startSec) ||
        !Number.isFinite(endSec) ||
        startSec < 0 ||
        endSec <= startSec ||
        endSec > job.durationSec + 0.5
      ) {
        res.status(400).json({ error: 'Invalid clip start or end timestamp.' });
        return;
      }

      const subtitles: SubtitleCue[] = rawSubtitles
        .slice(0, 400)
        .map((cue: Record<string, unknown>, idx: number) => ({
          id: typeof cue?.id === 'string' ? cue.id : `cue-${idx}`,
          startSec: Number(cue?.startSec ?? 0),
          endSec: Number(cue?.endSec ?? 0),
          text: typeof cue?.text === 'string' ? cue.text.slice(0, 220) : '',
        }))
        .filter((c: SubtitleCue) => Number.isFinite(c.startSec) && Number.isFinite(c.endSec));

      const rendered = await renderVerticalClipMp4({
        jobDir: job.jobDir,
        inputVideoPath: job.videoPath,
        startSec,
        endSec: Math.min(endSec, job.durationSec),
        focalX,
        subtitleSettings,
        subtitles,
        hasAudio: job.hasAudio,
      });

      outputPath = rendered.outputPath;
      assPath = rendered.assPath;

      const safeFilename =
        rawTitle
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 48) || 'rana-ai-clip';

      const stat = await fsp.stat(outputPath);
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}-9x16.mp4"`);

      const stream = fs.createReadStream(outputPath);
      stream.on('close', () => {
        void fsp.rm(outputPath, { force: true }).catch(() => {});
        void fsp.rm(assPath, { force: true }).catch(() => {});
      });
      stream.pipe(res);
    } catch (err) {
      if (outputPath) void fsp.rm(outputPath, { force: true }).catch(() => {});
      if (assPath) void fsp.rm(assPath, { force: true }).catch(() => {});
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to render MP4 export.',
      });
    }
  });

  // Mount Vite middleware in development or static dist/ in production
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`Rana AI Clips studio running on http://0.0.0.0:${port}`);
  });
}

void startServer();
