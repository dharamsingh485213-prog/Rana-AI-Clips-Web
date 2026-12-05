import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Film,
  Lock,
  Play,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';

interface RewardedAdModalProps {
  isOpen: boolean;
  actionLabel: string;
  onRewardEarned: () => void;
  onCancel: (lockedReason?: string) => void;
}

type LiveAdStatus = 'loading' | 'active' | 'earned' | 'failed' | 'dismissed';
type TestFallbackStatus = 'idle' | 'running' | 'earned';

const TEST_FALLBACK_SECONDS = 5;
const LIVE_LOAD_TIMEOUT_MS = 15_000;

interface ParsedAdTag {
  url: string;
  origin: string;
  mode: 'script' | 'offerwall';
  providerLabel: string;
  zoneId: string | null;
  sdkName: string | null;
}

function parseConfiguredAdTag(raw: string | undefined): {
  tag: ParsedAdTag | null;
  invalidRaw: boolean;
} {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return { tag: null, invalidRaw: false };

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      return { tag: null, invalidRaw: true };
    }

    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.toLowerCase();

    const isScript =
      pathname.endsWith('.js') ||
      pathname.endsWith('.mjs') ||
      pathname.includes('adsbygoogle') ||
      pathname.includes('invoke.js') ||
      pathname.includes('tag.min.js') ||
      pathname.includes('sdk.js') ||
      host.includes('googlesyndication.com') ||
      host.includes('doubleclick.net') ||
      host.includes('libtl.com');

    let providerLabel = 'Rewarded Ad Partner';
    if (host.includes('googlesyndication') || host.includes('google') || host.includes('doubleclick')) {
      providerLabel = 'Google AdSense Rewarded';
    } else if (host.includes('monetag') || host.includes('libtl') || host.includes('alwingulla')) {
      providerLabel = 'Monetag Rewarded';
    } else if (host.includes('adsterra') || host.includes('highperformanceformat') || host.includes('effectivegatecpm')) {
      providerLabel = 'Adsterra Rewarded';
    }

    const zoneId = parsed.searchParams.get('zone') || parsed.searchParams.get('zoneId');
    const sdkName =
      parsed.searchParams.get('sdk') || (zoneId ? `show_${zoneId}` : null);

    return {
      tag: {
        url: parsed.toString(),
        origin: parsed.origin,
        mode: isScript ? 'script' : 'offerwall',
        providerLabel,
        zoneId,
        sdkName,
      },
      invalidRaw: false,
    };
  } catch {
    return { tag: null, invalidRaw: true };
  }
}

type AdWindow = Window & {
  onRewardEarned?: () => void;
  __ranaOnRewardEarned?: () => void;
  __ranaOnAdDismissed?: () => void;
  monetagRewarded?: () => Promise<unknown>;
  showRewardedAd?: () => Promise<unknown>;
  adBreak?: (config: {
    type: 'reward';
    name: string;
    beforeReward?: (showAdFn: () => void) => void;
    adViewed?: () => void;
    adDismissed?: () => void;
    adBreakDone?: (placementInfo: { breakStatus?: string }) => void;
  }) => void;
  [key: string]: unknown;
};

