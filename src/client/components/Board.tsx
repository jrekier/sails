// ─────────────────────────────────────────────────────────────
// Board: draws the table from the GameView the server sent.
//
// Layout (top → bottom), like sitting at a real table:
//   opponent's piles + Home
//   the City: City Deck, The Docks, The Forums, The Grand Bazaar
//   your Home, your Approach Deck, your hand
//   the PROMPT BAR: whatever the server is asking you right now
//
// Two ways to interact:
//  • When the server asks a question (game.prompt), its buttons appear
//    in the prompt bar, and cards it lets you pick glow. Tapping one
//    selects it instead of opening its menu.
//  • Otherwise, tapping a card opens its menu: first the RULES actions
//    the server says you can take (game.actions), then manual tools.
// ─────────────────────────────────────────────────────────────
import { useEffect, useRef, useState } from 'react';
import { Card, RulesText, Stats } from './Card.tsx';
import {
  LOCATIONS, type AvailableAction, type CardView, type GameAction, type GameView, type PlayerView, type StatName, type ZoneRef,
} from '../../shared/types.ts';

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
  const [picks, setPicks] = useState<string[]>([]); // cards selected for the current prompt

  // A new prompt clears the selection.
  useEffect(() => setPicks([]), [game.prompt?.id]);

  const me = game.players.find((p) => p.id === game.you) ?? game.players[0];
  const opp = game.players.find((p) => p !== me);
  const isMine = (c: CardView) => game.you !== null && c.controller === game.you;
  const selectable = new Set(game.prompt?.select?.uuids ?? []);
  const ownerName = (id: string | null) => game.players.find((p) => p.id === id)?.name;

  /** Tapping a card: pick it for the prompt if the prompt allows, else open its menu. */
  const tap = (where: Where) => (card: CardView) => {
    if (selectable.has(card.uuid)) {
      const max = game.prompt!.select!.max;
      setPicks((cur) => cur.includes(card.uuid) ? cur.filter((u) => u !== card.uuid)
        : max === 1 ? [card.uuid] : cur.length < max ? [...cur, card.uuid] : cur);
      return;
    }
    setPile(null);
    setSelected({ card, where });
  };
  const cardProps = (c: CardView) => ({ selectable: selectable.has(c.uuid), picked: picks.includes(c.uuid), active: game.duel?.active === c.uuid });

  if (!me) return <div className="lobby"><p>Loading…</p></div>;
  const myTurn = game.priority === game.you && game.actions.length > 0;

  return (
    <div className="board">
      <header className="topbar">
        <div className="day">Day {game.day} · <b>{PHASE_LABEL[game.phase]}</b></div>
        {game.priority && <span className="turn">{game.priority === game.you ? 'Your turn' : `${ownerName(game.priority)}'s turn`}</span>}
        <button onClick={() => setShowLog((v) => !v)} className="log-toggle">Log</button>
        <button onClick={onLeave}>Leave</button>
      </header>

      <div className="table">
        {game.winner && <div className="winner">{game.winner === 'draw' ? 'The game is a draw.' : `🏆 ${ownerName(game.winner)} wins!`}</div>}

        {opp ? <PlayerArea p={opp} game={game} mine={false} tap={tap} cardProps={cardProps} onPile={setPile} send={send} />
             : <div className="waiting">Waiting for an opponent to join…<br /><small>Table id: {game.id}</small></div>}

        {game.duel && <DuelPanel game={game} />}

        <section className="city">
          <div className="city-deck">
            <Pile label="City Deck" count={game.cityDeck.length} />
            <Pile label="City discard" count={game.cityDiscard.length} onClick={() => setPile({ title: 'City discard', cards: game.cityDiscard })} />
          </div>
          {game.locations.map((loc) => {
            const theirs = loc.cards.filter((c) => c.controller === opp?.id);
            const city = loc.cards.filter((c) => c.controller === null);
            const mine = loc.cards.filter((c) => c.controller === me.id);
            return (
              <div key={loc.id} className={`location ${loc.controller === me.id ? 'ctl-me' : loc.controller ? 'ctl-opp' : ''}`}>
                <div className="loc-name" style={loc.image ? { backgroundImage: `linear-gradient(rgba(15,28,43,.55), rgba(15,28,43,.9)), url(${loc.image})` } : undefined}>
                  {loc.name}
                  <small>{loc.controller ? `controlled by ${ownerName(loc.controller)}` : 'uncontrolled'}</small>
                  <span className="loc-renown">
                    {game.you && <button onClick={() => send({ type: 'locationRenown', location: loc.id, delta: -1 })}>−</button>}
                    <b title="Renown on this location">★ {loc.renown}</b>
                    {game.you && <button onClick={() => send({ type: 'locationRenown', location: loc.id, delta: 1 })}>+</button>}
                  </span>
                </div>
                <div className="row">{theirs.map((c) => <Card key={c.uuid} card={c} small mine={false} {...cardProps(c)} onClick={() => tap('inPlay')(c)} />)}</div>
                <div className="row city-row">{city.map((c) => <Card key={c.uuid} card={c} small {...cardProps(c)} onClick={() => tap('city')(c)} />)}</div>
                <div className="row">{mine.map((c) => <Card key={c.uuid} card={c} small mine {...cardProps(c)} onClick={() => tap('inPlay')(c)} />)}</div>
              </div>
            );
          })}
        </section>

        <PlayerArea p={me} game={game} mine={game.you === me.id} tap={tap} cardProps={cardProps} onPile={setPile} send={send} />
        <div className="bar-spacer" />
      </div>

      <Log game={game} send={send} open={showLog} />

      <PromptBar game={game} picks={picks} send={send} myTurn={myTurn} setPicks={setPicks} />

      {pile && (
        <div className="overlay" onClick={() => setPile(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <h3>{pile.title} ({pile.cards.length})</h3>
            <div className="row wrap">{pile.cards.map((c) => (
              <Card key={c.uuid} card={c} onClick={() => tap(c.controller === null ? 'city' : 'pile')(c)} />
            ))}</div>
            <button onClick={() => setPile(null)}>Close</button>
          </div>
        </div>
      )}

      {selected && (
        <CardMenu sel={selected} mine={isMine(selected.card)} canAct={game.you !== null}
          actions={game.actions.filter((a) => a.card === selected.card.uuid)}
          send={send} close={() => setSelected(null)} />
      )}
    </div>
  );
}

type CardProps = (c: CardView) => { selectable: boolean; picked: boolean; active: boolean };

function PlayerArea({ p, game, mine, tap, cardProps, onPile, send }: {
  p: PlayerView; game: GameView; mine: boolean; send: Send; cardProps: CardProps;
  tap: (w: Where) => (c: CardView) => void;
  onPile: (x: { title: string; cards: CardView[] }) => void;
}) {
  const z = p.zones;
  return (
    <section className={`player ${mine ? 'me' : 'opp'}`}>
      <div className="player-bar">
        <span className="pname">{p.name}{!p.connected && ' (offline)'}</span>
        {game.firstPlayer === p.id && <span className="badge">First Player</span>}
        <span className="renown">★ Renown {p.renown}</span>
        {mine && <>
          <button onClick={() => send({ type: 'renown', delta: 1 })} title="Manual: gain 1 Renown">+</button>
          <button onClick={() => send({ type: 'renown', delta: -1 })} title="Manual: lose 1 Renown">−</button>
        </>}
      </div>

      <div className="piles">
        <Pile label="Faction Deck" count={z.factionDeck.length} />
        <Pile label="Discard" count={z.discard.length} onClick={() => onPile({ title: `${p.name}'s discard`, cards: z.discard })} />
        <Pile label="Locker" count={z.locker.length} onClick={() => onPile({ title: `${p.name}'s Locker`, cards: z.locker })} />
        {!mine && <Pile label="Approach" count={z.approachDeck.length} />}
        {!mine && <Pile label="Hand" count={z.hand.length} />}
      </div>

      <div className="zone-label">Home</div>
      <div className="row home">{z.home.map((c) => <Card key={c.uuid} card={c} mine={mine} {...cardProps(c)} onClick={() => tap('inPlay')(c)} />)}</div>

      {z.duelingLine.length > 0 && <>
        <div className="zone-label">Dueling line</div>
        <div className="row">{z.duelingLine.map((c) => <Card key={c.uuid} card={c} small mine={mine} {...cardProps(c)} onClick={() => tap('inPlay')(c)} />)}</div>
      </>}

      {mine && <>
        <div className="zone-label">Approach Deck</div>
        <div className="row">{z.approachDeck.map((c) => <Card key={c.uuid} card={c} small mine {...cardProps(c)} onClick={() => tap('approach')(c)} />)}</div>
        <div className="zone-label">Hand ({z.hand.length})</div>
        <div className="row hand">{z.hand.map((c) => <Card key={c.uuid} card={c} mine {...cardProps(c)} onClick={() => tap('hand')(c)} />)}</div>
      </>}
    </section>
  );
}

function Pile({ label, count, onClick }: { label: string; count: number; onClick?: () => void }) {
  return <button className="pile" onClick={onClick} disabled={!onClick}><b>{count}</b><small>{label}</small></button>;
}

/** The server's current question for you, or whose turn it is. */
function PromptBar({ game, picks, send, myTurn, setPicks }: {
  game: GameView; picks: string[]; send: Send; myTurn: boolean; setPicks: (u: string[]) => void;
}) {
  const p = game.prompt;
  if (p) {
    const sel = p.select;
    const toggle = (u: string) => setPicks(picks.includes(u) ? picks.filter((x) => x !== u) : sel?.max === 1 ? [u] : [...picks, u]);
    return (
      <div className="prompt-bar">
        <div className="prompt-title">{p.title}</div>
        {p.text && <RulesText text={p.text} />}
        {p.reveal && <div className="row">{p.reveal.map((c) => (
          <Card key={c.uuid} card={c} picked={picks.includes(c.uuid)} selectable onClick={() => toggle(c.uuid)} />
        ))}</div>}
        {sel && <div className="muted small-print">
          Tap cards to select ({picks.length} selected{sel.min === sel.max ? `, need ${sel.min}` : ''}).
        </div>}
        <div className="prompt-buttons">
          {p.buttons.map((b) => (
            <button key={b.id} className={b.primary ? 'primary' : ''} disabled={b.disabled}
              onClick={() => send({ type: 'respond', promptId: p.id, choice: b.id, uuids: picks })}>{b.label}</button>
          ))}
        </div>
      </div>
    );
  }
  if (myTurn) {
    const general = game.actions.filter((a) => a.card === null);
    return (
      <div className="prompt-bar mine">
        <div className="prompt-title">Your turn: take one action</div>
        <div className="muted small-print">Tap one of your characters, a card in your hand, or a City card to see what you can do.</div>
        <div className="prompt-buttons">
          {general.map((a, i) => <button key={i} onClick={() => send({ type: 'act', action: a.action })}>{a.label}</button>)}
        </div>
      </div>
    );
  }
  if (game.waitingOn || game.priority) {
    const name = game.players.find((x) => x.id === game.priority)?.name;
    return <div className="prompt-bar waiting-bar">{game.waitingOn ?? `${name} is taking an action…`}</div>;
  }
  return null;
}

function DuelPanel({ game }: { game: GameView }) {
  const d = game.duel!;
  const find = (u: string) => [...game.players.flatMap((p) => [...p.zones.home, ...p.zones.duelingLine]), ...game.locations.flatMap((l) => l.cards)].find((c) => c.uuid === u);
  const side = (u: string, role: string) => {
    const c = find(u);
    return (
      <div className={`duelist ${d.active === u ? 'active' : ''}`}>
        <small>{role}</small>
        <b>{c?.def?.name ?? '—'}</b>
        <span>{d.stat} {c?.stats?.[d.stat] ?? '?'} · wounds {c?.wounds ?? 0}/{c?.stats?.resolve ?? '?'}</span>
        <span className="threat">Threat {d.pools[u] ?? 0}</span>
        <small>gambles {d.gambles[u] ?? 0}/{c?.stats?.finesse ?? '?'}</small>
      </div>
    );
  };
  return (
    <section className="duel">
      <div className="duel-title">⚔ Duel {d.round > 0 ? `· round ${d.round}` : '· challenge issued'}</div>
      <div className="duel-sides">{side(d.challenger, 'Challenger')}<span className="vs">vs</span>{side(d.target, 'Target')}</div>
    </section>
  );
}

/** The bottom sheet of things you can do with the tapped card. */
function CardMenu({ sel, mine, canAct, actions, send, close }: {
  sel: Selected; mine: boolean; canAct: boolean; actions: AvailableAction[]; send: Send; close: () => void;
}) {
  const { card, where } = sel;
  const [tools, setTools] = useState(actions.length === 0);
  const go = (a: GameAction) => { send(a); close(); };
  const move = (to: ZoneRef, extra: Partial<Extract<GameAction, { type: 'moveCard' }>> = {}) =>
    go({ type: 'moveCard', uuid: card.uuid, to, ...extra });
  const isCity = card.owner === null;
  const recruited = isCity && card.controller !== null;
  const inPlay = where === 'inPlay' || where === 'city';
  const isChar = card.stats !== undefined;
  const statNames: StatName[] = ['resolve', 'combat', 'finesse', 'influence'];

  return (
    <div className="overlay" onClick={close}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="menu-head">
          {card.def?.image ? <img className="big-art" src={card.def.image} alt={card.def.name} /> : <Card card={card} />}
          <div className="menu-text">
            <h3>{card.def?.name ?? 'Hidden card'}</h3>
            {card.def?.title && <p className="muted"><i>{card.def.title}</i></p>}
            {card.def?.traits && <p className="muted">{card.def.traits.join(' · ')}</p>}
            {card.stats ? (
              <div className="c-stats"><span>♥ {card.stats.resolve}</span><span>⚔ {card.stats.combat}</span><span>✦ {card.stats.finesse}</span><span>♛ {card.stats.influence}</span>{card.wounds > 0 && <span className="wound-text">{card.wounds} wound{card.wounds > 1 ? 's' : ''}</span>}</div>
            ) : card.def && <Stats d={card.def} />}
            {card.def?.thrust !== undefined && <div className="c-stats"><span>Riposte {card.def.riposte}</span><span>Parry {card.def.parry}</span><span>Thrust {card.def.thrust}</span></div>}
            {card.attachments?.length ? <p className="muted">Equipped: {card.attachments.map((a) => a.def?.name).join(', ')}</p> : null}
            <RulesText text={card.def?.text} />
            {card.def?.illustrator && <p className="muted small-print">Art: {card.def.illustrator}</p>}
          </div>
        </div>

        {actions.length > 0 && (
          <div className="menu-actions">
            <div className="group"><span>Actions (uses your turn)</span>
              {actions.map((a, i) => (
                <button key={i} className={a.disabled ? '' : 'primary'} disabled={!!a.disabled} title={a.disabled}
                  onClick={() => go({ type: 'act', action: a.action })}>{a.label}{a.disabled ? ` (${a.disabled})` : ''}</button>
              ))}
            </div>
          </div>
        )}

        {canAct && (
          <>
            <button className="tools-toggle" onClick={() => setTools((v) => !v)}>{tools ? '▾' : '▸'} Manual tools (for card effects)</button>
            {tools && <div className="menu-actions">
              {inPlay && isChar && <div className="group">
                <span>Wounds {card.wounds}</span>
                <button onClick={() => go({ type: 'wound', uuid: card.uuid, delta: 1 })}>+ wound</button>
                <button onClick={() => go({ type: 'wound', uuid: card.uuid, delta: -1 })}>− wound</button>
                {mine && <button onClick={() => go({ type: 'destroy', uuid: card.uuid })}>Destroy</button>}
              </div>}
              {inPlay && isChar && <div className="group"><span>Modify until Dusk</span>
                {statNames.map((s) => (
                  <span key={s} className="mod">
                    {s}{card.mods?.[s] ? ` (${card.mods[s]! > 0 ? '+' : ''}${card.mods[s]})` : ''}
                    <button onClick={() => go({ type: 'statMod', uuid: card.uuid, stat: s, delta: 1 })}>+</button>
                    <button onClick={() => go({ type: 'statMod', uuid: card.uuid, stat: s, delta: -1 })}>−</button>
                  </span>
                ))}
              </div>}
              {(mine || (isCity && !recruited)) && <>
                {inPlay && <div className="group">
                  <button onClick={() => go({ type: 'toggleEngaged', uuid: card.uuid })}>{card.engaged ? 'En garde (ready)' : 'Engage'}</button>
                  <button onClick={() => go({ type: 'flip', uuid: card.uuid })}>{card.faceDown ? 'Reveal' : 'Turn facedown'}</button>
                </div>}
                {isCity && <div className="group">
                  <button onClick={() => go({ type: 'recruit', uuid: card.uuid })}>{recruited ? 'Release control' : 'Take control (no cost)'}</button>
                </div>}
                <div className="group"><span>Move to</span>
                  {(!isCity || recruited) && <button onClick={() => move({ kind: 'player', zone: 'home' })}>Home</button>}
                  {LOCATIONS.map((l) => <button key={l.id} onClick={() => move({ kind: 'location', location: l.id })}>{l.name.replace('The ', '')}</button>)}
                </div>
                {(!isCity || recruited) && <div className="group"><span>Send to</span>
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
              {mine && where === 'hand' && <div className="group"><span>Deck</span>
                <button onClick={() => go({ type: 'draw', count: 1 })}>Draw 1</button>
                <button onClick={() => go({ type: 'shuffle', zone: 'factionDeck' })}>Shuffle deck</button>
              </div>}
              <div className="group"><span>Table</span>
                <button onClick={() => go({ type: 'takeFirstPlayer' })}>Take First Player</button>
                <button onClick={() => { if (confirm('Skip to the next phase? Use only if the game is stuck.')) go({ type: 'nextPhase' }); }}>Skip phase</button>
              </div>
            </div>}
          </>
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
