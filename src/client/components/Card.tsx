// A single card. With no artwork yet, it renders the card's text and stats.
// If `card.def` is missing, the server hid it from us: we draw the back.
import type { CardView } from '../../shared/types.ts';

const TYPE_LABEL: Record<string, string> = {
  leader: 'Leader', character: 'Character', scheme: 'Scheme', risk: 'Risk',
  attachment: 'Attachment', mercenary: 'Mercenary', event: 'Event',
};

export function Card({ card, onClick, mine, small }: {
  card: CardView; onClick?: () => void; mine?: boolean; small?: boolean;
}) {
  const d = card.def;
  const classes = ['card', small && 'small', card.engaged && 'engaged', !d && 'back',
    card.faceDown && d && 'facedown-known', d?.type, mine === false && 'theirs'].filter(Boolean).join(' ');

  return (
    <div className="card-slot" data-engaged={card.engaged || undefined}>
      <button className={classes} onClick={onClick} title={d?.text}>
        {!d ? <span className="back-mark">⚓</span> : (
          <>
            <div className="c-name">{d.name}</div>
            <div className="c-type">{TYPE_LABEL[d.type]}{d.cost !== undefined && d.type !== 'character' ? ` · ${d.cost}💰` : ''}</div>
            {d.resolve !== undefined && (
              <div className="c-stats">
                <span title="Resolve">♥{d.resolve}</span><span title="Combat">⚔{d.combat}</span>
                <span title="Finesse">✦{d.finesse}</span><span title="Influence">♛{d.influence}</span>
              </div>
            )}
            {d.panache !== undefined && <div className="c-stats"><span>Panache {d.panache}</span><span>Crew {d.crewCap}</span></div>}
            {d.initiative !== undefined && <div className="c-stats"><span>Init {d.initiative}</span><span>Pan {d.panacheMod! >= 0 ? '+' : ''}{d.panacheMod}</span></div>}
            {d.thrust !== undefined && (
              <div className="c-combat"><span title="Riposte">R{d.riposte}</span><span title="Parry">P{d.parry}</span><span title="Thrust">T{d.thrust}</span></div>
            )}
            {card.faceDown && <div className="c-fd">facedown</div>}
          </>
        )}
        {card.wounds > 0 && <span className="wounds">{card.wounds}</span>}
      </button>
    </div>
  );
}
