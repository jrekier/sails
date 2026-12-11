// ─────────────────────────────────────────────────────────────
// Game: the referee.
//
// This class holds the ONE true copy of the game state. Browsers never
// change state directly; they send a GameAction, and `handleAction`
// decides whether it's allowed and applies it.
//
//  1. State lives only here (server-authoritative → no cheating).
//  2. `viewFor(playerId)` builds a filtered copy per viewer, so your
//     opponent's hand and deck order never leave the server.
//  3. The RULES live in ./rules/: flow.ts (the five phases),
//     actions.ts (High Drama actions), duel.ts (duels). They run as ONE
//     process (engine/proc.ts) that pauses whenever a player must decide:
//     `resume()` below shows the prompt and continues with the answer.
//  4. Card abilities with a script (./cards/) are resolved by the engine
//     (./engine/). Manual tools (move any of your cards, wounds, renown…)
//     always stay available for everything else, and as a safety net.
// ─────────────────────────────────────────────────────────────
import { randomUUID } from 'node:crypto';
import { generator, idFrom, newSeed, withRandom } from './rng.ts';
import { ALL_CARDS, CITY_DECK, LOCATION_IMAGES } from './cards.ts';
import { STATS, stat, isCharacter, isBrute, type CardInstance } from './rules/stats.ts';
import * as flow from './rules/flow.ts';
import * as actions from './rules/actions.ts';
import type { Duel } from './rules/duel.ts';
import type { Proc, Step, PromptSpec, Answer } from './engine/proc.ts';
import type { Delayed, Lasting } from './engine/types.ts';
import { bindCard } from './engine/modifiers.ts';
import { automationOf, scriptFor } from './engine/registry.ts';
import './cards/index.ts'; // registers every card script
import type { Tutorial } from './tutorial.ts';
import { defender, difficultyOf, raidersIdFor, siegeSetup, type SiegeState } from './siege.ts';
import {
  LOCATIONS, PHASES,
  type CardView, type DeckList, type GameAction, type GameView, type LocationId,
  type CardDef, type LogAct, type LogEntry, type LogRef, type Phase, type PlayerZone, type PromptView, type ZoneRef,
} from '../shared/types.ts';

export type { CardInstance };

export interface PlayerState {
  id: string;
  name: string;
  deck: DeckList;
  renown: number;
  connected: boolean;
  zones: Record<PlayerZone, CardInstance[]>;
  panacheToday: number;      // Leader's Panache as modified by today's scheme
}

export interface Location {
  id: LocationId; name: string; image?: string;
  controller: string | null;
  renown: number;
  cards: CardInstance[];
}

/** A question for one player. `handle` runs when they answer. */
export interface Prompt extends PromptView {
  player: string;
  waiting: string;                                       // what the OTHER player sees meanwhile
  handle: (choice: string, uuids: string[]) => string | null; // error message, or null if OK
}

/** Where a card currently sits, resolved to the actual array. */
interface Found { card: CardInstance; list: CardInstance[]; label: string; zone?: PlayerZone; location?: Location; host?: CardInstance }

const ZONE_LABEL: Record<PlayerZone, string> = {
  factionDeck: 'Faction Deck', approachDeck: 'Approach Deck', hand: 'hand',
  discard: 'discard pile', locker: 'The Locker', duelingLine: 'dueling line', home: 'Home',
};
const HIDDEN_LABELS = ['hand', 'Faction Deck', 'Approach Deck', 'the City Deck'];

export function shuffle<T>(arr: T[]): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

/**
 * One line of a game's journal (see store.ts): someone sat down, or someone did something.
 * A game is saved as its starting point plus these lines, and restored by replaying them.
 */
export type JournalEntry =
  | { t: 'join'; id: string; name: string; deck: DeckList }
  | { t: 'act'; player: string; action: GameAction };

