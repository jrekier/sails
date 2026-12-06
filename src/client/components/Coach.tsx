// ─────────────────────────────────────────────────────────────
// Coach: the tutorial's guide panel (server side: src/server/tutorial.ts).
//
// The server decides everything: which step we're on, its text, and what
// should glow. This component only draws it, and sends "Next" / "Skip"
// as ordinary game actions ({ type: 'tutorial' }), so they are checked
// and saved like any other action.
//
// Glowing: the step lists keys (card uuids, location ids, 'ui:hand'…).
// Elements on the table carry matching attributes (data-uuid on cards,
// data-tut on places), and we mark them with data-tutglow. We set that
// attribute directly on the DOM after each render, rather than threading
// a prop through every component: React doesn't manage data-tutglow, so
// it never removes it, and styles.css draws the glow.
// ─────────────────────────────────────────────────────────────
import { useEffect, useState } from 'react';
import { RulesText } from './Card.tsx';
import type { GameAction, TutorialView } from '../../shared/types.ts';

export function Coach({ t, send }: { t: TutorialView; send: (a: GameAction) => void }) {
  // After every render (cards may have re-mounted), mark what this step points at.
  useEffect(() => {
    document.querySelectorAll('[data-tutglow]').forEach((el) => el.removeAttribute('data-tutglow'));
    for (const key of t.glow) {
      const sel = `[data-uuid="${CSS.escape(key)}"], [data-tut="${CSS.escape(key)}"]`;
      document.querySelectorAll(sel).forEach((el) => el.setAttribute('data-tutglow', ''));
    }
  });
  // Leaving the tutorial (or unmounting) clears every mark.
  useEffect(() => () => document.querySelectorAll('[data-tutglow]').forEach((el) => el.removeAttribute('data-tutglow')), []);

  // Phones: the guide can fold down to its title, to see the table. Each new step unfolds it again.
  const [folded, setFolded] = useState(false);
  useEffect(() => setFolded(false), [t.step]);

  const skip = () => {
    if (confirm('Leave the guide? The game goes on as a normal game against the bot.')) send({ type: 'tutorial', cmd: 'skip' });
  };
  return (
    <section className={`coach ${t.next ? 'explain' : t.watching ? 'watching' : 'todo'} ${folded ? 'folded' : ''}`}>
      <div className="coach-head">
        <span className="coach-badge">🎓 {t.lessonTitle}</span>
        <span className="coach-count">{t.step} / {t.total}</span>
        <button className="coach-skip" onClick={skip} title="Leave the guide and play on freely">Skip</button>
        <button className="coach-fold" onClick={() => setFolded(!folded)} title={folded ? 'Show the guide' : 'Fold the guide'}>{folded ? '▴' : '▾'}</button>
      </div>
      <div className="coach-progress"><span style={{ width: `${(100 * t.step) / t.total}%` }} /></div>
      <h3 className="coach-title">{t.title}</h3>
      <RulesText text={t.text} />
      {t.next ? (
        <button className="primary coach-next" onClick={() => send({ type: 'tutorial', cmd: 'next' })}>{t.next}</button>
      ) : t.watching ? (
        <div className="coach-status">⏳ Watching your opponent…</div>
      ) : (
        <div className="coach-status todo">👉 Your move: the glowing cards and buttons.</div>
      )}
    </section>
  );
}
