import fs from 'node:fs/promises';
import { GoogleGenAI, Type } from '@google/genai';
import type {
  ClipGenerationOptions,
  GeneratedClip,
  SubtitleCue,
  SubtitleLanguageMode,
} from '../src/types.ts';

let cachedClient: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Please add it in Settings > Secrets.'
    );
  }
  if (!cachedClient) {
    // Use v1beta so both gemini-3.5-transcribe and gemini-4-hydrogen multimodal audio calls succeed under @google/genai >= 3.x
    cachedClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedClient;
}

export function formatReadableGeminiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown AI error');
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string; status?: string } };
    if (parsed?.error?.message) {
      return parsed.error.message;
    }
  } catch {
    // Not raw JSON
  }
  return raw;
}

const INLINE_AUDIO_LIMIT_BYTES = 12 * 1024 * 1024; // 12 MB safe inline threshold

export interface PreparedAudioPayload {
  part:
    | { inlineData: { mimeType: string; data: string } }
    | { fileData: { mimeType: string; fileUri: string } };
  uploadedFileName?: string;
}

export async function prepareAudioPayload(audioPath: string): Promise<PreparedAudioPayload> {
  const ai = getAiClient();
  const stat = await fs.stat(audioPath);
  if (stat.size <= INLINE_AUDIO_LIMIT_BYTES) {
    const buf = await fs.readFile(audioPath);
    return {
      part: {
        inlineData: {
          mimeType: 'audio/mp3',
          data: buf.toString('base64'),
        },
      },
    };
  }

  let uploaded = await ai.files.upload({
    file: audioPath,
    config: { mimeType: 'audio/mp3' },
  });

  if (!uploaded.uri) {
    throw new Error('Failed to upload extracted audio track for transcription.');
  }

  // Wait briefly if the file is still processing on Gemini Files API
  let attempts = 0;
  while (uploaded.state === 'PROCESSING' && uploaded.name && attempts < 15) {
    await new Promise((r) => setTimeout(r, 1000));
    uploaded = await ai.files.get({ name: uploaded.name });
    attempts += 1;
  }

  if (!uploaded.uri) {
    throw new Error('Uploaded audio file did not return a valid URI.');
  }

  return {
    part: {
      fileData: {
        mimeType: 'audio/mp3',
        fileUri: uploaded.uri,
      },
    },
    uploadedFileName: uploaded.name,
  };
}

export async function cleanupUploadedAudio(fileName?: string): Promise<void> {
  if (!fileName) return;
  try {
    const ai = getAiClient();
    await ai.files.delete({ name: fileName });
  } catch {
    // Non-fatal cleanup error
  }
}

function buildLanguageInstruction(mode: SubtitleLanguageMode): string {
  if (mode === 'english') {
    return 'Transcribe the spoken audio and translate all dialogue cleanly into natural English.';
  }
  if (mode === 'hinglish') {
    return 'Transcribe the spoken audio into clean, natural Romanized Hinglish / Latin script (for example, Hindi/Urdu/Punjabi written in readable English letters, keeping English words as English).';
  }
  return 'Transcribe all spoken dialogue accurately and verbatim in the exact original spoken language.';
}

function isModelNotFoundError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    msg.includes('NOT_FOUND') ||
    msg.includes('404') ||
    msg.includes('not found for API version') ||
    msg.includes('not supported for generateContent')
  );
}