export class Game {
  readonly id: string;
  /** The secret seed of this game's randomness (rng.ts). Never sent to a browser. */
  readonly seed: string;
  /** This game's random generator: shuffles, random discards and card ids all come from it. */
  readonly rand: () => number;
  /** The City Deck as it was when the game was created (so a replay deals the same one). */
  readonly cityDeckIds: string[];
  /**
   * Spectators: player id → name. They see the table as nobody in particular (viewFor(null): no hands,
   * nothing facedown) and can't act. Not saved: after a restart they simply open the game again.
   */
  spectators = new Map<string, string>();
  /** Who is watching right now (connected spectators), filled in by the server before each broadcast. */
  watchers: string[] = [];
  /** Called with every successful join and action, so they can be saved (null while replaying). */
  recorder: ((e: JournalEntry) => void) | null = null;
  players: PlayerState[] = [];
  phase: Phase = 'setup';
  day = 0;
  firstPlayer: string | null = null;
  priority: string | null = null;   // whose turn it is in High Drama
  passes = 0;                       // consecutive passes in High Drama
  duel: Duel | null = null;
  winner: string | null = null;
  /** When the server first saw this game finished (index.ts tidies finished games away after a while). */
  finishedAt: number | null = null;
  /** Players who closed this finished game ("Remove" in the lobby). When all have, it is deleted. */
  dismissed = new Set<string>();
  prompts: Prompt[] = [];
  /** Practice modes: a bot player's id, or the player who controls both seats (hotseat). */
  botId: string | null = null;
  hotseatOwner: string | null = null;
  /**
   * The tutorial's guide (tutorial.ts), in a tutorial game. While it is active it decides what the
   * learner may do, explains each step, and scripts the bot. Null in every other game.
   */
  tutorial: Tutorial | null = null;
  /**
   * City Under Siege, the solo mode (siege.ts): the Raiders' seat and the difficulty. The Raiders are the
   * second player; anything the rules would ask THEM is asked to the human instead (see ask()).
   */
  siege: SiegeState | null = null;
  /** Decks are dealt in the order given, not shuffled (the tutorial stacks them). */
  readonly stacked: boolean;
  /** Today's approach choices, per player. */
  today: Record<string, { scheme: CardInstance | null; character: CardInstance | null }> = {};
  locations: Location[] = LOCATIONS.map((l) => ({ ...l, image: LOCATION_IMAGES[l.name], controller: null, renown: 0, cards: [] }));
  cityDeck: CardInstance[] = [];
  cityDiscard: CardInstance[] = [];
  log: LogEntry[] = [];

  // ── Engine state ──
  /** The running game process, and whether it waits for a High Drama action. */
  main: Proc | null = null;
  awaitingTurn = false;
  /** What happened this Day that cards ask about later ("added or moved a Renown there this Day"). */
  dayLog: { type: 'renownAdded' | 'renownMoved'; location: string; player: string | null }[] = [];
  /** "During setup" abilities have run (Don Constanzo Scarpa). */
  setupDone = false;
  /** Lasting effects ("until the end of the Day"), and abilities used this Day / this duel. */
  lasting: Lasting[] = [];
  usedDay = new Set<string>();
  usedDuel = new Set<string>();
  /** Risks being played: out of the hand, not yet in the discard pile. */
  limbo: CardInstance[] = [];
  /** What a card remembers ("the chosen card", "this Day…"), by card uuid. */
  memory = new Map<string, Record<string, unknown>>();
  note(c: CardInstance) { let m = this.memory.get(c.uuid); if (!m) this.memory.set(c.uuid, (m = {})); return m; }
  /** Delayed effects waiting for an event ("When that character is destroyed…"): see engine/types.ts Delayed. */
  delayed: Delayed[] = [];
  /**
   * Extra High Drama turns granted by cards ("Take two more actions", "they may perform another action").
   * Each entry is one more action for that player, right after the current one; `performer` restricts
   * it to one character ("they must be the performer of the action").
   */
  extraTurns: { player: string; performer: string | null }[] = [];
  /** While an extra turn with a required performer is being taken: that character's uuid. */
  turnPerformer: string | null = null;

  constructor(readonly host: string, opts: { id?: string; seed?: string; cityDeck?: string[]; stacked?: boolean; siege?: { difficulty: number } } = {}) {
    this.id = opts.id ?? randomUUID().slice(0, 8);
    if (opts.siege) this.siege = { raiders: raidersIdFor(this.id), difficulty: difficultyOf(opts.siege.difficulty).tier, pendingRaids: 0 };
    this.stacked = opts.stacked ?? false;
    this.seed = opts.seed ?? newSeed();
    this.rand = generator(this.seed);
    this.cityDeckIds = opts.cityDeck ?? [...CITY_DECK];
  }

  /** Run game logic with this game's own randomness in place of Math.random (rng.ts). */
  private seeded<T>(fn: () => T): T { return withRandom(this.rand, fn); }

  /** Both players are seated and the game process is running (setup abilities may already ask questions). */
  get started() { return this.phase !== 'setup' || this.main !== null; }

  // ── Lobby & setup ──────────────────────────────────────────

  addPlayer(id: string, name: string, deck: DeckList): string | null {
    if (this.players.find((p) => p.id === id)) return null; // already seated (reconnect)
    if (this.players.length >= 2) return 'Game is full';
    this.recorder?.({ t: 'join', id, name, deck });
    const err = this.seeded(() => this.seat(id, name, deck));
    this.tutorial?.update(this); // the game may have started: the guide catches up
    return err;
  }

  private seat(id: string, name: string, deck: DeckList): string | null {
    const empty = () => ({ factionDeck: [], approachDeck: [], hand: [], discard: [], locker: [], duelingLine: [], home: [] });
    this.players.push({ id, name, deck, renown: 0, connected: true, zones: empty(), panacheToday: 0 });
    this.addLog(`${name} sits down with ${deck.name}.`);
    if (this.players.length === 2) this.setup();
    return null;
  }

