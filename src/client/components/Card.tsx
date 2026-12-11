// A single card. With art: the card image. Without (placeholder cards,
// or the image fails to load): a text version with name and stats.
// If `card.def` is missing, the server hid it from us: we draw the back.
import { useState, type DragEvent, type MouseEvent, type ReactNode } from 'react';
import type { CardDef, CardView } from '../../shared/types.ts';
import { useChips } from '../phone.ts';
import { Cost, Icon, StatVal, iconizeHtml } from '../icons.tsx';

const TYPE_LABEL: Record<string, string> = {
  leader: 'Leader', character: 'Character', scheme: 'Scheme', risk: 'Risk', attachment: 'Attachment',
  mercenary: 'Mercenary', event: 'Event', location: 'Location',
};

type CardProps = {
  card: CardView; onClick?: (e: MouseEvent) => void; onHover?: (c: CardView | null) => void; draggable?: boolean;
  mine?: boolean; small?: boolean; selectable?: boolean; picked?: boolean; active?: boolean;
  threat?: number; // duel threat on this character
  onTapAttachment?: (a: CardView, e: MouseEvent) => void;                      // click an attachment peeking out
  attachmentProps?: (a: CardView) => { selectable?: boolean; picked?: boolean }; // when a prompt asks for one
  full?: boolean; // always draw the real card, even on a phone
};

export function Card(props: CardProps) {
  // On a phone (phone.ts) every card is drawn as a chip, unless asked for in full.
  const chips = useChips();
  return chips && !props.full ? <Chip {...props} /> : <FullCard {...props} />;
}

function FullCard({ card, onClick, onHover, draggable, mine, small, selectable, picked, active, threat, onTapAttachment, attachmentProps }: CardProps) {
  const d = card.def;
  const [broken, setBroken] = useState(false);
  const showArt = d?.image && !broken;
  const classes = ['card', small && 'small', card.engaged && 'engaged', !d && 'back', showArt && 'art',
    card.faceDown && d && 'facedown-known', d?.type, mine === false && 'theirs',
    selectable && 'selectable', picked && 'picked', active && 'dueling', draggable && 'draggable'].filter(Boolean).join(' ');
  const onDragStart = (e: DragEvent) => { e.dataTransfer.setData('text/card', card.uuid); e.dataTransfer.effectAllowed = 'move'; onHover?.(null); };

  const atts = card.attachments ?? [];
  return (
    <div className="card-slot" data-uuid={card.uuid} data-engaged={card.engaged || undefined} data-attached={atts.length || undefined}
      style={atts.length ? { ['--atts' as string]: atts.length } : undefined}
      onMouseEnter={() => d && onHover?.(card)} onMouseLeave={() => onHover?.(null)}>
      {/* Attachments are tucked behind the character, their top strip peeking out above it,
          like on the table. Each one is its own card: hover it for the close-up, click for its menu. */}
      {atts.map((a, i) => <Attachment key={a.uuid} a={a} i={atts.length - 1 - i} small={small} onHover={onHover}
        onClick={onTapAttachment ? (e) => { e.stopPropagation(); onTapAttachment(a, e); } : undefined} {...attachmentProps?.(a)} />)}
      <button className={classes} onClick={onClick} draggable={draggable} onDragStart={draggable ? onDragStart : undefined}>
        {!d ? <span className="back-mark compass" />
          : showArt ? <img src={d.image} alt={d.name} loading="lazy" draggable={false} onError={() => setBroken(true)} />
          : <TextFace d={d} />}
        {card.faceDown && d && <span className="fd-tag">facedown</span>}
        {card.wounds > 0 && <span className="wounds">{card.wounds}</span>}
      </button>
      {threat !== undefined && threat > 0 && <ThreatPile n={threat} />}
    </div>
  );
}

/** One attachment peeking out from behind its character (`i` = 0 is the nearest). */
function Attachment({ a, i, small, onHover, onClick, selectable, picked }: {
  a: CardView; i: number; small?: boolean; onHover?: (c: CardView | null) => void; onClick?: (e: MouseEvent) => void;
  selectable?: boolean; picked?: boolean;
}) {
  const d = a.def;
  const [broken, setBroken] = useState(false);
  const classes = ['card', 'peek', small && 'small', !d && 'back', d?.image && !broken && 'art', a.engaged && 'peek-engaged',
    selectable && 'selectable', picked && 'picked'].filter(Boolean).join(' ');
  return (
    <button className={classes} data-uuid={a.uuid} style={{ ['--i' as string]: i }} onClick={onClick} title={d?.name}
      onMouseEnter={(e) => { e.stopPropagation(); if (d) onHover?.(a); }} onMouseLeave={(e) => { e.stopPropagation(); onHover?.(null); }}>
      {!d ? null : d.image && !broken
        ? <img src={d.image} alt={d.name} loading="lazy" draggable={false} onError={() => setBroken(true)} />
        : <TextFace d={d} />}
    </button>
  );
}

