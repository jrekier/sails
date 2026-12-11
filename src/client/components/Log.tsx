// ─────────────────────────────────────────────────────────────
// The log and the chat (right column, under the phase panel).
//
// The server writes the log as plain sentences, plus hints about what each line is
// (LogEntry in shared/types.ts, written by Game.addLog):
//   • `style: 'section'`  a phase divider ("── Day 1: High Drama ──")  → a heading with a rule
//   • `act`               the start of a High Drama action (or a Raid) → a header: a dot in the player's
//                         color, who acts, a colored badge (Move, Challenge…), and where or whom
//   • `grp`               a line written during that action           → indented under its header
//   • `style: 'round'`    "Round 2: Jean Urbain."                      → a small duel sub-heading
//   • `tone`              losses red, gains green
//   • `combat`, `pressure` numbers drawn as chips (riposte/parry/thrust icons, influence 5 vs 3 ✓) after the first `cut` characters
//   • stand-in glyphs in the text (♥ ✦ ♛ ↩ ⛨ ➹ ⚓) are drawn as the game's icons (icons.tsx)
//   • `quiet`             a line its header already says ("Learner passes."): not drawn
//   • `style: 'end' | 'banner'`  the end of High Drama, the end of the game → a banner
//   • `refs`              card names: highlighted, hover (or tap) to see the card
// This file only arranges and draws them: everything it shows is also in `text`, so an old save
// (or a line without hints) still shows as a plain line.
// ─────────────────────────────────────────────────────────────
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { CardView, GameAction, GameView, LogAct, LogEntry } from '../../shared/types.ts';
import { Icon, iconizeText } from '../icons.tsx';

type CardHandlers = { cards: Record<string, CardView>; onHover?: (c: CardView | null) => void; onCard?: (c: CardView) => void };

/** The badges: what each kind of action is called, and its color (styles.css, `.lg-badge.k-…`). */
const BADGE: Record<LogAct['kind'], string> = {
  move: 'Move', claim: 'Claim', challenge: 'Challenge', recruit: 'Recruit', equip: 'Equip',
  brute: 'Brute', risk: 'Risk', action: 'Action', pass: 'Pass', raid: 'Raid',
};

/** The log cut into what it draws: headings, action groups (a header + its lines), banners and loose lines. */
type Block =
  | { type: 'section'; entry: LogEntry }
  | { type: 'banner'; entry: LogEntry }
  | { type: 'act'; head: LogEntry; lines: LogEntry[] }
  | { type: 'line'; entry: LogEntry };

function blocksOf(log: LogEntry[]): Block[] {
  const out: Block[] = [];
  let open: Extract<Block, { type: 'act' }> | null = null;
  for (const e of log) {
    if (e.act) { open = { type: 'act', head: e, lines: [] }; out.push(open); continue; }
    if (open && e.grp === open.head.grp && e.kind === 'game') { if (!e.quiet) open.lines.push(e); continue; }
    open = e.kind === 'chat' && open ? open : null; // a chat line in the middle of an action doesn't break it
    if (e.style === 'section') out.push({ type: 'section', entry: e });
    else if (e.style === 'banner' || e.style === 'end') out.push({ type: 'banner', entry: e });
    else if (!e.quiet) out.push({ type: 'line', entry: e });
  }
  return out;
}

/**
 * The log panel. Card names are highlighted; hovering one shows the card on the left like any card on the
 * table (`onHover`); without a mouse, tapping one does (`onCard`).
 */
export function Log({ game, send, onSpectatorChat, onHover, onCard }: {
  game: GameView; send: (a: GameAction) => void; onSpectatorChat: (text: string) => void;
  onHover?: (c: CardView | null) => void; onCard?: (c: CardView) => void;
}) {
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null);
  // Braces matter: an effect must return nothing (or a cleanup function).
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [game.log.length]);
  const h: CardHandlers = { cards: game.logCards, onHover, onCard };
  const mine = (player: string) => (game.you ? player === game.you : player === game.players[0]?.id);
  return (
    <section className="log">
      <div className="log-lines">
        {blocksOf(game.log).map((b, i) => {
          switch (b.type) {
            case 'section':
              return <div key={i} className="lg-section"><span>{b.entry.text.replace(/─/g, '').trim().replace(':', ' ·')}</span></div>;
            case 'banner':
              return <div key={i} className={`lg-banner ${b.entry.style}`}><Line entry={b.entry} h={h} /></div>;
            case 'act':
              return (
                <div key={i} className={`lg-act k-${b.head.act!.kind}`}>
                  <ActHead entry={b.head} mine={mine(b.head.act!.player)} h={h} />
                  {b.lines.length > 0 && <div className="lg-lines">{b.lines.map((l, j) => <LineRow key={j} entry={l} h={h} />)}</div>}
                </div>
              );
            case 'line':
              return <LineRow key={i} entry={b.entry} h={h} loose />;
          }
        })}
        <div ref={end} />
      </div>
      {(
        // Players chat through a game action; spectators through their own message (they can't send actions).
        <form onSubmit={(e) => { e.preventDefault(); if (text.trim()) { if (game.you) send({ type: 'chat', text }); else onSpectatorChat(text); } setText(''); }}>
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder={game.you ? 'Chat…' : 'Chat (as a spectator)…'} />
        </form>
      )}
    </section>
  );
}