  make(id: string, owner: string | null): CardInstance {
    const def = ALL_CARDS.get(id);
    if (!def) throw new Error(`Unknown card ${id}`);
    // The id comes from the game's own generator: random-looking (it must not reveal the card), but the same on a replay.
    const c: CardInstance = { uuid: idFrom(this.rand), def, owner, controller: owner, faceDown: false, engaged: false, wounds: 0, attachments: [], mods: {} };
    bindCard(c, this);
    this.noteName(def);
    return c;
  }

  /** Rulebook "Game Setup". */
  private setup() {
    for (const p of this.players) {
      p.zones.home.push(this.make(p.deck.leader, p.id));                      // Leader en garde at Home
      p.zones.approachDeck = p.deck.approach.map((id) => this.make(id, p.id)); // not shuffled
      p.zones.factionDeck = p.deck.faction.map((id) => this.make(id, p.id));
      if (!this.stacked) shuffle(p.zones.factionDeck);
    }
    this.cityDeck = this.cityDeckIds.map((id) => this.make(id, null));
    if (!this.stacked) shuffle(this.cityDeck);
    if (this.siege) siegeSetup(this); // Reis to The Docks, her Scythe, you are the First Player
    else this.addLog('Both captains have arrived. No one holds the First Player Token yet.');
    this.day = 1;
    this.start(flow.game(this));
  }

  // ── The game process ───────────────────────────────────────

  /** Start (or restart) the game process. */
  start(proc: Proc) {
    this.main?.return(undefined);
    this.main = proc;
    this.prompts = [];
    this.awaitingTurn = false;
    this.resume(undefined);
  }

  /** Continue the process with a value (an answer, an action), until it pauses again. */
  resume(value: unknown) {
    const proc = this.main;
    if (!proc) return;
    let r: IteratorResult<Step, void>;
    try { r = proc.next(value); } catch (e) { return this.crash(e); }
    if (this.main !== proc) return;            // restarted meanwhile (Skip phase)
    if (r.done || this.winner) { this.main = null; return; }
    this.wait(r.value);
  }

  private wait(step: Step) {
    if (step.kind === 'turn') { this.priority = step.player; this.awaitingTurn = true; return; }
    if (step.kind === 'ask') { this.ask(this.toPrompt(step.prompt, (a) => this.resume(a))); return; }
    // askAll: every player answers; continue once all have.
    const answers: (Answer | null)[] = step.prompts.map(() => null);
    step.prompts.forEach((spec, i) => this.ask(this.toPrompt(spec, (a) => {
      answers[i] = a;
      if (answers.every(Boolean)) this.resume(answers);
    })));
  }

  private toPrompt(spec: PromptSpec, then: (a: Answer) => void): Omit<Prompt, 'id'> {
    const { validate, onAnswer, ...view } = spec;
    return {
      ...view,
      handle: (choice, uuids) => {
        const a = { choice, uuids };
        const err = validate?.(a) ?? null;
        if (err) return err;
        onAnswer?.(uuids, choice);
        then(a);
        return null;
      },
    };
  }

  /** A bug in the automation must never end the game: report it and fall back to manual play. */
  private crash(e: unknown) {
    console.error(`[game ${this.id}] engine error`, e);
    this.main = null; this.prompts = []; this.awaitingTurn = false;
    this.addLog(`⚠ The automation hit an error (${(e as Error)?.message ?? e}). Continue with the manual tools; "Skip phase" restarts the automation at the next phase.`);
  }

  // ── Actions from browsers ──────────────────────────────────

  /** Returns an error message, or null if the action was applied. */
  handleAction(playerId: string, action: GameAction): string | null {
    const err = this.seeded(() => this.apply(playerId, action));
    if (!err) this.recorder?.({ t: 'act', player: playerId, action });
    if (!err) this.tutorial?.update(this); // has the learner done what this step asked?
    return err;
  }

