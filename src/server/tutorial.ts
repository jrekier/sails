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
import { MONTAIGNE, USSURA, VODACCE, CASTILLE } from './lessons.ts';

/**
 * Which tutorial. The five lessons of the series, one per faction (1 = the basics, then one mechanic each),
 * and the first Day of City Under Siege.
 */
export type TutorialKind = 'basic' | 'montaigne' | 'ussura' | 'vodacce' | 'castille' | 'siege';

/**
 * One lesson of the series. The basic lesson starts at Day 1 Dawn; the others start from a position set up
 * on Day 2 (`position`), so each one only teaches its own mechanic.
 */
export interface Lesson {
  kind: TutorialKind;
  number: number;          // 1–5 (0: the siege tutorial, outside the series)
  title: string;           // what it teaches
  faction: string;         // the faction it showcases
  blurb: string;           // one line for the lesson picker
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
  try { tutorialSetup(); return true; } catch { return false; }
}

/** The lessons whose cards are all in the database, for the lesson picker. */
export function availableLessons(): { kind: TutorialKind; number: number; title: string; faction: string; blurb: string }[] {
  return SERIES.filter((l) => { try { l.setup(); return true; } catch { return false; } })
    .map(({ kind, number, title, faction, blurb }) => ({ kind, number, title, faction, blurb }));
}

/** Everything a tutorial game is created with. */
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
      lesson: this.kind, lessonTitle: this.lesson.number ? `Lesson ${this.lesson.number} · ${this.lesson.faction}` : this.lesson.title,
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

