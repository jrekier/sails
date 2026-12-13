// ─────────────────────────────────────────────────────────────
// Drag and drop, for a finger and a mouse alike.
//
// The browser's own drag and drop (draggable="true", dragstart, drop…)
// only works with a mouse: on an iPad nothing happens. So we build it from
// *pointer events*, which a mouse, a finger and a pen all send:
//
//   pointerdown on a card  → remember it (nothing visible yet)
//   pointermove            → once it has moved 8 px, it's a drag: a "ghost"
//                            copy of the card follows the pointer, and every
//                            place it may be dropped glows
//   pointerup              → drop: do what that place means
//
// A tap that never moves 8 px stays an ordinary click (the card's menu).
//
// What a drop *means* is decided by the Board, not here. For the dragged
// card it builds a DropPlan: drop-zone key → what to do there. The keys are:
//   'loc:docks'   a whole location         (move there)
//   'claim:docks' the location card itself (claim it)
//   'side:docks'  your side of a location  (recruit a Mercenary there)
//   'home'        your Home                (move Home, bring a Brute)
//   'card:<uuid>' a card on the table      (challenge it, equip to it)
//   'answer'      the duel arena / question panel (play the card asked for)
//   'table'       anywhere on the table    (play a Risk)
// The page marks its places with data-drop="key"; cards are found by their
// data-uuid. The plan is built only from the actions the server says are
// legal right now, so dragging is a shortcut, never a new way to cheat.
// ─────────────────────────────────────────────────────────────
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { CardView } from '../shared/types.ts';
import { Card } from './components/Card.tsx';

export interface Drop { label: string; run: () => void }
export type DropPlan = Map<string, Drop[]>;

/** How far (px) the pointer must travel before a press becomes a drag. */
const THRESHOLD = 8;

/** Which planned drop zone is under the point (x, y)? */
function keyAt(x: number, y: number, plan: DropPlan): string | null {
  // elementsFromPoint lists everything under the point, the topmost first, ancestors included.
  for (const el of document.elementsFromPoint(x, y)) {
    if (!(el instanceof HTMLElement)) continue;
    const k = el.dataset.drop;
    if (k) {
      if (plan.has(k)) return k;
      if (k === 'hand') return null; // back over the hand: cancel, even if the table is underneath
    }
    if (el.classList.contains('card-slot') && el.dataset.uuid && plan.has(`card:${el.dataset.uuid}`)) return `card:${el.dataset.uuid}`;
  }
  return null;
}

/** The elements that stand for a drop key (to light them up). */
const elementsFor = (key: string) => key.startsWith('card:')
  ? document.querySelectorAll(`.card-slot[data-uuid="${CSS.escape(key.slice(5))}"]`)
  : document.querySelectorAll(`[data-drop="${CSS.escape(key)}"]`);

export function useDrag({ planFor, onChoose, onStart }: {
  planFor: (card: CardView) => DropPlan;
  /** Several things to do at the same place: let the player choose (the card's menu). */
  onChoose: (card: CardView, x: number, y: number) => void;
  onStart?: () => void;
}) {
  // While the press hasn't become a drag yet, nothing re-renders: it's all in a ref.
  const press = useRef<{ card: CardView; plan: DropPlan; x0: number; y0: number; id: number; started: boolean; over: string | null } | null>(null);
  // Once it's a drag: what the page needs to draw (the ghost, the glow).
  const [drag, setDrag] = useState<{ card: CardView; plan: DropPlan; over: string | null; x: number; y: number } | null>(null);
  const ghost = useRef<HTMLDivElement>(null);

  const grab = (card: CardView, e: ReactPointerEvent) => {
    if (e.button !== 0 || press.current) return;
    const plan = planFor(card);
    if (plan.size === 0) return;
    press.current = { card, plan, x0: e.clientX, y0: e.clientY, id: e.pointerId, started: false, over: null };

    const move = (ev: PointerEvent) => {
      const p = press.current;
      if (!p || ev.pointerId !== p.id) return;
      if (!p.started) {
        if (Math.hypot(ev.clientX - p.x0, ev.clientY - p.y0) < THRESHOLD) return;
        p.started = true;
        onStart?.();
        document.body.classList.add('dragging');
        setDrag({ card: p.card, plan: p.plan, over: null, x: ev.clientX, y: ev.clientY });
      }
      ev.preventDefault();
      // Move the ghost directly (no re-render of the whole table on every pixel)…
      if (ghost.current) ghost.current.style.transform = `translate(${ev.clientX}px, ${ev.clientY}px)`;
      // …and re-render only when the place under the pointer changes.
      const over = keyAt(ev.clientX, ev.clientY, p.plan);
      if (over !== p.over) { p.over = over; setDrag((d) => d && { ...d, over }); }
    };
    const end = (ev: PointerEvent) => {
      const p = press.current;
      if (!p || ev.pointerId !== p.id) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      press.current = null;
      if (!p.started) return; // a tap: the click that follows opens the menu as usual
      document.body.classList.remove('dragging');
      setDrag(null);
      // A drag ends with a click on whatever is under the pointer: swallow it.
      const t = Date.now();
      const swallow = (c: MouseEvent) => { if (Date.now() - t < 500) { c.stopPropagation(); c.preventDefault(); } };
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 500);
      if (ev.type === 'pointercancel' || !p.over) return;
      const drops = p.plan.get(p.over) ?? [];
      if (drops.length === 1) drops[0].run();
      else if (drops.length > 1) onChoose(p.card, ev.clientX, ev.clientY);
    };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };

  // Light up every place the card may go (data-dropok), and the one under the pointer (data-dropover).
  // Set straight on the DOM, like the tutorial's glow (Coach.tsx): React doesn't manage these attributes.
  useEffect(() => {
    const clear = () => document.querySelectorAll('[data-dropok], [data-dropover], [data-dragging]').forEach((el) => {
      el.removeAttribute('data-dropok'); el.removeAttribute('data-dropover'); el.removeAttribute('data-dragging');
    });
    clear();
    if (!drag) return;
    for (const key of drag.plan.keys()) elementsFor(key).forEach((el) => el.setAttribute('data-dropok', ''));
    if (drag.over) elementsFor(drag.over).forEach((el) => el.setAttribute('data-dropover', ''));
    // Dim the card where it was (not the ghost, which is a copy with the same uuid).
    document.querySelectorAll(`.card-slot[data-uuid="${CSS.escape(drag.card.uuid)}"]`).forEach((el) => {
      if (!el.closest('.drag-ghost')) el.setAttribute('data-dragging', '');
    });
    return clear;
  });

  const drops = drag?.over ? drag.plan.get(drag.over) ?? [] : [];
  const label = !drag ? '' : drops.length === 1 ? drops[0].label : drops.length > 1 ? 'Choose what to do…' : 'Drop it on a glowing place';
  const ghostEl = drag && (
    <div className="drag-ghost" ref={ghost} style={{ transform: `translate(${drag.x}px, ${drag.y}px)` }}>
      <div className="drag-card"><Card card={drag.card} mine /></div>
      <div className={`drag-label ${drops.length ? 'ok' : ''}`}>{label}</div>
    </div>
  );
  return { grab, ghost: ghostEl, dragging: !!drag };
}
