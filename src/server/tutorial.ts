// ─────────────────────────────────────────────────────────────
// The tutorial: a guided first game against the bot.
//
// Pine Box's Learn to Play book has no scripted first game, only short
// examples (Terrell challenges Jean, Philip claims The Docks, Kaspar
// parleys to recruit Angeline…). This file turns those examples into
// one real Day, played with the real rules engine:
//
//  • STACKED DECKS. The learner plays Kaspar Dietrich (Eisen), the bot
//    Odette Dubois d'Arrent (Montaigne). The top of each Faction Deck and
//    of the City Deck is fixed (Game `stacked`: setup doesn't shuffle), so
//    the same cards come up every time. Below them the decks are shuffled
//    here, once, when the game is created; the journal saves the order.
//
//  • A GUIDE (class Tutorial). A list of STEPS. Each step either explains
//    something and waits for "Next" (`next`), or asks the learner to do one
//    thing and waits until it's done (`done`, checked after every action by
//    Game.handleAction). While a step is current:
//      - the learner's menus only offer what it asks for (`allowAct`),
//      - answers to questions are checked (`allowRespond`),
//      - manual tools are off (they'd let you wander off the script).
//    The engine still runs every rule: the guide only narrows the choices.
//
//  • A SCRIPTED BOT (botMove). During the tutorial the bot doesn't think:
//    it picks the approach, moves, claims and plays the combat cards the
//    lesson needs. It waits while the guide is explaining (holdsBot), so
//    you see what it does right after reading about it. When the guide
//    finishes (or you skip it), the normal bot takes over for Days 2–5.
//
// TWO TUTORIALS share this guide (Tutorial.kind): 'basic', the first Day
// against Odette (STEPS below), and 'siege', a first Day of City Under
// Siege, the solo mode (tutorial-siege.ts). The siege one has no bot: the
// Raiders follow the Siege deck, and a step may put chosen Siege cards on
// top of that deck when it begins (`stack`), so the Raids teach the right
// lesson at the right moment.
//
// Saving: the guide's progress isn't saved separately. It is a function of
// the journal (every "Next" is a 'tutorial' action, and every step's `done`
// is re-checked after each replayed action), so a restored game comes back
// at the same step.
// ─────────────────────────────────────────────────────────────
import type { Game, CardInstance, Prompt } from './Game.ts';
import { ALL_CARDS, CITY_DECK, SAMPLE_DECKS } from './cards.ts';
import { stat } from './rules/stats.ts';
import type { AvailableAction, DeckList, GameAction, HDAction, TutorialView } from '../shared/types.ts';
import { SIEGE_STEPS } from './tutorial-siege.ts';

/** Which tutorial: the basic one (a guided Day against Odette), or the first Day of City Under Siege. */
export type TutorialKind = 'basic' | 'siege';

/**
 * One tutorial: its steps, decks, bot and farewell. (Named "lesson" since the five-lesson series of 5 Dec 2026,
 * replaced on 11 Dec by the single basic tutorial; `position` could start a tutorial mid-game, and is unused now.)
 */
export interface Lesson {
  kind: TutorialKind;
  number: number;          // 1: the basic tutorial, 0: the siege tutorial
  title: string;           // what it teaches
  faction: string;         // the faction it showcases
  blurb: string;           // one line describing it
  steps: Step[];
  /** The decks (stacked: top cards first), the City Deck, and the bot's name. */
  setup: () => { learner: DeckList; bot: DeckList; cityDeck: string[]; botName: string };
  /**
   * Set the board up before the first Planning: called once, when Planning first asks its question.
   * It moves cards only (no randomness), so a replayed game sets up exactly the same.
   */
  position?: (g: Game, t: Tutorial) => void;
  /** The bot's script (null: let the normal bot decide). */
  bot?: (g: Game, t: Tutorial) => GameAction | null;
  /** The last line in the log. */
  farewell: string;
}

// ── The cards ────────────────────────────────────────────────

/** A card id by name (and type, when two cards share a name: Leader vs character Kaspar). */
export function idOf(name: string, type?: string): string {
  // Trimmed: some SailsDB names end with a space ("When Least Expected ").
  for (const d of ALL_CARDS.values()) if (d.name.trim() === name && (!type || d.type === type)) return d.id;
  throw new Error(`Tutorial: card "${name}"${type ? ` (${type})` : ''} is missing from the card database`);
}