  private apply(playerId: string, action: GameAction): string | null {
    const me = this.player(playerId);
    if (!me) return 'You are not a player in this game';
    if (action.type === 'chat') {
      const text = action.text.trim().slice(0, 300);
      if (text) this.log.push({ time: Date.now(), kind: 'chat', text: `${me.name}: ${text}` });
      return null;
    }
    if (!this.started) return 'Waiting for an opponent';

    // Conceding: the other player wins. It's a game action (not just a lobby button) so the
    // journal records it, and a restored game ends the same way.
    if (action.type === 'concede') {
      if (this.winner) return 'The game is already over';
      const other = this.players.find((p) => p.id !== me.id);
      flow.declareWinner(this, other?.id ?? 'draw', `${me.name} conceded`);
      this.main = null; // stop the rules process: nothing more to ask anyone
      return null;
    }

    // The tutorial's guide: its own buttons, and while it is active it decides what the learner may do.
    const guide = this.tutorial?.active && this.tutorial.learner === me.id ? this.tutorial : null;
    if (action.type === 'tutorial') return guide ? guide.command(this, action.cmd) : 'There is no tutorial running';
    if (guide && action.type !== 'respond' && action.type !== 'act') return guide.manualRefused;

    switch (action.type) {
      // ── Rules engine ──
      case 'respond': {
        const i = this.prompts.findIndex((p) => p.id === action.promptId && p.player === me.id);
        if (i < 0) return 'That question has already been answered';
        const prompt = this.prompts[i];
        const no = guide?.checkRespond(this, prompt, action.choice, action.uuids ?? []);
        if (no) return no;
        this.prompts.splice(i, 1);
        const err = prompt.handle(action.choice, action.uuids ?? []);
        if (err) this.prompts.splice(i, 0, prompt); // keep asking
        return err;
      }
      case 'act': {
        if (!this.awaitingTurn || this.priority !== me.id) return "It's not your turn";
        const err = actions.validate(this, me, action.action);
        if (err) return err;
        const no = guide?.checkAct(this, action.action);
        if (no) return no;
        this.awaitingTurn = false;
        this.resume(action.action);
        return null;
      }

      // ── Manual tools (always allowed: cards override the rules) ──
      case 'moveCard': return this.manualMove(me, action.uuid, action.to, action.position ?? 'top', action.faceDown);
      case 'draw': {
        const n = this.draw(me, Math.max(1, Math.min(10, Math.floor(action.count))));
        this.addLog(`${me.name} draws ${n} card${n === 1 ? '' : 's'} (manual).`);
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
        if (action.delta > 0) this.wound(f.card, 1, `${me.name} (manual)`);
        else { f.card.wounds = Math.max(0, f.card.wounds - 1); this.addLog(`${me.name} removes a wound from ${this.name(f.card)} (${f.card.wounds}).`); }
        return null;
      }
      case 'destroy': {
        const f = this.find(action.uuid);
        if (!f || !this.canTouch(me, f.card) || !isCharacter(f.card)) return 'You can only destroy your own characters';
        this.destroy(f.card);
        return null;
      }
      case 'statMod': {
        const f = this.find(action.uuid);
        if (!f || !STATS.includes(action.stat)) return 'Card not found';
        f.card.mods[action.stat] = (f.card.mods[action.stat] ?? 0) + Math.sign(action.delta);
        this.addLog(`${me.name} gives ${this.name(f.card)} ${action.delta > 0 ? '+1' : '−1'} ${action.stat} until Dusk.`);
        return null;
      }
      case 'renown': {
        me.renown = Math.max(0, me.renown + Math.sign(action.delta));
        this.addLog(`${me.name} ${action.delta > 0 ? 'gains' : 'loses'} 1 Renown (${me.renown}).`);
        return null;
      }
      case 'locationRenown': {
        const loc = this.location(action.location);
        if (!loc) return 'Unknown location';
        loc.renown = Math.max(0, loc.renown + Math.sign(action.delta));
        this.addLog(`${me.name} ${action.delta > 0 ? 'adds a Renown to' : 'removes a Renown from'} ${loc.name} (${loc.renown}).`);
        return null;
      }
      case 'setController': {
        const loc = this.location(action.location);
        if (!loc) return 'Unknown location';
        loc.controller = action.player;
        const who = this.player(action.player ?? '')?.name;
        this.addLog(who ? `${who} takes control of ${loc.name} (manual).` : `${loc.name} becomes uncontrolled (manual).`);
        return null;
      }
      case 'recruit': {
        const f = this.find(action.uuid);
        if (!f || f.card.owner !== null) return 'Only City cards can be recruited';
        if (f.card.controller && f.card.controller !== me.id) return 'Someone else controls that card';
        f.card.controller = f.card.controller ? null : me.id;
        this.addLog(f.card.controller ? `${me.name} takes control of ${f.card.def.name} (manual).` : `${me.name} releases ${f.card.def.name}.`);
        return null;
      }
      case 'takeFirstPlayer': {
        this.firstPlayer = me.id;
        this.addLog(`${me.name} takes the First Player Token (manual).`);
        return null;
      }
      case 'nextPhase': {
        // Escape hatch: skip ahead if the automation ever gets stuck.
        this.prompts = []; this.duel = null; this.priority = null; this.limbo = [];
        this.extraTurns = []; this.turnPerformer = null; this.delayed = this.delayed.filter((d) => !d.until);
        this.addLog(`${me.name} skips to the next phase (manual).`);
        const i = PHASES.indexOf(this.phase);
        if (i === PHASES.length - 1) {
          if (this.day >= 5) { this.start(flow.game(this, 'plunder')); return null; }
          this.day++; this.usedDay.clear(); this.lasting = [];
          this.start(flow.game(this, 'dawn'));
        } else this.start(flow.game(this, PHASES[Math.max(0, i + 1)]));
        return null;
      }
    }
  }

