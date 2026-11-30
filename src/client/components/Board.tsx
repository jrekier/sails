// ─────────────────────────────────────────────────────────────
// Board: draws the table from the GameView the server sent.
//
// Layout, modeled on a real table (and on Jigoku's online board):
//
//  ┌─────────┬──────────────────────────────────────┬──────────┐
//  │ sidebar │ opponent mat (mirrored: they face you) │  phase   │
//  │ players │ City: deck · Docks · Forums · Bazaar   │  panel   │
//  │ Day/phase│ your mat: Approach · HOME · Faction…  │ ──────── │
//  │ tracker │          your hand (fanned)            │ log/chat │
//  └─────────┴──────────────────────────────────────┴──────────┘
//
// Per the Learn to Play guide: Approach Deck to the LEFT of Home,
// Faction Deck to the RIGHT, City locations in a line beside the City Deck.
//
// Interaction:
//  • When the server asks a question (game.prompt), the phase panel shows
//    it, and the cards it lets you pick glow; tapping them selects them.
//  • Otherwise tapping a card opens its menu: the RULES actions the
//    server allows (game.actions), then manual tools.
// ─────────────────────────────────────────────────────────────
import { useEffect, useRef, useState } from 'react';
import { Card, RulesText, Stats } from './Card.tsx';
import {
  LOCATIONS, PHASES, type AvailableAction, type CardView, type GameAction, type GameView, type LocationView,
  type PlayerView, type StatName, type ZoneRef,
} from '../../shared/types.ts';

type Send = (a: GameAction) => void;
type Where = 'hand' | 'approach' | 'inPlay' | 'pile' | 'city';
interface Selected { card: CardView; where: Where }
type Tap = (w: Where) => (c: CardView) => void;
type CardProps = (c: CardView) => { selectable: boolean; picked: boolean; active: boolean };

const PHASE_LABEL: Record<string, string> = {
  setup: 'Waiting for an opponent', dawn: 'Dawn', planning: 'Planning', highDrama: 'High Drama',
  plunder: 'Plunder', dusk: 'Dusk', finished: 'Game over',
};

export function Board({ game, send, onLeave }: { game: GameView; send: Send; onLeave: () => void }) {
  const [selected, setSelected] = useState<Selected | null>(null);
  const [pile, setPile] = useState<{ title: string; cards: CardView[] } | null>(null);
  const [showLog, setShowLog] = useState(false);
  const [approachOpen, setApproachOpen] = useState(false);
  const [picks, setPicks] = useState<string[]>([]);

  const me = game.players.find((p) => p.id === game.you) ?? game.players[0];
  const opp = game.players.find((p) => p !== me);
  const selectable = new Set(game.prompt?.select?.uuids ?? []);

  // A new prompt clears the selection; if it wants Approach cards, open that drawer.
  useEffect(() => {
    setPicks([]);
    const wantsApproach = me?.zones.approachDeck.some((c) => selectable.has(c.uuid));
    if (wantsApproach) setApproachOpen(true);
    else if (game.prompt) setApproachOpen(false);
  }, [game.prompt?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const tap: Tap = (where) => (card) => {
    if (selectable.has(card.uuid)) {
      const max = game.prompt!.select!.max;
      setPicks((cur) => cur.includes(card.uuid) ? cur.filter((u) => u !== card.uuid)
        : max === 1 ? [card.uuid] : cur.length < max ? [...cur, card.uuid] : cur);
      return;
    }
    setPile(null);
    setSelected({ card, where });
  };
  const cardProps: CardProps = (c) => ({ selectable: selectable.has(c.uuid), picked: picks.includes(c.uuid), active: game.duel?.active === c.uuid });

  if (!me) return <div className="lobby"><p>Loading…</p></div>;

  return (
    <div className="table-root">
      <Sidebar game={game} me={me} opp={opp} send={send} onLeave={onLeave} onLog={() => setShowLog((v) => !v)} />

      <main className="felt">
        {opp ? (
          <Mat p={opp} game={game} mine={false} tap={tap} cardProps={cardProps} onPile={setPile} />
        ) : (
          <div className="mat empty-mat">Waiting for an opponent to join…<small>Table {game.id}</small></div>
        )}

        <section className="city-line">
          <Slot label="City Deck" count={game.cityDeck.length} back />
          {game.locations.map((loc) => (
            <LocationMat key={loc.id} loc={loc} game={game} me={me} opp={opp} tap={tap} cardProps={cardProps} send={send} />
          ))}
          <Slot label="City Discard" count={game.cityDiscard.length} top={game.cityDiscard[game.cityDiscard.length - 1]}
            onClick={() => setPile({ title: 'City discard', cards: game.cityDiscard })} />
        </section>

        <Mat p={me} game={game} mine={game.you === me.id} tap={tap} cardProps={cardProps} onPile={setPile}
          onApproach={() => setApproachOpen((v) => !v)} />

        {game.you === me.id && (
          <>
            {approachOpen && (
              <div className="drawer">
                <div className="drawer-head">
                  <span>Approach Deck ({me.zones.approachDeck.length})</span>
                  <button onClick={() => setApproachOpen(false)}>Hide</button>
                </div>
                <div className="drawer-cards">
                  {me.zones.approachDeck.map((c) => <Card key={c.uuid} card={c} mine {...cardProps(c)} onClick={() => tap('approach')(c)} />)}
                </div>
              </div>
            )}
            <div className="hand-dock">
              <div className="hand-label">Hand ({me.zones.hand.length})</div>
              <div className="hand-fan">
                {me.zones.hand.map((c) => <Card key={c.uuid} card={c} mine {...cardProps(c)} onClick={() => tap('hand')(c)} />)}
              </div>
            </div>
          </>
        )}
      </main>

      <aside className={`right-col ${showLog ? 'log-open' : ''}`}>
        <PhasePanel game={game} picks={picks} setPicks={setPicks} send={send} />
        <Log game={game} send={send} />
      </aside>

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
        <CardMenu sel={selected} mine={game.you !== null && selected.card.controller === game.you} canAct={game.you !== null}
          actions={game.actions.filter((a) => a.card === selected.card.uuid)}
          send={send} close={() => setSelected(null)} />
      )}
    </div>
  );
}