export function shuffled<T>(xs: T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** A Faction Deck: these cards on top, in this order, then the quick deck's other cards, shuffled, up to 40. */
export function factionDeck(leaderId: string, top: string[]): string[] {
  const quick = SAMPLE_DECKS.find((d) => d.leader === leaderId)?.faction ?? [];
  const rest = [...quick];
  for (const id of top) { const i = rest.indexOf(id); if (i >= 0) rest.splice(i, 1); }
  return [...top, ...shuffled(rest)].slice(0, Math.max(40, top.length));
}

/** True if the tutorial's cards are all in the database (real SailsDB cards, not placeholders). */
export function tutorialAvailable(): boolean {
  try { tutorialSetup(); basicSetup(); return true; } catch { return false; }
}

/**
 * Kaspar's deck from the first version of the tutorial (4 Dec 2026). The City Under Siege tutorial still uses it:
 * its steps count on this hand (tutorial-siege.ts).
 */
export function tutorialSetup(): { learner: DeckList; bot: DeckList; cityDeck: string[] } {
  const kaspar = idOf('Kaspar Dietrich', 'leader');
  const odette = idOf("Odette Dubois d'Arrent", 'leader');
  const learner: DeckList = {
    name: 'Kaspar Dietrich · tutorial deck',
    leader: kaspar,
    approach: [
      ...['Terrell Brandt', 'Philip Hase', 'Rosine Friese', 'Otto Streit', 'Wilhelm Dünst'].map((n) => idOf(n, 'character')),
      ...['Suffer Not the Wicked', "Kaspar's Occupation", 'Armed and Marshaled', 'The Song of Eisen', 'Forged for Battle'].map((n) => idOf(n, 'scheme')),
    ],
    // Day 1 hand (6 = Kaspar's Panache), then the two cards the duel's gamble reveals.
    faction: factionDeck(kaspar, ['Breastplate', 'Stratege', 'Langschwert', 'Yield', 'Precision', 'Seek Each Devil',
      'Fight Through the Pain', 'Iron Reply'].map((n) => idOf(n))),
  };
  const bot: DeckList = {
    name: "Odette Dubois d'Arrent · tutorial deck",
    leader: odette,
    approach: [
      ...['Jean Urbain', 'Henri Michelet', 'Bastien Girard', 'Aimée Barrere', 'Maxime de Lafayette'].map((n) => idOf(n, 'character')),
      ...['Épée Sanglante', 'Sworn Swords', 'Tea and Cakes', 'Hour of Blood', 'Diplomatic Envoy'].map((n) => idOf(n, 'scheme')),
    ],
    // Day 1 hand: Odette's Panache 7, −1 from Épée Sanglante = 6.
    faction: factionDeck(odette, ['Valiant Spirit', 'Status Matters', 'Gallant Deeds', 'A Costly Accord', 'Disarm', 'Mastercrafted Rapier'].map((n) => idOf(n))),
  };
  // Dawn deals the top card to The Docks, The Forums, The Grand Bazaar, in that order.
  const first = [idOf('Knives Out', 'event'), idOf('Angeline Demone', 'mercenary'), idOf('Guild Triskelion', 'attachment')];
  const cityDeck = [...first, ...shuffled(CITY_DECK.filter((id) => !first.includes(id)))];
  return { learner, bot, cityDeck };
}

// ── The guide ────────────────────────────────────────────────

type Text = string | ((g: Game, t: Tutorial) => string);
export interface Step {
  title: string;
  text: Text;
  /** Explanation: wait for the learner to press this button. */
  next?: string;
  /** Action: the step is over when this is true. */
  done?: (g: Game, t: Tutorial) => boolean;
  /** Nothing to do but watch the opponent. */
  watch?: boolean;
  /** Which High Drama actions the learner may take (none if missing). */
  allowAct?: (a: HDAction, g: Game, t: Tutorial) => boolean;
  /** Check an answer to a question: an error message, or null if it's fine (any answer if missing). */
  allowRespond?: (p: Prompt, choice: string, uuids: string[], g: Game, t: Tutorial) => string | null;
  /** What glows on screen. */
  glow?: (g: Game, t: Tutorial) => (string | undefined)[];
  /**
   * City Under Siege: when this step begins, these Siege cards (by name, first = top) are taken from the Siege
   * deck or its discard pile and put on top of the Siege deck, so the next Raids are the ones the lesson needs.
   */
  stack?: string[];
  /**
   * What a learner following the guide does here (used by test/tutorial.ts to play every lesson through).
   * Null: nothing to do yet (waiting for a question to appear).
   */
  demo?: (g: Game, t: Tutorial) => GameAction | null;
}

export class Tutorial {
  /** Index into this tutorial's steps. */
  step = 0;
  /** False once the guide is finished or skipped: from then on it's a normal game against the bot. */
  active = true;
  /** The learner reached the end of the lesson (not skipped): the lesson picker ticks it off. */
  completed = false;
  /** The lesson's set-up position has been put on the table. */
  positioned = false;
  readonly manualRefused = 'The manual tools are off during the tutorial. (Skip the tutorial to use them.)';

  /** `bot`: the opponent's seat (the bot, or in a siege tutorial the Raiders). */
  constructor(readonly learner: string, readonly bot: string, readonly kind: TutorialKind = 'basic') {}

  get lesson(): Lesson { return lessonOf(this.kind); }
  get steps(): Step[] { return this.lesson.steps; }

  // ── Finding cards ──
  /** A card by name, wherever it is, among the cards a player owns (or the City's, with owner null). */
  card(g: Game, name: string, owner: string | null): CardInstance | undefined {
    const all: CardInstance[] = [];
    const add = (xs: CardInstance[]) => { for (const c of xs) { all.push(c, ...c.attachments); } };
    // Where the lesson looks first: a deck can hold another copy of the same card, and the copy that matters
    // is the one in play, in hand, or just used.
    for (const l of g.locations) add(l.cards);
    const order = ['home', 'hand', 'duelingLine', 'discard', 'locker', 'approachDeck', 'factionDeck'] as const;
    for (const z of order) for (const p of g.players) add(p.zones[z]);
    add(g.cityDeck); add(g.cityDiscard); add(g.limbo);
    return all.find((c) => c.def.name.trim() === name && c.owner === owner);
  }
  me = (g: Game, name: string) => this.card(g, name, this.learner);
  them = (g: Game, name: string) => this.card(g, name, this.bot);
  city = (g: Game, name: string) => this.card(g, name, null);
  kaspar = (g: Game) => this.me(g, 'Kaspar Dietrich');
  terrell = (g: Game) => this.me(g, 'Terrell Brandt');
  jean = (g: Game) => this.them(g, 'Jean Urbain');
  odette = (g: Game) => this.them(g, "Odette Dubois d'Arrent");
  angeline = (g: Game) => this.city(g, 'Angeline Demone');
  /** The learner's current question, if any. */
  ask = (g: Game) => g.promptFor(this.learner);

  get current(): Step { return this.steps[Math.min(this.step, this.steps.length - 1)]; }

  /** A step begins: stack the Siege cards it asks for (see Step.stack). */
  private enter(g: Game) {
    const names = this.current.stack;
    if (!names?.length || !this.active) return;
    const raiders = g.player(this.bot);
    if (!raiders) return;
    for (const name of [...names].reverse()) {
      const c = [...raiders.zones.factionDeck, ...raiders.zones.discard].find((x) => x.def.name === name);
      if (!c) continue;
      g.detach(c);
      raiders.zones.factionDeck.unshift(c);
    }
  }

  // ── Called by Game ──

  /** After every action: move on past every step that is done. */
  update(g: Game) {
    // The lesson's starting position goes on the table when Planning first asks its question.
    if (!this.positioned && this.lesson.position && g.phase === 'planning' && g.prompts.some((p) => p.title.startsWith('Planning'))) {
      this.positioned = true;
      this.lesson.position(g, this);
    }
    while (this.active && this.current.done?.(g, this)) {
      this.step++;
      if (this.step >= this.steps.length) this.finish(g);
      else this.enter(g);
    }
  }

  /** The guide's own buttons. */
  command(g: Game, cmd: 'next' | 'skip'): string | null {
    if (cmd === 'skip') { g.addLog(`🎓 The tutorial is skipped: play on freely against ${this.kind === 'siege' ? 'the Raiders' : 'the bot'}.`); this.active = false; return null; }
    if (!this.current.next) return 'The guide is waiting for you to do what it asks.';
    this.step++;
    if (this.step >= this.steps.length) this.finish(g);
    else this.enter(g);
    return null;
  }

  private finish(g: Game) {
    this.active = false;
    this.completed = true;
    this.step = this.steps.length - 1;
    g.addLog(this.lesson.farewell);
  }

  /** May the learner take this High Drama action now? */
  checkAct(g: Game, a: HDAction): string | null {
    const s = this.current;
    if (s.next) return 'Read the guide first, then press its button.';
    return s.allowAct?.(a, g, this) ? null : 'For this lesson, do what the guide asks (it glows on the table).';
  }

  /** May the learner give this answer now? */
  checkRespond(g: Game, p: Prompt, choice: string, uuids: string[]): string | null {
    const s = this.current;
    if (s.next) return 'Read the guide first, then press its button.';
    return s.allowRespond?.(p, choice, uuids, g, this) ?? null;
  }

  /** The learner's menus only show the action the step asks for. */
  filter(g: Game, player: string, list: AvailableAction[]): AvailableAction[] {
    if (!this.active || player !== this.learner) return list;
    const s = this.current;
    if (s.next || !s.allowAct) return [];
    return list.filter((a) => s.allowAct!(a.action, g, this));
  }

  view(g: Game): TutorialView | null {
    if (!this.active) return null;
    const s = this.current;
    return {
      step: this.step + 1, total: this.steps.length, title: s.title,
      text: typeof s.text === 'function' ? s.text(g, this) : s.text,
      glow: (s.glow?.(g, this) ?? []).filter((x): x is string => !!x),
      next: s.next ?? null,
      watching: !!s.watch,
    };
  }

  /** The bot waits while the guide is explaining something. */
  holdsBot(): boolean { return this.active && !!this.current.next; }

  // ── The scripted bot ──

  /** The bot's next move during the tutorial (null: let the normal bot decide). */
  botMove(g: Game): GameAction | null {
    if (!this.active || !this.lesson.bot) return null; // the siege tutorial has no bot
    return this.lesson.bot(g, this);
  }
}

// ── Small helpers for the steps ──────────────────────────────

export const isMove = (a: HDAction, who: CardInstance | undefined, to: string) => a.kind === 'move' && a.performer === who?.uuid && a.to === to;
export const at = (g: Game, c: CardInstance | undefined, where: string) => !!c && g.whereIs(c) === where;
export const prompted = (t: Tutorial, g: Game, title: string) => !!t.ask(g)?.title.startsWith(title);
export const n = (x: number, one: string, many = `${one}s`) => `${x} ${x === 1 ? one : many}`;

/** Describe one round of the duel from its record (DuelExchange). */
export function roundText(g: Game, i: number): string {
  const d = g.duel;
  const h = d?.history[i];
  if (!d || !h) return '';
  const who = g.find(h.by)?.card.def.name ?? 'The duelist';
  const card = h.card ? g.find(h.card)?.card.def.name : null;
  if (!card) return `${who} played no card and took ${n(h.wounds, 'wound')}.`;
  const parts = [h.riposte && `riposted ${h.riposte}`, h.parry && `parried ${h.parry}`, `thrust ${h.thrust}`].filter(Boolean).join(', ');
  return `${who} played <b>${card}</b>${h.gambled ? ' (gambled)' : ''}: ${parts}, and took ${n(h.wounds, 'wound')}.`;
}


// ── Building blocks for steps and bots ──────────────────────

/** A deck from names: the Leader, five characters, five schemes, and the top of the Faction Deck. */
function deck(name: string, leader: string, characters: string[], schemes: string[], top: string[]): DeckList {
  const lid = idOf(leader, 'leader');
  return {
    name, leader: lid,
    approach: [...characters.map((c) => idOf(c, 'character')), ...schemes.map((s) => idOf(s, 'scheme'))],
    faction: factionDeck(lid, top.map((c) => idOf(c))),
  };
}

/** The City Deck: these three on The Docks, The Forums and The Grand Bazaar at Dawn, the rest shuffled. */
function city(first: string[]): string[] {
  const ids = first.map((c) => idOf(c));
  return [...ids, ...shuffled(CITY_DECK.filter((id) => !ids.includes(id)))];
}

/** The learner's answer to Planning. */
const plan = (scheme: string, character: string) => (g: Game, t: Tutorial): GameAction | null => {
  const p = t.ask(g);
  if (!p?.title.startsWith('Planning')) return null;
  return { type: 'respond', promptId: p.id, choice: 'choose', uuids: [t.me(g, scheme)!.uuid, t.me(g, character)!.uuid] };
};
const planCheck = (scheme: string, character: string) => (p: Prompt, _c: string, uuids: string[], g: Game, t: Tutorial) => {
  if (!p.title.startsWith('Planning')) return null;
  const want = [t.me(g, scheme)?.uuid, t.me(g, character)?.uuid];
  return uuids.length === 2 && want.every((u) => u && uuids.includes(u)) ? null : `For this lesson, pick ${scheme} and ${character}.`;
};

/** A High Drama action from the learner's menu, as a demo. */
const act = (pick: (a: HDAction, g: Game, t: Tutorial) => boolean) => (g: Game, t: Tutorial): GameAction | null => {
  const a = g.viewFor(t.learner).actions.find((x) => pick(x.action, g, t));
  return a ? { type: 'act', action: a.action } : null;
};
/** An answer to the learner's current question, as a demo (null if the question isn't there yet). */
const answer = (title: string, choice: (p: Prompt, g: Game, t: Tutorial) => string | null, uuids: (p: Prompt, g: Game, t: Tutorial) => string[] = () => []) =>
  (g: Game, t: Tutorial): GameAction | null => {
    const p = t.ask(g);
    if (!p || !p.title.includes(title)) return null;
    const c = choice(p, g, t);
    return c === null ? null : { type: 'respond', promptId: p.id, choice: c, uuids: uuids(p, g, t) };
  };
const button = (p: Prompt, label: string) => p.buttons.find((b) => b.label.startsWith(label))?.id ?? null;

const isAct = (a: HDAction, kind: HDAction['kind'], performer?: CardInstance, extra: (a: HDAction) => boolean = () => true) =>
  a.kind === kind && (!performer || ('performer' in a && a.performer === performer.uuid)) && extra(a);
/** A printed value as a number (a dash counts as 0). */
const num = (x: unknown) => (typeof x === 'number' ? x : 0);
const threatOf = (g: Game, c: CardInstance | undefined) => (c && g.duel?.pools[c.uuid]) ?? 0;

/**
 * A scripted bot: what it picks in Planning, its turns, and how it answers duels. Anything it isn't told about:
 * pass a Reaction, cancel a payment, let the normal bot decide the rest.
 */
interface BotScript {
  plan: [scheme: string, character: string];  // Day 1 only: later Days, the normal bot picks
  /** Paying a cost: discard these cards first (by name). */
  pay?: string[];
  /** A Reaction prompt: which button (null: pass). */
  react?: (p: Prompt, g: Game, t: Tutorial) => string | null;
  turn: (g: Game, t: Tutorial) => HDAction | null;          // null: pass
  respond?: 'accept' | 'refuse';
  /** The duel: which card from hand this round (null: gamble if allowed, else play nothing). */
  card?: (g: Game, t: Tutorial) => CardInstance | undefined;
  /** Use this Technique / Maneuver button when resolving (by label start), if offered. */
  resolve?: (g: Game, t: Tutorial) => string | null;
  other?: (p: Prompt, g: Game, t: Tutorial) => string | null; // any other question: a button id (null: default bot)
  /** A question that selects cards (a performer, a target): which cards. */
  pick?: (p: Prompt, g: Game, t: Tutorial) => string[] | null;
}
function scripted(s: BotScript) {
  return (g: Game, t: Tutorial): GameAction | null => {
    const p = g.promptFor(t.bot);
    if (p) {
      const reply = (choice: string, uuids: string[] = []): GameAction => ({ type: 'respond', promptId: p.id, choice, uuids });
      const ids = p.buttons.map((b) => b.id);
      if (p.title.startsWith('Planning')) return g.day === 1 ? reply('choose', [t.them(g, s.plan[0])!.uuid, t.them(g, s.plan[1])!.uuid]) : null;
      if (p.title.startsWith('Reaction?')) return reply(s.react?.(p, g, t) ?? 'pass');
      if (ids.includes('accept') && (ids.includes('refuse') || ids.includes('intervene'))) return reply(s.respond === 'refuse' && ids.includes('refuse') ? 'refuse' : 'accept');
      if (ids.includes('play') && (ids.includes('gamble') || ids.includes('skip'))) {
        const c = s.card?.(g, t);
        if (c && p.select?.uuids.includes(c.uuid)) return reply('play', [c.uuid]);
        return ids.includes('skip') ? reply('skip') : ids.includes('gamble') ? reply('gamble') : reply('play', [p.select!.uuids[0]]);
      }
      if (ids.includes('resolve')) {
        const want = s.resolve?.(g, t);
        const b = want ? p.buttons.find((x) => x.id.startsWith('ab:') && x.label.startsWith(want)) : undefined;
        return reply(b ? b.id : 'resolve');
      }
      const other = s.other?.(p, g, t);
      if (other) return reply(other);
      if (p.title.startsWith('Pay ') && s.pay && p.select) {
        const c = g.player(t.bot)!.zones.hand.find((x) => s.pay!.includes(x.def.name.trim()) && p.select!.uuids.includes(x.uuid));
        if (c) return reply('pay', [c.uuid]);
      }
      const picked = p.select ? s.pick?.(p, g, t) : null;
      if (picked) return reply(p.buttons.find((b) => b.primary)?.id ?? p.buttons[0].id, picked);
      if (p.title.startsWith('Pay ') && ids.includes('cancel')) return reply('cancel');
      return null;
    }
    if (g.priority !== t.bot || !g.awaitingTurn) return null;
    const a = s.turn(g, t);
    return { type: 'act', action: a ?? { kind: 'pass' } };
  };
}

const watching = (title: string, text: string, done: Step['done']): Step => ({ title, text, watch: true, done });

// ── The tutorial's decks ─────────────────────────────────────

/**
 * Everything the tutorial is created with. Kaspar (Eisen, the learner) against Odette (Montaigne, the bot).
 * The top cards are the lesson: your Day 1 hand, the two cards your gamble reveals, Odette's hand, and the
 * three City cards of Day 1's Dawn. Everything below is shuffled once, here.
 */
export function basicSetup(): { learner: DeckList; bot: DeckList; cityDeck: string[]; botName: string } {
  return {
    learner: deck('Kaspar Dietrich · tutorial deck', 'Kaspar Dietrich',
      ['Terrell Brandt', 'Philip Hase', 'Rosine Friese', 'Otto Streit', 'Wilhelm Dünst'],
      ['Suffer Not the Wicked', "Kaspar's Occupation", 'Armed and Marshaled', 'The Song of Eisen', 'Forged for Battle'],
      // Day 1 hand (Kaspar's Panache 6), then the two cards the duel's gamble reveals.
      ['Yield', 'Greed', 'Breastplate', 'Commanding', 'Stratege', 'Seek Each Devil', 'Iron Reply', 'Fight Through the Pain']),
    bot: deck("Odette Dubois d'Arrent · tutorial deck", "Odette Dubois d'Arrent",
      ['Jean Urbain', 'Henri Michelet', 'Bastien Girard', 'Aimée Barrere', 'Maxime de Lafayette'],
      ['Épée Sanglante', 'Sworn Swords', 'Tea and Cakes', 'Hour of Blood', 'Diplomatic Envoy'],
      // Day 1 hand: Odette's Panache 7, −1 from Épée Sanglante = 6.
      ['Valiant Spirit', 'A Costly Accord', 'Éventail', 'Gallant Deeds', 'Disarm', 'Status Matters']),
    // Dawn deals the top card to The Docks, The Forums, The Grand Bazaar, in that order.
    cityDeck: city(['Knives Out', 'Angeline Demone', 'Guild Triskelion']),
    botName: '🤖 Odette (tutorial bot)',
  };
}

// ── Who's who ────────────────────────────────────────────────

const kaspar = (g: Game, t: Tutorial) => t.me(g, 'Kaspar Dietrich');
const terrell = (g: Game, t: Tutorial) => t.me(g, 'Terrell Brandt');
const angeline = (g: Game, t: Tutorial) => t.city(g, 'Angeline Demone');
const jean = (g: Game, t: Tutorial) => t.them(g, 'Jean Urbain');
const odette = (g: Game, t: Tutorial) => t.them(g, "Odette Dubois d'Arrent");
const forums = (g: Game) => g.location('forums')!;
const myTurn = (g: Game, t: Tutorial) => g.priority === t.learner && g.awaitingTurn && !g.prompts.length;
const inHand = (g: Game, t: Tutorial, name: string) => g.player(t.learner)!.zones.hand.find((c) => c.def.name.trim() === name);
/** Influence at The Forums, per side. */
const forumsTotals = (g: Game, t: Tutorial) => {
  const sum = (who: string) => forums(g).cards.filter((c) => c.controller === who && c.def.type !== 'event' && c.def.type !== 'attachment')
    .reduce((s, c) => s + num(stat(c, 'influence')), 0);
  return { mine: sum(t.learner), theirs: sum(t.bot) };
};
/** The learner's answer with these cards selected and the question's main button. */
const pick = (p: Prompt, uuids: string[]): GameAction => ({ type: 'respond', promptId: p.id, choice: p.buttons.find((b) => b.primary)?.id ?? p.buttons[0].id, uuids });

// ── The steps ────────────────────────────────────────────────
// One Day and a bit: from Day 1's Dawn to Day 2's Planning. The bot acts on every turn of High Drama:
// it contests The Forums, challenges Terrell (with Odette's Reaction on top), plays a Risk against you,
// equips an attachment, and only passes once it has nothing left.

const STEPS: Step[] = [
  {
    title: 'Welcome to Five Sails',
    next: "Let's go",
    text: 'This guided game teaches <b>7th Sea: City of Five Sails</b> by playing a whole Day with you, up to the next Day\'s Planning. '
      + 'You lead <b>Kaspar Dietrich</b> (Eisen); the bot plays <b>Odette Dubois d\'Arrent</b> (Montaigne), and she won\'t sit still.<br><br>'
      + 'There are three ways to win. At <b>Plunder</b>, have <b>7 Renown</b> ★ (Economic Victory) or control <b>all three City locations</b> (Dominance Victory). '
      + 'Or be the only player with a <b>Leader</b> left in play (Assassination Victory). '
      + 'If nobody has won after <b>Day 5</b>, the most Renown wins.',
  },
  {
    title: 'The table',
    next: 'Next',
    text: 'Your side is at the bottom: your <b>Home</b>, with your Approach Deck on its left, and your Faction Deck, discard pile and <b>The Locker</b> '
      + '(cards out of the game) on its right. Odette sits across from you.<br><br>'
      + 'Between you lies <b>the City</b>: The Docks, The Forums and The Grand Bazaar. Your Home is next to all three; '
      + 'The Docks and The Grand Bazaar are only next to The Forums. Hover over any card to read it.',
    glow: () => ['ui:home-me', 'docks', 'forums', 'bazaar'],
  },
  {
    title: 'Your Leader',
    next: 'Next',
    text: 'Kaspar starts at your Home. His numbers: <b>Resolve 9</b> (he is destroyed at 9 wounds), <b>Combat 3</b> (for duels), '
      + '<b>Finesse 2</b> (how often he may gamble in a duel) and <b>Influence 2</b> (for claiming and parleying).<br><br>'
      + 'His <b>Panache 6</b> is how many cards you draw each Day, and his <b>Crew Cap 6</b> the most characters you may have in play. '
      + 'His text: when Kaspar <b>parleys</b>, he gains +2 Influence. You\'ll use that soon.',
    glow: (g, t) => [kaspar(g, t)?.uuid, 'ui:plaque-me'],
  },
  {
    title: 'Dawn: the City wakes up',
    next: 'Next',
    text: 'Each Day begins at <b>Dawn</b>: a card from the City Deck is dealt onto each location. Today: '
      + '<b>Knives Out</b> (an event) at The Docks, <b>Angeline Demone</b> (a Mercenary for hire) at The Forums, '
      + 'and <b>Guild Triskelion</b> (an attachment anyone there may equip) at The Grand Bazaar.<br><br>'
      + 'Locations also collect <b>Renown</b> ★. Whoever controls a location at Plunder takes the Renown on it.',
    glow: (g, t) => [t.city(g, 'Knives Out')?.uuid, angeline(g, t)?.uuid, t.city(g, 'Guild Triskelion')?.uuid],
  },
  {
    title: 'Planning: choose your approach',
    text: 'Your <b>Approach Deck</b> (open below the table) holds 5 characters and 5 schemes. '
      + 'Each Day both players secretly pick <b>one scheme and one character</b> from it; once used, they\'re gone for the rest of the game. '
      + 'A scheme adds Renown to the City and sets your <b>Initiative</b>: the higher one acts first.<br><br>'
      + 'Click <b>Suffer Not the Wicked</b> (Initiative 41) and <b>Terrell Brandt</b>, a duelist, then press <b>Confirm choice</b>.',
    glow: (g, t) => [t.me(g, 'Suffer Not the Wicked')?.uuid, terrell(g, t)?.uuid, 'ui:panel'],
    allowRespond: planCheck('Suffer Not the Wicked', 'Terrell Brandt'),
    demo: plan('Suffer Not the Wicked', 'Terrell Brandt'),
    done: (g) => g.phase === 'highDrama' && g.awaitingTurn,
  },
  {
    title: 'Revealed!',
    next: 'Next',
    text: (g, t) => 'Both approaches are revealed. Your Initiative (41) beats Odette\'s <b>Épée Sanglante</b> (26), '
      + 'so you take the <b>First Player</b> token ⚓ and act first today. Terrell joined your Crew at Home (that\'s <i>mustering</i>), and so did Odette\'s <b>Jean Urbain</b>.<br><br>'
      + 'Then the schemes resolved. Yours added a Renown to The Forums and to The Grand Bazaar. '
      + `Odette put hers on <b>The Forums</b> too: it now holds ${forums(g).renown} ★, and that's where today's fight will be. `
      + `Last, everyone drew cards: you have <b>${n(g.player(t.learner)!.zones.hand.length, 'card')}</b> (Panache 6, +0 from your scheme).`,
    glow: () => ['ui:plaque-me', 'forums', 'ui:hand'],
  },
  {
    title: 'High Drama',
    next: 'Next',
    text: 'Now the heart of the Day. Starting with the First Player, you take turns doing <b>one action</b> each: '
      + '<b>Move</b>, <b>Claim</b>, <b>Challenge</b>, <b>Recruit</b>, <b>Equip</b>, play a card\'s <b>Action</b>, or <b>Pass</b>. '
      + 'High Drama ends when both players pass in a row.<br><br>'
      + 'Click a card to see what it can do. While the guide is on, the menus only offer what it asks for.',
  },
  {
    title: 'Move Terrell',
    text: 'Click <b>Terrell Brandt</b> at your Home and choose <b>Move to The Forums</b> (or drag him there).<br><br>'
      + 'Leaving Home is free: he stays <b>en garde</b> (upright). Moving from one City location to another, or back Home, <b>engages</b> a character (turns it sideways), '
      + 'and an engaged character can\'t Move, Claim or Challenge.',
    glow: (g, t) => [terrell(g, t)?.uuid, 'forums'],
    allowAct: (a, g, t) => isAct(a, 'move', terrell(g, t), (x) => x.kind === 'move' && x.to === 'forums'),
    demo: act((a, g, t) => isAct(a, 'move', terrell(g, t), (x) => x.kind === 'move' && x.to === 'forums')),
    done: (g, t) => at(g, terrell(g, t), 'forums'),
  },
  watching("Odette's turn", 'Odette takes her action…', (g, t) => at(g, jean(g, t), 'forums')),
  {
    title: 'She answers',
    text: (g, t) => 'Odette sent <b>Jean Urbain</b> to The Forums. Characters at the same location as an enemy are <b>opposing</b>: '
      + 'they can challenge each other, and when someone claims the location, both sides\' Influence counts. '
      + `(Jean has ${stat(jean(g, t)!, 'influence')} Influence there: her scheme gives Musketeers +1 at a location with 2 or more Renown.)<br><br>`
      + '<b>Angeline Demone</b>, a Mercenary, waits at The Forums for someone to hire her. To recruit her you need a character of yours there: '
      + 'move <b>Kaspar</b> to The Forums.',
    glow: (g, t) => [kaspar(g, t)?.uuid, 'forums'],
    allowAct: (a, g, t) => isAct(a, 'move', kaspar(g, t), (x) => x.kind === 'move' && x.to === 'forums'),
    demo: act((a, g, t) => isAct(a, 'move', kaspar(g, t), (x) => x.kind === 'move' && x.to === 'forums')),
    done: (g, t) => at(g, kaspar(g, t), 'forums'),
  },
  watching("Odette's turn", 'Odette takes her action…', (g, t) => at(g, odette(g, t), 'forums')),
  {
    title: 'Recruit a Mercenary',
    text: (g, t) => {
      const { mine, theirs } = forumsTotals(g, t);
      return `Odette came in person. At The Forums it's now <b>${mine} Influence against ${theirs}</b>: if she claims, she wins. You need more people there.<br><br>`
        + 'Click <b>Angeline Demone</b> and choose <b>Recruit</b>. She costs <b>5</b>: you pay costs by discarding cards from your hand, '
        + 'each worth 1 (a card with <b>Wealth</b> is worth 2). That would be most of your hand… but she is <b>Negotiable</b>.';
    },
    glow: (g, t) => [angeline(g, t)?.uuid],
    allowAct: (a, g, t) => a.kind === 'recruit' && a.target === angeline(g, t)?.uuid,
    demo: act((a, g, t) => a.kind === 'recruit' && a.target === angeline(g, t)?.uuid),
    done: (g, t) => prompted(t, g, 'Pay ') || angeline(g, t)?.controller === t.learner,
  },
  {
    title: 'Parley',
    text: 'A Negotiable card can be <b>parleyed</b>: engage one of your non-Mercenary characters at its location to lower the cost by their Influence. '
      + 'Kaspar\'s Influence is 2, and his own text adds +2 when he parleys.<br><br>'
      + 'Press <b>Parley: engage Kaspar Dietrich (−4)</b>.',
    glow: () => ['ui:panel'],
    allowRespond: (p, choice, _u, g, t) => !p.title.startsWith('Pay ') || choice === `parley:${kaspar(g, t)?.uuid}` ? null
      : 'For this lesson, parley with Kaspar.',
    demo: answer('Pay ', (p, g, t) => `parley:${kaspar(g, t)!.uuid}`),
    done: (g, t) => !!kaspar(g, t)?.engaged,
  },
  {
    title: 'Pay the rest',
    text: 'Kaspar is engaged and the cost is down to <b>1</b>. Select <b>Stratege</b> in your hand and press <b>Pay</b>. '
      + '(Any card would do; the others have jobs today.)',
    glow: (g, t) => [inHand(g, t, 'Stratege')?.uuid, 'ui:panel'],
    allowRespond: (p, choice, uuids, g, t) => {
      if (!p.title.startsWith('Pay ')) return null;
      return choice === 'pay' && uuids.length === 1 && uuids[0] === inHand(g, t, 'Stratege')?.uuid ? null : 'For this lesson, pay with Stratege.';
    },
    demo: answer('Pay ', () => 'pay', (_p, g, t) => [inHand(g, t, 'Stratege')!.uuid]),
    done: (g, t) => angeline(g, t)?.controller === t.learner,
  },
  {
    title: 'Angeline joins your Crew',
    next: 'Next',
    text: (g, t) => {
      const { mine, theirs } = forumsTotals(g, t);
      return 'A recruited Mercenary arrives <b>en garde</b> where she stands. Your Crew is now Kaspar, Terrell and Angeline: '
        + '3 of your Crew Cap of 6 (the [crew] counter on your plaque). At Dusk she goes Home with the others and stays in your Crew.<br><br>'
        + `At The Forums it's <b>${mine} against ${theirs}</b>: a tie, and a tie fails. Odette has to do something about that.`;
    },
    glow: (g, t) => [angeline(g, t)?.uuid, 'ui:plaque-me'],
  },
  watching("Odette's turn", 'Odette takes her action…', (g, t) => prompted(t, g, 'Jean Urbain challenges')),
  {
    title: 'You are challenged!',
    text: '<b>Jean Urbain challenges Terrell</b> (a Combat challenge: Jean has Combat 3). You have three answers:<br>'
      + '• <b>Accept</b>: Terrell duels, starting with 3 threat ◆ (Jean\'s Combat).<br>'
      + '• <b>Refuse</b>: no duel, but Terrell takes 3 wounds at once.<br>'
      + '• <b>Intervene</b>: another en garde character of yours here engages and duels in his place (Angeline could).<br><br>'
      + 'Terrell is a fine duelist: press <b>Accept</b>.',
    glow: (g, t) => [terrell(g, t)?.uuid, jean(g, t)?.uuid, 'ui:panel'],
    allowRespond: (p, choice) => !p.title.includes('challenges') || choice === 'accept' ? null : 'For this lesson, accept.',
    demo: answer('challenges', () => 'accept'),
    done: (g, t) => prompted(t, g, 'Reaction?') || (!!g.duel && g.duel.round >= 1),
  },
  {
    title: 'A Reaction against you, and yours',
    text: (g, t) => prompted(t, g, 'Greed') ? 'Who performs Greed? It must be one of your characters where the Renown is moving: '
      + 'tap <b>Kaspar Dietrich</b> at The Forums (the duel is folded away so you can see him), then press <b>Perform</b>.'
      : 'The moment Terrell accepted, Odette used her Leader\'s <b>Reaction</b>: <i>when a challenge is accepted at this location, move an adjacent Renown here</i>. '
      + 'She wants The Grand Bazaar\'s ★ on The Forums, where she means to win.<br><br>'
      + 'Things that happen open <b>windows</b>, and in a window players may use <b>Reactions</b> that fit. You hold one: '
      + '<b>Greed</b>, <i>when a Renown would be moved to or from your performer\'s location, cancel the movement</i>. '
      + 'Kaspar is at The Forums, so press <b>Greed</b> (it costs nothing). Kaspar is engaged, but a Reaction doesn\'t mind.',
    glow: (g, t) => (prompted(t, g, 'Greed') ? [kaspar(g, t)?.uuid, 'ui:panel'] : [inHand(g, t, 'Greed')?.uuid, 'ui:panel']),
    allowRespond: (p, choice) => (p.title.startsWith('Reaction?') && p.buttons.some((b) => b.label.includes('Greed')) && choice === 'pass'
      ? 'For this lesson, use Greed.' : null),
    demo: (g, t) => {
      const p = t.ask(g);
      if (!p) return null;
      if (p.title.startsWith('Reaction?')) return { type: 'respond', promptId: p.id, choice: button(p, 'Greed') ?? 'pass', uuids: [] };
      if (p.select?.uuids.includes(kaspar(g, t)!.uuid)) return pick(p, [kaspar(g, t)!.uuid]);
      return null;
    },
    done: (g) => !!g.duel && g.duel.round >= 1 && g.log.some((l) => l.text.includes('Greed')),
  },
  {
    title: 'The duel',
    next: 'Next',
    text: (g) => `Greed cancelled the move: The Grand Bazaar keeps its ★, and The Forums stays at ${forums(g).renown}.<br><br>`
      + 'Now the duel. Terrell starts with <b>3 threat</b> ◆, and as the one who accepted he plays first. '
      + 'In their round, a duelist plays a <b>combat card</b> from hand, and its three values resolve in order:<br>'
      + '↩ <b>Riposte</b>: move that much of your threat onto your adversary<br>'
      + '⛨ <b>Parry</b>: remove that much of your threat<br>'
      + '➹ <b>Thrust</b>: add that much threat to your adversary<br>'
      + 'Threat still on you then becomes <b>wounds</b>, but never more than your adversary\'s Combat (3 for both): that cap is called <i>Restricted Hostilities</i>. '
      + 'The duel ends when nobody has threat left.',
    glow: () => ['ui:arena'],
  },
  {
    title: 'Your round',
    text: 'Select <b>Yield</b> in your hand (⛨ Parry 2, ➹ Thrust 4) and press <b>Play selected card</b>.',
    glow: (g, t) => [inHand(g, t, 'Yield')?.uuid, 'ui:panel'],
    allowRespond: (p, choice, uuids, g, t) => !p.title.startsWith('Duel round') || (choice === 'play' && uuids[0] === inHand(g, t, 'Yield')?.uuid) ? null
      : 'For this lesson, play Yield.',
    demo: answer('Duel round', () => 'play', (_p, g, t) => [inHand(g, t, 'Yield')!.uuid]),
    done: (g, t) => !!g.duel?.played && g.duel.played.uuid === t.me(g, 'Yield')?.uuid,
  },
  {
    title: 'Use a Technique',
    text: 'Before a card resolves, a duelist may use one <b>Technique</b> (printed on the character or their attachments) '
      + 'and one <b>Maneuver</b> (printed on the card just played).<br><br>'
      + 'Terrell\'s Technique gives +1 Thrust: press <b>Technique: Terrell Brandt, +1 Thrust</b>, then <b>Resolve</b>.',
    glow: () => ['ui:panel'],
    allowRespond: (p, choice, _u, g) => {
      if (!p.buttons.some((b) => b.id === 'resolve')) return null;
      const used = num(g.duel?.played?.thrust) > 4;
      if (choice === 'resolve') return used ? null : "Use Terrell's Technique first.";
      if (choice.startsWith('ab:')) return p.buttons.find((b) => b.id === choice)?.label.includes('Terrell') ? null : "For this lesson, use Terrell's Technique.";
      return 'No need to adjust anything by hand: Yield is resolved for you.';
    },
    demo: (g, t) => {
      const p = t.ask(g);
      if (!p || !p.buttons.some((b) => b.id === 'resolve')) return null;
      const tech = button(p, 'Technique: Terrell');
      return { type: 'respond', promptId: p.id, choice: tech && num(g.duel?.played?.thrust) <= 4 ? tech : 'resolve', uuids: [] };
    },
    done: (g, t) => !!g.duel?.history.some((h) => h.by === terrell(g, t)?.uuid),
  },
  watching("Jean's round", 'Jean plays his round…', (g, t) => !g.duel || (g.duel.round >= 3 && prompted(t, g, 'Duel round'))),
  {
    title: 'Gamble',
    text: (g, t) => `Round 1: ${roundText(g, 0)}<br>Round 2: ${roundText(g, 1)}<br><br>`
      + `Terrell has <b>${threatOf(g, terrell(g, t))} threat</b>, Jean ${threatOf(g, jean(g, t))}. Nothing left in your hand is a good answer, so <b>gamble</b>: `
      + 'reveal the top 2 cards of your Faction Deck, play one, and the other sinks to the bottom. '
      + 'A duelist may gamble as many times per duel as their Finesse (Terrell: 1). Press <b>Gamble</b>.',
    glow: () => ['ui:panel'],
    allowRespond: (p, choice) => !p.title.startsWith('Duel round') || choice === 'gamble' ? null : 'For this lesson, gamble.',
    demo: answer('Duel round', () => 'gamble'),
    done: (g, t) => prompted(t, g, 'Gamble') || (g.duel?.history.length ?? 3) >= 3,
  },
  {
    title: 'Pick your card',
    text: 'You revealed <b>Iron Reply</b> (↩ Riposte 2, ➹ Thrust 1) and <b>Fight Through the Pain</b> (➹ Thrust 5). '
      + 'Riposte sends Terrell\'s threat back to Jean, so Terrell takes no wounds. Thrust 5 hits harder, but Terrell keeps his threat and takes it as wounds.<br><br>'
      + 'Pick <b>Iron Reply</b> and press <b>Play this one</b>, then <b>Resolve</b> (skip its Maneuver).',
    glow: () => ['ui:panel'],
    allowRespond: (p, choice, uuids, g, t) => (p.title.startsWith('Gamble') && !uuids.includes(t.me(g, 'Iron Reply')?.uuid ?? '-') ? 'For this lesson, play Iron Reply.' : null),
    demo: (g, t) => {
      const p = t.ask(g);
      if (!p) return null;
      if (p.title.startsWith('Gamble')) return pick(p, [t.me(g, 'Iron Reply')!.uuid]);
      if (p.buttons.some((b) => b.id === 'resolve')) return { type: 'respond', promptId: p.id, choice: 'resolve', uuids: [] };
      return null;
    },
    done: (g) => (g.duel?.history.length ?? 3) >= 3,
  },
  watching("Jean's round", 'Jean plays his round…', (g) => !g.duel),
  {
    title: 'The duel is over',
    next: 'Next',
    text: (g, t) => {
      const j = jean(g, t);
      const gone = !!j && g.player(t.bot)!.zones.locker.includes(j);
      return (gone
        ? 'Jean had threat and no card left to stop it: his wounds reached his Resolve (4) and he was <b>destroyed</b>. '
          + 'Destroyed characters go to <b>The Locker</b>, out of the game. (Destroy the other <b>Leader</b> and you win at once!)<br><br>'
        : 'The duel is over: nobody has threat left.<br><br>')
        + `Terrell has ${n(terrell(g, t)?.wounds ?? 0, 'wound')}. The cards played in a duel go to the discard pile. And the duel was Odette's action: it's your turn.`;
    },
    glow: (g, t) => [terrell(g, t)?.uuid],
  },
  {
    title: 'Claim The Forums',
    text: (g, t) => {
      const { mine, theirs } = forumsTotals(g, t);
      return `With Jean gone, it's <b>${mine} Influence against ${theirs}</b> at The Forums. Click <b>Angeline Demone</b> and choose <b>Claim The Forums</b>.<br><br>`
        + 'Claiming engages the character and starts a <b>pressure</b>: each player adds up the Influence of their characters there, engaged or not. '
        + 'The higher total takes control; a tie fails.';
    },
    glow: (g, t) => [angeline(g, t)?.uuid, 'forums'],
    allowAct: (a, g, t) => isAct(a, 'claim', angeline(g, t)),
    demo: act((a, g, t) => isAct(a, 'claim', angeline(g, t))),
    done: (g, t) => forums(g).controller === t.learner,
  },
  watching("Odette's turn", 'Odette takes her action…', (g, t) => prompted(t, g, 'A Costly Accord') || t.ask(g)?.buttons.some((b) => b.id === 'engage') === true),
  {
    title: 'A Risk against you',
    text: 'The flag ⚑ on The Forums is yours, for now. Odette played a <b>Risk</b>, one of the event cards of the Faction Deck: <b>A Costly Accord</b>. '
      + '<i>Target an opposing en garde non-Leader: they may engage. If they don\'t, Odette claims this location.</i><br><br>'
      + 'She picked Terrell. Engaging him costs you little now (the duel is done), and refusing would hand her The Forums. '
      + 'Choose to <b>engage</b> Terrell.',
    glow: (g, t) => [terrell(g, t)?.uuid, 'ui:panel'],
    allowRespond: (p, choice) => {
      const eng = p.buttons.find((b) => /engage/i.test(b.label) || b.id === 'engage' || b.id === 'yes');
      return eng && choice !== eng.id ? 'For this lesson, engage Terrell.' : null;
    },
    demo: (g, t) => {
      const p = t.ask(g);
      if (!p) return null;
      const eng = p.buttons.find((b) => /engage/i.test(b.label) || b.id === 'engage' || b.id === 'yes');
      return eng ? { type: 'respond', promptId: p.id, choice: eng.id, uuids: [] } : null;
    },
    done: (g, t) => !!terrell(g, t)?.engaged && myTurn(g, t),
  },
  {
    title: 'Equip an attachment',
    text: 'You kept The Forums. Your turn: protect your Leader. Click <b>Breastplate</b> in your hand and choose <b>Equip to Kaspar Dietrich</b>, '
      + 'then pay its cost (1) with <b>Seek Each Devil</b>.<br><br>'
      + 'An <b>attachment</b> stays on a character and adds its text: the next time Kaspar would be wounded, Breastplate takes one wound off and is destroyed. '
      + 'A character can carry one Weapon, one Armor and one Attire (plus one Offhand). Attachments dealt to the City can be equipped too, by anyone with a character there.',
    glow: (g, t) => [inHand(g, t, 'Breastplate')?.uuid, kaspar(g, t)?.uuid],
    allowAct: (a, g, t) => isAct(a, 'equip', kaspar(g, t), (x) => x.kind === 'equip' && x.target === t.me(g, 'Breastplate')?.uuid),
    allowRespond: (p, choice, uuids, g, t) => (p.title.startsWith('Pay ') && choice === 'pay' && uuids[0] !== inHand(g, t, 'Seek Each Devil')?.uuid
      ? 'For this lesson, pay with Seek Each Devil.' : null),
    demo: (g, t) => {
      const p = t.ask(g);
      if (p?.title.startsWith('Pay ')) return { type: 'respond', promptId: p.id, choice: 'pay', uuids: [inHand(g, t, 'Seek Each Devil')!.uuid] };
      if (p) return null;
      return act((a, gg, tt) => isAct(a, 'equip', kaspar(gg, tt), (x) => x.kind === 'equip' && x.target === tt.me(gg, 'Breastplate')?.uuid))(g, t);
    },
    done: (g, t) => g.find(t.me(g, 'Breastplate')!.uuid)?.host === kaspar(g, t),
  },
  watching("Odette's turn", 'Odette takes her action…', (g, t) => myTurn(g, t)),
  {
    title: 'Send her home',
    text: (g, t) => {
      const { mine, theirs } = forumsTotals(g, t);
      return `Odette equipped <b>Éventail</b>, a fan for Diplomats: +1 Influence while she is en garde. At The Forums it's ${mine} against ${theirs} now: `
        + 'a claim by her would fail, but she is still in your way, and Plunder is coming.<br><br>'
        + 'Play your own Risk. Click <b>Commanding</b> in your hand and use its <b>Leader Action</b> with Kaspar: <i>target an opposing character, move them Home</i>. '
        + 'Tap <b>Odette</b> and press <b>Target</b>. (It costs 0. Kaspar is engaged, but this Action doesn\'t ask for an en garde performer.)';
    },
    glow: (g, t) => [inHand(g, t, 'Commanding')?.uuid, odette(g, t)?.uuid],
    allowAct: (a, g, t) => a.kind === 'useAbility' && a.target === t.me(g, 'Commanding')?.uuid,
    allowRespond: (p, _c, uuids, g, t) => (p.select && p.select.uuids.includes(odette(g, t)?.uuid ?? '-') && !uuids.includes(odette(g, t)!.uuid)
      ? 'For this lesson, target Odette.' : null),
    demo: (g, t) => {
      const p = t.ask(g);
      if (!p) return act((a, gg, tt) => a.kind === 'useAbility' && a.target === tt.me(gg, 'Commanding')?.uuid)(g, t);
      if (p.select?.uuids.includes(odette(g, t)!.uuid)) return pick(p, [odette(g, t)!.uuid]);
      if (p.select?.uuids.includes(kaspar(g, t)!.uuid)) return pick(p, [kaspar(g, t)!.uuid]);
      return null;
    },
    done: (g, t) => g.whereIs(odette(g, t)!) === 'home' && !t.ask(g),
  },
  watching("Odette's turn", 'Odette takes her action…', (g, t) => myTurn(g, t)),
  {
    title: 'End High Drama',
    text: 'Odette <b>passed</b>: back Home, far from The Forums, she has nothing useful left to do. Passing doesn\'t end the phase on its own: '
      + 'if you act, she may act again. When both players pass in a row, High Drama ends.<br><br>'
      + 'You\'ve done what you came for: press <b>Pass</b>.',
    glow: () => ['ui:panel'],
    allowAct: (a) => a.kind === 'pass',
    demo: (g, t) => (myTurn(g, t) ? { type: 'act', action: { kind: 'pass' } } : null),
    done: (g) => g.phase !== 'highDrama',
  },
  {
    title: 'Plunder',
    next: 'Next',
    text: (g, t) => {
      const me = g.player(t.learner)!, bot = g.player(t.bot)!;
      return 'The game then went through <b>Plunder</b>: first the Dominance check (nobody controls all three locations), '
        + 'then each player <b>collected the Renown</b> on the locations they control: The Forums\' ★ are yours. '
        + 'Then the Economic check: nobody has 7 yet.<br><br>'
        + `Renown: <b>you ${me.renown}</b>, Odette ${bot.renown}.`;
    },
    glow: () => ['ui:plaque-me', 'ui:plaque-opp'],
  },
  {
    title: 'Dusk',
    next: 'Next',
    text: 'Then <b>Dusk</b>: every location became uncontrolled, all characters went Home en garde (Angeline too: she\'s yours now), '
      + 'leftover City cards were discarded and the Day\'s schemes went to The Locker. '
      + 'Renown nobody collected stays put: The Grand Bazaar still has its ★, thanks to Greed. '
      + 'Last, each player discards down to their Leader\'s Panache.',
    glow: () => ['bazaar', 'ui:home-me'],
  },
  {
    title: 'Day 2: your choice',
    text: (g, t) => 'A new Day: Dawn dealt new City cards, and Planning asks again. Read the new City cards, then pick <b>any scheme and character</b> '
      + 'you like from your Approach Deck, and Confirm.<br><br>'
      + 'Things to weigh: a high <b>Initiative</b> lets you act first; a scheme\'s Panache modifier changes how many cards you draw; '
      + 'and Odette will be back, with a new character of her own.',
    glow: () => ['ui:panel', 'docks', 'forums', 'bazaar'],
    demo: (g, t) => {
      const p = t.ask(g);
      if (!p?.title.startsWith('Planning')) return null;
      const left = g.player(t.learner)!.zones.approachDeck;
      const s = left.find((c) => c.def.type === 'scheme'), c = left.find((x) => x.def.type === 'character');
      return { type: 'respond', promptId: p.id, choice: 'choose', uuids: [s!.uuid, c!.uuid] };
    },
    done: (g, t) => g.day === 2 && !g.prompts.some((p) => p.player === t.learner && p.title.startsWith('Planning')),
  },
  {
    title: "You're ready!",
    next: 'Finish the tutorial',
    text: 'That\'s the whole rhythm of the game: Dawn, Planning, High Drama, Plunder, Dusk, five times over.<br><br>'
      + 'You\'ve moved, recruited and parleyed, claimed, answered a challenge, dueled with a Technique and a gamble, '
      + 'used a Reaction, played a Risk, and equipped an attachment. Other things you\'ll meet: Brutes (cheap characters from your hand), '
      + 'challenges with Finesse or Influence, and many cards with their own twists. Hover any card to read it: the ⚙ badge means the game resolves its text for you.<br><br>'
      + 'The guide steps aside now, and Odette plays for real. Good luck, Captain!',
  },
];

export const TUTORIAL_STEPS = STEPS.length;

/** The bot's script: every turn it does something until it has nothing left. */
const basicBot = scripted({
  plan: ['Épée Sanglante', 'Jean Urbain'],
  turn: (g, t) => {
    const j = jean(g, t), o = odette(g, t), tr = terrell(g, t), ang = angeline(g, t);
    const hand = g.player(t.bot)!.zones.hand;
    const has = (name: string) => hand.find((c) => c.def.name.trim() === name);
    // 1. Contest The Forums.
    if (j && g.whereIs(j) === 'home') return { kind: 'move', performer: j.uuid, to: 'forums' };
    if (o && g.whereIs(o) === 'home' && !o.engaged && at(g, j, 'forums')) return { kind: 'move', performer: o.uuid, to: 'forums' };
    // 2. Angeline tied the count: Jean challenges Terrell.
    if (j && at(g, j, 'forums') && !j.engaged && ang?.controller === t.learner && at(g, tr, 'forums')) {
      return { kind: 'challenge', performer: j.uuid, target: tr!.uuid };
    }
    // 3. You claimed The Forums: A Costly Accord on Terrell (engage him, or Odette claims).
    const accord = has('A Costly Accord');
    if (accord && o && at(g, o, 'forums') && !o.engaged && forums(g).controller === t.learner && tr && !tr.engaged) {
      const play = g.viewFor(t.bot).actions.find((x) => x.action.kind === 'useAbility' && x.action.target === accord.uuid && !x.disabled);
      if (play) return play.action;
    }
    // 4. Éventail on Odette (+1 Influence while en garde).
    const fan = has('Éventail');
    if (fan && o && at(g, o, 'forums')) {
      const eq = g.viewFor(t.bot).actions.find((x) => x.action.kind === 'equip' && x.action.target === fan.uuid && !x.disabled);
      if (eq) return eq.action;
    }
    return null; // nothing left: pass
  },
  respond: 'accept',
  pay: ['Disarm', 'Gallant Deeds', 'Status Matters'],
  // Jean's round: Valiant Spirit, with his Technique. Later rounds: nothing (he's out of answers).
  card: (g, t) => (g.duel?.round === 2 ? t.them(g, 'Valiant Spirit') : undefined),
  resolve: (g) => (g.duel?.round === 2 ? 'Technique: Jean Urbain' : null),
  // Odette's Reaction: move The Grand Bazaar's Renown to The Forums.
  react: (p) => p.buttons.find((b) => b.label.startsWith("Odette Dubois d'Arrent"))?.id ?? null,
  other: (p) => {
    if (p.title.includes('Épée Sanglante') && p.buttons.some((b) => b.id === 'forums')) return 'forums';
    if (p.title.startsWith('Odette') && p.buttons.some((b) => b.id === 'bazaar')) return 'bazaar';
    return null;
  },
  // A Costly Accord's target: Terrell.
  pick: (p, g, t) => {
    const tr = terrell(g, t), o = odette(g, t);
    if (tr && p.select!.uuids.includes(tr.uuid)) return [tr.uuid];
    if (o && p.select!.uuids.includes(o.uuid)) return [o.uuid];
    return null;
  },
});

// ── The two tutorials ────────────────────────────────────────

/** The tutorial: a guided Day against Odette, up to Day 2's Planning. */
const BASIC: Lesson = {
  kind: 'basic', number: 1, faction: 'Eisen', title: 'Tutorial',
  blurb: 'Kaspar Dietrich against Odette: a whole Day, up to the next Planning.',
  steps: STEPS,
  setup: basicSetup,
  bot: basicBot,
  farewell: '🎓 Tutorial complete! Odette now plays for real. Good luck, Captain.',
};

/** The first Day of City Under Siege (tutorial-siege.ts). */
const SIEGE_LESSON: Lesson = {
  kind: 'siege', number: 0, faction: 'City Under Siege', title: 'City Under Siege',
  blurb: 'The solo mode: hold the City against Captain Reis and her Raiders.',
  steps: SIEGE_STEPS,
  setup: () => { throw new Error('The siege tutorial is set up by index.ts (siegeTutorialSetup)'); },
  farewell: '🎓 Tutorial complete! The siege goes on: hold the City until the end of Day 5. Good luck, Captain.',
};

export function lessonOf(kind: TutorialKind): Lesson {
  return kind === 'siege' ? SIEGE_LESSON : BASIC;
}
