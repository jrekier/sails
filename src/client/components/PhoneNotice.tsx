// "Five Sails plays best on a computer or tablet": a notice for phones (see phone.ts).
import { useState } from 'react';

/**
 * The notice for phones: "plays best on a computer or tablet". Shown in the lobby and at
 * the table on a real phone only (narrow, or a short touch screen), not on upright tablets,
 * where the phone layout has room enough. Closing it is remembered in this browser.
 */
const PHONE_ONLY = '(max-width: 720px), (max-height: 520px) and (pointer: coarse)';
const DISMISSED = 'phoneNoticeDismissed';

export function PhoneNotice() {
  const [small] = useState(() => typeof window !== 'undefined' && window.matchMedia(PHONE_ONLY).matches);
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(DISMISSED) === '1'; } catch { return false; }
  });
  if (!small || dismissed) return null;
  const close = () => {
    setDismissed(true);
    try { localStorage.setItem(DISMISSED, '1'); } catch { /* private mode: it just comes back next visit */ }
  };
  return (
    <div className="phone-notice" role="note">
      <span>📱 Five Sails plays best on a computer or tablet. On a phone it works, but cards are small: tap one to read it, and turn your phone sideways for more room.</span>
      <button onClick={close} aria-label="Close this notice">✕</button>
    </div>
  );
}
