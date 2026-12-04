// ─────────────────────────────────────────────────────────────
// Phone mode: is this screen too small for the real table?
//
// The desktop table needs about 1000 × 650 pixels: three locations side by
// side, each wide enough for cards you can read. A phone has 390 × 844
// (portrait) or 844 × 390 (landscape), so shrinking that table just makes
// unreadable slivers. Instead, phones get their own layout (Board.tsx,
// `PhoneTable`): every card becomes a "chip" (a small art thumbnail, the
// name, and the numbers that matter), and tapping a chip opens the full card.
//
// Phone = narrow (portrait), a tablet held upright (portrait, up to 1100 wide),
// or short with a touch screen (landscape phone). A narrow desktop window counts
// too: it has the same problem.
// ─────────────────────────────────────────────────────────────
import { createContext, useContext, useEffect, useState } from 'react';

const QUERY = '(max-width: 720px), (max-width: 1100px) and (orientation: portrait), (max-height: 520px) and (pointer: coarse)';

/** True while the screen is phone-sized; follows rotation and window resizes. */
export function usePhone(): boolean {
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia(QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(QUERY);
    const onChange = () => setPhone(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return phone;
}

/**
 * Set by the Board in phone mode. Every <Card> below it draws itself as a chip,
 * so the duel arena, the hand and the choice overlay all follow without each
 * needing a `chip` prop. A card that must stay full size passes `full`.
 */
export const PhoneMode = createContext(false);
export const useChips = () => useContext(PhoneMode);