/** The bot's script in lesson 1: Épée Sanglante and Jean, move Jean, move Odette, claim The Docks; in the duel, two set cards. */
function basicBot(g: Game, t: Tutorial): GameAction | null {
  {
    const p = g.promptFor(t.bot);
    const reply = (choice: string, uuids: string[] = []): GameAction => ({ type: 'respond', promptId: p!.id, choice, uuids });
    if (p) {
      const ids = p.buttons.map((b) => b.id);
      if (p.title.startsWith('Planning')) {
        return reply('choose', [t.them(g, 'Épée Sanglante')!.uuid, t.jean(g)!.uuid]);
      }
      if (p.title.includes('Épée Sanglante') && ids.includes('docks')) return reply('docks');
      if (p.title.startsWith('Reaction?')) return reply('pass');
      if (ids.includes('accept') && ids.includes('refuse')) return reply('accept');
      // Duel rounds: round 1 Valiant Spirit, round 3 Status Matters, later nothing.
      if (ids.includes('play') && ids.includes('gamble')) {
        const d = g.duel!;
        const card = d.round === 1 ? t.them(g, 'Valiant Spirit') : d.round === 3 ? t.them(g, 'Status Matters') : undefined;
        if (card && p.select?.uuids.includes(card.uuid)) return reply('play', [card.uuid]);
        return ids.includes('skip') ? reply('skip') : reply('gamble');
      }
      // Resolving a combat card: Jean's Technique in round 1, nothing else.
      if (ids.includes('resolve')) {
        const tech = p.buttons.find((b) => b.label.startsWith('Technique: Jean Urbain'));
        return g.duel?.round === 1 && tech ? reply(tech.id) : reply('resolve');
      }
      if (p.title.startsWith('Pay ') && ids.includes('cancel')) return reply('cancel');
      return null; // anything else: the normal bot knows how to answer
    }
    if (g.priority !== t.bot) return null;
    const jean = t.jean(g), odette = t.odette(g);
    const act = (action: HDAction): GameAction => ({ type: 'act', action });
    if (jean && g.whereIs(jean) === 'home') return act({ kind: 'move', performer: jean.uuid, to: 'forums' });
    if (odette && g.whereIs(odette) === 'home') return act({ kind: 'move', performer: odette.uuid, to: 'docks' });
    if (odette && g.whereIs(odette) === 'docks' && !odette.engaged && g.location('docks')!.controller !== t.bot) {
      return act({ kind: 'claim', performer: odette.uuid });
    }
    return act({ kind: 'pass' });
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

const threat = (g: Game, c: CardInstance | undefined) => (c && g.duel?.pools[c.uuid]) ?? 0;

// ── The steps ────────────────────────────────────────────────

const STEPS: Step[] = [
  {
    title: 'Welcome to Five Sails',
    next: "Let's go",
    text: 'This guided game teaches <b>7th Sea: City of Five Sails</b> by playing its first Day with you. '
      + 'You lead <b>Kaspar Dietrich</b> (Eisen); the bot plays <b>Odette Dubois d\'Arrent</b> (Montaigne). '
      + 'The cards and moves follow the examples in Pine Box\'s Learn to Play book.<br><br>'
      + 'There are three ways to win. At <b>Plunder</b>, have <b>7 Renown</b> ★ (Economic Victory) or control <b>all three City locations</b> (Dominance Victory). '
      + 'Or be the only player with a <b>Leader</b> left in play (Assassination Victory). '
      + 'If nobody has won after <b>Day 5</b>, the most Renown wins.',
  },
  {
    title: 'The table',
    next: 'Next',
    text: 'Your side is at the bottom: your <b>Home</b>, with your Approach Deck on its left, and your Faction Deck, discard pile and <b>The Locker</b> '
      + '(cards out of the game) on its right. Odette sits across from you.<br><br>'
      + 'Between you lies <b>the City</b>: The Docks, The Forums and The Grand Bazaar. Your Home is next to all three. '
      + 'Hover over any card to read it.',
    glow: () => ['ui:home-me', 'docks', 'forums', 'bazaar'],
  },
  {
    title: 'Your Leader',
    next: 'Next',
    text: 'Kaspar starts at your Home. His numbers: <b>Resolve 9</b> (he is destroyed at 9 wounds), <b>Combat 3</b> (for duels), '
      + '<b>Finesse 2</b> (how often he may gamble in a duel) and <b>Influence 2</b> (for claiming and parleying).<br><br>'
      + 'His <b>Panache 6</b> is how many cards you draw each Day, and his <b>Crew Cap 6</b> the most characters you may have in play. '
      + 'His text: when Kaspar <b>parleys</b>, he gains +2 Influence. You\'ll use that soon.',
    glow: (g, t) => [t.kaspar(g)?.uuid, 'ui:plaque-me'],
  },
  {
    title: 'Dawn: the City wakes up',
    next: 'Next',
    text: 'Each Day begins at <b>Dawn</b>: a card from the City Deck is dealt onto each location. Today: '
      + '<b>Knives Out</b> (an event) at The Docks, <b>Angeline Demone</b> (a Mercenary for hire) at The Forums, '
      + 'and <b>Guild Triskelion</b> (an attachment anyone there may equip) at The Grand Bazaar.<br><br>'
      + 'Locations also collect <b>Renown</b> ★. Whoever controls a location at Plunder takes the Renown on it.',
    glow: (g, t) => [t.city(g, 'Knives Out')?.uuid, t.angeline(g)?.uuid, t.city(g, 'Guild Triskelion')?.uuid],
  },
  {
    title: 'Planning: choose your approach',
    text: 'Your <b>Approach Deck</b> (open below the table) holds 5 characters and 5 schemes. '
      + 'Each Day both players secretly pick <b>one scheme and one character</b> from it; once used, they\'re gone for the rest of the game. '
      + 'A scheme adds Renown to the City and sets your <b>Initiative</b>: the higher one acts first.<br><br>'
      + 'Click <b>Suffer Not the Wicked</b> (Initiative 41) and <b>Terrell Brandt</b>, a duelist, then press <b>Confirm choice</b>.',
    glow: (g, t) => [t.me(g, 'Suffer Not the Wicked')?.uuid, t.terrell(g)?.uuid, 'ui:panel'],
    allowRespond: (p, _choice, uuids, g, t) => {
      if (!p.title.startsWith('Planning')) return null;
      const want = [t.me(g, 'Suffer Not the Wicked')?.uuid, t.terrell(g)?.uuid];
      return uuids.length === 2 && want.every((u) => u && uuids.includes(u)) ? null : 'For this lesson, pick Suffer Not the Wicked and Terrell Brandt.';
    },
    done: (g) => g.phase === 'highDrama' && g.awaitingTurn,
  },
  {
    title: 'Revealed!',
    next: 'Next',
    text: (g, t) => `Both approaches are revealed. Your scheme's Initiative (41) beats Odette's <b>Épée Sanglante</b> (26), `
      + 'so you take the <b>First Player</b> token ⚓ and act first today.<br><br>'
      + 'Terrell has joined your Crew at Home (that\'s called <i>mustering</i>). Then the schemes resolved: yours added a Renown to The Forums and to The Grand Bazaar, '
      + 'Odette\'s added one to The Docks. '
      + `Last, everyone drew cards: your Leader's Panache plus your scheme's modifier (+0), so <b>${n(g.player(t.learner)!.zones.hand.length, 'card')}</b> in your hand.`,
    glow: () => ['ui:plaque-me', 'docks', 'forums', 'bazaar', 'ui:hand'],
  },
  {
    title: 'High Drama',
    next: 'Next',
    text: 'Now the heart of the Day. Starting with the First Player, you take turns doing <b>one action</b> each: '
      + '<b>Move</b>, <b>Claim</b>, <b>Challenge</b>, <b>Recruit</b>, <b>Equip</b>, use a card\'s <b>Action</b>, or <b>Pass</b>. '
      + 'High Drama ends when both players pass in a row.<br><br>'
      + 'Click a card to see what it can do. In this guided Day, the menus only offer what the guide asks for.',
  },
  {
    title: 'Move Terrell',
    text: 'Click <b>Terrell Brandt</b> at your Home and choose <b>Move to The Forums</b> (or drag him there).<br><br>'
      + 'Leaving Home is free: he stays <b>en garde</b> (upright). Moving from one City location to another, or back Home, <b>engages</b> a character (turns it sideways), '
      + 'and an engaged character can\'t Move, Claim or Challenge.',
    glow: (g, t) => [t.terrell(g)?.uuid, 'forums'],
    allowAct: (a, g, t) => isMove(a, t.terrell(g), 'forums'),
    done: (g, t) => at(g, t.terrell(g), 'forums'),
  },
  {
    title: "Odette's turn",
    watch: true,
    text: 'Now Odette takes an action…',
    done: (g, t) => at(g, t.jean(g), 'forums'),
  },
  {
    title: 'Opposing characters',
    next: 'Next',
    text: 'Odette sent <b>Jean Urbain</b> to The Forums too. Characters at a location with an enemy are <b>opposing</b> each other: '
      + 'they can challenge each other, and when someone claims the location, both sides\' Influence counts.',
    glow: (g, t) => [t.jean(g)?.uuid, t.terrell(g)?.uuid],
  },
  {
    title: 'Send Kaspar to The Forums',
    text: '<b>Angeline Demone</b> is a Mercenary waiting at The Forums. To recruit her you need one of your characters at her location. '
      + 'Click <b>Kaspar</b> and choose <b>Move to The Forums</b>.',
    glow: (g, t) => [t.kaspar(g)?.uuid, 'forums'],
    allowAct: (a, g, t) => isMove(a, t.kaspar(g), 'forums'),
    done: (g, t) => at(g, t.kaspar(g), 'forums'),
  },
  {
    title: "Odette's turn",
    watch: true,
    text: 'Odette takes an action…',
    done: (g, t) => at(g, t.odette(g), 'docks'),
  },
  {
    title: 'Recruit a Mercenary',
    text: 'Odette went to The Docks herself. Your turn: click <b>Angeline Demone</b> and choose <b>Recruit</b>.<br><br>'
      + 'She costs <b>5</b>. You pay costs by discarding cards from your hand: each is worth 1 (a card with <b>Wealth</b> is worth 2). '
      + 'That would be most of your hand… but she is <b>Negotiable</b>.',
    glow: (g, t) => [t.angeline(g)?.uuid],
    allowAct: (a, g, t) => a.kind === 'recruit' && a.target === t.angeline(g)?.uuid,
    done: (g, t) => prompted(t, g, 'Pay ') || t.angeline(g)?.controller === t.learner,
  },
  {
    title: 'Parley',
    text: 'A Negotiable card can be <b>parleyed</b>: engage one of your non-Mercenary characters at its location to lower the cost by their Influence. '
      + 'Kaspar\'s Influence is 2, and his own text adds +2 when he parleys.<br><br>'
      + 'Press <b>Parley: engage Kaspar Dietrich (−4)</b>.',
    glow: () => ['ui:panel'],
    allowRespond: (p, choice, _u, g, t) => !p.title.startsWith('Pay ') || choice === `parley:${t.kaspar(g)?.uuid}` ? null
      : 'For this lesson, parley with Kaspar.',
    done: (g, t) => !!t.kaspar(g)?.engaged,
  },
  {
    title: 'Pay the rest',
    text: 'Kaspar is engaged and the cost is down to <b>1</b>. Select <b>one card</b> in your hand (they glow) and press <b>Pay</b>.<br><br>'
      + 'Keep <b>Breastplate</b>, though: you\'ll want it in a moment.',
    glow: () => ['ui:hand', 'ui:panel'],
    allowRespond: (p, choice, uuids, g, t) => {
      if (!p.title.startsWith('Pay ')) return null;
      if (choice !== 'pay') return 'For this lesson, pay with one card from your hand.';
      if (uuids.includes(t.me(g, 'Breastplate')?.uuid ?? '-')) return 'Keep Breastplate: pay with another card.';
      return null;
    },
    done: (g, t) => t.angeline(g)?.controller === t.learner,
  },
  {
    title: 'Angeline joins your Crew',
    next: 'Next',
    text: 'Recruited Mercenaries arrive <b>en garde</b> where they stand. Your Crew is now Kaspar, Terrell and Angeline: '
      + '3 of your Crew Cap of 6 (the ⚔ counter on your plaque). At Dusk she goes Home with the others and stays in your Crew.',
    glow: (g, t) => [t.angeline(g)?.uuid, 'ui:plaque-me'],
  },
  {
    title: "Odette's turn",
    watch: true,
    text: 'Odette takes an action…',
    done: (g, t) => g.location('docks')!.controller === t.bot,
  },
  {
    title: 'Claiming',
    next: 'Next',
    text: 'Odette <b>claimed</b> The Docks. Claiming engages the character and starts a <b>pressure</b>: each player adds up the Influence '
      + 'of their characters at that location, engaged or not. Odette had 3 against your 0. The higher total takes control; a tie fails.<br><br>'
      + 'The flag ⚑ shows who controls a location. At Plunder, Odette will take the Renown on The Docks.',
    glow: () => ['docks'],
  },
  {
    title: 'Claim The Forums',
    text: (g, t) => {
      const ours = g.location('forums')!.cards.filter((c) => c.controller === t.learner && c.def.type !== 'event');
      const sum = ours.reduce((s, c) => s + stat(c, 'influence'), 0);
      const theirs = g.location('forums')!.cards.filter((c) => c.controller === t.bot).reduce((s, c) => s + stat(c, 'influence'), 0);
      return 'Your turn. The Forums has a Renown ★ on it. Click <b>Angeline Demone</b> and choose <b>Claim The Forums</b>.<br><br>'
        + `All your characters there count: ${ours.map((c) => `${c.def.name.split(' ')[0]} ${stat(c, 'influence')}`).join(' + ')} = <b>${sum}</b>, against Jean's ${theirs}.`;
    },
    glow: (g, t) => [t.angeline(g)?.uuid, 'forums'],
    allowAct: (a, g, t) => a.kind === 'claim' && a.performer === t.angeline(g)?.uuid,
    done: (g, t) => g.location('forums')!.controller === t.learner,
  },
  {
    title: "Odette's turn",
    watch: true,
    text: 'Odette takes an action…',
    done: (g, t) => g.priority === t.learner && g.awaitingTurn && !g.prompts.length,
  },
  {
    title: 'Challenge!',
    text: 'Odette <b>passed</b>. That doesn\'t end the phase for her: if you act, she may act again.<br><br>'
      + 'Time for a duel. Click <b>Terrell Brandt</b> and choose <b>Challenge Jean Urbain</b>. Challenging engages Terrell. '
      + 'Jean may <b>accept</b> and duel, <b>refuse</b> and take wounds equal to Terrell\'s Combat (3), '
      + 'or another of Odette\'s characters there could <b>intervene</b> and duel in his place.',
    glow: (g, t) => [t.terrell(g)?.uuid, t.jean(g)?.uuid],
    allowAct: (a, g, t) => a.kind === 'challenge' && a.performer === t.terrell(g)?.uuid && a.target === t.jean(g)?.uuid,
    done: (g) => !!g.duel && g.duel.round >= 1,
  },
  {
    title: 'The duel',
    next: 'Next',
    text: 'Jean <b>accepts</b> and starts with <b>3 threat</b> ◆ (Terrell\'s Combat). The duelists take turns, Jean first. '
      + 'In their round, a duelist plays a <b>combat card</b> from hand, and its three values resolve in order:<br>'
      + '↩ <b>Riposte</b>: move that much of your threat onto your adversary<br>'
      + '⛨ <b>Parry</b>: remove that much of your threat<br>'
      + '➹ <b>Thrust</b>: add that much threat to your adversary<br>'
      + 'Threat still on you then becomes <b>wounds</b>, but never more than your adversary\'s Combat (3 for both). '
      + 'That cap is called <i>Restricted Hostilities</i>. The duel ends when nobody has threat left.',
    glow: () => ['ui:arena'],
  },
  {
    title: "Jean's round",
    watch: true,
    text: 'Jean plays round 1…',
    done: (g, t) => !!g.duel && g.duel.round >= 2 && prompted(t, g, 'Duel round'),
  },
  {
    title: 'Your round',
    text: (g, t) => `Round 1: ${roundText(g, 0)} His <b>Technique</b> added +1 Thrust. `
      + `Terrell now has <b>${threat(g, t.terrell(g))} threat</b>.<br><br>`
      + 'Your round. Select <b>Breastplate</b> in your hand (⛨ Parry 3) and press <b>Play selected card</b>.',
    glow: (g, t) => [t.me(g, 'Breastplate')?.uuid, 'ui:panel'],
    allowRespond: (p, choice, uuids, g, t) => !p.title.startsWith('Duel round') || (choice === 'play' && uuids[0] === t.me(g, 'Breastplate')?.uuid) ? null
      : 'For this lesson, play Breastplate.',
    done: (g, t) => g.duel?.played?.uuid === t.me(g, 'Breastplate')?.uuid,
  },
  {
    title: 'Use a Technique',
    text: 'Before a card resolves, a duelist may use one <b>Technique</b> (printed on the character or their attachments) '
      + 'and one <b>Maneuver</b> (printed on the card just played).<br><br>'
      + 'Terrell\'s Technique gives +1 Thrust: press <b>Technique: Terrell Brandt, +1 Thrust</b>, then <b>Resolve</b>.',
    glow: () => ['ui:panel'],
    allowRespond: (p, choice, _u, g) => {
      if (!p.buttons.some((b) => b.id === 'resolve')) return null;
      const used = (g.duel?.played?.thrust ?? 0) > 1;
      if (choice === 'resolve') return used ? null : "Use Terrell's Technique first.";
      if (choice.startsWith('ab:')) return p.buttons.find((b) => b.id === choice)?.label.includes('Terrell') ? null : "For this lesson, use Terrell's Technique.";
      return 'No need to adjust anything by hand: Breastplate is resolved for you.';
    },
    done: (g, t) => !!g.duel?.history.some((h) => h.by === t.terrell(g)?.uuid),
  },
  {
    title: "Jean's round",
    watch: true,
    text: 'Jean plays round 3…',
    done: (g, t) => !g.duel || (g.duel.round >= 4 && prompted(t, g, 'Duel round')),
  },
  {
    title: 'Gamble',
    text: (g, t) => `Round 2: ${roundText(g, 1)}<br>Round 3: ${roundText(g, 2)}<br><br>`
      + `Terrell has <b>${threat(g, t.terrell(g))} threat</b>, Jean ${threat(g, t.jean(g))}. `
      + 'Instead of a card from your hand, you may <b>gamble</b>: reveal the top 2 cards of your Faction Deck, play one, and the other sinks to the bottom. '
      + 'A duelist may gamble as many times per duel as their Finesse (Terrell: 1). Press <b>Gamble</b>.',
    glow: () => ['ui:panel'],
    allowRespond: (p, choice) => !p.title.startsWith('Duel round') || choice === 'gamble' ? null : 'For this lesson, gamble.',
    done: (g, t) => prompted(t, g, 'Gamble') || (g.duel?.history.length ?? 0) >= 4 || !g.duel,
  },
  {
    title: 'Pick your card',
    text: 'You revealed <b>Fight Through the Pain</b> (➹ Thrust 5) and <b>Iron Reply</b> (↩ Riposte 2, ➹ Thrust 1). '
      + 'Riposte sends Terrell\'s threat back to Jean; Thrust 5 hits harder, but Terrell keeps his threat and takes it as wounds.<br><br>'
      + 'Either works here. Click one and press <b>Play this one</b>, then <b>Resolve</b>. (A Maneuver button may appear: it\'s optional.)',
    glow: () => ['ui:panel'],
    done: (g) => (g.duel?.history.length ?? 4) >= 4,
  },
  {
    title: "Jean's round",
    watch: true,
    text: 'Jean plays round 5…',
    done: (g) => !g.duel,
  },
  {
    title: 'The duel is over',
    next: 'Next',
    text: (g, t) => {
      const jean = t.jean(g);
      const gone = !!jean && g.player(t.bot)!.zones.locker.includes(jean);
      return (gone
        ? 'Jean had too much threat and no card to stop it: his wounds reached his Resolve (4) and he was <b>destroyed</b>. '
          + 'Destroyed characters go to <b>The Locker</b>, out of the game. (Destroy the other <b>Leader</b> and you win at once!)<br><br>'
        : 'The duel is over: nobody has any threat left.<br><br>')
        + 'The cards played in a duel go to the discard pile, except that Terrell\'s own text returns <b>attachments</b> from his duel to your hand: '
        + 'Breastplate is back. Gambled cards are discarded too.';
    },
    glow: (g, t) => [t.terrell(g)?.uuid, 'ui:hand'],
  },
  {
    title: 'End High Drama',
    text: (g, t) => (g.priority === t.learner ? 'Odette passed again. ' : '')
      + 'You have nothing more you need to do today: press <b>Pass</b>. When both players pass in a row, High Drama ends.',
    glow: () => ['ui:panel'],
    allowAct: (a) => a.kind === 'pass',
    done: (g) => g.phase !== 'highDrama',
  },
  {
    title: 'Plunder',
    next: 'Next',
    text: (g, t) => {
      const me = g.player(t.learner)!, bot = g.player(t.bot)!;
      return 'High Drama ended and the game went through <b>Plunder</b>: first the Dominance check (nobody controls all three locations), '
        + 'then each player <b>collected the Renown</b> on the locations they control: you took The Forums\' ★, Odette The Docks\'. '
        + 'Then the Economic check: nobody has 7 yet.<br><br>'
        + `Renown: <b>you ${me.renown}</b>, Odette ${bot.renown}.`;
    },
    glow: () => ['ui:plaque-me', 'ui:plaque-opp'],
  },
  {
    title: 'Dusk',
    next: 'Next',
    text: 'Then <b>Dusk</b>: every location became uncontrolled, all characters went Home en garde (Angeline too: she\'s yours now), '
      + 'leftover City cards were discarded and the day\'s schemes went to The Locker. '
      + 'Renown nobody collected stays put: The Grand Bazaar still has its ★, waiting for someone to claim it. '
      + 'Last, each player discards down to their Leader\'s Panache.<br><br>'
      + 'Then a new Day began: Dawn dealt new City cards, and it\'s Planning again.',
    glow: () => ['bazaar', 'ui:home-me'],
  },
  {
    title: "You're ready!",
    next: 'Finish the tutorial',
    text: 'That was a whole Day. Days 2 to 5 work the same way, with a new scheme and character each Day.<br><br>'
      + 'Things you\'ll meet next: <b>Equip</b> an attachment on a character (from your hand, or from the City), cards\' own <b>Actions</b> and <b>Reactions</b>, '
      + '<b>Brutes</b>, and challenges with Finesse or Influence. Hover any card to read it: the ⚙ badge means the game resolves its text for you.<br><br>'
      + 'The guide steps aside now, and the bot plays for real. Good luck, Captain!',
  },
];

export const TUTORIAL_STEPS = STEPS.length;

// ── The series ───────────────────────────────────────────────

/** Lesson 1: the first Day (Eisen against Montaigne), from Dawn. */
const BASIC: Lesson = {
  kind: 'basic', number: 1, faction: 'Eisen', title: 'The basics',
  blurb: 'Kaspar Dietrich. A whole first Day: Planning, moving, claiming, recruiting with parley, your first duel.',
  steps: STEPS,
  setup: () => { const s = tutorialSetup(); return { ...s, botName: '🤖 Odette (tutorial bot)' }; },
  bot: basicBot,
  farewell: '🎓 Tutorial complete! The bot now plays for real. Good luck, Captain.',
};

/** The first Day of City Under Siege (tutorial-siege.ts): not part of the numbered series. */
const SIEGE_LESSON: Lesson = {
  kind: 'siege', number: 0, faction: 'City Under Siege', title: 'City Under Siege',
  blurb: 'The solo mode: hold the City against Captain Reis and her Raiders.',
  steps: SIEGE_STEPS,
  setup: () => { throw new Error('The siege tutorial is set up by index.ts (siegeTutorialSetup)'); },
  farewell: '🎓 Tutorial complete! The siege goes on: hold the City until the end of Day 5. Good luck, Captain.',
};

/** The five lessons, in order. Each showcases one faction and one part of the rules. */
export const SERIES: Lesson[] = [BASIC, MONTAIGNE, USSURA, VODACCE, CASTILLE];

export function lessonOf(kind: TutorialKind): Lesson {
  return kind === 'siege' ? SIEGE_LESSON : SERIES.find((l) => l.kind === kind) ?? BASIC;
}