/**
 * A card as a phone "chip": a strip of art, the name, and the one line of numbers
 * you need at a glance (a character's current stats, a combat card's values,
 * a scheme's Initiative). Everything else is one tap away: the Board opens the
 * full card in a sheet. Engaged cards are dimmed and marked ⟳ instead of turned
 * sideways (a turned chip would need twice the room).
 *
 *   ┌────┬──────────────────┐
 *   │ art│ Terrell Brandt  2│  ← wounds
 *   │    │ [icons] 3 2 1 4 │
 *   └────┴──────────────────┘
 *     + Croc de Lion            ← attachments, each tappable
 */
function Chip({ card, onClick, mine, selectable, picked, active, threat, onTapAttachment, attachmentProps }: CardProps) {
  const d = card.def;
  const [broken, setBroken] = useState(false);
  const classes = ['chip', d?.type, !d && 'back', card.engaged && 'engaged', card.faceDown && d && 'facedown-known',
    mine === false && 'theirs', mine && 'mine', selectable && 'selectable', picked && 'picked', active && 'dueling'].filter(Boolean).join(' ');
  const atts = card.attachments ?? [];
  return (
    <div className="chip-slot" data-uuid={card.uuid}>
      <button className={classes} onClick={onClick}>
        <span className="chip-art">
          {d?.image && !broken ? <img src={d.image} alt="" loading="lazy" draggable={false} onError={() => setBroken(true)} /> : <span className="back-mark compass" />}
        </span>
        <span className="chip-body">
          <span className="chip-name">{d ? d.name : 'Hidden card'}</span>
          {d && <span className="chip-line">{chipLine(card, d)}</span>}
        </span>
        {card.engaged && <span className="chip-engaged" title="engaged">⟳</span>}
        {card.faceDown && d && <span className="chip-fd">facedown</span>}
        {card.wounds > 0 && <span className="chip-wounds" title={`${card.wounds} wounds`}>{card.wounds}</span>}
        {threat !== undefined && threat > 0 && <span className="chip-threat" title={`${threat} threat`}>◆{threat}</span>}
      </button>
      {atts.map((a) => {
        const ap = attachmentProps?.(a) ?? {};
        return (
          <button key={a.uuid} data-uuid={a.uuid} className={['chip-att', a.engaged && 'engaged', ap.selectable && 'selectable', ap.picked && 'picked'].filter(Boolean).join(' ')}
            onClick={onTapAttachment ? (e) => { e.stopPropagation(); onTapAttachment(a, e); } : undefined}>
            + {a.def?.name ?? 'attachment'}{a.engaged ? ' ⟳' : ''}
          </button>
        );
      })}
    </div>
  );
}

/** The one line of numbers a chip shows under the name. */
function chipLine(card: CardView, d: CardDef): ReactNode {
  const s = card.stats;
  if (s || d.resolve !== undefined) {
    const v = (k: 'resolve' | 'combat' | 'finesse' | 'influence') => s?.[k] ?? d[k] ?? '–';
    return <><StatVal stat="combat" value={v('combat')} /> <StatVal stat="finesse" value={v('finesse')} /> <StatVal stat="influence" value={v('influence')} /> <StatVal stat="resolve" value={v('resolve')} /></>;
  }
  if (d.initiative !== undefined) return <><StatVal stat="initiative" value={d.initiative} /> <StatVal stat="panache" value={signed(d.panacheMod)} /></>;
  const cost = d.cost !== undefined ? <Cost n={d.cost} /> : null;
  if (d.thrust !== undefined) return <><StatVal stat="riposte" value={d.riposte} /> <StatVal stat="parry" value={d.parry} /> <StatVal stat="thrust" value={d.thrust} />{cost && <> · {cost}</>}</>;
  return <>{d.type === 'location' ? 'Location' : TYPE_LABEL[d.type]}{cost && <> · {cost}</>}</>;
}