  // ── Prompts ────────────────────────────────────────────────

  ask(p: Omit<Prompt, 'id'>): void {
    // City Under Siege: "If the Raider player would ever be required to make a choice, choose for them."
    if (this.siege && p.player === this.siege.raiders) p = { ...p, player: defender(this).id, title: `⚔ For the Raiders: ${p.title}` };
    this.prompts = this.prompts.filter((x) => x.player !== p.player); // one question at a time per player
    this.prompts.push({ ...p, id: idFrom(this.rand, 8) });
  }
  promptFor(playerId: string) { return this.prompts.find((p) => p.player === playerId) ?? null; }

  // ── Card helpers used by the rules ─────────────────────────

  player(id: string | null) { return this.players.find((p) => p.id === id); }
  opponentOf(id: string) { return this.players.find((p) => p.id !== id)!; }
  location(id: string) { return this.locations.find((l) => l.id === id); }
  /** Next player clockwise (2 players: the other one). */
  nextPlayer(id: string) { const i = this.players.findIndex((p) => p.id === id); return this.players[(i + 1) % this.players.length].id; }

  /** All characters a player has in play (Home + City locations). */
  charactersOf(playerId: string): CardInstance[] {
    const p = this.player(playerId)!;
    return [...p.zones.home, ...this.locations.flatMap((l) => l.cards)].filter((c) => c.controller === playerId && isCharacter(c) && !c.faceDown);
  }
  leaderOf(playerId: string) { return this.charactersOf(playerId).find((c) => c.def.type === 'leader') ?? null; }
  crewCount(playerId: string) { return this.charactersOf(playerId).filter((c) => !isBrute(c)).length; }

  /** 'home' or a location id, for a card in play. */
  whereIs(c: CardInstance): LocationId | 'home' | null {
    const f = this.find(c.uuid);
    if (!f) return null;
    if (f.location) return f.location.id;
    return f.zone === 'home' ? 'home' : null;
  }

  /** Take a card out of wherever it is (including from under a character). */
  detach(c: CardInstance) {
    const f = this.find(c.uuid);
    if (f) f.list.splice(f.list.indexOf(c), 1);
  }

  /** Move a card to a list, keeping its state (used for moving characters). */
  relocate(c: CardInstance, dest: CardInstance[]) { this.detach(c); dest.push(c); }

  homeOf(c: CardInstance) { return this.player(c.controller)!.zones.home; }

  draw(p: PlayerState, n: number): number {
    let drawn = 0;
    for (let i = 0; i < n; i++) {
      if (p.zones.factionDeck.length === 0) this.reshuffleDiscard(p);
      const c = p.zones.factionDeck.shift();
      if (!c) break;
      p.zones.hand.push(c); drawn++;
    }
    return drawn;
  }

  reshuffleDiscard(p: PlayerState) {
    if (p.zones.discard.length === 0) return;
    p.zones.factionDeck.push(...p.zones.discard); p.zones.discard = [];
    shuffle(p.zones.factionDeck);
    if (this.siege?.raiders === p.id) this.addLog('The Siege deck ran out: the Siege discard pile is shuffled into a new Siege deck.');
    else this.addLog(`${p.name}'s Faction Deck ran out: their discard pile is shuffled into a new deck.`);
  }

  /** Send a card to the discard pile it belongs in (City cards → City discard). */
  discard(c: CardInstance) {
    this.detach(c);
    this.resetCard(c);
    // "When this card would be put in the discard pile, sink it instead" (Mysta), "…add it to The Grand Bazaar" (Eager Blade).
    if (scriptFor(c.def)?.whenDiscarded?.(this, c)) return;
    if (c.owner === null) this.cityDiscard.push(c);
    else this.player(c.owner)!.zones.discard.push(c);
  }

  toLocker(c: CardInstance) {
    const who = this.player(c.owner ?? c.controller); // decide BEFORE reset clears the controller
    this.detach(c);
    this.resetCard(c);
    if (who) who.zones.locker.push(c); else this.cityDiscard.push(c);
  }

  resetCard(c: CardInstance) {
    for (const a of [...c.attachments]) this.discard(a); // attachments follow their host out of play
    c.engaged = false; c.wounds = 0; c.mods = {}; c.faceDown = false;
    if (c.owner === null) c.controller = null;
  }

