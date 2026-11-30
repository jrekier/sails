// ─────────────────────────────────────────────────────────────
// Game: the referee.
//
// This class holds the ONE true copy of the game state. Browsers never
// change state directly; they send a GameAction, and `handleAction`
// decides whether it's allowed and applies it.
//
// Three ideas to notice:
//  1. State lives only here (server-authoritative → no cheating).
//  2. `viewFor(playerId)` builds a filtered copy per viewer, so your
//     opponent's hand and deck order never leave the server.
//  3. Phase changes run small bits of automation (Dawn deals city
//     cards, Dusk cleans up). That's where a rules engine starts:
//     more and more of the game moves out of "manual" into code.
// ─────────────────────────────────────────────────────────────
import { randomUUID } from 'node:crypto';
import { ALL_CARDS, CITY_DECK, LOCATION_IMAGES } from './cards.ts';
import {
  LOCATIONS, PHASES,
  type CardDef, type CardView, type DeckList, type GameAction, type GameView,
  type LocationId, type LogEntry, type Phase, type PlayerZone, type ZoneRef,
} from '../shared/types.ts';

/** A physical card on the table (one copy). Server-only. */
interface CardInstance {
  uuid: string;        // random id per copy, so ids leak nothing
  def: CardDef;
  owner: string | null;      // whose deck it came from (null = City Deck)
  controller: string | null; // who commands it now (recruiting a Mercenary sets this)
  faceDown: boolean;
  engaged: boolean;
  wounds: number;
}

interface PlayerState {
  id: string;
  name: string;
  deck: DeckList;
  renown: number;
  connected: boolean;
  zones: Record<PlayerZone, CardInstance[]>;
}

/** Where a card currently sits, resolved to the actual array. */
interface Found { card: CardInstance; list: CardInstance[]; index: number; label: string }

const ZONE_LABEL: Record<PlayerZone, string> = {
  factionDeck: 'Faction Deck', approachDeck: 'Approach Deck', hand: 'hand',
  discard: 'discard pile', locker: 'The Locker', duelingLine: 'dueling line', home: 'Home',
};
const IN_PLAY: PlayerZone[] = ['home', 'duelingLine'];

function shuffle<T>(arr: T[]): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

export class Game {
  readonly id = randomUUID().slice(0, 8);
  players: PlayerState[] = [];
  phase: Phase = 'setup';
  day = 0;
  firstPlayer: string | null = null;
  locations = LOCATIONS.map((l) => ({ ...l, image: LOCATION_IMAGES[l.name], controller: null as string | null, cards: [] as CardInstance[] }));
  cityDeck: CardInstance[] = [];
  cityDiscard: CardInstance[] = [];
  log: LogEntry[] = [];

  constructor(readonly host: string) {}

  get started() { return this.phase !== 'setup'; }

  // ── Lobby ──────────────────────────────────────────────────

  addPlayer(id: string, name: string, deck: DeckList): string | null {
    if (this.players.find((p) => p.id === id)) return null; // already seated (reconnect)
    if (this.players.length >= 2) return 'Game is full';
    const empty = () => ({ factionDeck: [], approachDeck: [], hand: [], discard: [], locker: [], duelingLine: [], home: [] });
    this.players.push({ id, name, deck, renown: 0, connected: true, zones: empty() });
    this.addLog(`${name} sits down with ${deck.name}.`);
    if (this.players.length === 2) this.setup();
    return null;
  }

  /** Rulebook "Game Setup". */
  private setup() {
    const make = (id: string, owner: string | null): CardInstance => {
      const def = ALL_CARDS.get(id);
      if (!def) throw new Error(`Unknown card ${id}`);
      return { uuid: randomUUID(), def, owner, controller: owner, faceDown: false, engaged: false, wounds: 0 };
    };
    for (const p of this.players) {
      p.zones.home.push(make(p.deck.leader, p.id));                   // Leader en garde at Home
      p.zones.approachDeck = p.deck.approach.map((id) => make(id, p.id)); // not shuffled
      p.zones.factionDeck = p.deck.faction.map((id) => make(id, p.id));
      shuffle(p.zones.factionDeck);
    }
    this.cityDeck = CITY_DECK.map((id) => make(id, null));
    shuffle(this.cityDeck);
    this.firstPlayer = this.players[0].id;
    this.addLog('Both captains have arrived. Day 1 begins.');
    this.day = 1;
    this.enterPhase('dawn');
  }