// ── Sidebar: player plaques + Day/phase tracker ──────────────

function Sidebar({ game, me, opp, send, onLeave, onLog }: {
  game: GameView; me: PlayerView; opp?: PlayerView; send: Send; onLeave: () => void; onLog: () => void;
}) {
  return (
    <nav className="sidebar">
      <div className="brand">Five Sails <small>Online</small></div>
      {opp && <Plaque p={opp} game={game} mine={false} send={send} />}
      <div className="tracker">
        <div className="days">
          {[1, 2, 3, 4, 5].map((d) => <span key={d} className={d === game.day ? 'now' : d < game.day ? 'past' : ''}>{d}</span>)}
        </div>
        <div className="tracker-label">Day {game.day} of 5</div>
        <ol className="phases">
          {PHASES.map((ph) => <li key={ph} className={game.phase === ph ? 'now' : ''}>{PHASE_LABEL[ph]}</li>)}
        </ol>
        {game.priority && <div className={`turn-chip ${game.priority === game.you ? 'mine' : ''}`}>
          {game.priority === game.you ? 'Your turn' : `${game.players.find((p) => p.id === game.priority)?.name}'s turn`}
        </div>}
      </div>
      <Plaque p={me} game={game} mine={game.you === me.id} send={send} />
      <div className="side-buttons">
        <button className="log-toggle" onClick={onLog}>Log</button>
        <button onClick={onLeave}>Leave</button>
      </div>
    </nav>
  );
}

function Plaque({ p, game, mine, send }: { p: PlayerView; game: GameView; mine: boolean; send: Send }) {
  const leader = p.zones.home.find((c) => c.def?.type === 'leader')
    ?? game.locations.flatMap((l) => l.cards).find((c) => c.controller === p.id && c.def?.type === 'leader');
  const crew = [...p.zones.home, ...game.locations.flatMap((l) => l.cards)]
    .filter((c) => c.controller === p.id && c.stats && !c.def?.keywords?.includes('Brute')).length;
  return (
    <div className={`plaque ${mine ? 'me' : 'opp'}`}>
      <div className="plaque-name">
        <span className={`dot ${p.connected ? 'on' : ''}`} />
        {p.name}
        {game.firstPlayer === p.id && <span className="fp-token" title="First Player">⚓</span>}
      </div>
      {leader?.def && <div className="plaque-faction">{leader.def.faction} · {leader.def.name}</div>}
      <div className="counters">
        <div className="counter renown" title="Renown (7 wins)">
          <span className="coin">★</span><b>{p.renown}</b>
          {mine && <span className="adj">
            <button onClick={() => send({ type: 'renown', delta: 1 })}>+</button>
            <button onClick={() => send({ type: 'renown', delta: -1 })}>−</button>
          </span>}
        </div>
        <div className="counter" title="Cards in hand"><span className="ico">🂠</span><b>{p.zones.hand.length}</b></div>
        <div className="counter" title="Crew (Leader counts, Brutes don't)"><span className="ico">⚔</span><b>{crew}{leader?.def?.crewCap !== undefined ? `/${leader.def.crewCap}` : ''}</b></div>
      </div>
    </div>
  );
}

// ── Player mat ────────────────────────────────────────────────

