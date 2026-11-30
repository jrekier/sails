// A single card. With art: the card image. Without (placeholder cards,
// or the image fails to load): a text version with name and stats.
// If `card.def` is missing, the server hid it from us: we draw the back.
import { useState } from 'react';
import type { CardDef, CardView } from '../../shared/types.ts';

const TYPE_LABEL: Record<string, string> = {
  leader: 'Leader', character: 'Character', scheme: 'Scheme', risk: 'Risk', attachment: 'Attachment',
  mercenary: 'Mercenary', event: 'Event', location: 'Location',
};

export function Card({ card, onClick, mine, small, selectable, picked, active }: {
  card: CardView; onClick?: () => void; mine?: boolean; small?: boolean;
  selectable?: boolean; picked?: boolean; active?: boolean;
}) {
  const d = card.def;
  const [broken, setBroken] = useState(false);
  const showArt = d?.image && !broken;
  const classes = ['card', small && 'small', card.engaged && 'engaged', !d && 'back', showArt && 'art',
    card.faceDown && d && 'facedown-known', d?.type, mine === false && 'theirs',
    selectable && 'selectable', picked && 'picked', active && 'dueling'].filter(Boolean).join(' ');

  return (
    <div className="card-slot" data-engaged={card.engaged || undefined}>
      {card.attachments && card.attachments.length > 0 && (
        <div className="attached" title={card.attachments.map((a) => a.def?.name).join(', ')}>
          {card.attachments.map((a) => <span key={a.uuid}>{a.def?.name}</span>)}
        </div>
      )}
      <button className={classes} onClick={onClick} title={d ? `${d.name}${d.title ? ` · ${d.title}` : ''}` : 'Hidden card'}>
        {!d ? <span className="back-mark">⚓</span>
          : showArt ? <img src={d.image} alt={d.name} loading="lazy" draggable={false} onError={() => setBroken(true)} />
          : <TextFace d={d} />}
        {card.faceDown && d && <span className="fd-tag">facedown</span>}
        {card.wounds > 0 && <span className="wounds">{card.wounds}</span>}
      </button>
    </div>
  );
}

function TextFace({ d }: { d: CardDef }) {
  return (
    <>
      <div className="c-name">{d.name}</div>
      <div className="c-type">{TYPE_LABEL[d.type]}{d.cost !== undefined && d.type !== 'character' ? ` · ${d.cost}💰` : ''}</div>
      <Stats d={d} />
      {d.thrust !== undefined && (
        <div className="c-combat"><span title="Riposte">R{d.riposte}</span><span title="Parry">P{d.parry}</span><span title="Thrust">T{d.thrust}</span></div>
      )}
    </>
  );
}

/** Stat line, used on text cards and in the card details menu. */
export function Stats({ d }: { d: CardDef }) {
  const signed = (v: unknown) => (typeof v === 'number' && v >= 0 ? `+${v}` : String(v));
  return (
    <>
      {d.resolve !== undefined && (
        <div className="c-stats">
          <span title="Resolve">♥{d.resolve}</span><span title="Combat">⚔{d.combat}</span>
          <span title="Finesse">✦{d.finesse}</span><span title="Influence">♛{d.influence}</span>
        </div>
      )}
      {d.panache !== undefined && <div className="c-stats"><span>Panache {d.panache}</span><span>Crew {d.crewCap}</span></div>}
      {d.initiative !== undefined && <div className="c-stats"><span>Init {d.initiative}</span><span>Pan {signed(d.panacheMod)}</span></div>}
    </>
  );
}

/** Rules text. The server already stripped every tag except b/i/br/hr. */
export function RulesText({ text }: { text?: string }) {
  if (!text) return null;
  return <p className="rules" dangerouslySetInnerHTML={{ __html: text }} />;
}