  // ── Actions from browsers ──────────────────────────────────

  /** Returns an error message, or null if the action was applied. */
  handleAction(playerId: string, action: GameAction): string | null {
    const me = this.players.find((p) => p.id === playerId);
    if (!me) return 'You are not a player in this game';
    if (action.type === 'chat') {
      const text = action.text.trim().slice(0, 300);
      if (text) this.log.push({ time: Date.now(), kind: 'chat', text: `${me.name}: ${text}` });
      return null;
    }
    if (!this.started) return 'Waiting for an opponent';

    switch (action.type) {
      case 'moveCard': return this.moveCard(me, action.uuid, action.to, action.position ?? 'top', action.faceDown);
      case 'draw': {
        const n = Math.max(1, Math.min(10, Math.floor(action.count)));
        let drawn = 0;
        for (let i = 0; i < n; i++) {
          if (me.zones.factionDeck.length === 0) this.reshuffleDiscard(me);
          const c = me.zones.factionDeck.shift();
          if (!c) break;
          me.zones.hand.push(c); drawn++;
        }
        this.addLog(`${me.name} draws ${drawn} card${drawn === 1 ? '' : 's'}.`);
        return null;
      }
      case 'shuffle': {
        if (action.zone === 'cityDeck') shuffle(this.cityDeck); else shuffle(me.zones.factionDeck);
        this.addLog(`${me.name} shuffles ${action.zone === 'cityDeck' ? 'the City Deck' : 'their Faction Deck'}.`);
        return null;
      }
      case 'toggleEngaged': {
        const f = this.find(action.uuid);
        if (!f || !this.canTouch(me, f.card)) return 'You cannot do that';
        f.card.engaged = !f.card.engaged;
        this.addLog(`${me.name} ${f.card.engaged ? 'engages' : 'readies (en garde)'} ${this.name(f.card)}.`);
        return null;
      }
      case 'flip': {
        const f = this.find(action.uuid);
        if (!f || !this.canTouch(me, f.card)) return 'You cannot do that';
        f.card.faceDown = !f.card.faceDown;
        this.addLog(f.card.faceDown ? `${me.name} turns a card facedown.` : `${me.name} reveals ${f.card.def.name}.`);
        return null;
      }
      case 'wound': {
        const f = this.find(action.uuid);
        if (!f) return 'Card not found';
        f.card.wounds = Math.max(0, f.card.wounds + Math.sign(action.delta));
        this.addLog(`${me.name} ${action.delta > 0 ? 'adds a wound to' : 'removes a wound from'} ${this.name(f.card)} (${f.card.wounds}).`);
        const resolve = f.card.def.resolve;
        if (typeof resolve === 'number' && f.card.wounds >= resolve) {
          this.addLog(`⚠ ${this.name(f.card)} has wounds ≥ Resolve and should be destroyed (sent to The Locker).`);
        }
        return null;
      }
      case 'renown': {
        me.renown = Math.max(0, me.renown + Math.sign(action.delta));
        this.addLog(`${me.name} ${action.delta > 0 ? 'gains' : 'loses'} 1 Renown (${me.renown}).`);
        return null;
      }
      case 'setController': {
        const loc = this.locations.find((l) => l.id === action.location);
        if (!loc) return 'Unknown location';
        loc.controller = action.player;
        const who = this.players.find((p) => p.id === action.player)?.name;
        this.addLog(who ? `${who} takes control of ${loc.name}.` : `${loc.name} becomes uncontrolled.`);
        return null;
      }
      case 'recruit': {
        const f = this.find(action.uuid);
        if (!f || f.card.owner !== null) return 'Only City cards can be recruited';
        if (f.card.controller && f.card.controller !== me.id) return 'Someone else controls that card';
        f.card.controller = f.card.controller ? null : me.id;
        this.addLog(f.card.controller ? `${me.name} recruits ${f.card.def.name}.` : `${me.name} releases ${f.card.def.name}.`);
        return null;
      }
      case 'takeFirstPlayer': {
        this.firstPlayer = me.id;
        this.addLog(`${me.name} takes the First Player Token.`);
        return null;
      }
      case 'nextPhase': {
        const i = PHASES.indexOf(this.phase);
        if (i === PHASES.length - 1) {
          if (this.day >= 5) { this.phase = 'finished'; this.addLog('End of Day 5: the game is over. Most Renown wins.'); return null; }
          this.day++;
          this.enterPhase('dawn');
        } else {
          this.enterPhase(PHASES[i + 1]);
        }
        return null;
      }
    }
  }