const signed = (v: unknown) => (typeof v === 'number' && v >= 0 ? `+${v}` : String(v));

/**
 * Threat tokens: a little pile of red markers sitting on a duelist.
 * Each token has its own key, so new ones "pop" in when threat arrives.
 */
export function ThreatPile({ n, big }: { n: number; big?: boolean }) {
  if (n <= 0) return null;
  const shown = Math.min(n, 8);
  return (
    <div className={`threat-pile ${big ? 'big' : ''}`} title={`${n} threat`}>
      {Array.from({ length: shown }).map((_, i) => <span key={i} className="threat-token" style={{ ['--i' as string]: i }} />)}
      <b>{n}</b>
    </div>
  );
}

export function TextFace({ d }: { d: CardDef }) {
  return (
    <>
      <div className="c-name">{d.name}</div>
      <div className="c-type">{TYPE_LABEL[d.type]}{d.cost !== undefined && d.type !== 'character' ? <> · <Cost n={d.cost} /></> : null}</div>
      <Stats d={d} />
      {d.thrust !== undefined && (
        <div className="c-combat"><StatVal stat="riposte" value={d.riposte} /><StatVal stat="parry" value={d.parry} /><StatVal stat="thrust" value={d.thrust} /></div>
      )}
    </>
  );
}

/** Stat line, used on text cards and in the card details menu. */
export function Stats({ d }: { d: CardDef }) {
  return (
    <>
      {d.resolve !== undefined && (
        <div className="c-stats">
          <StatVal stat="resolve" value={d.resolve} /><StatVal stat="combat" value={d.combat} />
          <StatVal stat="finesse" value={d.finesse} /><StatVal stat="influence" value={d.influence} />
        </div>
      )}
      {d.panache !== undefined && <div className="c-stats"><StatVal stat="panache" value={d.panache} /><StatVal stat="crew" value={d.crewCap} /></div>}
      {d.initiative !== undefined && <div className="c-stats"><StatVal stat="initiative" value={d.initiative} /><StatVal stat="panache" value={signed(d.panacheMod)} /></div>}
    </>
  );
}

/** Rules text. The server already stripped every tag except b/i/br/hr. */
export function RulesText({ text }: { text?: string }) {
  if (!text) return null;
  return <p className="rules" dangerouslySetInnerHTML={{ __html: iconizeHtml(text) }} />;
}

/**
 * The big preview shown in a fixed spot while hovering a card (like Jigoku).
 * Shows the art (or a large text card) plus what the art can't: current
 * stats, wounds, modifiers, attachments, and the rules text for text cards.
 */
/**
 * Is this card's text automated? Shown under the big preview, so players
 * know when the engine resolves the card and when they apply it by hand.
 */
export function AutoBadge({ card }: { card: CardView }) {
  if (!card.def?.text || !card.auto) return null;
  if (card.auto === 'full') return <div className="auto-badge full" title="The engine resolves this card's text">⚙ Automated</div>;
  if (card.auto === 'partial') return <div className="auto-badge partial" title="Part of the text is resolved by hand">⚙ Automated, except {card.manual}</div>;
  return <div className="auto-badge none" title="Resolve this card's text with the manual tools">✋ Resolve this card by hand</div>;
}

export function Preview({ card }: { card: CardView }) {
  const d = card.def!;
  const [broken, setBroken] = useState(false);
  return (
    <div className="preview">
      {d.image && !broken
        ? <img src={d.image} alt={d.name} onError={() => setBroken(true)} />
        : <div className="preview-text card"><TextFace d={d} /><RulesText text={d.text} /></div>}
      <AutoBadge card={card} />
      {(card.stats || card.wounds > 0 || card.attachments?.length || card.engaged) && (
        <div className="preview-info">
          {card.stats && <span className="pi-stats"><StatVal stat="resolve" value={card.stats.resolve} /> <StatVal stat="combat" value={card.stats.combat} /> <StatVal stat="finesse" value={card.stats.finesse} /> <StatVal stat="influence" value={card.stats.influence} /></span>}
          {card.wounds > 0 && <span className="pi-wounds">{card.wounds} wound{card.wounds > 1 ? 's' : ''}</span>}
          {card.engaged && <span>engaged</span>}
          {card.attachments?.map((a) => <span key={a.uuid}>+ {a.def?.name}</span>)}
        </div>
      )}
    </div>
  );
}
