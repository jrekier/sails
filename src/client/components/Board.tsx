// ─────────────────────────────────────────────────────────────
// Board: draws the table from the GameView the server sent.
//
// Layout (top → bottom), mirroring how you'd sit at a real table:
//   opponent's piles + Home
//   the City: City Deck, The Docks, The Forums, The Grand Bazaar
//   your Home + dueling line, your Approach Deck, your hand
//
// Clicking a card opens a menu. Each menu choice just calls
// send({...action}). The server does the actual work.
// ─────────────────────────────────────────────────────────────
import { useEffect, useRef, useState } from 'react';
import { Card, RulesText, Stats } from './Card.tsx';
import { LOCATIONS, type CardView, type GameAction, type GameView, type PlayerView, type ZoneRef } from '../../shared/types.ts';

type Send = (a: GameAction) => void;
type Where = 'hand' | 'approach' | 'inPlay' | 'pile' | 'city';
interface Selected { card: CardView; where: Where }

const PHASE_LABEL: Record<string, string> = {
  setup: 'Waiting for opponent', dawn: 'Dawn', planning: 'Planning', highDrama: 'High Drama',
  plunder: 'Plunder', dusk: 'Dusk', finished: 'Game over',
};

export function Board({ game, send, onLeave }: { game: GameView; send: Send; onLeave: () => void }) {
  const [selected, setSelected] = useState<Selected | null>(null);
  const [pile, setPile] = useState<{ title: string; cards: CardView[] } | null>(null);
  const [showLog, setShowLog] = useState(false);

  // Seat yourself at the bottom; spectators see player 1 at the bottom.
  const me = game.players.find((p) => p.id === game.you) ?? game.players[0];
  const opp = game.players.find((p) => p !== me);
  const isMine = (c: CardView) => game.you !== null && c.controller === game.you;
  const pick = (where: Where) => (card: CardView) => { setPile(null); setSelected({ card, where }); };
  const ownerName = (id: string | null) => game.players.find((p) => p.id === id)?.name;

  if (!me) return <div className="lobby"><p>Loading…</p></div>;

  return (
    <div className="board">
      <header className="topbar">
        <div className="day">Day {game.day} · <b>{PHASE_LABEL[game.phase]}</b></div>
        {game.you && game.phase !== 'setup' && game.phase !== 'finished' && (
          <button className="primary" onClick={() => send({ type: 'nextPhase' })}>Next phase ▸</button>
        )}
        <button onClick={() => setShowLog((v) => !v)} className="log-toggle">Log</button>
        <button onClick={onLeave}>Leave</button>
      </header>

      <div className="table">
        {opp ? <PlayerArea p={opp} game={game} mine={false} onPick={pick} onPile={setPile} send={send} />
             : <div className="waiting">Waiting for an opponent to join…<br /><small>Table id: {game.id}</small></div>}

        <section className="city">
          <div className="city-deck">
            <Pile label="City Deck" count={game.cityDeck.length} />
            <Pile label="City discard" count={game.cityDiscard.length} onClick={() => setPile({ title: 'City discard', cards: game.cityDiscard })} />
          </div>
          {game.locations.map((loc) => {
            const nextController = () => {
              const ids = [null, ...game.players.map((p) => p.id)];
              send({ type: 'setController', location: loc.id, player: ids[(ids.indexOf(loc.controller) + 1) % ids.length] });
            };
            const theirs = loc.cards.filter((c) => c.controller === opp?.id);
            const city = loc.cards.filter((c) => c.controller === null);
            const mine = loc.cards.filter((c) => c.controller === me.id);
            return (
              <div key={loc.id} className={`location ${loc.controller === me.id ? 'ctl-me' : loc.controller ? 'ctl-opp' : ''}`}>
                <button className="loc-name" onClick={game.you ? nextController : undefined} title="Tap to change control"
                  style={loc.image ? { backgroundImage: `linear-gradient(rgba(15,28,43,.55), rgba(15,28,43,.9)), url(${loc.image})` } : undefined}>
                  {loc.name}
                  <small>{loc.controller ? `controlled by ${ownerName(loc.controller)}` : 'uncontrolled'}</small>
                </button>
                <div className="row">{theirs.map((c) => <Card key={c.uuid} card={c} small mine={false} onClick={() => pick('inPlay')(c)} />)}</div>
                <div className="row city-row">{city.map((c) => <Card key={c.uuid} card={c} small onClick={() => pick('city')(c)} />)}</div>
                <div className="row">{mine.map((c) => <Card key={c.uuid} card={c} small mine onClick={() => pick('inPlay')(c)} />)}</div>
              </div>
            );
          })}
        </section>

        <PlayerArea p={me} game={game} mine={game.you === me.id} onPick={pick} onPile={setPile} send={send} />
      </div>

      <Log game={game} send={send} open={showLog} />

      {pile && (
        <div className="overlay" onClick={() => setPile(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <h3>{pile.title} ({pile.cards.length})</h3>
            <div className="row wrap">{pile.cards.map((c) => (
              <Card key={c.uuid} card={c} onClick={() => pick(c.controller === null ? 'city' : 'pile')(c)} />
            ))}</div>
            <button onClick={() => setPile(null)}>Close</button>
          </div>
        </div>
      )}

      {selected && (
        <CardMenu sel={selected} mine={isMine(selected.card)} canAct={game.you !== null}
          send={send} close={() => setSelected(null)} />
      )}
    </div>
  );
}

function PlayerArea({ p, game, mine, onPick, onPile, send }: {
  p: PlayerView; game: GameView; mine: boolean; send: Send;
  onPick: (w: Where) => (c: CardView) => void;
  onPile: (x: { title: string; cards: CardView[] }) => void;
}) {
  const z = p.zones;
  const leader = z.home.find((c) => c.def?.type === 'leader');
  return (
    <section className={`player ${mine ? 'me' : 'opp'}`}>
      <div className="player-bar">
        <span className="pname">{p.name}{!p.connected && ' (offline)'}</span>
        {game.firstPlayer === p.id && <span className="badge">First Player</span>}
        <span className="renown">Renown {p.renown}</span>
        {mine && <>
          <button onClick={() => send({ type: 'renown', delta: 1 })}>+</button>
          <button onClick={() => send({ type: 'renown', delta: -1 })}>−</button>
          {game.firstPlayer !== p.id && <button onClick={() => send({ type: 'takeFirstPlayer' })}>Take first player</button>}
        </>}
      </div>

      <div className="piles">
        <Pile label="Faction Deck" count={z.factionDeck.length} />
        {mine && <>
          <button onClick={() => send({ type: 'draw', count: 1 })}>Draw 1</button>
          {typeof leader?.def?.panache === 'number' && <button onClick={() => send({ type: 'draw', count: leader.def!.panache as number })}>Draw {leader.def.panache}</button>}
          <button onClick={() => send({ type: 'shuffle', zone: 'factionDeck' })}>Shuffle</button>
        </>}
        <Pile label="Discard" count={z.discard.length} onClick={() => onPile({ title: `${p.name}'s discard`, cards: z.discard })} />
        <Pile label="Locker" count={z.locker.length} onClick={() => onPile({ title: `${p.name}'s Locker`, cards: z.locker })} />
        {!mine && <Pile label="Approach" count={z.approachDeck.length} />}
        {!mine && <Pile label="Hand" count={z.hand.length} />}
      </div>

      <div className="zone-label">Home</div>
      <div className="row home">{z.home.map((c) => <Card key={c.uuid} card={c} mine={mine} onClick={() => onPick('inPlay')(c)} />)}</div>

      {z.duelingLine.length > 0 && <>
        <div className="zone-label">Dueling line</div>
        <div className="row">{z.duelingLine.map((c) => <Card key={c.uuid} card={c} small mine={mine} onClick={() => onPick('inPlay')(c)} />)}</div>
      </>}

      {mine && <>
        <div className="zone-label">Approach Deck <small>(pick 1 scheme + 1 character in Planning)</small></div>
        <div className="row">{z.approachDeck.map((c) => <Card key={c.uuid} card={c} small mine onClick={() => onPick('approach')(c)} />)}</div>
        <div className="zone-label">Hand ({z.hand.length})</div>
        <div className="row hand">{z.hand.map((c) => <Card key={c.uuid} card={c} mine onClick={() => onPick('hand')(c)} />)}</div>
      </>}
    </section>
  );
}

function Pile({ label, count, onClick }: { label: string; count: number; onClick?: () => void }) {
  return <button className="pile" onClick={onClick} disabled={!onClick}><b>{count}</b><small>{label}</small></button>;
}

/** The bottom sheet of things you can do with the clicked card. */
function CardMenu({ sel, mine, canAct, send, close }: { sel: Selected; mine: boolean; canAct: boolean; send: Send; close: () => void }) {
  const { card, where } = sel;
  const go = (a: GameAction) => { send(a); close(); };
  const move = (to: ZoneRef, extra: Partial<Extract<GameAction, { type: 'moveCard' }>> = {}) =>
    go({ type: 'moveCard', uuid: card.uuid, to, ...extra });
  const isCity = card.owner === null;
  const recruited = isCity && card.controller !== null;
  const inPlay = where === 'inPlay' || where === 'city';

  return (
    <div className="overlay" onClick={close}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="menu-head">
          {card.def?.image ? <img className="big-art" src={card.def.image} alt={card.def.name} /> : <Card card={card} />}
          <div className="menu-text">
            <h3>{card.def?.name ?? 'Hidden card'}</h3>
            {card.def?.title && <p className="muted"><i>{card.def.title}</i></p>}
            {card.def?.traits && <p className="muted">{card.def.traits.join(' · ')}</p>}
            {card.def && <Stats d={card.def} />}
            {card.def?.thrust !== undefined && <div className="c-stats"><span>Riposte {card.def.riposte}</span><span>Parry {card.def.parry}</span><span>Thrust {card.def.thrust}</span></div>}
            <RulesText text={card.def?.text} />
            {card.def?.illustrator && <p className="muted small-print">Art: {card.def.illustrator}</p>}
          </div>
        </div>

        {canAct && (
          <div className="menu-actions">
            {inPlay && <div className="group">
              <span>Wounds {card.wounds}</span>
              <button onClick={() => go({ type: 'wound', uuid: card.uuid, delta: 1 })}>+ wound</button>
              <button onClick={() => go({ type: 'wound', uuid: card.uuid, delta: -1 })}>− wound</button>
            </div>}

            {(mine || (isCity && !recruited)) && <>
              {where === 'approach' && <div className="group">
                <button className="primary" onClick={() => move({ kind: 'player', zone: 'home' }, { faceDown: true })}>Choose (facedown at Home)</button>
              </div>}

              {inPlay && <div className="group">
                <button onClick={() => go({ type: 'toggleEngaged', uuid: card.uuid })}>{card.engaged ? 'En garde (ready)' : 'Engage'}</button>
                <button onClick={() => go({ type: 'flip', uuid: card.uuid })}>{card.faceDown ? 'Reveal' : 'Turn facedown'}</button>
              </div>}

              {isCity && <div className="group">
                <button onClick={() => go({ type: 'recruit', uuid: card.uuid })}>{recruited ? 'Release' : 'Recruit (Mercenary)'}</button>
              </div>}

              <div className="group"><span>Move to</span>
                {(!isCity || recruited) && <button onClick={() => move({ kind: 'player', zone: 'home' })}>Home</button>}
                {LOCATIONS.map((l) => <button key={l.id} onClick={() => move({ kind: 'location', location: l.id })}>{l.name.replace('The ', '')}</button>)}
              </div>

              {(!isCity || recruited) && <div className="group"><span>Send to</span>
                <button onClick={() => move({ kind: 'player', zone: 'duelingLine' })}>Dueling line</button>
                {!isCity && <button onClick={() => move({ kind: 'player', zone: 'hand' })}>Hand</button>}
                {!isCity && <button onClick={() => move({ kind: 'player', zone: 'discard' })}>Discard</button>}
                <button onClick={() => move({ kind: 'player', zone: 'locker' })}>Locker</button>
                {!isCity && <button onClick={() => move({ kind: 'player', zone: 'factionDeck' }, { position: 'top' })}>Deck top</button>}
                {!isCity && <button onClick={() => move({ kind: 'player', zone: 'factionDeck' }, { position: 'bottom' })}>Deck bottom</button>}
              </div>}

              {isCity && <div className="group"><span>City</span>
                <button onClick={() => move({ kind: 'cityDiscard' })}>City discard</button>
                <button onClick={() => move({ kind: 'cityDeck' }, { position: 'bottom' })}>City Deck bottom</button>
              </div>}
            </>}
          </div>
        )}
        <button onClick={close}>Close</button>
      </div>
    </div>
  );
}

function Log({ game, send, open }: { game: GameView; send: Send; open: boolean }) {
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null);
  // Braces matter: an effect must return nothing (or a cleanup function).
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [game.log.length, open]);
  return (
    <aside className={`log ${open ? 'open' : ''}`}>
      <div className="log-lines">
        {game.log.map((l, i) => <div key={i} className={l.kind}>{l.text}</div>)}
        <div ref={end} />
      </div>
      {game.you && (
        <form onSubmit={(e) => { e.preventDefault(); send({ type: 'chat', text }); setText(''); }}>
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Chat…" />
        </form>
      )}
    </aside>
  );
}