function Mat({ p, game, mine, tap, cardProps, onPile, onApproach }: {
  p: PlayerView; game: GameView; mine: boolean; tap: Tap; cardProps: CardProps;
  onPile: (x: { title: string; cards: CardView[] }) => void; onApproach?: () => void;
}) {
  const z = p.zones;
  const topOf = (cards: CardView[]) => cards[cards.length - 1];
  const approach = <Slot label="Approach Deck" count={z.approachDeck.length} back onClick={mine ? onApproach : undefined} />;
  const piles = (
    <>
      <Slot label="Faction Deck" count={z.factionDeck.length} back />
      <Slot label="Discard" count={z.discard.length} top={topOf(z.discard)} onClick={() => onPile({ title: `${p.name}'s discard`, cards: z.discard })} />
      <Slot label="The Locker" count={z.locker.length} top={topOf(z.locker)} onClick={() => onPile({ title: `${p.name}'s Locker`, cards: z.locker })} />
    </>
  );
  const home = (
    <div className="home-area">
      <div className="mat-title">{p.name}'s Home</div>
      <div className="home-cards">
        {z.home.map((c) => <Card key={c.uuid} card={c} mine={mine} {...cardProps(c)} onClick={() => tap('inPlay')(c)} />)}
        {z.home.length === 0 && <span className="slot-hint">Home</span>}
      </div>
      {z.duelingLine.length > 0 && (
        <div className="dueling-line">
          <span>Dueling line</span>
          {z.duelingLine.map((c) => <Card key={c.uuid} card={c} small mine={mine} {...cardProps(c)} onClick={() => tap('inPlay')(c)} />)}
        </div>
      )}
    </div>
  );
  // The opponent sits across the table, so their mat is mirrored.
  return (
    <section className={`mat ${mine ? 'me' : 'opp'} ${game.priority === p.id ? 'acting' : ''}`}>
      {mine ? <>{approach}{home}{piles}</> : <>{piles}{home}{approach}</>}
    </section>
  );
}

/** A printed slot on the mat: deck / pile, with count. */
function Slot({ label, count, back, top, onClick }: { label: string; count: number; back?: boolean; top?: CardView; onClick?: () => void }) {
  return (
    <button className={`slot ${count ? 'filled' : ''}`} onClick={onClick} disabled={!onClick} title={label}>
      {count > 0 && (back
        ? <span className="slot-back"><span className="back-mark">⚓</span></span>
        : top?.def?.image ? <img src={top.def.image} alt="" className="slot-top" /> : <span className="slot-back face" />)}
      <span className="slot-label">{label}</span>
      {count > 0 && <span className="slot-count">{count}</span>}
    </button>
  );
}

// ── City locations ────────────────────────────────────────────

function LocationMat({ loc, game, me, opp, tap, cardProps, send }: {
  loc: LocationView; game: GameView; me: PlayerView; opp?: PlayerView; tap: Tap; cardProps: CardProps; send: Send;
}) {
  const theirs = loc.cards.filter((c) => c.controller === opp?.id);
  const city = loc.cards.filter((c) => c.controller === null);
  const mine = loc.cards.filter((c) => c.controller === me.id);
  const ctl = loc.controller === me.id ? 'ctl-me' : loc.controller ? 'ctl-opp' : '';
  const who = game.players.find((p) => p.id === loc.controller)?.name;
  return (
    <div className={`location ${ctl}`}>
      {loc.image && <div className="loc-art" style={{ backgroundImage: `url(${loc.image})` }} />}
      <div className="loc-row theirs">{theirs.map((c) => <Card key={c.uuid} card={c} small mine={false} {...cardProps(c)} onClick={() => tap('inPlay')(c)} />)}</div>
      <div className="loc-banner">
        <span className="loc-name">{loc.name}</span>
        <span className="loc-ctl">{who ? `⚑ ${who}` : 'uncontrolled'}</span>
        <span className="loc-renown" title="Renown on this location">
          {game.you && <button onClick={() => send({ type: 'locationRenown', location: loc.id, delta: -1 })}>−</button>}
          {Array.from({ length: Math.min(loc.renown, 6) }).map((_, i) => <span key={i} className="coin">★</span>)}
          {loc.renown === 0 && <span className="no-renown">no Renown</span>}
          {loc.renown > 6 && <b>×{loc.renown}</b>}
          {game.you && <button onClick={() => send({ type: 'locationRenown', location: loc.id, delta: 1 })}>+</button>}
        </span>
      </div>
      <div className="loc-row city">{city.map((c) => <Card key={c.uuid} card={c} small {...cardProps(c)} onClick={() => tap('city')(c)} />)}</div>
      <div className="loc-row mine">{mine.map((c) => <Card key={c.uuid} card={c} small mine {...cardProps(c)} onClick={() => tap('inPlay')(c)} />)}</div>
    </div>
  );
}

