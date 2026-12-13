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
import { createContext, useContext, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { Card, Preview, RulesText, Stats } from './Card.tsx';
import { DuelArena } from './Duel.tsx';
import { Coach } from './Coach.tsx';
import { PhoneMode, usePhone } from '../phone.ts';
import { useDrag, type Drop, type DropPlan } from '../drag.tsx';
import { PhoneNotice } from './PhoneNotice.tsx';
import { Log } from './Log.tsx';
import { Icon, Medal, StatVal, locIcon } from '../icons.tsx';
import {
  LOCATIONS, PHASES, type AvailableAction, type CardView, type GameAction, type GameView, type LocationId, type LocationView,
  type PlayerView, type StatName, type ZoneRef,
} from '../../shared/types.ts';

type Send = (a: GameAction) => void;
type Where = 'hand' | 'approach' | 'inPlay' | 'pile' | 'city';
// `reveal`: a card shown only for a choice (not on the table): no actions or manual tools for it.
interface Selected { card: CardView; where: Where; x: number; y: number; reveal?: boolean }
type Tap = (w: Where) => (c: CardView, e?: MouseEvent) => void;
type CardProps = (c: CardView) => {
  selectable: boolean; picked: boolean; active: boolean; onHover: (c: CardView | null) => void; threat?: number;
  draggable: boolean; onGrab: (c: CardView, e: PointerEvent) => void;
  onTapAttachment: (a: CardView, e: MouseEvent) => void; attachmentProps: (a: CardView) => { selectable: boolean; picked: boolean };
};

// Mouse users get hover previews and small popover menus; touch screens get full sheets.
const canHover = typeof window !== 'undefined' && window.matchMedia('(hover: hover) and (pointer: fine)').matches;

export const PHASE_LABEL: Record<string, string> = {
  setup: 'Waiting for an opponent', dawn: 'Dawn', planning: 'Planning', highDrama: 'High Drama',
  plunder: 'Plunder', dusk: 'Dusk', finished: 'Game over',
};

/**
 * The ways out of a table, shared with every part of the board through a context
 * (so they don't have to be passed down by hand):
 *  - leave: back to the lobby; the game keeps going and waits under "Your games";
 *  - end: end the game for good (End game / Cancel / Concede / Remove: see ending.ts),
 *    null for spectators, who just leave.
 */
const Exits = createContext<{ leave: () => void; end: (() => void) | null; endText: string }>({ leave: () => {}, end: null, endText: '' });

export function Board(props: {
  game: GameView; send: Send; onLeave: () => void; onEnd: (() => void) | null; endText: string;
  seats: { id: string; name: string }[] | null; onSwitchSeat: () => void;
  onSpectatorChat: (text: string) => void;
}) {
  return (
    <Exits.Provider value={{ leave: props.onLeave, end: props.onEnd, endText: props.endText }}>
      <BoardInner {...props} />
    </Exits.Provider>
  );
}

/** The two buttons out of a table, for the sidebar and the phone menu. */
function ExitButtons({ spectating, finished }: { spectating: boolean; finished: boolean }) {
  // (When the game is over, the phase panel offers "Clear the table" instead: GameOverButtons.)
  const { leave, end, endText } = useContext(Exits);
  return (
    <>
      <button onClick={leave} title={spectating ? 'Stop watching and go back to the lobby.'
        : 'Back to the lobby. The game keeps going: resume it from "Your games".'}>
        {spectating ? '⟵ Stop watching' : '⟵ Lobby'}
      </button>
      {end && !finished && <button className="end-game" onClick={end}>{endText}</button>}
    </>
  );
}

function BoardInner({ game, send, onLeave, seats, onSwitchSeat, onSpectatorChat }: {
  game: GameView; send: Send; onLeave: () => void;
  seats: { id: string; name: string }[] | null; onSwitchSeat: () => void;
  onSpectatorChat: (text: string) => void;
}) {
  // Spectators (game.you === null) choose whose side of the table is at the bottom.
  const [pov, setPov] = useState<string | null>(null);
  const [selected, setSelected] = useState<Selected | null>(null);
  const [pile, setPile] = useState<{ title: string; cards: CardView[] } | null>(null);
  const [showLog, setShowLog] = useState(false);
  const [approachOpen, setApproachOpen] = useState(false);
  const [picks, setPicks] = useState<string[]>([]);
  const [hover, setHover] = useState<CardView | null>(null);
  const [arenaHidden, setArenaHidden] = useState(false);
  // Phone layout (phone.ts): chips instead of cards, the City in three columns, a dock at the bottom.
  const phone = usePhone();
  const [menuOpen, setMenuOpen] = useState(false);
  const [locSheet, setLocSheet] = useState<LocationId | null>(null);
  // A new duel always opens the arena.
  const duelKey = game.duel ? `${game.duel.challenger}-${game.duel.target}` : null;
  useEffect(() => setArenaHidden(false), [duelKey]);
  // The arena lies over the City. When a question during the duel asks you to tap a card in the City
  // (say, the performer of a Reaction: "Greed: choose your performer"), fold the arena so you can see it,
  // and open it again once that question is answered.
  const arenaAuto = useRef(false);
  useEffect(() => {
    if (!game.duel) { arenaAuto.current = false; return; }
    const inArena = new Set([game.duel.challenger, game.duel.target]);
    const wantsCity = game.locations.some((l) => l.cards.some((c) => !inArena.has(c.uuid) && game.prompt?.select?.uuids.includes(c.uuid)));
    if (wantsCity) { setArenaHidden(true); arenaAuto.current = true; }
    else if (arenaAuto.current) { setArenaHidden(false); arenaAuto.current = false; }
  }, [game.prompt?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const me = game.players.find((p) => p.id === (game.you ?? pov)) ?? game.players[0];
  const opp = game.players.find((p) => p !== me);
  const selectable = new Set(game.prompt?.select?.uuids ?? []);

  // A new prompt clears the selection; if it wants Approach cards, open that drawer.
  // The drawer closes again once that question is answered, even if no new question follows
  // (after Planning comes High Drama, with no prompt, and the open drawer would hide your Home).
  const drawerAuto = useRef(false);
  useEffect(() => {
    setPicks([]);
    const wantsApproach = me?.zones.approachDeck.some((c) => selectable.has(c.uuid));
    if (wantsApproach) { setApproachOpen(true); drawerAuto.current = true; }
    else if (game.prompt || drawerAuto.current) { setApproachOpen(false); drawerAuto.current = false; }
  }, [game.prompt?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Pick or unpick a card the prompt asks for (up to its maximum; with a maximum of 1, a new pick replaces the old). */
  const togglePick = (uuid: string) => {
    const max = game.prompt?.select?.max ?? 1;
    setPicks((cur) => cur.includes(uuid) ? cur.filter((u) => u !== uuid)
      : max === 1 ? [uuid] : cur.length < max ? [...cur, uuid] : cur);
  };
  // Card choices that aren't about the table (cards shown just for this choice, or a long list of options)
  // open in an overlay over the table. "Show table" tucks it away to look at the board, then come back.
  const p = game.prompt;
  const isChoice = !!p && !p.buttons.some((b) => b.id === 'riposte+') && (!!p.reveal?.length || p.buttons.length > 6);
  const [choiceHidden, setChoiceHidden] = useState(false);
  useEffect(() => setChoiceHidden(false), [p?.id]);

  const tap: Tap = (where) => (card, e) => {
    // On a phone a chip is too small to read, so tapping one always opens the full card,
    // and a card the question asks for is picked from there ("Select" in the sheet).
    if (selectable.has(card.uuid) && !phone) { togglePick(card.uuid); return; }
    setPile(null);
    setHover(null);
    setSelected({ card, where, x: e?.clientX ?? 0, y: e?.clientY ?? 0 });
  };
  // ── Dragging (drag.tsx): a card can be dragged wherever one of its legal actions points. ──
  const locOf = (uuid: string) => game.locations.find((l) => l.cards.some((c) => c.uuid === uuid))?.id;
  const inHand = (uuid: string) => !!me?.zones.hand.some((c) => c.uuid === uuid);
  /** Where this card may be dropped, and what each place does. Built only from what the server allows now. */
  const planFor = (card: CardView): DropPlan => {
    const plan: DropPlan = new Map();
    if (game.you === null || phone) return plan;
    const uuid = card.uuid;
    const add = (key: string | undefined, d: Drop) => { if (key) plan.set(key, [...(plan.get(key) ?? []), d]); };
    for (const a of game.actions) {
      if (a.disabled) continue;
      const x = a.action;
      const d = { label: a.label, run: () => send({ type: 'act', action: x }) };
      switch (x.kind) {
        case 'move': if (x.performer === uuid) add(x.to === 'home' ? 'home' : `loc:${x.to}`, d); break;
        case 'claim': if (x.performer === uuid) add(locOf(uuid) && `claim:${locOf(uuid)}`, d); break;      // onto the location card
        case 'challenge': if (x.performer === uuid) add(`card:${x.target}`, d); break;                       // onto their character
        case 'equip': if (x.target === uuid) add(`card:${x.performer}`, d); break;                           // the attachment onto its host
        case 'recruit': if (x.target === uuid) add(locOf(uuid) && `side:${locOf(uuid)}`, d); break;         // the Mercenary onto your side
        case 'playBrute': if (x.target === uuid) add('home', d); break;
        case 'playRisk': case 'useAbility': if (x.target === uuid && inHand(uuid)) add('table', d); break;  // a Risk onto the table
      }
    }
    // A question that wants one card from your hand (a duel's combat card…): drop it on the arena, the question or the table.
    const q = game.prompt;
    const primary = q?.buttons.find((b) => b.primary && !b.disabled);
    if (q?.select && q.select.max === 1 && q.select.uuids.includes(uuid) && inHand(uuid) && primary) {
      const d = { label: primary.label, run: () => send({ type: 'respond', promptId: q.id, choice: primary.id, uuids: [uuid] }) };
      add('answer', d); add('table', d);
    }
    return plan;
  };
  const { grab, ghost } = useDrag({
    planFor,
    onStart: () => { setHover(null); setSelected(null); },
    // Two things to do at the same place (a Risk with two Actions): open the card's menu there.
    onChoose: (card, x, y) => setSelected({ card, where: inHand(card.uuid) ? 'hand' : card.controller === null ? 'city' : 'inPlay', x, y }),
  });
  const cardProps: CardProps = (c) => ({
    selectable: selectable.has(c.uuid), picked: picks.includes(c.uuid), active: game.duel?.active === c.uuid,
    onHover: canHover ? setHover : () => {}, draggable: planFor(c).size > 0, onGrab: grab,
    threat: game.duel && c.uuid in game.duel.pools ? game.duel.pools[c.uuid] : undefined,
    onTapAttachment: (a, e) => tap('inPlay')(a, e),
    attachmentProps: (a) => ({ selectable: selectable.has(a.uuid), picked: picks.includes(a.uuid) }),
  });

  if (!me) return <div className="lobby"><p>Loading…</p></div>;

  // The card sheet (touch) or popover (mouse), shared by both layouts.
  const cardMenu = selected && (
    <CardMenu sel={selected} mine={game.you !== null && selected.card.controller === game.you} canAct={game.you !== null && !selected.reveal}
      manual={!game.tutorial && !selected.reveal}
      actions={selected.reveal ? [] : game.actions.filter((a) => a.card === selected.card.uuid)}
      pick={selectable.has(selected.card.uuid) || (selected.reveal && game.prompt?.select?.uuids.includes(selected.card.uuid))
        ? { picked: picks.includes(selected.card.uuid), toggle: () => togglePick(selected.card.uuid) } : undefined}
      send={send} close={() => setSelected(null)} />
  );
  const pileSheet = pile && (
    <div className="overlay" onClick={() => setPile(null)}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <h3>{pile.title} ({pile.cards.length})</h3>
        <div className="row wrap">{pile.cards.map((c) => (
          <Card key={c.uuid} card={c} onClick={(e) => tap(c.controller === null ? 'city' : 'pile')(c, e)} />
        ))}</div>
        <button onClick={() => setPile(null)}>Close</button>
      </div>
    </div>
  );

  if (phone) {
    // Cards shown only for a choice open their sheet too; picking happens there.
    const inspect = (c: CardView) => { setPile(null); setSelected({ card: c, where: 'pile', x: 0, y: 0, reveal: true }); };
    const sheetLoc = game.locations.find((l) => l.id === locSheet);
    return (
      <PhoneMode.Provider value={true}>
        <div className={`table-root phone ${game.tutorial ? 'with-coach' : ''}`}>
          <PhoneTop game={game} me={me} opp={opp} send={send} onLeave={onLeave} onLog={() => setShowLog(true)}
            menuOpen={menuOpen} setMenuOpen={setMenuOpen}
            onFlip={game.you === null && opp ? () => setPov(opp.id) : null} seats={seats} onSwitchSeat={onSwitchSeat} />

          <main className="ph-felt">
            <PhoneNotice />
            {opp ? <PhoneMat p={opp} game={game} mine={false} tap={tap} cardProps={cardProps} onPile={setPile} />
              : <div className="ph-empty">Waiting for an opponent to join… <small>Table {game.id}</small></div>}
            {game.duel && !arenaHidden && <DuelArena game={game} onHover={() => {}} onMinimize={() => setArenaHidden(true)} />}
            <section className="ph-city">
              {game.locations.map((loc) => (
                <PhoneLocation key={loc.id} loc={loc} game={game} me={me} opp={opp} tap={tap} cardProps={cardProps} onOpen={() => setLocSheet(loc.id)} />
              ))}
            </section>
            <div className="ph-piles ph-citypiles">
              <span className="ph-pile">{game.siege ? 'City (aside)' : 'City Deck'} <b>{game.cityDeck.length}</b></span>
              <button className="ph-pile" onClick={() => setPile({ title: 'City discard', cards: game.cityDiscard })}>City discard <b>{game.cityDiscard.length}</b></button>
            </div>
            <PhoneMat p={me} game={game} mine={game.you === me.id} tap={tap} cardProps={cardProps} onPile={setPile}
              onApproach={() => setApproachOpen((v) => !v)} />
          </main>

          <div className="ph-dock">
            {game.tutorial && <Coach t={game.tutorial} send={send} />}
            <PhasePanel game={game} picks={picks} setPicks={setPicks} send={send} onHover={() => {}} onInspect={inspect}
              arenaHidden={arenaHidden} showArena={() => setArenaHidden(false)}
              choice={isChoice ? { hidden: choiceHidden, show: () => setChoiceHidden(false) } : null} />
            {game.you === me.id && approachOpen && (
              <div className="ph-drawer">
                <div className="drawer-head">
                  <span>Approach Deck ({me.zones.approachDeck.length})</span>
                  <button onClick={() => setApproachOpen(false)}>Hide</button>
                </div>
                <div className="ph-drawer-cards">
                  {me.zones.approachDeck.map((c) => <Card key={c.uuid} card={c} mine {...cardProps(c)} onClick={(e) => tap('approach')(c, e)} />)}
                </div>
              </div>
            )}
            {game.you === me.id && (
              <div className="ph-hand" data-tut="ui:hand">
                <span className="ph-hand-label">Hand<b>{me.zones.hand.length}</b></span>
                {me.zones.hand.map((c) => <Card key={c.uuid} card={c} mine {...cardProps(c)} onClick={(e) => tap('hand')(c, e)} />)}
              </div>
            )}
          </div>

          {isChoice && p && !choiceHidden && (
            <ChoiceOverlay p={p} picks={picks} toggle={togglePick} send={send} onHover={() => {}} onInspect={inspect}
              onHide={() => setChoiceHidden(true)} />
          )}
          {isChoice && p && choiceHidden && (
            <button className="choice-pill" onClick={() => setChoiceHidden(false)}>⤴ Back to your choice</button>
          )}

          {showLog && (
            <div className="overlay ph-log" onClick={() => setShowLog(false)}>
              <div className="sheet" onClick={(e) => e.stopPropagation()}>
                <div className="ph-log-head"><h3>Log &amp; chat</h3><button onClick={() => setShowLog(false)}>Close</button></div>
                {/* On a phone, tapping a card name in the log closes the log and opens that card. */}
                <Log game={game} send={send} onSpectatorChat={onSpectatorChat} onCard={(c) => { setShowLog(false); inspect(c); }} />
              </div>
            </div>
          )}

          {sheetLoc && (
            <div className="overlay" onClick={() => setLocSheet(null)}>
              <div className="sheet" onClick={(e) => e.stopPropagation()}>
                <div className="menu-head">
                  {sheetLoc.image && <img className="big-art" src={sheetLoc.image} alt={sheetLoc.name} />}
                  <div className="menu-text">
                    <h3>{sheetLoc.name}</h3>
                    <p className="muted">{sheetLoc.controller ? `⚑ Controlled by ${game.players.find((x) => x.id === sheetLoc.controller)?.name}` : 'Uncontrolled'}</p>
                    <p>★ {sheetLoc.renown} Renown here</p>
                    {game.you && !game.tutorial && <div className="tool-row"><span>Renown (manual)</span>
                      <button onClick={() => send({ type: 'locationRenown', location: sheetLoc.id, delta: -1 })}>−</button>
                      <b>{sheetLoc.renown}</b>
                      <button onClick={() => send({ type: 'locationRenown', location: sheetLoc.id, delta: 1 })}>+</button>
                    </div>}
                  </div>
                </div>
                <button onClick={() => setLocSheet(null)}>Close</button>
              </div>
            </div>
          )}
          {pileSheet}
          {cardMenu}
        </div>
      </PhoneMode.Provider>
    );
  }

  return (
    <div className="table-root">
      <Sidebar game={game} me={me} opp={opp} send={send} onLeave={onLeave} onLog={() => setShowLog((v) => !v)}
        onFlip={game.you === null && opp ? () => setPov(opp.id) : null}
        seats={seats} onSwitchSeat={onSwitchSeat} />

      <main className="felt" data-drop="table">
        {opp ? (
          <Mat p={opp} game={game} mine={false} tap={tap} cardProps={cardProps} onPile={setPile} />
        ) : (
          <div className="mat empty-mat">Waiting for an opponent to join…<small>Table {game.id}</small></div>
        )}

        {/* The duel arena lies over the City (same place, same size), so the rest of the table doesn't move. */}
        <div className="city-wrap">
        {game.duel && !arenaHidden && <DuelArena game={game} onHover={canHover ? setHover : () => {}} onMinimize={() => setArenaHidden(true)} />}

        <section className="city-line">
          {/* City Under Siege: your City Deck is set aside (card effects still use it); Siege cards arrive at Dawn instead. */}
          <div className="city-piles">
            <Slot label={game.siege ? 'City Deck (set aside: Siege cards arrive at Dawn instead)' : 'City Deck'} short={game.siege ? 'City (aside)' : undefined} count={game.cityDeck.length} back />
            <Slot label="City Discard" count={game.cityDiscard.length} top={game.cityDiscard[game.cityDiscard.length - 1]}
              onClick={() => setPile({ title: 'City discard', cards: game.cityDiscard })} />
          </div>
          {game.locations.map((loc) => (
            <LocationMat key={loc.id} loc={loc} game={game} me={me} opp={opp} tap={tap} cardProps={cardProps} send={send} />
          ))}
        </section>
        </div>

        <Mat p={me} game={game} mine={game.you === me.id} tap={tap} cardProps={cardProps} onPile={setPile}
          onApproach={() => setApproachOpen((v) => !v)} />

        {isChoice && p && (choiceHidden ? (
          <button className="choice-pill" onClick={() => setChoiceHidden(false)}>⤴ Back to your choice: {p.title}</button>
        ) : (
          <ChoiceOverlay p={p} picks={picks} toggle={togglePick} send={send} onHover={canHover ? setHover : () => {}}
            onHide={() => setChoiceHidden(true)} />
        ))}

        {game.you === me.id && (
          <>
            {approachOpen && (
              <div className="drawer">
                <div className="drawer-head">
                  <span>Approach Deck ({me.zones.approachDeck.length})</span>
                  <button onClick={() => setApproachOpen(false)}>Hide</button>
                </div>
                <div className="drawer-cards">
                  {me.zones.approachDeck.map((c) => <Card key={c.uuid} card={c} mine {...cardProps(c)} onClick={(e) => tap('approach')(c, e)} />)}
                </div>
              </div>
            )}
            <div className="hand-dock" data-tut="ui:hand" data-drop="hand">
              <div className="hand-label">Hand ({me.zones.hand.length})</div>
              <div className="hand-fan">
                {/* --i: each card's place from the middle of the fan (styles.css turns it into an arc). */}
                {me.zones.hand.map((c, i, all) => (
                  <div key={c.uuid} className="fan-card" style={{ ['--i' as string]: i - (all.length - 1) / 2 }}>
                    <Card card={c} mine {...cardProps(c)} onClick={(e) => tap('hand')(c, e)} />
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </main>

      <aside className={`right-col ${showLog ? 'log-open' : ''} ${game.tutorial ? 'with-coach' : ''}`}>
        {game.tutorial && <Coach t={game.tutorial} send={send} />}
        <PhasePanel game={game} picks={picks} setPicks={setPicks} send={send} onHover={canHover ? setHover : () => {}}
          arenaHidden={arenaHidden} showArena={() => setArenaHidden(false)}
          choice={isChoice ? { hidden: choiceHidden, show: () => setChoiceHidden(false) } : null} />
        <Log game={game} send={send} onSpectatorChat={onSpectatorChat}
          onHover={canHover ? setHover : undefined} onCard={canHover ? undefined : (c) => setHover((h) => (h?.uuid === c.uuid ? null : c))} />
      </aside>

      {pileSheet}

      {hover?.def && <Preview card={hover} />}

      {ghost}

      {cardMenu}
    </div>
  );
}

// ── Sidebar: player plaques + Day/phase tracker ──────────────

function Sidebar({ game, me, opp, send, onLeave, onLog, seats, onSwitchSeat, onFlip }: {
  game: GameView; me: PlayerView; opp?: PlayerView; send: Send; onLeave: () => void; onLog: () => void;
  seats: { id: string; name: string }[] | null; onSwitchSeat: () => void; onFlip: (() => void) | null;
}) {
  return (
    <nav className="sidebar">
      <div className="brand"><img src="/icons/color/city.png" alt="" />City of<br />Five Sails</div>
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
      {seats && (
        <button className="seat-switch" onClick={onSwitchSeat} title="Hotseat: you control both sides. The view also switches by itself to whoever has to act.">
          ⇄ Play as {seats.find((x) => x.id !== game.you)?.name}
        </button>
      )}
      {game.you === null && <div className="watch-chip" title="You are watching: no hands, nothing facedown, no buttons.">👁 Watching</div>}
      {onFlip && opp && <button className="seat-switch" onClick={onFlip}>⇄ View from {opp.name}'s side</button>}
      {game.watchers.length > 0 && (
        <div className="watchers" title={game.watchers.join(', ')}>👁 {game.watchers.length} watching: {game.watchers.join(', ')}</div>
      )}
      <div className="side-buttons">
        <button className="log-toggle" onClick={onLog}>Log</button>
      </div>
      <div className="side-buttons"><ExitButtons spectating={game.you === null} finished={!!game.winner} /></div>
    </nav>
  );
}

function Plaque({ p, game, mine, send }: { p: PlayerView; game: GameView; mine: boolean; send: Send }) {
  const leader = p.zones.home.find((c) => c.def?.type === 'leader')
    ?? game.locations.flatMap((l) => l.cards).find((c) => c.controller === p.id && c.def?.type === 'leader');
  const crew = [...p.zones.home, ...game.locations.flatMap((l) => l.cards)]
    .filter((c) => c.controller === p.id && c.stats && !c.def?.keywords?.includes('Brute')).length;
  return (
    <div className={`plaque ${mine ? 'me' : 'opp'}`} data-tut={mine ? 'ui:plaque-me' : 'ui:plaque-opp'}>
      <div className="plaque-head">
        <Medal faction={game.siege?.raiders === p.id ? 'City' : leader?.def?.faction} />
        <div className="plaque-id">
          <div className="plaque-name"><span className={`dot ${p.connected ? 'on' : ''}`} />{p.name}</div>
          {game.siege?.raiders === p.id
            ? <div className="plaque-faction">City Under Siege · {game.siege.label}</div>
            : leader?.def && <div className="plaque-faction">{leader.def.faction} · {leader.def.name}</div>}
        </div>
        {game.firstPlayer === p.id && <span className="fp-token" title="First Player"><Icon name="initiative" title={false} /></span>}
      </div>
      <div className="counters">
        <div className="counter renown" title="Renown (7 wins)">
          <span className="coin">★</span><b>{p.renown}</b>
          {mine && !game.tutorial && <span className="adj">
            <button onClick={() => send({ type: 'renown', delta: 1 })}>+</button>
            <button onClick={() => send({ type: 'renown', delta: -1 })}>−</button>
          </span>}
        </div>
        {game.siege?.raiders !== p.id && <div className="counter" title="Cards in hand"><span className="ico"><span className="hand-ico" /></span><b>{p.zones.hand.length}</b></div>}
        <div className="counter" title="Crew (Leader counts, Brutes don't)"><span className="ico"><Icon name="crew" title={false} /></span><b>{crew}{leader?.def?.crewCap !== undefined ? `/${leader.def.crewCap}` : ''}</b></div>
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
  // City Under Siege: the Raiders' deck is the Siege deck; they have no Approach Deck and no Home.
  const raiders = game.siege?.raiders === p.id;
  const approach = raiders ? <span className="slot" style={{ visibility: 'hidden' }} />
    : <Slot label="Approach Deck" short="Approach" count={z.approachDeck.length} back onClick={mine ? onApproach : undefined} />;
  const piles = (
    <>
      <Slot label={raiders ? 'Siege Deck' : 'Faction Deck'} short={raiders ? 'Siege' : 'Faction'} count={z.factionDeck.length} back />
      <Slot label={raiders ? 'Siege discard pile' : 'Discard'} short={raiders ? 'Discard' : undefined} count={z.discard.length} top={topOf(z.discard)}
        onClick={() => onPile({ title: raiders ? 'Siege discard pile' : `${p.name}'s discard`, cards: z.discard })} />
      <Slot label="The Locker" short="Locker" count={z.locker.length} top={topOf(z.locker)} onClick={() => onPile({ title: `${p.name}'s Locker`, cards: z.locker })} />
    </>
  );
  const home = (
    <div className="home-area" data-tut={mine ? 'ui:home-me' : 'ui:home-opp'} data-drop={mine ? 'home' : undefined}>
      <div className="mat-title">{raiders ? 'The Raiders have no Home: they stay in the City' : `${p.name}'s Home`}</div>
      <div className="home-cards">
        {z.home.map((c) => <Card key={c.uuid} card={c} mine={mine} {...cardProps(c)} onClick={(e) => tap('inPlay')(c, e)} />)}
        {z.home.length === 0 && <span className="slot-hint">{raiders ? '' : 'Home'}</span>}
      </div>
      {z.duelingLine.length > 0 && !game.duel && (
        <div className="dueling-line">
          <span>Dueling line</span>
          {z.duelingLine.map((c) => <Card key={c.uuid} card={c} small mine={mine} {...cardProps(c)} onClick={(e) => tap('inPlay')(c, e)} />)}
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
// `short`: the caption under the slot, when the full name doesn't fit under a small pile ("Faction Deck" → "Faction").
// The full name stays as the tooltip.
function Slot({ label, short, count, back, top, onClick }: { label: string; short?: string; count: number; back?: boolean; top?: CardView; onClick?: () => void }) {
  return (
    <button className={`slot ${count ? 'filled' : ''}`} onClick={onClick} disabled={!onClick} title={label}>
      {count > 0 && (back
        ? <span className="slot-back"><span className="back-mark compass" /></span>
        : top?.def?.image ? <img src={top.def.image} alt="" className="slot-top" /> : <span className="slot-back face" />)}
      <span className="slot-label">{short ?? label}</span>
      {count > 0 && <span className="slot-count">{count}</span>}
    </button>
  );
}

// ── City locations ────────────────────────────────────────────

/**
 * A City location, laid out like the real table:
 *   opponent's characters (pushed in from their side)
 *   ┌ the location card, with the City card(s) dealt on top, offset,
 *   └ so the location peeks out underneath. Renown coins sit on it.
 *   your characters (pushed in from your side)
 * Characters stand on a colored base in their player's color; City
 * cards never do, they lie on the location. That's how you tell them apart.
 */
function LocationMat({ loc, game, me, opp, tap, cardProps, send }: {
  loc: LocationView; game: GameView; me: PlayerView; opp?: PlayerView; tap: Tap; cardProps: CardProps; send: Send;
}) {
  const theirs = loc.cards.filter((c) => c.controller === opp?.id);
  const city = loc.cards.filter((c) => c.controller === null);
  const mine = loc.cards.filter((c) => c.controller === me.id);
  const ctl = loc.controller === me.id ? 'ctl-me' : loc.controller ? 'ctl-opp' : '';
  const who = game.players.find((p) => p.id === loc.controller)?.name;
  // The location itself as a card, so hovering it shows the big preview.
  const locCard: CardView = { uuid: `loc-${loc.id}`, owner: null, controller: null, faceDown: false, engaged: false, wounds: 0,
    def: { id: `loc-${loc.id}`, name: loc.name, type: 'location', image: loc.image } };
  const hover = cardProps(locCard).onHover;
  const side = (cards: CardView[], who: 'mine' | 'theirs') => (
    // --n and --units tell the CSS how crowded the row is (an engaged card lies sideways: 1.4 widths),
    // so it can overlap the cards just enough to fit instead of scrolling (styles.css, "Crowded rows").
    <div className={`loc-side ${who}`} data-drop={who === 'mine' ? `side:${loc.id}` : undefined} style={{ ['--n' as string]: cards.length,
      ['--units' as string]: cards.reduce((sum, c) => sum + (c.engaged ? 1.4 : 1), 0) }}>
      {cards.map((c) => <Card key={c.uuid} card={c} small mine={who === 'mine'} {...cardProps(c)} onClick={(e) => tap('inPlay')(c, e)} />)}
    </div>
  );
  return (
    <div className={`location ${ctl}`} data-tut={loc.id} data-drop={`loc:${loc.id}`}>
      {side(theirs, 'theirs')}
      <div className="loc-stack" data-drop={`claim:${loc.id}`}>
        <div className="loc-card" onMouseEnter={() => loc.image && hover(locCard)} onMouseLeave={() => hover(null)}>
          {loc.image ? <img src={loc.image} alt={loc.name} draggable={false} /> : <div className="loc-card-text">{loc.name}</div>}
          {loc.controller && <span className={`loc-flag ${ctl}`} title={`Controlled by ${who}`}>⚑</span>}
          {loc.renown > 0 && (
            <span className="loc-coins" title={`${loc.renown} Renown on ${loc.name}`}>
              {Array.from({ length: Math.min(loc.renown, 5) }).map((_, i) => <span key={i} className="coin" style={{ ['--i' as string]: i }}>★</span>)}
              {loc.renown > 5 && <b>×{loc.renown}</b>}
            </span>
          )}
        </div>
        {city.map((c, i) => (
          <div key={c.uuid} className="dealt" style={{ ['--i' as string]: i }}>
            <Card card={c} small {...cardProps(c)} onClick={(e) => tap('city')(c, e)} />
          </div>
        ))}
      </div>
      <div className="loc-caption">
        <span className="loc-name">{locIcon(loc.name) && <Icon name={locIcon(loc.name)!} title={false} />}{loc.name}</span>
        <span className="loc-ctl">{who ? `⚑ ${who}` : 'uncontrolled'}</span>
        {game.you && !game.tutorial && <span className="loc-renown-adj" title="Renown on this location (manual)">
          <button onClick={() => send({ type: 'locationRenown', location: loc.id, delta: -1 })}>−</button>
          <span>★ {loc.renown}</span>
          <button onClick={() => send({ type: 'locationRenown', location: loc.id, delta: 1 })}>+</button>
        </span>}
      </div>
      {side(mine, 'mine')}
    </div>
  );
}

// ── Phone layout pieces ───────────────────────────────────────
//
//   ┌ Bot ★1 🂠3 ⚔3/6 ⚓ │ Jeremy ★2 🂠2 ⚔3/5 ┐  PhoneTop
//   │ Day 2 · High Drama   Your turn  Log ⋯   │
//   ├ Deck 23 · Discard 13 · Locker 2 · …     ┤  PhoneMat (opponent):
//   │ [chip] [chip] [chip] →                   │    piles, then Home
//   ├──────────┬──────────┬──────────┤
//   │ [their]  │ [their]  │          │  PhoneLocation × 3:
//   │ DOCKS ★1 │ FORUMS ★3│ BAZAAR   │    their characters, the location,
//   │ [city]   │ [city]   │ [city]   │    the City card(s), your characters
//   │ [mine]   │ [mine]   │ [mine]   │
//   ├──────────┴──────────┴──────────┤
//   │ [chip] [chip] →  (your Home)       │  PhoneMat (you)
//   ├════════════════════════════════════┤
//   │ phase panel (the question, buttons) │  dock, fixed at the bottom
//   │ Hand 3 [chip] [chip] [chip] →        │  (on the right in landscape)
//   └────────────────────────────────────┘

/** Crew size (Leader counts, Brutes don't) and the Leader, for the plaques. */
function crewOf(p: PlayerView, game: GameView) {
  const leader = p.zones.home.find((c) => c.def?.type === 'leader')
    ?? game.locations.flatMap((l) => l.cards).find((c) => c.controller === p.id && c.def?.type === 'leader');
  const crew = [...p.zones.home, ...game.locations.flatMap((l) => l.cards)]
    .filter((c) => c.controller === p.id && c.stats && !c.def?.keywords?.includes('Brute')).length;
  return { leader, crew, cap: leader?.def?.crewCap };
}

function PhoneTop({ game, me, opp, send, onLeave, onLog, menuOpen, setMenuOpen, onFlip, seats, onSwitchSeat }: {
  game: GameView; me: PlayerView; opp?: PlayerView; send: Send; onLeave: () => void; onLog: () => void;
  menuOpen: boolean; setMenuOpen: (v: boolean) => void; onFlip: (() => void) | null;
  seats: { id: string; name: string }[] | null; onSwitchSeat: () => void;
}) {
  const plaque = (p: PlayerView, mine: boolean) => {
    const { crew, cap } = crewOf(p, game);
    return (
      <div className={`ph-plaque ${mine ? 'me' : 'opp'} ${game.priority === p.id ? 'acting' : ''}`} data-tut={mine ? 'ui:plaque-me' : 'ui:plaque-opp'}>
        <span className="ph-pname"><span className={`dot ${p.connected ? 'on' : ''}`} />{p.name}{game.firstPlayer === p.id && <span className="ph-fp" title="First Player"><Icon name="initiative" title={false} /></span>}</span>
        <span className="ph-counters">
          <span title="Renown (7 wins)"><span className="coin">★</span><b>{p.renown}</b></span>
          {game.siege?.raiders !== p.id && <span title="Cards in hand">🂠<b>{p.zones.hand.length}</b></span>}
          <span title="Crew / Crew Cap"><Icon name="crew" title={false} /><b>{crew}{cap !== undefined ? `/${cap}` : ''}</b></span>
        </span>
      </div>
    );
  };
  const turn = game.priority ? (game.priority === game.you ? 'Your turn' : `${game.players.find((x) => x.id === game.priority)?.name}'s turn`) : null;
  return (
    <header className="ph-top">
      <div className="ph-plaques">{opp && plaque(opp, false)}{plaque(me, game.you === me.id)}</div>
      <div className="ph-status">
        <span className="ph-day">Day {game.day}<small>/5</small> · {PHASE_LABEL[game.phase]}</span>
        {turn && <span className={`turn-chip ${game.priority === game.you ? 'mine' : ''}`}>{turn}</span>}
        {game.you === null && <span className="turn-chip">👁 Watching</span>}
        <button onClick={onLog}>Log</button>
        <button onClick={() => setMenuOpen(!menuOpen)} aria-label="Menu">⋯</button>
      </div>
      {menuOpen && (
        <div className="ph-menu" onClick={() => setMenuOpen(false)}>
          {game.you === me.id && !game.tutorial && (
            <div className="tool-row" onClick={(e) => e.stopPropagation()}><span>Your Renown (manual)</span>
              <button onClick={() => send({ type: 'renown', delta: -1 })}>−</button><b>{me.renown}</b>
              <button onClick={() => send({ type: 'renown', delta: 1 })}>+</button>
            </div>
          )}
          {seats && <button className="seat-switch" onClick={onSwitchSeat}>⇄ Play as {seats.find((x) => x.id !== game.you)?.name}</button>}
          {onFlip && opp && <button className="seat-switch" onClick={onFlip}>⇄ View from {opp.name}'s side</button>}
          {game.watchers.length > 0 && <div className="watchers">👁 {game.watchers.length} watching: {game.watchers.join(', ')}</div>}
          <ExitButtons spectating={game.you === null} finished={!!game.winner} />
        </div>
      )}
    </header>
  );
}

function PhoneMat({ p, game, mine, tap, cardProps, onPile, onApproach }: {
  p: PlayerView; game: GameView; mine: boolean; tap: Tap; cardProps: CardProps;
  onPile: (x: { title: string; cards: CardView[] }) => void; onApproach?: () => void;
}) {
  const z = p.zones;
  const raiders = game.siege?.raiders === p.id; // City Under Siege: the Siege deck, no Approach Deck, no Home
  const piles = (
    <div className="ph-piles">
      {raiders ? null : mine ? <button className="ph-pile" onClick={onApproach}>Approach <b>{z.approachDeck.length}</b></button>
        : <span className="ph-pile">Approach <b>{z.approachDeck.length}</b></span>}
      <span className="ph-pile">{raiders ? 'Siege' : 'Deck'} <b>{z.factionDeck.length}</b></span>
      <button className="ph-pile" onClick={() => onPile({ title: `${p.name}'s discard`, cards: z.discard })}>Discard <b>{z.discard.length}</b></button>
      <button className="ph-pile" onClick={() => onPile({ title: `${p.name}'s Locker`, cards: z.locker })}>Locker <b>{z.locker.length}</b></button>
    </div>
  );
  const home = (
    <div className="ph-home" data-tut={mine ? 'ui:home-me' : 'ui:home-opp'}>
      {z.home.map((c) => <Card key={c.uuid} card={c} mine={mine} {...cardProps(c)} onClick={(e) => tap('inPlay')(c, e)} />)}
      {z.home.length === 0 && <span className="ph-hint">{raiders ? 'The Raiders have no Home' : `${p.name}'s Home`}</span>}
      {z.duelingLine.length > 0 && !game.duel && z.duelingLine.map((c) => (
        <Card key={c.uuid} card={c} mine={mine} {...cardProps(c)} onClick={(e) => tap('inPlay')(c, e)} />
      ))}
    </div>
  );
  return (
    <section className={`ph-mat ${mine ? 'me' : 'opp'} ${game.priority === p.id ? 'acting' : ''}`}>
      {mine ? <>{home}{piles}</> : <>{piles}{home}</>}
    </section>
  );
}

function PhoneLocation({ loc, game, me, opp, tap, cardProps, onOpen }: {
  loc: LocationView; game: GameView; me: PlayerView; opp?: PlayerView; tap: Tap; cardProps: CardProps; onOpen: () => void;
}) {
  const theirs = loc.cards.filter((c) => c.controller === opp?.id);
  const city = loc.cards.filter((c) => c.controller === null);
  const mine = loc.cards.filter((c) => c.controller === me.id);
  const ctl = loc.controller === me.id ? 'ctl-me' : loc.controller ? 'ctl-opp' : '';
  const chips = (cards: CardView[], where: Where, side?: boolean) => cards.map((c) => (
    <Card key={c.uuid} card={c} mine={side} {...cardProps(c)} onClick={(e) => tap(where)(c, e)} />
  ));
  return (
    <div className={`ph-loc ${ctl}`} data-tut={loc.id}>
      <div className="ph-side theirs">{chips(theirs, 'inPlay', false)}</div>
      <button className="ph-loc-head" onClick={onOpen} style={loc.image ? { backgroundImage: `url("${loc.image}")` } : undefined}>
        <span className="ph-loc-name">{locIcon(loc.name) && <Icon name={locIcon(loc.name)!} title={false} />}{loc.name.replace(/^The /, '')}</span>
        <span className="ph-loc-meta">
          {loc.renown > 0 ? <><span className="coin">★</span>{loc.renown}</> : <span className="muted">no Renown</span>}
          {loc.controller && <span className={`loc-flag-inline ${ctl}`}>⚑</span>}
        </span>
      </button>
      {city.length > 0 && <div className="ph-loc-city">{chips(city, 'city')}</div>}
      <div className="ph-side mine">{chips(mine, 'inPlay', true)}</div>
    </div>
  );
}

// ── Phase panel: the server's question for you, the duel, or whose turn ──

function PhasePanel({ game, picks, setPicks, send, onHover, onInspect, arenaHidden, showArena, choice }: {
  game: GameView; picks: string[]; setPicks: (u: string[]) => void; send: Send;
  onHover: (c: CardView | null) => void; arenaHidden: boolean; showArena: () => void;
  onInspect?: (c: CardView) => void; // phone: tapping a shown card opens it in full (pick it from there)
  choice: { hidden: boolean; show: () => void } | null; // the prompt is shown in the overlay instead
}) {
  const p = game.prompt;
  const myTurn = game.priority === game.you && game.actions.length > 0;
  const general = game.actions.filter((a) => a.card === null);
  const name = (id: string | null) => game.players.find((x) => x.id === id)?.name;
  return (
    <section className={`phase-panel ${p || myTurn ? 'asking' : ''}`} data-tut="ui:panel" data-drop="answer">
      <div className="phase-name">{game.winner ? 'Game over' : game.phase === 'setup' && game.players.length > 1 ? 'Setup' : PHASE_LABEL[game.phase]}</div>
      {game.winner && <div className="phase-sub winner-text">{game.winner === 'draw' ? 'A draw.' : `🏆 ${name(game.winner)} wins!`}</div>}
      {game.winner && <GameOverButtons />}
      {game.duel && arenaHidden && <DuelBox game={game} onShow={showArena} />}
      {p && choice ? (
        <>
          <div className="phase-sub">{p.title}</div>
          <p className="muted">Make your choice over the table.</p>
          {choice.hidden && <div className="phase-buttons"><button className="primary" onClick={choice.show}>Back to the choice</button></div>}
        </>
      ) : p ? (
        <>
          <div className="phase-sub">{p.title}</div>
          {p.text && <RulesText text={p.text} />}
          {p.reveal && <div className="reveal">{p.reveal.map((c) => (
            <Card key={c.uuid} card={c} small selectable picked={picks.includes(c.uuid)} onHover={onHover}
              onClick={() => onInspect ? onInspect(c) : setPicks(picks.includes(c.uuid) ? [] : [c.uuid])} />
          ))}</div>}
          {p.select && <div className="pick-count">
            {picks.length} selected{p.select.min === p.select.max ? ` of ${p.select.min}` : ''} · tap {onInspect ? 'a glowing card, then Select' : 'glowing cards'}
          </div>}
          {p.buttons.some((b) => b.id === 'riposte+') ? <Dials p={p} send={send} /> : <div className="phase-buttons">
            {p.buttons.map((b) => (
              <button key={b.id} className={b.primary ? 'primary' : ''} disabled={b.disabled}
                onClick={() => send({ type: 'respond', promptId: p.id, choice: b.id, uuids: picks })}>{b.label}</button>
            ))}
          </div>}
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

/**
 * A choice shown over the table: the cards it's about at full size, the prompt's text and buttons,
 * and "Show table" to look at the board before deciding.
 */
function ChoiceOverlay({ p, picks, toggle, send, onHover, onHide, onInspect }: {
  p: NonNullable<GameView['prompt']>; picks: string[]; toggle: (uuid: string) => void; send: Send;
  onHover: (c: CardView | null) => void; onHide: () => void;
  onInspect?: (c: CardView) => void; // phone: every card opens in full, and is picked from there
}) {
  const selectable = new Set(p.select?.uuids ?? []);
  const { min = 0, max = 0 } = p.select ?? {};
  return (
    <div className="choice-overlay">
      <div className="choice-box">
        <div className="choice-head">
          <h3>{p.title}</h3>
          <button className="choice-hide" onClick={onHide} title="Look at the table, then come back">👁 Show table</button>
        </div>
        {p.text && <RulesText text={p.text} />}
        {p.reveal && p.reveal.length > 0 && (
          <div className="choice-cards">
            {p.reveal.map((c) => (
              <Card key={c.uuid} card={c} selectable={selectable.has(c.uuid)} picked={picks.includes(c.uuid)} onHover={onHover}
                onClick={onInspect ? () => onInspect(c) : selectable.has(c.uuid) ? () => toggle(c.uuid) : undefined} />
            ))}
          </div>
        )}
        {p.select && (
          <div className="pick-count">
            {picks.length} selected{min === max ? ` of ${min}` : max > 1 ? ` (${min}–${max})` : ''}
            {onInspect ? ' · tap a card to read it and select it' : p.reveal?.length ? ' · click the glowing cards' : ' · click glowing cards on the table'}
          </div>
        )}
        <div className="choice-buttons">
          {p.buttons.map((b) => (
            <button key={b.id} className={b.primary ? 'primary' : ''} disabled={b.disabled}
              onClick={() => send({ type: 'respond', promptId: p.id, choice: b.id, uuids: picks })}>{b.label}</button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Riposte / Parry / Thrust dials for adjusting a played card before it resolves. */
function Dials({ p, send }: { p: NonNullable<GameView['prompt']>; send: Send }) {
  const press = (id: string) => send({ type: 'respond', promptId: p.id, choice: id, uuids: [] });
  const value = (k: string) => Number(p.title.match(new RegExp(`${k} (\\d+)`, 'i'))?.[1] ?? 0);
  const lethal = p.buttons.find((b) => b.id === 'lethal')?.label.includes('✓');
  const dial = (k: 'riposte' | 'parry' | 'thrust') => (
    <div className={`dial ${k}`}>
      <span className="dial-label"><Icon name={k} title={false} /> {k}</span>
      <button onClick={() => press(`${k}-`)}>−</button>
      <b>{value(k)}</b>
      <button onClick={() => press(`${k}+`)}>+</button>
    </div>
  );
  // Scripted Techniques and Maneuvers (buttons 'ab:N'): the engine resolves them when pressed.
  const abilities = p.buttons.filter((b) => b.id.startsWith('ab:'));
  return (
    <div className="dials">
      {abilities.length > 0 && <div className="duel-abilities">
        {abilities.map((b) => <button key={b.id} className="ability-btn" disabled={b.disabled} onClick={() => press(b.id)}>⚙ {b.label}</button>)}
      </div>}
      {dial('riposte')}{dial('parry')}{dial('thrust')}
      <button className={`lethal-toggle ${lethal ? 'on' : ''}`} onClick={() => press('lethal')}>☠ Lethal{lethal ? ' ✓' : ''}</button>
      <button className="primary resolve-btn" onClick={() => press('resolve')}>Resolve</button>
    </div>
  );
}

function DuelBox({ game, onShow }: { game: GameView; onShow: () => void }) {
  const d = game.duel!;
  const all = [...game.players.flatMap((p) => [...p.zones.home, ...p.zones.duelingLine]), ...game.locations.flatMap((l) => l.cards)];
  const find = (u: string) => all.find((c) => c.uuid === u);
  const side = (u: string, role: string) => {
    const c = find(u);
    return (
      <div className={`duelist ${d.active === u ? 'active' : ''}`}>
        <small>{role}</small>
        <b>{c?.def?.name ?? '—'}</b>
        <span><StatVal stat={d.stat} value={c?.stats?.[d.stat] ?? '?'} /> · <Icon name="resolve" /> {c?.wounds ?? 0}/{c?.stats?.resolve ?? '?'}</span>
        <span className="threat">{'◆'.repeat(Math.min(d.pools[u] ?? 0, 8))}{(d.pools[u] ?? 0) === 0 ? '—' : ''} <small>threat {d.pools[u] ?? 0}</small></span>
        <small>gambles {d.gambles[u] ?? 0}/{c?.stats?.finesse ?? '?'}</small>
      </div>
    );
  };
  return (
    <div className="duel-box">
      <div className="duel-title">⚔ Duel {d.round > 0 ? `· round ${d.round}` : '· challenge!'} <button className="show-arena" onClick={onShow}>Show</button></div>
      <div className="duel-sides">{side(d.challenger, 'Challenger')}{side(d.target, 'Target')}</div>
    </div>
  );
}

// ── Card menu ─────────────────────────────────────────────────
// Mouse: a small popover next to the card (the hover preview already
// shows the card big). Touch: a full sheet with the art, since there's
// no hover on a phone.

function CardMenu({ sel, mine, canAct, manual, actions, send, close, pick }: {
  sel: Selected; mine: boolean; canAct: boolean; manual: boolean; actions: AvailableAction[]; send: Send; close: () => void;
  pick?: { picked: boolean; toggle: () => void }; // the current question asks for this card (phone: you pick it here)
}) {
  const { card } = sel;
  const [more, setMore] = useState(false);
  const go = (a: GameAction) => { send(a); close(); };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  const body = (
    <>
      {pick && (
        <button className={pick.picked ? 'pick-btn picked' : 'primary pick-btn'} onClick={() => { pick.toggle(); close(); }}>
          {pick.picked ? '✓ Selected · tap to unselect' : 'Select this card'}
        </button>
      )}
      {actions.length > 0 && (
        <div className="menu-list">
          {actions.map((a, i) => (
            <button key={i} className="menu-item" disabled={!!a.disabled} title={a.disabled}
              onClick={() => go({ type: 'act', action: a.action })}>
              {a.label}{a.disabled && <small> ({a.disabled})</small>}
            </button>
          ))}
        </div>
      )}
      {actions.length === 0 && !canAct && !sel.reveal && <div className="muted small-print">Spectating</div>}
      {actions.length === 0 && canAct && !manual && !pick && <div className="muted small-print">Nothing to do with this card right now.</div>}
      {canAct && manual && <>
        <button className="menu-more" onClick={() => setMore((v) => !v)}>{more ? '▾' : '▸'} {actions.length ? 'More (manual tools)' : 'Manual tools'}</button>
        {more && <ManualTools sel={sel} mine={mine} go={go} />}
      </>}
    </>
  );

  if (canHover) {
    // Keep the popover on screen.
    const w = 280;
    const left = Math.min(Math.max(8, sel.x + 12), window.innerWidth - w - 8);
    const top = Math.min(Math.max(8, sel.y - 20), window.innerHeight - 160);
    return (
      <div className="pop-catcher" onMouseDown={close}>
        <div className="popover" style={{ left, top, width: w }} onMouseDown={(e) => e.stopPropagation()}>
          <div className="pop-title">{card.def?.name ?? 'Hidden card'}{card.def?.title && <small> · {card.def.title}</small>}</div>
          {body}
        </div>
      </div>
    );
  }

  return (
    <div className="overlay" onClick={close}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="menu-head">
          {card.def?.image ? <img className="big-art" src={card.def.image} alt={card.def.name} onError={(e) => { e.currentTarget.style.display = 'none'; }} /> : <Card card={card} full />}
          <div className="menu-text">
            <h3>{card.def?.name ?? 'Hidden card'}</h3>
            {card.def?.title && <p className="muted"><i>{card.def.title}</i></p>}
            {card.def?.traits && <p className="muted">{card.def.traits.join(' · ')}</p>}
            {card.stats ? (
              <div className="c-stats"><StatVal stat="resolve" value={card.stats.resolve} /><StatVal stat="combat" value={card.stats.combat} /><StatVal stat="finesse" value={card.stats.finesse} /><StatVal stat="influence" value={card.stats.influence} />{card.wounds > 0 && <span className="wound-text">{card.wounds} wound{card.wounds > 1 ? 's' : ''}</span>}</div>
            ) : card.def && <Stats d={card.def} />}
            {card.attachments?.length ? <p className="muted">Equipped: {card.attachments.map((a) => a.def?.name).join(', ')}</p> : null}
            <RulesText text={card.def?.text} />
          </div>
        </div>
        {body}
        <button onClick={close}>Close</button>
      </div>
    </div>
  );
}

/** The manual tools: for card effects the rules engine doesn't automate. */
function ManualTools({ sel, mine, go }: { sel: Selected; mine: boolean; go: (a: GameAction) => void }) {
  const { card, where } = sel;
  const move = (to: ZoneRef, extra: Partial<Extract<GameAction, { type: 'moveCard' }>> = {}) =>
    go({ type: 'moveCard', uuid: card.uuid, to, ...extra });
  const isCity = card.owner === null;
  const recruited = isCity && card.controller !== null;
  const inPlay = where === 'inPlay' || where === 'city';
  const isChar = card.stats !== undefined;
  const statNames: StatName[] = ['resolve', 'combat', 'finesse', 'influence'];
  const short = (s: StatName) => <Icon name={s} />;
  return (
    <div className="tools">
      {inPlay && isChar && <div className="tool-row">
        <span>Wounds</span>
        <button onClick={() => go({ type: 'wound', uuid: card.uuid, delta: -1 })}>−</button>
        <b>{card.wounds}</b>
        <button onClick={() => go({ type: 'wound', uuid: card.uuid, delta: 1 })}>+</button>
        {mine && <button className="danger" onClick={() => go({ type: 'destroy', uuid: card.uuid })}>Destroy</button>}
      </div>}
      {inPlay && isChar && <div className="tool-row">
        <span>Until Dusk</span>
        {statNames.map((s) => (
          <span key={s} className="mod" title={s}>
            {short(s)}{card.mods?.[s] ? <sup>{card.mods[s]! > 0 ? '+' : ''}{card.mods[s]}</sup> : null}
            <button onClick={() => go({ type: 'statMod', uuid: card.uuid, stat: s, delta: 1 })}>+</button>
            <button onClick={() => go({ type: 'statMod', uuid: card.uuid, stat: s, delta: -1 })}>−</button>
          </span>
        ))}
      </div>}
      {(mine || (isCity && !recruited)) && <>
        {inPlay && <div className="tool-row">
          <button onClick={() => go({ type: 'toggleEngaged', uuid: card.uuid })}>{card.engaged ? 'En garde' : 'Engage'}</button>
          <button onClick={() => go({ type: 'flip', uuid: card.uuid })}>{card.faceDown ? 'Reveal' : 'Facedown'}</button>
          {isCity && <button onClick={() => go({ type: 'recruit', uuid: card.uuid })}>{recruited ? 'Release' : 'Take control'}</button>}
        </div>}
        <div className="tool-row"><span>Put</span>
          {(!isCity || recruited) && <button onClick={() => move({ kind: 'player', zone: 'home' })}>Home</button>}
          {LOCATIONS.map((l) => <button key={l.id} onClick={() => move({ kind: 'location', location: l.id })}>{l.name.replace('The ', '').replace('Grand ', '')}</button>)}
        </div>
        {(!isCity || recruited) && <div className="tool-row"><span>Send</span>
          {!isCity && <button onClick={() => move({ kind: 'player', zone: 'hand' })}>Hand</button>}
          {!isCity && <button onClick={() => move({ kind: 'player', zone: 'discard' })}>Discard</button>}
          <button onClick={() => move({ kind: 'player', zone: 'locker' })}>Locker</button>
          {!isCity && <button onClick={() => move({ kind: 'player', zone: 'factionDeck' }, { position: 'top' })}>Deck ↑</button>}
          {!isCity && <button onClick={() => move({ kind: 'player', zone: 'factionDeck' }, { position: 'bottom' })}>Deck ↓</button>}
        </div>}
        {isCity && !recruited && <div className="tool-row"><span>City</span>
          <button onClick={() => move({ kind: 'cityDiscard' })}>Discard</button>
          <button onClick={() => move({ kind: 'cityDeck' }, { position: 'bottom' })}>Deck ↓</button>
        </div>}
      </>}
      {mine && where === 'hand' && <div className="tool-row"><span>Deck</span>
        <button onClick={() => go({ type: 'draw', count: 1 })}>Draw 1</button>
        <button onClick={() => go({ type: 'shuffle', zone: 'factionDeck' })}>Shuffle</button>
      </div>}
      <div className="tool-row"><span>Table</span>
        <button onClick={() => go({ type: 'takeFirstPlayer' })}>Take First Player <Icon name="initiative" title={false} /></button>
        <button onClick={() => { if (confirm('Skip to the next phase? Use only if the game is stuck.')) go({ type: 'nextPhase' }); }}>Skip phase</button>
      </div>
    </div>
  );
}

/** At the end of a game: go back to the lobby, or clear the table away. */
function GameOverButtons() {
  const { leave, end, endText } = useContext(Exits);
  return (
    <div className="game-over-buttons">
      <button className="primary" onClick={leave}>⟵ Back to the lobby</button>
      {end && <button onClick={end} title="Take this game off your list.">{endText === 'Remove' ? 'Clear the table' : endText}</button>}
    </div>
  );
}