  /** Add wounds and destroy the character if wounds ≥ Resolve. */
  wound(c: CardInstance, n: number, source: string) {
    if (n <= 0) return;
    c.wounds += n;
    this.addLog(`${this.name(c)} suffers ${n} wound${n === 1 ? '' : 's'} (${c.wounds}/${stat(c, 'resolve')}) from ${source}.`);
    if (isCharacter(c) && c.wounds >= stat(c, 'resolve')) this.destroy(c);
  }

  /** Rulebook: destroyed characters go to The Locker (Brutes: discard pile). */
  destroy(c: CardInstance) {
    const wasLeader = c.def.type === 'leader';
    const controller = c.controller;
    this.addLog(`💀 ${c.def.name} is destroyed.`);
    if (this.duel) this.duel.pools[c.uuid] = 0;
    if (isBrute(c) || c.def.keywords?.includes('Brute Squad')) this.discard(c); else this.toLocker(c);
    if (wasLeader && controller) flow.checkAssassination(this);
  }

  /** How a viewer who may see this card sees it (used in prompts that reveal cards). */
  cardView(c: CardInstance): CardView {
    const v: CardView = { uuid: c.uuid, owner: c.owner, controller: c.controller, faceDown: false, engaged: c.engaged, wounds: c.wounds, def: c.def };
    if (isCharacter(c)) v.stats = Object.fromEntries(STATS.map((s) => [s, stat(c, s)]));
    v.auto = automationOf(c.def);
    const manual = scriptFor(c.def)?.manual;
    if (manual) v.manual = manual;
    return v;
  }

  // ── Manual moves ───────────────────────────────────────────

  private manualMove(me: PlayerState, uuid: string, to: ZoneRef, position: 'top' | 'bottom', faceDown?: boolean): string | null {
    const f = this.find(uuid);
    if (!f) return 'Card not found';
    if (!this.canTouch(me, f.card)) return "That isn't your card";

    const owner = f.card.controller ? this.player(f.card.controller)! : null;
    let dest: CardInstance[]; let destLabel: string;
    if (to.kind === 'player') {
      if (!owner) return 'Recruit this City card before moving it to your zones';
      dest = owner.zones[to.zone]; destLabel = ZONE_LABEL[to.zone];
    } else if (to.kind === 'location') {
      const loc = this.location(to.location)!;
      dest = loc.cards; destLabel = loc.name;
    } else if (to.kind === 'cityDeck') {
      if (f.card.owner) return 'Only City cards go to the City Deck';
      dest = this.cityDeck; destLabel = 'the City Deck';
    } else {
      if (f.card.owner) return 'Only City cards go to the City discard';
      dest = this.cityDiscard; destLabel = 'the City discard';
    }

    const wasPublic = !f.card.faceDown && !HIDDEN_LABELS.includes(f.label);
    this.detach(f.card);
    const inPlay = to.kind === 'location' || (to.kind === 'player' && (to.zone === 'home' || to.zone === 'duelingLine'));
    if (!inPlay) { const keep = f.card.faceDown; this.resetCard(f.card); f.card.faceDown = keep; if (owner && f.card.owner === null && to.kind === 'player') f.card.controller = owner.id; }
    if (faceDown !== undefined) f.card.faceDown = faceDown;
    else if (to.kind === 'player' && ['discard', 'locker', 'duelingLine'].includes(to.zone)) f.card.faceDown = false;
    const isDeck = (to.kind === 'player' && to.zone === 'factionDeck') || to.kind === 'cityDeck';
    if (isDeck && position === 'top') dest.unshift(f.card); else dest.push(f.card);

    const nowPublic = !f.card.faceDown && !HIDDEN_LABELS.includes(destLabel);
    this.addLog(`${me.name} moves ${wasPublic || nowPublic ? f.card.def.name : 'a card'} from ${f.label} to ${destLabel}.`);
    return null;
  }

  // ── Views (hidden information) ─────────────────────────────