/** An action's header: ● Kaspar Dietrich [MOVE] → The Forums */
function ActHead({ entry, mine, h }: { entry: LogEntry; mine: boolean; h: CardHandlers }) {
  const a = entry.act!;
  return (
    <div className="lg-head">
      <span className={`lg-dot ${mine ? 'me' : 'opp'}`} />
      <b className="lg-actor">{named(entry, a.actor, h)}</b>
      <span className={`lg-badge k-${a.kind}`}>{BADGE[a.kind]}</span>
      {a.detail && <span className="lg-detail">→ {named(entry, a.detail, h)}</span>}
    </div>
  );
}

/** One line in a group (or on its own): its tone and style as classes. */
function LineRow({ entry, h, loose }: { entry: LogEntry; h: CardHandlers; loose?: boolean }) {
  const auto = entry.text.startsWith('⚙');
  const cls = ['lg-line', entry.kind, entry.tone, entry.style, auto && 'auto', loose && 'loose'].filter(Boolean).join(' ');
  return <div className={cls}><Line entry={entry} h={h} /></div>;
}

/** A line's words (card names highlighted), then its chips. */
function Line({ entry, h }: { entry: LogEntry; h: CardHandlers }) {
  const text = entry.text;
  const c = entry.combat, p = entry.pressure;
  return (
    <>
      <Words entry={entry} upTo={entry.cut ?? text.length} h={h} />
      {c && (
        <span className="lg-chips">
          <span className="lg-chip" title="Riposte: moves your threat onto your adversary"><Icon name="riposte" title={false} /> {c.riposte}</span>
          <span className="lg-chip" title="Parry: removes your threat"><Icon name="parry" title={false} /> {c.parry}</span>
          <span className="lg-chip" title="Thrust: adds threat to your adversary"><Icon name="thrust" title={false} /> {c.thrust}</span>
          {c.lethal && <span className="lg-chip lethal">Lethal</span>}
        </span>
      )}
      {p && (
        <span className="lg-chips">
          <span className={`lg-chip ${p.success ? 'ok' : 'no'}`} title={`${p.stat}: yours vs the best opponent's`}>
            <Icon name={p.stat} title={false} /> {p.mine} vs {p.best} {p.success ? '✓' : '✗'}
          </span>
        </span>
      )}
    </>
  );
}

/** `text` up to `upTo`, with each card name it names (`refs`) as a highlighted, hoverable span. */
function Words({ entry, upTo, h }: { entry: LogEntry; upTo: number; h: CardHandlers }) {
  const text = entry.text.slice(0, upTo);
  if (!entry.refs?.length) return <>{iconizeText(text)}</>;
  const parts: ReactNode[] = [];
  let pos = 0;
  entry.refs.forEach((r, i) => {
    const card = h.cards[r.card];
    if (!card || r.at < pos || r.at + r.len > upTo) return; // not sent (scrolled out of the server's list), or cut off
    if (r.at > pos) parts.push(...iconizeText(text.slice(pos, r.at)));
    parts.push(<CardName key={i} card={card} h={h}>{text.slice(r.at, r.at + r.len)}</CardName>);
    pos = r.at + r.len;
  });
  parts.push(...iconizeText(text.slice(pos)));
  return <>{parts.map((x, i) => <span key={i}>{x}</span>)}</>;
}

/** A name in a header: a card if the line marked it as one, else plain text (a player's name). */
function named(entry: LogEntry, name: string, h: CardHandlers): ReactNode {
  const r = entry.refs?.find((x) => entry.text.slice(x.at, x.at + x.len) === name);
  const card = r && h.cards[r.card];
  return card ? <CardName card={card} h={h}>{name}</CardName> : name;
}

function CardName({ card, h, children }: { card: CardView; h: CardHandlers; children: ReactNode }) {
  return (
    <span className="log-card"
      onMouseEnter={h.onHover && (() => h.onHover!(card))} onMouseLeave={h.onHover && (() => h.onHover!(null))}
      onClick={h.onCard && (() => h.onCard!(card))}>
      {children}
    </span>
  );
}