  // ── Phase automation (the start of a rules engine) ─────────

  private enterPhase(phase: Phase) {
    this.phase = phase;
    const label = { dawn: 'Dawn', planning: 'Planning', highDrama: 'High Drama', plunder: 'Plunder', dusk: 'Dusk' }[phase as string];
    this.addLog(`── Day ${this.day}: ${label} ──`);

    if (phase === 'dawn') {
      // Rulebook: add one City Deck card to each location.
      for (const loc of this.locations) {
        if (this.cityDeck.length === 0) { this.cityDeck = this.cityDiscard; this.cityDiscard = []; shuffle(this.cityDeck); }
        const c = this.cityDeck.shift();
        if (c) { loc.cards.push(c); this.addLog(`${c.def.name} appears at ${loc.name}.`); }
      }
    }
    if (phase === 'planning') {
      this.addLog('Pick one scheme and one character from your Approach Deck (place them facedown at Home, then reveal). Then draw cards equal to your Panache.');
    }
    if (phase === 'plunder') {
      this.addLog('Collect Renown for each location you control, then check victory.');
    }
    if (phase === 'dusk') {
      // Rulebook Dusk steps, automated:
      for (const loc of this.locations) {
        loc.controller = null;                                  // locations become uncontrolled
        for (const c of [...loc.cards]) {
          if (c.controller === null) { this.cityDiscard.push(c); } // leftover City cards are discarded
          else { this.controllerOf(c).zones.home.push(c); }      // characters (incl. recruited Mercenaries) return Home
        }
        loc.cards = [];
      }
      for (const p of this.players) {
        for (const c of p.zones.home) c.engaged = false;        // everyone en garde
        const schemes = p.zones.home.filter((c) => c.def.type === 'scheme');
        p.zones.home = p.zones.home.filter((c) => c.def.type !== 'scheme');
        p.zones.locker.push(...schemes);                        // schemes to The Locker
      }
      this.addLog('Dusk: locations cleared, characters return Home en garde, schemes go to The Locker. Discard down to your Leader\'s Panache.');
    }
  }

  // ── Moving cards ───────────────────────────────────────────

  private moveCard(me: PlayerState, uuid: string, to: ZoneRef, position: 'top' | 'bottom', faceDown?: boolean): string | null {
    const f = this.find(uuid);
    if (!f) return 'Card not found';
    if (!this.canTouch(me, f.card)) return "That isn't your card";

    // A card can only go to its controller's zones (or a location).
    const owner = f.card.controller ? this.controllerOf(f.card) : null;
    let dest: CardInstance[]; let destLabel: string;
    if (to.kind === 'player') {
      if (!owner) return 'Recruit this City card before moving it to your zones';
      dest = owner.zones[to.zone]; destLabel = ZONE_LABEL[to.zone];
    } else if (to.kind === 'location') {
      const loc = this.locations.find((l) => l.id === to.location)!;
      dest = loc.cards; destLabel = loc.name;
    } else if (to.kind === 'cityDeck') {
      if (f.card.owner) return 'Only City cards go to the City Deck';
      dest = this.cityDeck; destLabel = 'the City Deck';
    } else {
      if (f.card.owner) return 'Only City cards go to the City discard';
      dest = this.cityDiscard; destLabel = 'the City discard';
    }

    // Was it visible to the opponent before the move? Decides what the log may say.
    const wasPublic = this.isPublic(f);
    f.list.splice(f.index, 1);
    const leavingPlay = to.kind === 'player' && !IN_PLAY.includes(to.zone);
    if (leavingPlay) { f.card.engaged = false; f.card.wounds = 0; }
    if (f.card.owner === null && to.kind !== 'player' && to.kind !== 'location') f.card.controller = null; // back to the city
    if (faceDown !== undefined) f.card.faceDown = faceDown;
    else if (to.kind === 'player' && ['discard', 'locker', 'duelingLine'].includes(to.zone)) f.card.faceDown = false;
    // Decks are drawn from index 0, so "top" of a deck means the front of the array.
    const isDeck = (to.kind === 'player' && to.zone === 'factionDeck') || to.kind === 'cityDeck';
    if (isDeck && position === 'top') dest.unshift(f.card); else dest.push(f.card);

    const nowPublic = this.isPublic(this.find(uuid)!);
    const what = wasPublic || nowPublic ? f.card.def.name : 'a card';
    this.addLog(`${me.name} moves ${what} from ${f.label} to ${destLabel}.`);
    return null;
  }

