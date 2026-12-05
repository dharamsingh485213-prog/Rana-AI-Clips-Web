import { AlertCircle, CheckCircle2, Circle, Loader2 } from 'lucide-react';
import type { PipelineStepId } from '../types';

export interface PipelineStepState {
  id: PipelineStepId;
  label: string;
  status: 'idle' | 'running' | 'done' | 'error';
  detail?: string;
}

interface PipelineTrackerProps {
  steps: PipelineStepState[];
  activeMessage?: string;
}

export function PipelineTracker({ steps, activeMessage }: PipelineTrackerProps) {
  return (
    <section
      id="pipeline"
      aria-label="Video Processing Pipeline"
      className="rounded-xl border border-[#E4E7EC] dark:border-[#222733] bg-white dark:bg-[#13171F] p-5 sm:p-6"
    >
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-5">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-[#111318] dark:text-[#F3F4F6]">
            AI Clipping Pipeline
          </h2>
          <p className="text-xs text-[#606776] dark:text-[#9CA3AF] mt-0.5">
            {activeMessage || 'Paste a URL or upload a video to run the 4-step transcription and 9:16 framing workflow.'}
          </p>
        </div>
      </div>

      <ol className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {steps.map((step) => {
          const isRunning = step.status === 'running';
          const isDone = step.status === 'done';
          const isError = step.status === 'error';

          return (
            <li
              key={step.id}
              className={`rounded-lg border px-4 py-3.5 transition-colors ${
                isRunning
                  ? 'border-[#2563EB] bg-[#2563EB]/[0.06] dark:bg-[#2563EB]/[0.12]'
                  : isDone
                    ? 'border-[#16A34A]/35 bg-[#16A34A]/[0.05] dark:bg-[#16A34A]/[0.08]'
                    : isError
                      ? 'border-[#DC2626]/40 bg-[#DC2626]/[0.06]'
                      : 'border-[#E4E7EC] dark:border-[#222733] bg-[#FAFAFB] dark:bg-[#0E1117]'
              }`}
            >
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 shrink-0" aria-hidden="true">
                  {isRunning ? (
                    <Loader2 className="w-4 h-4 text-[#2563EB] animate-spin" />
                  ) : isDone ? (
                    <CheckCircle2 className="w-4 h-4 text-[#16A34A]" />
                  ) : isError ? (
                    <AlertCircle className="w-4 h-4 text-[#DC2626]" />
                  ) : (
                    <Circle className="w-4 h-4 text-[#9CA3AF] dark:text-[#4B5563]" />
                  )}
                </span>

                <div className="min-w-0">
                  <div className="text-sm font-medium text-[#111318] dark:text-[#F3F4F6] leading-snug">
                    {step.label}
                  </div>
                  <div className="text-xs text-[#606776] dark:text-[#9CA3AF] mt-1 leading-relaxed">
                    {step.detail ||
                      (isRunning
                        ? 'Processing...'
                        : isDone
                          ? 'Completed'
                          : isError
                            ? 'Stopped'
                            : 'Waiting')}
                  </div>
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
