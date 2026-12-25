import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { askAgain, choose, useConsent } from '../../analytics';

// Only the build for sandeeplokhande.com uses these (docs/analytics.md). The controls carry no data-track: what
// people do with their privacy choice is not measured.

/** Asks once, then stays away until the visitor reopens it from the footer. */
export function ConsentBanner() {
  const { asking, choice } = useConsent();
  const ref = useRef<HTMLElement>(null);
  const reopened = asking && choice !== null;

  // Reopened from the footer: move focus here, and back again afterwards. The first time, leave focus alone.
  useEffect(() => {
    if (!reopened) return;
    const from = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    return () => from?.focus();
  }, [reopened]);

  if (!asking) return null;
  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-labelledby="consent-title"
      className="no-print flex shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-cyan/60 bg-[var(--surface-strong)] px-4 py-2.5 text-sm lg:px-6"
    >
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <strong id="consent-title" className="font-semibold">
          Allow analytics cookies?
        </strong>
        <Link to="/about" className="text-cyan underline">
          Privacy notice
        </Link>
        {reopened && <span className="text-muted">Your current choice: {choice === 'granted' ? 'Accept' : 'Decline'}.</span>}
      </p>
      <div className="flex gap-2">
        <button type="button" className="hud-btn" onClick={() => choose('denied')}>
          Decline
        </button>
        <button type="button" className="hud-btn" onClick={() => choose('granted')}>
          Accept
        </button>
      </div>
    </section>
  );
}

export function CookieSettings() {
  const { available } = useConsent();
  if (!available) return null;
  return (
    <button type="button" className="underline hover:text-fg" onClick={askAgain}>
      Cookie settings
    </button>
  );
}