export async function transcribeAudioWithGemini(params: {
  payload: PreparedAudioPayload;
  subtitleLanguage: SubtitleLanguageMode;
}): Promise<{ transcript: string; speechDetected: boolean; engineUsed: string }> {
  const ai = getAiClient();
  const promptText = [
    buildLanguageInstruction(params.subtitleLanguage),
    'Do not invent dialogue if there is only silence or instrumental music; if no speech is present, return an empty string.',
    'Output ONLY the spoken transcript text with no markdown fences or commentary.',
  ].join(' ');

  let rawTranscript = '';
  let engineUsed = 'gemini-3.5-transcribe';

  try {
    const transcribeRes = await ai.models.generateContent({
      model: 'gemini-3.5-transcribe',
      contents: {
        parts: [params.payload.part, { text: promptText }],
      },
    });
    rawTranscript = (transcribeRes.text ?? '').trim();
  } catch (err) {
    // If gemini-3.5-transcribe is unavailable for this API key / endpoint version, cleanly use gemini-4-hydrogen multimodal audio transcription
    if (!isModelNotFoundError(err)) {
      throw new Error(formatReadableGeminiError(err));
    }
    engineUsed = 'gemini-4-hydrogen';
    const fallbackRes = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: {
        parts: [params.payload.part, { text: promptText }],
      },
    });
    rawTranscript = (fallbackRes.text ?? '').trim();
  }

  const speechDetected =
    rawTranscript.length > 0 &&
    !/^(?:\[?(?:no speech|silence|music only|instrumental|inaudible|none)\]?\.?)$/i.test(
      rawTranscript
    );

  return {
    transcript: speechDetected ? rawTranscript : '',
    speechDetected,
    engineUsed,
  };
}