// ── Phase panel: the server's question for you, the duel, or whose turn ──

function PhasePanel({ game, picks, setPicks, send }: { game: GameView; picks: string[]; setPicks: (u: string[]) => void; send: Send }) {
  const p = game.prompt;
  const myTurn = game.priority === game.you && game.actions.length > 0;
  const general = game.actions.filter((a) => a.card === null);
  const name = (id: string | null) => game.players.find((x) => x.id === id)?.name;
  return (
    <section className={`phase-panel ${p || myTurn ? 'asking' : ''}`}>
      <div className="phase-name">{game.winner ? 'Game over' : PHASE_LABEL[game.phase]}</div>
      {game.winner && <div className="phase-sub winner-text">{game.winner === 'draw' ? 'A draw.' : `🏆 ${name(game.winner)} wins!`}</div>}
      {game.duel && <DuelBox game={game} />}
      {p ? (
        <>
          <div className="phase-sub">{p.title}</div>
          {p.text && <RulesText text={p.text} />}
          {p.reveal && <div className="reveal">{p.reveal.map((c) => (
            <Card key={c.uuid} card={c} small selectable picked={picks.includes(c.uuid)}
              onClick={() => setPicks(picks.includes(c.uuid) ? [] : [c.uuid])} />
          ))}</div>}
          {p.select && <div className="pick-count">
            {picks.length} selected{p.select.min === p.select.max ? ` of ${p.select.min}` : ''} · tap glowing cards
          </div>}
          <div className="phase-buttons">
            {p.buttons.map((b) => (
              <button key={b.id} className={b.primary ? 'primary' : ''} disabled={b.disabled}
                onClick={() => send({ type: 'respond', promptId: p.id, choice: b.id, uuids: picks })}>{b.label}</button>
            ))}
          </div>
        </>
      ) : myTurn ? (
        <>
          <div className="phase-sub">Your action</div>
          <p className="muted">Tap one of your characters, a card in your hand, or a City card.</p>
          <div className="phase-buttons">
            {general.map((a, i) => <button key={i} className="primary" onClick={() => send({ type: 'act', action: a.action })}>{a.label}</button>)}
          </div>
        </>
      ) : game.waitingOn ? (
        <div className="phase-sub waiting">{game.waitingOn}</div>
      ) : game.priority ? (
        <div className="phase-sub waiting">{name(game.priority)} is choosing an action…</div>
      ) : !game.winner && game.phase === 'setup' ? (
        <div className="phase-sub waiting">Share this page with a friend to start.</div>
      ) : null}
    </section>
  );
}

function DuelBox({ game }: { game: GameView }) {
  const d = game.duel!;
  const all = [...game.players.flatMap((p) => [...p.zones.home, ...p.zones.duelingLine]), ...game.locations.flatMap((l) => l.cards)];
  const find = (u: string) => all.find((c) => c.uuid === u);
  const side = (u: string, role: string) => {
    const c = find(u);
    return (
      <div className={`duelist ${d.active === u ? 'active' : ''}`}>
        <small>{role}</small>
        <b>{c?.def?.name ?? '—'}</b>
        <span>{d.stat} {c?.stats?.[d.stat] ?? '?'} · ♥ {c?.wounds ?? 0}/{c?.stats?.resolve ?? '?'}</span>
        <span className="threat">{'◆'.repeat(Math.min(d.pools[u] ?? 0, 8))}{(d.pools[u] ?? 0) === 0 ? '—' : ''} <small>threat {d.pools[u] ?? 0}</small></span>
        <small>gambles {d.gambles[u] ?? 0}/{c?.stats?.finesse ?? '?'}</small>
      </div>
    );
  };
  return (
    <div className="duel-box">
      <div className="duel-title">⚔ Duel {d.round > 0 ? `· round ${d.round}` : '· challenge!'}</div>
      <div className="duel-sides">{side(d.challenger, 'Challenger')}{side(d.target, 'Target')}</div>
    </div>
  );
}

// ── Card menu ─────────────────────────────────────────────────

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

function Log({ game, send }: { game: GameView; send: Send }) {
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null);
  // Braces matter: an effect must return nothing (or a cleanup function).
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [game.log.length]);
  return (
    <section className="log">
      <div className="log-lines">
        {game.log.map((l, i) => <div key={i} className={`${l.kind} ${l.text.startsWith('──') ? 'divider' : ''}`}>{l.text}</div>)}
        <div ref={end} />
      </div>
      {game.you && (
        <form onSubmit={(e) => { e.preventDefault(); if (text.trim()) send({ type: 'chat', text }); setText(''); }}>
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Chat…" />
        </form>
      )}
    </section>
  );
}