  /** Build the filtered state a specific viewer is allowed to see. */
  viewFor(viewerId: string | null): GameView {
    const show = (c: CardInstance, visible: boolean): CardView => {
      const v: CardView = { uuid: c.uuid, owner: c.owner, controller: c.controller, faceDown: c.faceDown, engaged: c.engaged, wounds: c.wounds };
      if (!visible) return v;
      v.def = c.def;
      v.auto = automationOf(c.def);
      const manual = scriptFor(c.def)?.manual;
      if (manual) v.manual = manual;
      if (c.attachments.length) v.attachments = c.attachments.map((a) => show(a, true));
      if (isCharacter(c)) v.stats = Object.fromEntries(STATS.map((s) => [s, stat(c, s)]));
      if (Object.keys(c.mods).length) v.mods = c.mods;
      return v;
    };
    // A face-up card in a public place is visible to all; facedown only to its controller.
    const pub = (c: CardInstance) => show(c, !c.faceDown || c.controller === viewerId);
    const me = this.player(viewerId);
    const prompt = me ? this.promptFor(me.id) : null;
    const others = this.prompts.filter((p) => p.player !== viewerId);

    return {
      id: this.id,
      you: me ? me.id : null,
      phase: this.phase, day: this.day, firstPlayer: this.firstPlayer, priority: this.priority, winner: this.winner,
      players: this.players.map((p) => {
        const mine = p.id === viewerId;
        return {
          id: p.id, name: p.name, renown: p.renown, connected: p.connected,
          zones: {
            hand: p.zones.hand.map((c) => show(c, mine)),
            factionDeck: p.zones.factionDeck.map((c) => show(c, false)),
            approachDeck: p.zones.approachDeck.map((c) => show(c, mine)),
            discard: p.zones.discard.map(pub),
            locker: p.zones.locker.map(pub),
            duelingLine: p.zones.duelingLine.map(pub),
            home: p.zones.home.map(pub),
          },
        };
      }),
      locations: this.locations.map((l) => ({ id: l.id, name: l.name, image: l.image, renown: l.renown, controller: l.controller, cards: l.cards.map(pub) })),
      cityDeck: this.cityDeck.map((c) => show(c, false)),
      cityDiscard: this.cityDiscard.map(pub),
      log: this.log.slice(-200),
      logCards: this.logCards(this.log.slice(-200)),
      prompt: prompt ? {
        id: prompt.id, title: prompt.title, text: prompt.text, buttons: prompt.buttons, select: prompt.select,
        reveal: prompt.reveal,
      } : null,
      waitingOn: !prompt && others.length ? others.map((p) => p.waiting).join(' · ') : null,
      // In the tutorial, the learner's menus only offer what the current step asks for.
      actions: me ? this.tutorial?.filter(this, me.id, actions.available(this, me)) ?? actions.available(this, me) : [],
      watchers: this.watchers,
      tutorial: me && this.tutorial?.learner === me.id ? this.tutorial.view(this) : null,
      siege: this.siege ? { raiders: this.siege.raiders, difficulty: this.siege.difficulty, label: difficultyOf(this.siege.difficulty).name } : null,
      duel: this.duel ? {
        challenger: this.duel.challenger.uuid, target: this.duel.target.uuid, stat: this.duel.stat, stage: this.duel.stage,
        round: this.duel.round, active: this.duel.active?.uuid ?? null, pools: this.duel.pools, gambles: this.duel.gambles,
        played: this.duel.played,
        location: this.whereIs(this.duel.target) ?? this.whereIs(this.duel.challenger),
        gambled: this.duel.gambled, history: this.duel.history.slice(-8),
      } : null,
    };
  }

  // ── Lookup ─────────────────────────────────────────────────

  find(uuid: string): Found | null {
    const inList = (list: CardInstance[], base: Omit<Found, 'card' | 'list'>): Found | null => {
      for (const c of list) {
        if (c.uuid === uuid) return { ...base, card: c, list };
        const a = c.attachments.find((x) => x.uuid === uuid);
        if (a) return { ...base, card: a, list: c.attachments, host: c, label: `under ${c.def.name}` };
      }
      return null;
    };
    for (const p of this.players) {
      for (const zone of Object.keys(p.zones) as PlayerZone[]) {
        const r = inList(p.zones[zone], { label: ZONE_LABEL[zone], zone });
        if (r) return r;
      }
    }
    for (const l of this.locations) { const r = inList(l.cards, { label: l.name, location: l }); if (r) return r; }
    return inList(this.cityDeck, { label: 'the City Deck' }) ?? inList(this.cityDiscard, { label: 'the City discard' });
  }

  /** You may handle your own cards and shared City cards. */
  canTouch(me: PlayerState, c: CardInstance) { return c.controller === null || c.controller === me.id; }
  name(c: CardInstance) { return c.faceDown ? 'a facedown card' : c.def.name; }
  /**
   * Add a line to the log. `extra` carries layout hints (LogEntry): what the line is, numbers to draw as chips.
   * Lines written during a High Drama action (between beginAct and endAct) are grouped under that action.
   */
  addLog(text: string, extra: Partial<Pick<LogEntry, 'style' | 'quiet' | 'cut' | 'combat' | 'pressure' | 'tone'>> = {}) {
    const e: LogEntry = { time: Date.now(), kind: 'game', text, ...extra };
    const refs = this.cardRefs(text);
    if (refs.length) e.refs = refs;
    const tone = extra.tone ?? toneOf(text);
    if (tone) e.tone = tone;
    if (!e.style) {
      if (text.startsWith('──')) e.style = 'section';
      else if (/^[🏆🏁]/u.test(text)) e.style = 'banner';
      else if (/High Drama ends\.$/.test(text)) e.style = 'end';
    }
    if (this.actGroup !== null) e.grp = this.actGroup;
    this.log.push(e);
  }