export async function detectClipsAndAlignSubtitles(params: {
  payload: PreparedAudioPayload;
  transcript: string;
  speechDetected: boolean;
  durationSec: number;
  videoTitle: string;
  options: ClipGenerationOptions;
}): Promise<GeneratedClip[]> {
  const safeDuration = Math.max(params.durationSec, 1);

  const requestedCount =
    params.options.clipCount === 'auto'
      ? safeDuration < 25
        ? 1
        : safeDuration < 75
          ? 2
          : safeDuration < 240
            ? 3
            : 4
      : Math.max(1, Math.min(8, Math.round(params.options.clipCount)));

  const targetClipLengthSec =
    params.options.clipDuration === 'full'
      ? Math.min(safeDuration, 180)
      : params.options.clipDuration === 'auto'
        ? Math.min(safeDuration, safeDuration < 45 ? safeDuration : 35)
        : Math.max(5, Math.min(safeDuration, Math.round(params.options.clipDuration)));

  // If no speech was detected, build clean evenly distributed vertical clips respecting clipCount & clipDuration
  if (!params.speechDetected) {
    return buildSilentClips(params.videoTitle, safeDuration, requestedCount, targetClipLengthSec);
  }

  const ai = getAiClient();

  const pacingRule =
    params.options.subtitlePacing === 'word-burst'
      ? 'Keep each subtitle cue ultra-punchy: 1 to 3 spoken words per cue (fast kinetic TikTok/Reels style).'
      : params.options.subtitlePacing === 'sentences'
        ? 'Keep each subtitle cue as a complete short phrase or sentence (7 to 12 spoken words per cue).'
        : 'Keep each subtitle cue concise: 3 to 6 spoken words per cue so it reads cleanly centered at the bottom of a 9:16 screen.';

  const durationRule =
    params.options.clipDuration === 'full'
      ? `Create ${requestedCount === 1 ? '1 clip covering the entire video from 0 to ' + safeDuration.toFixed(2) + 's (capped at 180s)' : requestedCount + ' clips spanning the video'}.`
      : params.options.clipDuration === 'auto'
        ? `Pick high-retention clip lengths naturally (typically 15 to 60 seconds each, or full length if the source video is under 30 seconds).`
        : `Target approximately ${targetClipLengthSec} seconds per clip (within +/- 5 seconds where natural sentence boundaries fall, never exceeding ${safeDuration.toFixed(2)}s).`;

  const languageRule = buildLanguageInstruction(params.options.subtitleLanguage);

  const analysisPrompt = [
    `You are an expert vertical short-form video editor and subtitle alignment engine for Rana AI Clips.`,
    `Video title: "${params.videoTitle}".`,
    `Exact total video duration: ${safeDuration.toFixed(2)} seconds.`,
    ``,
    `Verified spoken transcript:`,
    `"""`,
    params.transcript,
    `"""`,
    ``,
    `Listen carefully to the attached audio track and return JSON following the schema:`,
    `1. Create EXACTLY ${requestedCount} vertical short ${requestedCount === 1 ? 'clip' : 'clips'} strictly within [0, ${safeDuration.toFixed(2)}] seconds.`,
    `   - ${durationRule}`,
    `   - Avoid duplicating identical timestamps when creating multiple clips; spread across the strongest moments if the video is long enough, or partition cleanly if the video is short.`,
    `   - Assign an honest viralityScore (65–99) based on hook strength, pacing, and clarity.`,
    `   - Suggest focalX (0.2 to 0.8, default 0.5) for 9:16 horizontal crop centering.`,
    `2. For EVERY clip, generate accurately timestamped dialogue subtitle cues synchronized to the exact moments the words are spoken in the audio.`,
    `   - ${languageRule}`,
    `   - ${pacingRule}`,
    `   - Use ONLY real spoken dialogue from the audio/transcript. Strictly NO placeholder text, NO "[Sample]" labels, NO stage directions.`,
    `   - Every cue must have startSec and endSec in absolute video seconds strictly inside that clip's [startSec, endSec] range, in chronological non-overlapping order.`,
  ].join('\n');

  const analysisRes = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: {
      parts: [params.payload.part, { text: analysisPrompt }],
    },
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          clips: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: {
                  type: Type.STRING,
                  description: 'Concise punchy clip title (max 65 chars).',
                },
                hookReason: {
                  type: Type.STRING,
                  description: 'Short 1-sentence reason why this moment hooks viewers.',
                },
                startSec: { type: Type.NUMBER, description: 'Clip start time in seconds.' },
                endSec: { type: Type.NUMBER, description: 'Clip end time in seconds.' },
                viralityScore: { type: Type.INTEGER, description: 'Highlight score from 1 to 100.' },
                focalX: {
                  type: Type.NUMBER,
                  description: 'Horizontal 9:16 crop center from 0.0 to 1.0.',
                },
                subtitles: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      startSec: { type: Type.NUMBER },
                      endSec: { type: Type.NUMBER },
                      text: { type: Type.STRING },
                    },
                    required: ['startSec', 'endSec', 'text'],
                  },
                },
              },
              required: [
                'title',
                'hookReason',
                'startSec',
                'endSec',
                'viralityScore',
                'focalX',
                'subtitles',
              ],
            },
          },
        },
        required: ['clips'],
      },
    },
  });

  const rawText = (analysisRes.text ?? '').trim();
  const parsed = JSON.parse(rawText) as {
    clips?: Array<{
      title?: string;
      hookReason?: string;
      startSec?: number;
      endSec?: number;
      viralityScore?: number;
      focalX?: number;
      subtitles?: Array<{ startSec?: number; endSec?: number; text?: string }>;
    }>;
  };

  const rawClips = Array.isArray(parsed.clips) ? parsed.clips : [];

  const normalizedClips: GeneratedClip[] = rawClips
    .slice(0, requestedCount)
    .map((clip, idx) => {
      const start = Math.max(
        0,
        Math.min(Number(clip.startSec ?? 0), Math.max(0, safeDuration - 1))
      );
      const rawEnd = Number(clip.endSec ?? Math.min(safeDuration, start + targetClipLengthSec));
      const end = Math.max(start + 1, Math.min(rawEnd, safeDuration));
      const score = Math.max(50, Math.min(99, Math.round(Number(clip.viralityScore ?? 85))));
      const focalX = Math.max(0.1, Math.min(0.9, Number(clip.focalX ?? 0.5)));

      const cues: SubtitleCue[] = (Array.isArray(clip.subtitles) ? clip.subtitles : [])
        .map((cue, cIdx) => {
          const text = String(cue.text ?? '').trim();
          if (!text) return null;
          const cStart = Math.max(start, Math.min(Number(cue.startSec ?? start), end - 0.15));
          const cEnd = Math.max(cStart + 0.15, Math.min(Number(cue.endSec ?? cStart + 2), end));
          return {
            id: `clip-${idx + 1}-cue-${cIdx + 1}`,
            startSec: Number(cStart.toFixed(2)),
            endSec: Number(cEnd.toFixed(2)),
            text,
          };
        })
        .filter((c): c is SubtitleCue => c !== null)
        .sort((a, b) => a.startSec - b.startSec);

      const wordsPerCue =
        params.options.subtitlePacing === 'word-burst'
          ? 2
          : params.options.subtitlePacing === 'sentences'
            ? 9
            : 5;

      const finalCues =
        cues.length > 0
          ? cues
          : buildFallbackCuesFromRealTranscript(params.transcript, start, end, idx + 1, wordsPerCue);

      return {
        id: `clip-${idx + 1}`,
        title: String(clip.title ?? `Highlight Clip ${idx + 1}`)
          .trim()
          .slice(0, 80),
        hookReason: String(
          clip.hookReason ?? 'Strong spoken moment selected for vertical 9:16 viewing.'
        )
          .trim()
          .slice(0, 180),
        startSec: Number(start.toFixed(2)),
        endSec: Number(end.toFixed(2)),
        viralityScore: score,
        focalX: Number(focalX.toFixed(2)),
        subtitles: finalCues,
      };
    });

  if (normalizedClips.length === 0) {
    const endSec = Math.min(safeDuration, targetClipLengthSec);
    normalizedClips.push({
      id: 'clip-1',
      title: params.videoTitle.slice(0, 65) || 'Main Highlight Clip',
      hookReason: 'Primary spoken highlight extracted from the video.',
      startSec: 0,
      endSec: Number(endSec.toFixed(2)),
      viralityScore: 86,
      focalX: 0.5,
      subtitles: buildFallbackCuesFromRealTranscript(params.transcript, 0, endSec, 1, 5),
    });
  }

  return normalizedClips;
}

