// ─────────────────────────────────────────────────────────────
// The duel arena: shown over the City while a duel is on.
//
//   ┌──────────── ⚔ Duel at The Forums · Round 3 · Combat ──────────┐
//   │  [challenger card]     last exchange       [target card]        │
//   │   threat tokens        R 1 · P 0 · T 2       threat tokens       │
//   │   stats · gambles      → 2 wounds            stats · gambles     │
//   │   played cards ▸▸▸                          played cards ▸▸▸     │
//   └────────────────────────────────────────────────────────────────┘
//
// Everything here comes from game.duel (sent by the server); the arena
// only draws it. Hovering any card shows the big preview, as on the board.
// ─────────────────────────────────────────────────────────────
import { Card, ThreatPile } from './Card.tsx';
import type { CardView, DuelExchange, GameView } from '../../shared/types.ts';
import { Icon, locIcon, StatVal } from '../icons.tsx';

type Hover = (c: CardView | null) => void;

/** Every card the viewer can currently see, by uuid (duelists may have been destroyed: check The Locker too). */
function lookup(game: GameView) {
  const all = new Map<string, CardView>();
  for (const p of game.players) for (const zone of Object.values(p.zones)) for (const c of zone) all.set(c.uuid, c);
  for (const l of game.locations) for (const c of l.cards) all.set(c.uuid, c);
  return all;
}

export function DuelArena({ game, onHover, onMinimize }: { game: GameView; onHover: Hover; onMinimize: () => void }) {
  const d = game.duel!;
  const cards = lookup(game);
  const loc = game.locations.find((l) => l.id === d.location);
  const last = d.history[d.history.length - 1];
  const nameOf = (u: string | null) => (u ? cards.get(u)?.def?.name ?? '—' : '—');

  return (
    <section className="arena" data-stage={d.stage} data-tut="ui:arena" data-drop="answer">
      <header className="arena-head">
        <span className="arena-title">⚔ Duel{loc ? <> at {locIcon(loc.name) && <Icon name={locIcon(loc.name)!} />}{loc.name}</> : ''}</span>
        <span className="arena-meta">{d.round > 0 ? `Round ${d.round}` : 'Challenge issued'} · {d.stat}</span>
        <button className="arena-min" onClick={onMinimize} title="Hide the arena (the duel continues)">–</button>
      </header>
      <div className="arena-body">
        <Duelist game={game} uuid={d.challenger} role="Challenger" cards={cards} onHover={onHover} />
        <div className="arena-center">
          <div className={`swords ${d.stage === 'resolve' ? 'clash' : ''}`}>⚔</div>
          {d.stage === 'response' && <div className="exchange quiet">Waiting for {nameOf(d.target)} to answer…</div>}
          {d.played && d.stage === 'resolve' && (
            <div className="exchange pending">
              <small>{nameOf(d.active)} plays</small>
              <Card card={cards.get(d.played.uuid) ?? { uuid: d.played.uuid, owner: null, controller: null, faceDown: false, engaged: false, wounds: 0 }}
                small onHover={onHover} />
              <Values r={d.played.riposte} p={d.played.parry} t={d.played.thrust} lethal={d.played.lethal} />
            </div>
          )}
          {last && d.stage !== 'resolve' && <Exchange key={d.history.length} x={last} name={nameOf(last.by)} card={last.card ? cards.get(last.card) : undefined} onHover={onHover} />}
          {d.active && d.stage === 'round' && <div className="turn-note">{nameOf(d.active)} to play</div>}
        </div>
        <Duelist game={game} uuid={d.target} role="Target" cards={cards} onHover={onHover} />
      </div>
    </section>
  );
}

function Duelist({ game, uuid, role, cards, onHover }: { game: GameView; uuid: string; role: string; cards: Map<string, CardView>; onHover: Hover }) {
  const d = game.duel!;
  const c = cards.get(uuid);
  const owner = game.players.find((p) => p.id === c?.controller || p.zones.locker.some((x) => x.uuid === uuid));
  const destroyed = !!owner?.zones.locker.some((x) => x.uuid === uuid) || !!owner?.zones.discard.some((x) => x.uuid === uuid);
  const played = owner?.zones.duelingLine ?? [];
  const finesse = c?.stats?.finesse ?? 0;
  const used = d.gambles[uuid] ?? 0;
  const mine = c?.controller === game.you;
  return (
    <div className={`duelist-big ${d.active === uuid ? 'active' : ''} ${destroyed ? 'destroyed' : ''} ${mine ? 'mine' : 'theirs'}`}>
      <div className="role">{role}{owner ? ` · ${owner.name}` : ''}</div>
      <div className="portrait">
        {c && <Card card={{ ...c, engaged: false }} onHover={onHover} />}
        <ThreatPile n={d.pools[uuid] ?? 0} big />
        {destroyed && <div className="destroyed-tag">Destroyed</div>}
      </div>
      <div className="duelist-name">{c?.def?.name ?? '—'}</div>
      <div className="duelist-stats">
        <StatVal stat={d.stat} value={c?.stats?.[d.stat] ?? '?'} />
        <span title="Wounds / Resolve" className={`stat ${c && c.wounds ? 'hurt' : ''}`}><Icon name="resolve" title={false} />{c?.wounds ?? 0}/{c?.stats?.resolve ?? '?'}</span>
        <span title={`Gambles used: ${used} of ${finesse} (Finesse)`} className="pips">
          {Array.from({ length: finesse }).map((_, i) => <i key={i} className={i < used ? 'used' : ''} />)}
        </span>
      </div>
      {played.length > 0 && (
        <div className="played-line">
          {played.map((x) => (
            <div key={x.uuid} className={`played ${d.gambled.includes(x.uuid) ? 'gambled' : ''}`}>
              <Card card={{ ...x, engaged: false }} small onHover={onHover} />
              {d.gambled.includes(x.uuid) && <span className="gamble-tag">gambled</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Values({ r, p, t, lethal }: { r: number; p: number; t: number; lethal?: boolean }) {
  return (
    <div className="values">
      <span className="v riposte" title="Riposte: send your threat back"><Icon name="riposte" title={false} /> {r}</span>
      <span className="v parry" title="Parry: remove your threat"><Icon name="parry" title={false} /> {p}</span>
      <span className="v thrust" title="Thrust: add threat to the adversary"><Icon name="thrust" title={false} /> {t}</span>
      {lethal && <span className="v lethal" title="Lethal: ignores Restricted Hostilities">☠</span>}
    </div>
  );
}

/** The last round's result, animated in (the key changes each round). */
function Exchange({ x, name, card, onHover }: { x: DuelExchange; name: string; card?: CardView; onHover: Hover }) {
  return (
    <div className="exchange">
      <small>Round {x.round} · {name}{x.card ? (x.gambled ? ' gambled' : ' played') : ' played nothing'}</small>
      {card && <Card card={{ ...card, engaged: false }} small onHover={onHover} />}
      {x.card && <Values r={x.riposte} p={x.parry} t={x.thrust} lethal={x.lethal} />}
      <div className={`result ${x.wounds ? 'hit' : 'safe'}`}>{x.wounds ? `${x.wounds} wound${x.wounds > 1 ? 's' : ''}` : 'no wounds'}</div>
    </div>
  );
}