  private reshuffleDiscard(p: PlayerState) {
    if (p.zones.discard.length === 0) return;
    p.zones.factionDeck = p.zones.discard; p.zones.discard = [];
    shuffle(p.zones.factionDeck);
    this.addLog(`${p.name}'s Faction Deck ran out; their discard pile is shuffled into a new deck.`);
  }

  // ── Hidden information ─────────────────────────────────────

  /** Could the OTHER player see this card where it currently is? */
  private isPublic(f: Found): boolean {
    if (f.card.faceDown) return false;
    return !['hand', 'Faction Deck', 'Approach Deck', 'the City Deck'].includes(f.label);
  }

  /** Build the filtered state a specific viewer is allowed to see. */
  viewFor(viewerId: string | null): GameView {
    const show = (c: CardInstance, visible: boolean): CardView => ({
      uuid: c.uuid, owner: c.owner, controller: c.controller, faceDown: c.faceDown, engaged: c.engaged, wounds: c.wounds,
      def: visible ? c.def : undefined,
    });
    // A face-up card in a public place is visible to all; facedown only to its owner.
    const pub = (c: CardInstance) => show(c, !c.faceDown || c.controller === viewerId);

    return {
      id: this.id,
      you: this.players.some((p) => p.id === viewerId) ? viewerId : null,
      phase: this.phase, day: this.day, firstPlayer: this.firstPlayer,
      players: this.players.map((p) => {
        const mine = p.id === viewerId;
        return {
          id: p.id, name: p.name, renown: p.renown, connected: p.connected,
          zones: {
            hand: p.zones.hand.map((c) => show(c, mine)),
            factionDeck: p.zones.factionDeck.map((c) => show(c, false)), // nobody sees deck order
            approachDeck: p.zones.approachDeck.map((c) => show(c, mine)), // you pick from it
            discard: p.zones.discard.map(pub),
            locker: p.zones.locker.map(pub),
            duelingLine: p.zones.duelingLine.map(pub),
            home: p.zones.home.map(pub),
          },
        };
      }),
      locations: this.locations.map((l) => ({ id: l.id, name: l.name, image: l.image, controller: l.controller, cards: l.cards.map(pub) })),
      cityDeck: this.cityDeck.map((c) => show(c, false)),
      cityDiscard: this.cityDiscard.map(pub),
      log: this.log.slice(-200),
    };
  }

  // ── Helpers ────────────────────────────────────────────────

  private find(uuid: string): Found | null {
    for (const p of this.players) {
      for (const zone of Object.keys(p.zones) as PlayerZone[]) {
        const i = p.zones[zone].findIndex((c) => c.uuid === uuid);
        if (i >= 0) return { card: p.zones[zone][i], list: p.zones[zone], index: i, label: ZONE_LABEL[zone] };
      }
    }
    for (const l of this.locations) {
      const i = l.cards.findIndex((c) => c.uuid === uuid);
      if (i >= 0) return { card: l.cards[i], list: l.cards, index: i, label: l.name };
    }
    const i = this.cityDeck.findIndex((c) => c.uuid === uuid);
    if (i >= 0) return { card: this.cityDeck[i], list: this.cityDeck, index: i, label: 'the City Deck' };
    const j = this.cityDiscard.findIndex((c) => c.uuid === uuid);
    if (j >= 0) return { card: this.cityDiscard[j], list: this.cityDiscard, index: j, label: 'the City discard' };
    return null;
  }

  /** You may handle your own cards and shared City cards. */
  private canTouch(me: PlayerState, c: CardInstance) { return c.controller === null || c.controller === me.id; }
  private controllerOf(c: CardInstance) { return this.players.find((p) => p.id === c.controller)!; }
  private name(c: CardInstance) { return c.faceDown ? 'a facedown card' : c.def.name; }
  private addLog(text: string) { this.log.push({ time: Date.now(), kind: 'game', text }); }

  setConnected(id: string, connected: boolean) {
    const p = this.players.find((x) => x.id === id);
    if (p && p.connected !== connected) { p.connected = connected; this.addLog(`${p.name} ${connected ? 'reconnected' : 'disconnected'}.`); }
  }
}

export type { LocationId };