function buildSilentClips(
  videoTitle: string,
  durationSec: number,
  clipCount: number,
  targetDurationSec: number
): GeneratedClip[] {
  const clips: GeneratedClip[] = [];
  const step = Math.max(1, durationSec / clipCount);
  for (let i = 0; i < clipCount; i++) {
    const startSec = Number(Math.min(Math.max(0, durationSec - 1), i * step).toFixed(2));
    const endSec = Number(Math.min(durationSec, startSec + targetDurationSec).toFixed(2));
    clips.push({
      id: `clip-${i + 1}`,
      title: `${videoTitle.slice(0, 50) || 'Vertical Clip'} — Part ${i + 1}`,
      hookReason:
        '9:16 vertical reframe ready for custom captions (no spoken dialogue detected in audio).',
      startSec,
      endSec: Math.max(startSec + 1, endSec),
      viralityScore: 78,
      focalX: 0.5,
      subtitles: [],
    });
  }
  return clips;
}

function buildFallbackCuesFromRealTranscript(
  transcript: string,
  startSec: number,
  endSec: number,
  clipIndex: number,
  wordsPerCue: number
): SubtitleCue[] {
  const words = transcript.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += wordsPerCue) {
    chunks.push(words.slice(i, i + wordsPerCue).join(' '));
  }
  const totalDur = Math.max(endSec - startSec, 1);
  const step = totalDur / chunks.length;
  return chunks.map((text, idx) => ({
    id: `clip-${clipIndex}-cue-${idx + 1}`,
    startSec: Number((startSec + idx * step).toFixed(2)),
    endSec: Number(Math.min(endSec, startSec + (idx + 1) * step).toFixed(2)),
    text,
  }));
}