  // ── Actions in the log ──────────────────────────────────────
  // Each High Drama action opens a group in the log: a header line ("Kaspar Dietrich · Move → The Forums") and
  // every line written until it's over (costs, Reactions, the duel…) under it. highDrama (flow.ts) and the
  // solo mode's loop (siege.ts) call beginAct before `perform` and endAct once the action has fully resolved.
  private actGroup: number | null = null;
  beginAct(act: LogAct, text?: string) {
    this.actGroup = null;
    const kind = act.kind[0].toUpperCase() + act.kind.slice(1);
    this.addLog(text ?? `${act.actor} · ${kind}${act.detail ? ` → ${act.detail}` : ''}`);
    const head = this.log[this.log.length - 1];
    head.act = act;
    this.actGroup = this.log.length - 1; // the header's index: unique, and the same on a replay
    head.grp = this.actGroup;
  }
  endAct() { this.actGroup = null; }

  // ── Card names in the log ───────────────────────────────────
  // The log is plain sentences ("Odette uses A Costly Accord…"). So that the page can show the card behind a name,
  // each game line notes where the names of this game's cards stand in it (LogEntry.refs). Only cards that exist
  // in this game count (every card made by `make`), which keeps a short name like "Greed" from matching in other
  // games. Longer names are tried first, so "Odette Dubois d'Arrent" wins over a card called "Odette", and a
  // name must stand as a whole word ("Yield" not inside "Yielding"). A log line only names a card once it is
  // public, so this reveals nothing.
  private defsByName = new Map<string, CardDef>();
  private namesLongestFirst: string[] | null = null;
  private noteName(def: CardDef) {
    const name = def.name.trim(); // some SailsDB names have trailing spaces
    if (name.length < 3 || this.defsByName.has(name)) return;
    this.defsByName.set(name, def);
    this.namesLongestFirst = null; // rebuilt on the next log line
  }
  private cardRefs(text: string): LogRef[] {
    if (!this.defsByName.size) return [];
    this.namesLongestFirst ??= [...this.defsByName.keys()].sort((a, b) => b.length - a.length);
    const refs: LogRef[] = [];
    const taken = (at: number, len: number) => refs.some((r) => at < r.at + r.len && r.at < at + len);
    const wordChar = (ch: string | undefined) => !!ch && /[\p{L}\p{N}]/u.test(ch);
    for (const name of this.namesLongestFirst) {
      for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + name.length)) {
        if (wordChar(text[at - 1]) || wordChar(text[at + name.length]) || taken(at, name.length)) continue;
        refs.push({ at, len: name.length, card: this.defsByName.get(name)!.id });
      }
    }
    return refs.sort((a, b) => a.at - b.at);
  }
  /** The faces of the cards the visible log names (GameView.logCards). */
  private logCards(lines: LogEntry[]): Record<string, CardView> {
    const out: Record<string, CardView> = {};
    for (const l of lines) for (const r of l.refs ?? []) {
      if (out[r.card]) continue;
      const def = ALL_CARDS.get(r.card);
      if (!def) continue;
      const v: CardView = { uuid: `log:${def.id}`, owner: null, controller: null, faceDown: false, engaged: false, wounds: 0, def, auto: automationOf(def) };
      const manual = scriptFor(def)?.manual;
      if (manual) v.manual = manual;
      out[r.card] = v;
    }
    return out;
  }

  /** A spectator's chat line: in the log, marked as from a spectator. Spectators can't do anything else. */
  spectatorChat(id: string, text: string) {
    const name = this.spectators.get(id);
    const t = text.trim().slice(0, 300);
    if (name && t) this.log.push({ time: Date.now(), kind: 'chat', text: `👁 ${name}: ${t}` });
  }

  setConnected(id: string, connected: boolean) {
    const p = this.player(id);
    if (!p || p.connected === connected) return;
    p.connected = connected;
    // A page refresh is a disconnect straight followed by a reconnect. If nothing happened in
    // between, take the "disconnected" line back instead of adding a pair of lines to the log.
    const last = this.log[this.log.length - 1];
    if (connected && last?.kind === 'game' && last.text === `${p.name} disconnected.`) { this.log.pop(); return; }
    this.addLog(`${p.name} ${connected ? 'reconnected' : 'disconnected'}.`);
  }
}

/**
 * Red or green in the log, read from the sentence: losses red, gains green. Kept to unmistakable wordings,
 * so a line nobody listed stays neutral rather than wrongly colored.
 */
export function toneOf(text: string): 'good' | 'bad' | undefined {
  if (/💀| is destroyed| suffers \d+ wounds?|claim fails|, failure\.|refuses the challenge|goes to The Locker \(over/u.test(text)) return 'bad';
  if (/, success\.$| controls The | collects \d+ Renown| recruits |joins .*'s Crew|heals \d+ wound/.test(text)) return 'good';
  return undefined;
}