export function RewardedAdModal({
  isOpen,
  actionLabel,
  onRewardEarned,
  onCancel,
}: RewardedAdModalProps) {
  const { tag: configuredTag, invalidRaw } = useMemo(
    () => parseConfiguredAdTag(import.meta.env.VITE_REWARDED_AD_TAG),
    []
  );

  // Live ad states (when VITE_REWARDED_AD_TAG is configured)
  const [liveStatus, setLiveStatus] = useState<LiveAdStatus>('loading');
  const [liveMessage, setLiveMessage] = useState<string>('Loading rewarded ad...');
  const [retryCounter, setRetryCounter] = useState(0);

  // Preview/test fallback states (ONLY when VITE_REWARDED_AD_TAG is empty)
  const [testStatus, setTestStatus] = useState<TestFallbackStatus>('idle');
  const [testSecondsLeft, setTestSecondsLeft] = useState(TEST_FALLBACK_SECONDS);

  const adSlotRef = useRef<HTMLDivElement | null>(null);
  const rewardClaimedRef = useRef(false);

  const markRewardEarned = useCallback(() => {
    setLiveStatus('earned');
    setLiveMessage('Ad completed. Your reward is unlocked.');
  }, []);

  const markLiveFailed = useCallback((msg: string) => {
    setLiveStatus((prev) => (prev === 'earned' ? prev : 'failed'));
    setLiveMessage(msg);
  }, []);

  const markLiveDismissed = useCallback((msg: string) => {
    setLiveStatus((prev) => (prev === 'earned' ? prev : 'dismissed'));
    setLiveMessage(msg);
  }, []);

  // Reset state whenever modal opens
  useEffect(() => {
    if (!isOpen) return;
    rewardClaimedRef.current = false;
    setTestStatus('idle');
    setTestSecondsLeft(TEST_FALLBACK_SECONDS);

    if (invalidRaw) {
      setLiveStatus('failed');
      setLiveMessage(
        'Invalid VITE_REWARDED_AD_TAG URL. Please provide a valid HTTPS ad tag URL (Monetag, Adsterra, or Google AdSense).'
      );
      return;
    }

    if (!configuredTag) return;

    setLiveStatus('loading');
    setLiveMessage(`Connecting to ${configuredTag.providerLabel}...`);

    const win = window as unknown as AdWindow;
    const prevOnReward = win.onRewardEarned;
    const prevRanaReward = win.__ranaOnRewardEarned;
    const prevRanaDismissed = win.__ranaOnAdDismissed;

    let cancelled = false;
    let injectedScript: HTMLScriptElement | null = null;
    let loadTimeoutId: number | null = null;

    const safeMarkEarned = () => {
      if (cancelled) return;
      if (loadTimeoutId) window.clearTimeout(loadTimeoutId);
      markRewardEarned();
    };

    const safeMarkDismissed = (reason?: string) => {
      if (cancelled) return;
      if (loadTimeoutId) window.clearTimeout(loadTimeoutId);
      markLiveDismissed(
        reason ||
          'Ad closed early. Your clip remains locked — please watch the complete ad to unlock.'
      );
    };

    const safeMarkFailed = (reason?: string) => {
      if (cancelled) return;
      if (loadTimeoutId) window.clearTimeout(loadTimeoutId);
      markLiveFailed(
        reason ||
          'Rewarded ad failed to load. Please disable any ad blocker or check your connection, then retry to unlock your clip.'
      );
    };

    // Global JS callbacks for Monetag / Adsterra / custom rewarded tags
    win.onRewardEarned = safeMarkEarned;
    win.__ranaOnRewardEarned = safeMarkEarned;
    win.__ranaOnAdDismissed = () => safeMarkDismissed();

    // Custom DOM events
    const onCustomReward = () => safeMarkEarned();
    const onCustomDismiss = () => safeMarkDismissed();
    window.addEventListener('rana:reward-earned', onCustomReward);
    window.addEventListener('rewardedAdComplete', onCustomReward);
    window.addEventListener('rana:ad-dismissed', onCustomDismiss);

    // Trusted postMessage bridge (strictly from configured ad origin or same origin)
    const onMessage = (event: MessageEvent) => {
      const trustedOrigin =
        event.origin === configuredTag.origin || event.origin === window.location.origin;
      if (!trustedOrigin) return;

      const rawType =
        typeof event.data === 'string'
          ? event.data
          : typeof event.data?.type === 'string'
            ? event.data.type
            : typeof event.data?.event === 'string'
              ? event.data.event
              : '';
      const normalized = rawType.toUpperCase();

      if (
        normalized === 'REWARD_EARNED' ||
        normalized === 'REWARDED' ||
        normalized === 'AD_COMPLETE' ||
        normalized === 'AD_COMPLETED' ||
        normalized === 'MONETAG_REWARD' ||
        normalized === 'ADSTERRA_REWARD' ||
        event.data?.rewarded === true
      ) {
        safeMarkEarned();
      } else if (
        normalized === 'AD_DISMISSED' ||
        normalized === 'AD_CLOSED' ||
        normalized === 'REWARD_CANCELLED'
      ) {
        safeMarkDismissed();
      } else if (normalized === 'AD_ERROR' || normalized === 'AD_FAILED') {
        safeMarkFailed();
      }
    };
    window.addEventListener('message', onMessage);

    if (configuredTag.mode === 'script') {
      loadTimeoutId = window.setTimeout(() => {
        safeMarkFailed(
          'Rewarded ad timed out before loading. Disable ad blockers or retry to watch the full ad and unlock your clip.'
        );
      }, LIVE_LOAD_TIMEOUT_MS);

      injectedScript = document.createElement('script');
      injectedScript.src = configuredTag.url;
      injectedScript.async = true;
      injectedScript.referrerPolicy = 'no-referrer-when-downgrade';
      if (configuredTag.zoneId) {
        injectedScript.setAttribute('data-zone', configuredTag.zoneId);
      }
      if (configuredTag.sdkName) {
        injectedScript.setAttribute('data-sdk', configuredTag.sdkName);
      }

      injectedScript.onload = () => {
        if (cancelled) return;
        if (loadTimeoutId) window.clearTimeout(loadTimeoutId);
        setLiveStatus('active');
        setLiveMessage(
          `${configuredTag.providerLabel} loaded. Watch the complete ad to unlock ${actionLabel}.`
        );

        // 1. Monetag Rewarded SDK (Promise-based window.show_<zone>() / window.monetagRewarded())
        const monetagFn =
          (configuredTag.sdkName && typeof win[configuredTag.sdkName] === 'function'
            ? (win[configuredTag.sdkName] as () => Promise<unknown>)
            : null) ||
          (typeof win.monetagRewarded === 'function' ? win.monetagRewarded : null) ||
          (typeof win.showRewardedAd === 'function' ? win.showRewardedAd : null);

        if (monetagFn) {
          Promise.resolve(monetagFn())
            .then(() => safeMarkEarned())
            .catch(() =>
              safeMarkDismissed(
                'Ad was closed before finishing. Your clip remains locked — watch the complete ad to unlock.'
              )
            );
          return;
        }

        // 2. Google AdSense H5 Games / Rewarded Ad API (window.adBreak)
        if (typeof win.adBreak === 'function') {
          win.adBreak({
            type: 'reward',
            name: 'rana_ai_clips_unlock',
            beforeReward: (showAdFn) => {
              showAdFn();
            },
            adViewed: () => safeMarkEarned(),
            adDismissed: () =>
              safeMarkDismissed(
                'Ad dismissed before completion. Watch the complete ad to unlock your clip.'
              ),
            adBreakDone: (info) => {
              if (info?.breakStatus && info.breakStatus !== 'viewed') {
                safeMarkDismissed(
                  'Rewarded ad was not completed. Please watch the full ad to unlock your clip.'
                );
              }
            },
          });
        }
      };

      injectedScript.onerror = () => {
        safeMarkFailed(
          'Could not load the rewarded ad script. Please disable any ad blocker or verify VITE_REWARDED_AD_TAG, then retry.'
        );
      };

      const mountNode = adSlotRef.current ?? document.body;
      mountNode.appendChild(injectedScript);
    } else {
      // Offerwall / hosted HTTPS rewarded ad iframe mode
      setLiveStatus('active');
      setLiveMessage(
        `Complete the ${configuredTag.providerLabel} experience below to unlock ${actionLabel}.`
      );
    }

    return () => {
      cancelled = true;
      if (loadTimeoutId) window.clearTimeout(loadTimeoutId);
      window.removeEventListener('message', onMessage);
      window.removeEventListener('rana:reward-earned', onCustomReward);
      window.removeEventListener('rewardedAdComplete', onCustomReward);
      window.removeEventListener('rana:ad-dismissed', onCustomDismiss);

      if (prevOnReward === undefined) delete win.onRewardEarned;
      else win.onRewardEarned = prevOnReward;
      if (prevRanaReward === undefined) delete win.__ranaOnRewardEarned;
      else win.__ranaOnRewardEarned = prevRanaReward;
      if (prevRanaDismissed === undefined) delete win.__ranaOnAdDismissed;
      else win.__ranaOnAdDismissed = prevRanaDismissed;

      if (injectedScript && injectedScript.parentNode) {
        injectedScript.parentNode.removeChild(injectedScript);
      }
    };
  }, [isOpen, configuredTag, invalidRaw, retryCounter, actionLabel, markRewardEarned, markLiveDismissed, markLiveFailed]);

  // Developer test fallback timer (ONLY runs when VITE_REWARDED_AD_TAG is unset AND developer explicitly starts it)
  useEffect(() => {
    if (!isOpen || configuredTag || invalidRaw || testStatus !== 'running') return;

    const intervalId = window.setInterval(() => {
      setTestSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(intervalId);
          setTestStatus('earned');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => window.clearInterval(intervalId);
  }, [isOpen, configuredTag, invalidRaw, testStatus]);

  if (!isOpen) return null;

  const isLiveMode = Boolean(configuredTag) || invalidRaw;
  const rewardReady = isLiveMode ? liveStatus === 'earned' : testStatus === 'earned';

  const handleClose = () => {
    if (rewardReady) {
      onCancel();
      return;
    }
    onCancel(
      'Clip locked: Watch the complete rewarded ad without closing early to unlock clip generation or MP4 download.'
    );
  };

  const handleClaimReward = () => {
    if (!rewardReady || rewardClaimedRef.current) return;
    rewardClaimedRef.current = true;
    onRewardEarned();
  };

  const testElapsed = TEST_FALLBACK_SECONDS - testSecondsLeft;
  const testProgressPct = Math.min(100, Math.round((testElapsed / TEST_FALLBACK_SECONDS) * 100));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="rewarded-ad-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs"
    >
      <div className="w-full max-w-lg rounded-xl border border-[#E4E7EC] dark:border-[#222733] bg-white dark:bg-[#13171F] shadow-xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#E4E7EC] dark:border-[#222733] flex items-center justify-between gap-4">
          <div>
            <h2
              id="rewarded-ad-title"
              className="text-base font-semibold text-[#111318] dark:text-[#F3F4F6]"
            >
              Watch a short video ad to unlock your clip
            </h2>
            <p className="text-xs text-[#606776] dark:text-[#9CA3AF] mt-0.5">
              100% free studio funded by opt-in Rewarded Ads only — watch the full ad to unlock {actionLabel}.
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close ad modal"
            className="p-1.5 rounded-lg text-[#606776] hover:text-[#111318] dark:text-[#9CA3AF] dark:hover:text-white hover:bg-[#F4F5F7] dark:hover:bg-[#1E2430] transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {isLiveMode ? (
            <>
              {/* Live Rewarded Ad Container */}
              <div className="relative aspect-video w-full rounded-lg overflow-hidden bg-[#0B0D11] border border-[#222733] flex flex-col justify-between">
                {/* Hosted Offerwall Iframe if non-JS HTTPS URL */}
                {configuredTag && configuredTag.mode === 'offerwall' && liveStatus !== 'earned' && (
                  <iframe
                    src={configuredTag.url}
                    title={configuredTag.providerLabel}
                    sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                    referrerPolicy="no-referrer"
                    onError={() =>
                      markLiveFailed(
                        'The rewarded ad page failed to load. Disable any ad blocker or retry to unlock your clip.'
                      )
                    }
                    className="w-full h-full border-0 bg-black"
                  />
                )}

                {/* Dynamic Script Mount Slot */}
                {configuredTag && configuredTag.mode === 'script' && (
                  <div
                    id="rana-rewarded-ad-slot"
                    ref={adSlotRef}
                    className="absolute inset-0 flex flex-col items-center justify-center p-5 text-center"
                  >
                    {liveStatus === 'loading' && (
                      <div className="space-y-2.5">
                        <div className="w-10 h-10 mx-auto rounded-lg bg-[#2563EB]/15 border border-[#2563EB]/30 flex items-center justify-center text-[#60A5FA]">
                          <Film className="w-5 h-5 animate-pulse" />
                        </div>
                        <p className="text-sm font-medium text-white">
                          Loading {configuredTag.providerLabel}...
                        </p>
                        <p className="text-xs text-[#9CA3AF] max-w-xs mx-auto">
                          Keep this window open until the ad completes to unlock {actionLabel}.
                        </p>
                      </div>
                    )}

                    {liveStatus === 'active' && (
                      <div className="space-y-2.5">
                        <div className="w-10 h-10 mx-auto rounded-lg bg-[#2563EB]/15 border border-[#2563EB]/30 flex items-center justify-center text-[#60A5FA]">
                          <Play className="w-5 h-5" />
                        </div>
                        <p className="text-sm font-medium text-white">
                          {configuredTag.providerLabel} Active
                        </p>
                        <p className="text-xs text-[#9CA3AF] max-w-xs mx-auto">
                          {liveMessage}
                        </p>
                      </div>
                    )}

                    {liveStatus === 'earned' && (
                      <div className="space-y-2.5">
                        <div className="w-11 h-11 mx-auto rounded-xl bg-[#16A34A]/15 border border-[#16A34A]/35 flex items-center justify-center text-[#4ADE80]">
                          <CheckCircle2 className="w-6 h-6" />
                        </div>
                        <p className="text-sm font-semibold text-white">
                          Reward Earned — Clip Unlocked
                        </p>
                        <p className="text-xs text-[#9CA3AF]">
                          Thank you for watching the complete ad. Click below to continue.
                        </p>
                      </div>
                    )}

                    {(liveStatus === 'failed' || liveStatus === 'dismissed') && (
                      <div className="space-y-3 max-w-sm mx-auto">
                        <div className="w-11 h-11 mx-auto rounded-xl bg-[#DC2626]/15 border border-[#DC2626]/35 flex items-center justify-center text-[#F87171]">
                          <Lock className="w-5 h-5" />
                        </div>
                        <p className="text-sm font-semibold text-white">
                          Clip Locked — Complete Ad Required
                        </p>
                        <p className="text-xs text-[#FCA5A5] leading-relaxed">
                          {liveMessage}
                        </p>
                        {!invalidRaw && (
                          <button
                            type="button"
                            onClick={() => setRetryCounter((c) => c + 1)}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] transition-colors"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            Retry Rewarded Ad
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Invalid tag overlay */}
                {invalidRaw && (
                  <div className="m-auto p-5 text-center space-y-2.5 max-w-sm">
                    <AlertCircle className="w-8 h-8 text-[#F87171] mx-auto" />
                    <p className="text-sm font-semibold text-white">
                      Invalid Rewarded Ad Configuration
                    </p>
                    <p className="text-xs text-[#FCA5A5] leading-relaxed">{liveMessage}</p>
                  </div>
                )}
              </div>
            </>
          ) : (
            /* Unconfigured / Preview Test Fallback ONLY when VITE_REWARDED_AD_TAG is empty */
            <div className="space-y-3.5">
              <div className="flex items-start gap-2.5 rounded-lg border border-[#D97706]/35 bg-[#D97706]/[0.07] dark:bg-[#D97706]/[0.12] px-3.5 py-2.5 text-xs text-[#92400E] dark:text-[#FDE68A]">
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>
                  No live ad tag configured yet (<code className="font-mono">VITE_REWARDED_AD_TAG</code> is empty). Add your Monetag, Adsterra, or Google AdSense rewarded tag URL in environment settings to serve real ads. Use the test fallback below to preview the unlock flow.
                </span>
              </div>

              <div className="relative aspect-video w-full rounded-lg overflow-hidden bg-[#0B0D11] border border-[#222733] flex flex-col justify-between p-5">
                <div className="flex items-center justify-between text-xs font-mono tabular-nums text-[#9CA3AF]">
                  <span>Developer Test Fallback</span>
                  <span>
                    {testStatus === 'earned'
                      ? 'Reward Earned'
                      : testStatus === 'running'
                        ? `${testSecondsLeft}s remaining`
                        : 'Ready to test'}
                  </span>
                </div>

                <div className="my-auto text-center px-3 space-y-3">
                  {testStatus === 'idle' && (
                    <>
                      <div className="w-11 h-11 mx-auto rounded-xl bg-[#2563EB]/15 border border-[#2563EB]/30 flex items-center justify-center text-[#60A5FA]">
                        <Film className="w-5 h-5" />
                      </div>
                      <div>
                        <p className="text-sm font-medium text-white">
                          Test Unlock Flow ({TEST_FALLBACK_SECONDS}s)
                        </p>
                        <p className="text-xs text-[#9CA3AF] mt-1">
                          Verify how clips stay locked until a rewarded ad completes.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setTestSecondsLeft(TEST_FALLBACK_SECONDS);
                          setTestStatus('running');
                        }}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] transition-colors"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        Run 5s Test Ad Fallback
                      </button>
                    </>
                  )}

                  {testStatus === 'running' && (
                    <>
                      <div className="w-11 h-11 mx-auto rounded-xl bg-[#2563EB]/15 border border-[#2563EB]/30 flex items-center justify-center text-[#60A5FA]">
                        <Film className="w-5 h-5" />
                      </div>
                      <div>
                        <p className="text-sm font-medium text-white">
                          Watching test rewarded ad...
                        </p>
                        <p className="text-xs text-[#9CA3AF] mt-1">
                          Closing before 0s keeps {actionLabel} locked.
                        </p>
                      </div>
                    </>
                  )}

                  {testStatus === 'earned' && (
                    <>
                      <div className="w-11 h-11 mx-auto rounded-xl bg-[#16A34A]/15 border border-[#16A34A]/35 flex items-center justify-center text-[#4ADE80]">
                        <CheckCircle2 className="w-6 h-6" />
                      </div>
                      <div>
                        <p className="text-sm font-semibold text-white">
                          Test Reward Earned — Ready to Unlock
                        </p>
                        <p className="text-xs text-[#9CA3AF] mt-1">
                          Click &ldquo;Continue &amp; Unlock&rdquo; to proceed with {actionLabel}.
                        </p>
                      </div>
                    </>
                  )}
                </div>

                <div className="h-1.5 w-full rounded-full bg-white/15 overflow-hidden">
                  <div
                    className="h-full bg-[#2563EB] transition-all duration-300 ease-out"
                    style={{
                      width: `${testStatus === 'idle' ? 0 : testProgressPct}%`,
                    }}
                  />
                </div>
              </div>
            </div>
          )}

          {/* Footer Action Row */}
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-1">
            <div className="flex items-center gap-2 text-xs text-[#606776] dark:text-[#9CA3AF]">
              {rewardReady ? (
                <ShieldCheck className="w-4 h-4 text-[#16A34A] shrink-0" />
              ) : (
                <Lock className="w-4 h-4 text-[#D97706] shrink-0" />
              )}
              <span>
                {rewardReady
                  ? 'Reward verified. Click below to unlock.'
                  : isLiveMode
                    ? 'Clip stays locked until the complete ad finishes.'
                    : testStatus === 'running'
                      ? `Watch full ${testSecondsLeft}s test ad to unlock.`
                      : 'Clip is locked until rewarded ad completes.'}
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleClose}
                className="px-3.5 py-2 rounded-lg text-xs font-medium text-[#606776] dark:text-[#9CA3AF] hover:text-[#111318] dark:hover:text-white border border-[#E4E7EC] dark:border-[#222733] transition-colors whitespace-nowrap shrink-0"
              >
                {rewardReady ? 'Cancel' : 'Close (Keep Locked)'}
              </button>
              <button
                type="button"
                disabled={!rewardReady}
                onClick={handleClaimReward}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-[#94A3B8] dark:disabled:bg-[#2A3140] disabled:text-white/70 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
              >
                {rewardReady ? (
                  <>
                    <Play className="w-3.5 h-3.5 fill-current" />
                    Continue &amp; Unlock
                  </>
                ) : (
                  <>
                    <Lock className="w-3.5 h-3.5" />
                    Locked
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
