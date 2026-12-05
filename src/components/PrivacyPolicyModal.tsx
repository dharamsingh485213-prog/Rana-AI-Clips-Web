import { X } from 'lucide-react';

interface PrivacyPolicyModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function PrivacyPolicyModal({ isOpen, onClose }: PrivacyPolicyModalProps) {
  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="privacy-policy-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs"
    >
      <div className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-xl border border-[#E4E7EC] dark:border-[#222733] bg-white dark:bg-[#13171F] shadow-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E4E7EC] dark:border-[#222733] flex items-center justify-between gap-4 shrink-0">
          <div>
            <h2
              id="privacy-policy-title"
              className="text-lg font-semibold text-[#111318] dark:text-[#F3F4F6]"
            >
              Rana AI Clips Privacy Policy
            </h2>
            <p className="text-xs text-[#606776] dark:text-[#9CA3AF] mt-0.5">
              Effective Date: December 2026 · 100% Free Studio Web Application
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close privacy policy"
            className="p-1.5 rounded-lg text-[#606776] hover:text-[#111318] dark:text-[#9CA3AF] dark:hover:text-white hover:bg-[#F4F5F7] dark:hover:bg-[#1E2430] transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 py-5 overflow-y-auto space-y-5 text-sm leading-relaxed text-[#374151] dark:text-[#D1D5DB]">
          <section>
            <h3 className="text-sm font-semibold text-[#111318] dark:text-white mb-1.5">
              1. Overview &amp; Commitment to Privacy
            </h3>
            <p>
              Rana AI Clips is a free web-based video clipping and subtitle studio. We respect your
              privacy and process only the minimum information required to transcribe audio, detect
              vertical 9:16 highlight moments, render your edited subtitles, and enforce our fair-use
              daily limit of 4 free videos per day.
            </p>
          </section>

          <section>
            <h3 className="text-sm font-semibold text-[#111318] dark:text-white mb-1.5">
              2. Video Files, URLs &amp; Audio Processing
            </h3>
            <p>
              When you submit a YouTube or Instagram video URL or upload a local video file (MP4,
              MOV, or WEBM up to 1 hour 30 minutes), the media is temporarily processed on our
              server strictly to extract audio, generate speech-to-text dialogue subtitles, and render
              your requested 9:16 MP4 export. Temporary video, audio, and rendered clip files are
              deleted automatically within 2 hours and are never sold, published, or used to train
              unrelated third-party models.
            </p>
          </section>

          <section>
            <h3 className="text-sm font-semibold text-[#111318] dark:text-white mb-1.5">
              3. Daily Free Quota &amp; Browser Local Storage
            </h3>
            <p>
              To keep Rana AI Clips free without paid plans or subscriptions, we enforce a daily
              limit of 4 videos per user or guest session. For guest users, a random anonymous
              session identifier and daily usage counter are stored in your browser&rsquo;s local
              storage and automatically reset every day at midnight UTC. You can clear your browser
              storage at any time.
            </p>
          </section>

          <section>
            <h3 className="text-sm font-semibold text-[#111318] dark:text-white mb-1.5">
              4. Optional Google Sign-In
            </h3>
            <p>
              Signing in with Google is optional and may not be enabled on every deployment. When
              enabled and chosen by you, we access only your basic Google account profile (unique
              account ID, display name, and email address) strictly to associate your 4-video daily
              free quota with your signed-in account. Session credentials are held in active browser
              memory and are discarded when you sign out or close the tab.
            </p>
          </section>

          <section>
            <h3 className="text-sm font-semibold text-[#111318] dark:text-white mb-1.5">
              5. Rewarded Video Advertising &amp; Third-Party Ad Partners
            </h3>
            <p>
              Rana AI Clips is funded solely through opt-in Rewarded Video Ads displayed when you
              choose to unlock clip generation or MP4 export. We do not place intrusive banner ads,
              sidebar ads, or unexpected interstitial popups. Third-party ad networks (such as
              Google AdSense, Monetag, or Adsterra, when configured via our ad tag) may use cookies
              or standard web identifiers in accordance with their own privacy policies to deliver
              and measure rewarded video ads. You may manage or opt out of personalized advertising
              through your browser settings or Google Ad Settings.
            </p>
          </section>

          <section>
            <h3 className="text-sm font-semibold text-[#111318] dark:text-white mb-1.5">
              6. Data Security &amp; Contact
            </h3>
            <p>
              All network requests occur over HTTPS, uploaded files are isolated in confined
              temporary storage, and all third-party AI processing keys remain strictly on the
              server. If you have questions about this Privacy Policy or wish to request deletion of
              account quota records, please contact the site administrator via our support channel.
            </p>
          </section>
        </div>

        <div className="px-6 py-3.5 border-t border-[#E4E7EC] dark:border-[#222733] flex items-center justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] transition-colors whitespace-nowrap shrink-0"
          >
            Close Policy
          </button>
        </div>
      </div>
    </div>
  );
}
