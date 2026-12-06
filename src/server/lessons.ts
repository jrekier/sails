// ─────────────────────────────────────────────────────────────
// Lessons 2–5 of the tutorial series (lesson 1, the basics, is in tutorial.ts).
//
// Each lesson showcases one faction and one part of the rules:
//   2. Montaigne (Odette): duels: accept, refuse, intervene; Maneuvers and their costs.
//   3. Ussura (Yevgeni): attachments: equip from hand and from the City, slots, an attachment as a combat card.
//   4. Vodacce (Don Constanzo): characters from hand: Brutes, Thugs, pressure bonuses, expendable allies.
//   5. Castille (Soline): Risks, Reactions and winning: a Dominance Victory.
//
// The faction styles follow a two-time World champion's overview
// (tomsepicgaming.com, July 2023): Montaigne the best duelists, forcing and extending duels;
// Ussura a combo deck around the hammer and Yevgeni; Vodacce taking as many actions as possible with
// expendable Thugs; Castille denying the opponent's actions and winning on Renown.
//
// How a lesson works is explained in tutorial.ts (stacked decks, the guide, the scripted bot). What's new
// here is the set-up POSITION: lessons 2–5 start on Day 2, with a character already in each Crew and some
// Renown scored, so each lesson only teaches its own idea. `position()` runs once, when Planning first asks
// its question (Tutorial.update), and only moves cards, so a replayed game sets up exactly the same.
//
// Every step has a `demo`: what a learner following the guide does. test/tutorial.ts plays each lesson
// through with it, so a change in the engine that breaks a lesson fails the tests.
// ─────────────────────────────────────────────────────────────
import type { Game, CardInstance, Prompt } from './Game.ts';
import type { DeckList, GameAction, HDAction, LocationId } from '../shared/types.ts';
import { CITY_DECK } from './cards.ts';
import { stat } from './rules/stats.ts';
import { idOf, shuffled, factionDeck, at, prompted, n, roundText, type Lesson, type Step, type Tutorial } from './tutorial.ts';

// ── Building blocks ──────────────────────────────────────────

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

/**
 * The set-up position: Day 2, after a first Day that went 1–1. Each player has mustered one character (now
 * at Home) and used one scheme (in The Locker). Cards are only moved, so this replays exactly.
 */
function dayTwo(g: Game, t: Tutorial, mine: { character: string; scheme: string; top?: string[] }, theirs: { character: string; scheme: string }) {
  // Cards to put back on top of the learner's Faction Deck (a setup search shuffles it: Don Constanzo).
  const deckOf = g.player(t.learner)!.zones.factionDeck;
  for (const name of [...(mine.top ?? [])].reverse()) {
    const c = deckOf.find((k) => k.def.name.trim() === name);
    if (c) { deckOf.splice(deckOf.indexOf(c), 1); deckOf.unshift(c); }
  }
  for (const [id, x] of [[t.learner, mine], [t.bot, theirs]] as const) {
    const p = g.player(id)!;
    const c = p.zones.approachDeck.find((k) => k.def.name === x.character);
    if (c) { g.detach(c); p.zones.home.push(c); }
    const s = p.zones.approachDeck.find((k) => k.def.name === x.scheme);
    if (s) { g.detach(s); p.zones.locker.push(s); }
    p.renown = 1;
  }
  g.day = 2;
  // Planning already asked its question: forget the cards that just left the Approach Decks.
  for (const p of g.prompts) {
    if (!p.title.startsWith('Planning') || !p.select) continue;
    const left = g.player(p.player)!.zones.approachDeck.map((c) => c.uuid);
    p.select.uuids = p.select.uuids.filter((u) => left.includes(u));
  }
  g.addLog(`── 🎓 Lesson set-up: Day 2. ${mine.character} and ${theirs.character} joined their Crews yesterday; Renown is 1–1. ──`);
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
const reactionPass = answer('Reaction?', () => 'pass');

const isAct = (a: HDAction, kind: HDAction['kind'], performer?: CardInstance, extra: (a: HDAction) => boolean = () => true) =>
  a.kind === kind && (!performer || ('performer' in a && a.performer === performer.uuid)) && extra(a);
/** A printed value as a number (a dash counts as 0). */
const num = (x: unknown) => (typeof x === 'number' ? x : 0);
const threat = (g: Game, c: CardInstance | undefined) => (c && g.duel?.pools[c.uuid]) ?? 0;
const lastRound = (g: Game) => (g.duel ? roundText(g, g.duel.history.length - 1) : '');

/**
 * A scripted bot: what it picks in Planning, its turns, and how it answers duels. Anything it isn't told about:
 * pass a Reaction, cancel a payment, let the normal bot decide the rest.
 */
interface BotScript {
  plan: [scheme: string, character: string];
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
      if (p.title.startsWith('Planning')) return reply('choose', [t.them(g, s.plan[0])!.uuid, t.them(g, s.plan[1])!.uuid]);
      if (p.title.startsWith('Reaction?')) return reply('pass');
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

// ═════════════════════════════════════════════════════════════
// Lesson 2 · Montaigne: duels
// ═════════════════════════════════════════════════════════════
// Odette goes to The Forums with her scheme; Kaspar's Terrell comes to challenge her; Jean intervenes without
// engaging (Odette's text), wins the duel with a cheap Maneuver, and is still en garde to challenge again: this
// time Kaspar's side refuses.

const jean = (g: Game, t: Tutorial) => t.me(g, 'Jean Urbain');
const odetteL = (g: Game, t: Tutorial) => t.me(g, "Odette Dubois d'Arrent");
const terrellB = (g: Game, t: Tutorial) => t.them(g, 'Terrell Brandt');
const philipB = (g: Game, t: Tutorial) => t.them(g, 'Philip Hase');

const MONTAIGNE_STEPS: Step[] = [
  {
    title: 'Montaigne: the duelists',
    next: "Let's go",
    text: 'Montaigne has the best duelists in Five Sails. They <b>force duels and drag them out</b>, until the other side runs out of answers.<br><br>'
      + 'You lead <b>Odette Dubois d\'Arrent</b>, a Diplomat with no sword arm (Combat 1), guarded by her <b>Musketeers</b>. '
      + 'Her text: <i>when Odette is challenged, an en garde Musketeer at her location may intervene without engaging.</i><br><br>'
      + 'This lesson starts on <b>Day 2</b>. Yesterday, <b>Jean Urbain</b> joined your Crew (he\'s at your Home), and Renown is 1–1. '
      + 'Across the table: Kaspar Dietrich (Eisen), with <b>Terrell Brandt</b>.',
    glow: (g, t) => [odetteL(g, t)?.uuid, jean(g, t)?.uuid],
  },
  {
    title: 'Planning',
    text: 'Pick <b>Épée Sanglante</b> and <b>Henri Michelet</b>, then Confirm. When the scheme asks where to add its Renown, choose <b>The Forums</b>.<br><br>'
      + 'Épée Sanglante is a Musketeer scheme: while your Musketeers stand at a location with 2 or more Renown, they gain +1 Influence. '
      + 'Its Initiative is only 26, so Kaspar will act first today.',
    glow: (g, t) => [t.me(g, 'Épée Sanglante')?.uuid, t.me(g, 'Henri Michelet')?.uuid, 'ui:panel'],
    allowRespond: (p, choice, uuids, g, t) => p.title.includes('Épée Sanglante') ? (choice === 'forums' ? null : 'For this lesson, choose The Forums.')
      : planCheck('Épée Sanglante', 'Henri Michelet')(p, choice, uuids, g, t),
    demo: (g, t) => plan('Épée Sanglante', 'Henri Michelet')(g, t) ?? answer('Épée Sanglante', () => 'forums')(g, t),
    done: (g) => g.phase === 'highDrama' && g.awaitingTurn,
  },
  watching("Kaspar's turn", 'Kaspar acts first today…', (g, t) => at(g, philipB(g, t), 'bazaar')),
  {
    title: 'Odette goes to bargain',
    text: 'Kaspar sent <b>Philip Hase</b> to The Grand Bazaar. Your turn: move <b>Odette</b> to The Forums, where the Renown is (2 ★ now).',
    glow: (g, t) => [odetteL(g, t)?.uuid, 'forums'],
    allowAct: (a, g, t) => isAct(a, 'move', odetteL(g, t), (x) => x.kind === 'move' && x.to === 'forums'),
    demo: act((a, g, t) => isAct(a, 'move', odetteL(g, t), (x) => x.kind === 'move' && x.to === 'forums')),
    done: (g, t) => at(g, odetteL(g, t), 'forums'),
  },
  watching("Kaspar's turn", 'Kaspar takes his action…', (g, t) => at(g, terrellB(g, t), 'forums')),
  {
    title: 'Guard Odette',
    text: '<b>Terrell</b> (Combat 3) walked into The Forums, where Odette (Combat 1) stands alone. He means to challenge her.<br><br>'
      + 'Move <b>Jean Urbain</b> to The Forums. Leaving Home is free, so he arrives <b>en garde</b>, ready to step in.',
    glow: (g, t) => [jean(g, t)?.uuid, 'forums'],
    allowAct: (a, g, t) => isAct(a, 'move', jean(g, t), (x) => x.kind === 'move' && x.to === 'forums'),
    demo: act((a, g, t) => isAct(a, 'move', jean(g, t), (x) => x.kind === 'move' && x.to === 'forums')),
    done: (g, t) => at(g, jean(g, t), 'forums'),
  },
  watching("Kaspar's turn", 'Kaspar takes his action…', (g, t) => prompted(t, g, 'Terrell Brandt challenges')),
  {
    title: 'Accept, refuse or intervene',
    text: 'Terrell <b>challenges Odette</b>. You have three answers:<br>'
      + '• <b>Accept</b>: Odette duels, starting with 3 threat (Terrell\'s Combat).<br>'
      + '• <b>Refuse</b>: no duel, but Odette takes 3 wounds at once.<br>'
      + '• <b>Intervene</b>: another of your en garde characters here takes her place. Normally they engage to do it, '
      + 'but Odette\'s text lets a Musketeer intervene <b>without engaging</b>.<br><br>'
      + 'Select <b>Jean Urbain</b> and press <b>Intervene with selected</b>.',
    glow: (g, t) => [jean(g, t)?.uuid, 'ui:panel'],
    allowRespond: (p, choice, uuids, g, t) => !p.title.includes('challenges') ? null
      : choice === 'intervene' && uuids[0] === jean(g, t)?.uuid ? null : 'For this lesson, intervene with Jean.',
    demo: answer('challenges', () => 'intervene', (_p, g, t) => [jean(g, t)!.uuid]),
    done: (g) => !!g.duel && g.duel.round >= 1,
  },
  {
    title: 'A Maneuver for free',
    text: (g, t) => `Jean stepped in, still <b>en garde</b>, and starts the duel with <b>${threat(g, jean(g, t))} threat</b>. He plays first.<br><br>`
      + 'Select <b>Master of Valroux Style</b> and press <b>Play selected card</b>. Its values are small (↩1 ⛨1 ➹1), but it carries a <b>Maneuver</b>: '
      + '+1 Riposte and draw a card.<br><br>'
      + 'Using a Maneuver means paying the card\'s cost (1, discarding a card). This one costs 1 less while the adversary is engaged, '
      + 'and Terrell engaged when he challenged: it\'s <b>free</b>.',
    glow: (g, t) => [t.me(g, 'Master of Valroux Style')?.uuid, 'ui:panel'],
    allowRespond: (p, choice, uuids, g, t) => !p.title.startsWith('Duel round') ? null
      : choice === 'play' && uuids[0] === t.me(g, 'Master of Valroux Style')?.uuid ? null : 'For this lesson, play Master of Valroux Style.',
    demo: answer('Duel round', () => 'play', (_p, g, t) => [t.me(g, 'Master of Valroux Style')!.uuid]),
    done: (g, t) => g.duel?.played?.uuid === t.me(g, 'Master of Valroux Style')?.uuid,
  },
  {
    title: 'Maneuver and Technique',
    text: 'Press <b>Maneuver: Master of Valroux Style</b> (free), then <b>Technique: Jean Urbain</b> (+1 Thrust), then <b>Resolve</b>.<br><br>'
      + 'One Maneuver and one Technique per round: Montaigne duelists stack them to turn a modest card into a strong round.',
    glow: () => ['ui:panel'],
    allowRespond: (p, choice) => {
      if (!p.buttons.some((b) => b.id === 'resolve')) return null;
      if (choice.startsWith('ab:') || choice === 'resolve') return null;
      return 'No need to adjust anything by hand here.';
    },
    demo: answer(':', (p) => button(p, 'Maneuver: Master') ?? button(p, 'Technique: Jean') ?? (p.buttons.some((b) => b.id === 'resolve') ? 'resolve' : null)),
    done: (g, t) => !!g.duel?.history.some((h) => h.by === jean(g, t)?.uuid) || !g.duel,
  },
  watching("Terrell's round", 'Terrell plays round 2…', (g, t) => !g.duel || (g.duel.round >= 3 && prompted(t, g, 'Duel round'))),
  {
    title: 'Parry, then thrust',
    text: (g, t) => `Round 1: ${roundText(g, 0)} The Maneuver also drew you a card.<br>Round 2: ${roundText(g, 1)}<br><br>`
      + `Jean has <b>${threat(g, jean(g, t))} threat</b>. Select <b>Glorious</b> (⛨ Parry 2, ➹ Thrust 3) and press <b>Play selected card</b>, then <b>Resolve</b>. `
      + 'Its Parry clears Jean\'s threat, and its Thrust leaves Terrell with more than he can answer.',
    glow: (g, t) => [t.me(g, 'Glorious')?.uuid, 'ui:panel'],
    allowRespond: (p, choice, uuids, g, t) => {
      if (p.title.startsWith('Duel round')) return choice === 'play' && uuids[0] === t.me(g, 'Glorious')?.uuid ? null : 'For this lesson, play Glorious.';
      return null;
    },
    demo: (g, t) => answer('Duel round', () => 'play', () => [t.me(g, 'Glorious')!.uuid])(g, t)
      ?? answer(':', (p) => (p.buttons.some((b) => b.id === 'resolve') ? 'resolve' : null))(g, t),
    done: (g, t) => !g.duel || (g.duel.history.filter((h) => h.by === jean(g, t)?.uuid).length >= 2),
  },
  watching("Terrell's round", 'Terrell plays round 4…', (g) => !g.duel),
  {
    title: 'Still standing, still en garde',
    text: (g, t) => {
      const tb = terrellB(g, t), j = jean(g, t);
      return `Terrell had no card to answer with: he took his threat as wounds (Restricted Hostilities caps them at Jean's Combat, 3). `
        + `The duel is over. Terrell has <b>${tb?.wounds ?? 0} wounds</b> (Resolve ${tb ? stat(tb, 'resolve') : 5}), Jean ${j?.wounds ?? 0}.<br><br>`
        + 'Now look at Jean: he intervened <b>without engaging</b>, so he can still act. And it\'s your turn: Montaigne <b>forces duels</b>.';
    },
    next: 'Next',
    glow: (g, t) => [jean(g, t)?.uuid, terrellB(g, t)?.uuid],
  },
  {
    title: 'Challenge again',
    text: 'Click <b>Jean Urbain</b> and choose <b>Challenge Terrell Brandt</b>.<br><br>'
      + 'Terrell is engaged and badly hurt. Accepting means another duel he can\'t win; refusing means taking wounds equal to Jean\'s Combat (3). Watch what Kaspar does.',
    glow: (g, t) => [jean(g, t)?.uuid, terrellB(g, t)?.uuid],
    allowAct: (a, g, t) => isAct(a, 'challenge', jean(g, t), (x) => x.kind === 'challenge' && x.target === terrellB(g, t)?.uuid),
    demo: act((a, g, t) => isAct(a, 'challenge', jean(g, t), (x) => x.kind === 'challenge' && x.target === terrellB(g, t)?.uuid)),
    done: (g, t) => g.log.some((l) => l.text.startsWith('Terrell Brandt refuses')) && !g.duel,
  },
  {
    title: 'Refused!',
    text: (g, t) => {
      const tb = terrellB(g, t);
      const gone = !!tb && g.player(t.bot)!.zones.locker.includes(tb);
      return `Kaspar <b>refused</b> for Terrell: no duel, but Terrell took 3 wounds${gone ? ' and was <b>destroyed</b>. He goes to The Locker' : ''}.<br><br>`
        + 'That\'s the Montaigne bargain: duel their swordsmen, or bleed for saying no.<br><br>'
        + '<b>What you learned:</b> accepting, refusing and intervening; Musketeers guarding Odette; one Maneuver and one Technique per round; '
        + 'and Maneuvers that cost cards (sometimes less). The guide steps aside now: play on against Kaspar.';
    },
    next: 'Finish the lesson',
    glow: (g, t) => [jean(g, t)?.uuid],
  },
];

export const MONTAIGNE: Lesson = {
  kind: 'montaigne', number: 2, faction: 'Montaigne', title: 'Duels',
  blurb: 'Odette Dubois d\'Arrent. Accept, refuse or intervene; Maneuvers and their costs; Musketeers who never stop dueling.',
  steps: MONTAIGNE_STEPS,
  setup: () => ({
    learner: deck("Odette · lesson deck", "Odette Dubois d'Arrent",
      ['Jean Urbain', 'Henri Michelet', 'Bastien Girard', 'Aimée Barrere', 'Horatio Lockwood'],
      ['Diplomatic Envoy', 'Épée Sanglante', 'Sworn Swords', 'Tea and Cakes', 'Hour of Blood'],
      // Hand: Odette's Panache 7, −1 from Diplomatic Envoy = 6.
      ['Master of Valroux Style', 'Glorious', 'Valiant Spirit', 'Disarm', 'Gallant Deeds', 'Mastercrafted Rapier']),
    bot: deck('Kaspar · lesson deck', 'Kaspar Dietrich',
      ['Terrell Brandt', 'Philip Hase', 'Rosine Friese', 'Otto Streit', 'Wilhelm Dünst'],
      ['Suffer Not the Wicked', "Kaspar's Occupation", 'Armed and Marshaled', 'The Song of Eisen', 'Forged for Battle'],
      ['Langschwert', 'Yield', 'Precision', 'Stratege', 'Seek Each Devil', 'Breastplate']),
    cityDeck: city(['Burnished Cuirass', 'Inauguration Day', "Captain's Coat"]),
    botName: '🤖 Kaspar (lesson bot)',
  }),
  position: (g, t) => dayTwo(g, t, { character: 'Jean Urbain', scheme: 'Tea and Cakes' }, { character: 'Terrell Brandt', scheme: "Kaspar's Occupation" }),
  bot: scripted({
    plan: ['Suffer Not the Wicked', 'Philip Hase'],
    turn: (g, t) => {
      const tb = terrellB(g, t), ph = philipB(g, t), od = odetteL(g, t);
      const jn = jean(g, t);
      if (ph && g.whereIs(ph) === 'home') return { kind: 'move', performer: ph.uuid, to: 'bazaar' };
      if (tb && g.whereIs(tb) === 'home' && od && at(g, od, 'forums')) return { kind: 'move', performer: tb.uuid, to: 'forums' };
      if (tb && at(g, tb, 'forums') && !tb.engaged && od && at(g, od, 'forums') && at(g, jn, 'forums')) return { kind: 'challenge', performer: tb.uuid, target: od.uuid };
      return null;
    },
    respond: 'refuse',
    // Round 2: Breastplate (Parry 3, Thrust 1). After that, nothing: Terrell takes his threat.
    card: (g, t) => (g.duel?.round === 2 ? t.them(g, 'Breastplate') : undefined),
  }),
  farewell: '🎓 Lesson 2 complete! Play on against Kaspar, or pick the next lesson from the lobby.',
};

// ═════════════════════════════════════════════════════════════
// Lessons 3–5: written below.
// ═════════════════════════════════════════════════════════════

// ═════════════════════════════════════════════════════════════
// Lesson 3 · Ussura: attachments
// ═════════════════════════════════════════════════════════════
// Yevgeni equips Grandfather's Hammer from hand (his own text makes it cheaper), walks to The Grand Bazaar and
// straps on the City's Burnished Cuirass, then challenges Jean Urbain and swings the Hammer itself as his
// combat card: Thrust 6 with Lethal.

const yev = (g: Game, t: Tutorial) => t.me(g, 'Yevgeni');
const hammer = (g: Game, t: Tutorial) => t.me(g, "Grandfather's Hammer");
const cuirass = (g: Game, t: Tutorial) => t.city(g, 'Burnished Cuirass');
const jeanB = (g: Game, t: Tutorial) => t.them(g, 'Jean Urbain');
const odetteB = (g: Game, t: Tutorial) => t.them(g, "Odette Dubois d'Arrent");
const hostOfCard = (g: Game, c: CardInstance | undefined) => (c ? g.find(c.uuid)?.host ?? null : null);

/** Equipping, as a demo: the menu action, then Yevgeni's −1 cost Reaction, then the payment. */
const equipDemo = (card: (g: Game, t: Tutorial) => CardInstance | undefined, pay: string) => (g: Game, t: Tutorial): GameAction | null => {
  const p = t.ask(g);
  if (!p) return act((a, gg, tt) => isAct(a, 'equip', yev(gg, tt), (x) => x.kind === 'equip' && x.target === card(gg, tt)?.uuid))(g, t);
  if (p.title.startsWith('Reaction?')) return { type: 'respond', promptId: p.id, choice: button(p, 'Yevgeni') ?? 'pass', uuids: [] };
  if (p.title.startsWith('Pay ')) return { type: 'respond', promptId: p.id, choice: 'pay', uuids: [t.me(g, pay)!.uuid] };
  return null;
};

const USSURA_STEPS: Step[] = [
  {
    title: 'Ussura: one mighty blow',
    next: "Let's go",
    text: 'Ussura plays like a <b>combo deck</b>: it gathers the right pieces, then lands one huge blow. Its favourite piece is a weapon: '
      + '<b>Grandfather\'s Hammer</b>.<br><br>'
      + 'You lead <b>Yevgeni</b>, a giant (Resolve 12, Combat 4). His text: every combat card he plays gains <b>+1 Thrust</b>, '
      + 'and his Reaction makes each <b>non-character card cost 1 less</b> while you pay for it.<br><br>'
      + 'This lesson is about <b>attachments</b>: cards that equip to a character. It starts on <b>Day 2</b>: '
      + 'Tomoe Sango joined your Crew yesterday, and Renown is 1–1. Across the table: Odette (Montaigne), with Jean Urbain.',
    glow: (g, t) => [yev(g, t)?.uuid],
  },
  {
    title: 'Planning',
    text: 'Pick <b>No Steel, No Surrender</b> and <b>Pavel Ivanov</b>, then Confirm. (The scheme adds a Renown to The Docks and The Forums.)',
    glow: (g, t) => [t.me(g, 'No Steel, No Surrender')?.uuid, t.me(g, 'Pavel Ivanov')?.uuid, 'ui:panel'],
    allowRespond: planCheck('No Steel, No Surrender', 'Pavel Ivanov'),
    demo: plan('No Steel, No Surrender', 'Pavel Ivanov'),
    done: (g) => g.phase === 'highDrama' && g.awaitingTurn,
  },
  watching("Odette's turn", 'Odette acts first today…', (g, t) => at(g, jeanB(g, t), 'bazaar')),
  {
    title: 'Equip from your hand',
    text: 'Jean Urbain went to The Grand Bazaar. Before you go after him, arm Yevgeni.<br><br>'
      + 'Click <b>Grandfather\'s Hammer</b> in your hand and choose <b>Equip to Yevgeni</b>. Equipping is an action: it costs a turn and the card\'s cost (2).<br><br>'
      + 'While you pay, the game offers <b>Yevgeni\'s Reaction</b> (−1 cost): use it. Then pay the last 1 by discarding <b>Strong Hands</b>.',
    glow: (g, t) => [hammer(g, t)?.uuid, yev(g, t)?.uuid],
    allowAct: (a, g, t) => isAct(a, 'equip', yev(g, t), (x) => x.kind === 'equip' && x.target === hammer(g, t)?.uuid),
    allowRespond: (p, choice, uuids, g, t) => p.title.startsWith('Pay ') && uuids.includes(hammer(g, t)?.uuid ?? '-') ? 'Keep the Hammer!' : null,
    demo: equipDemo(hammer, 'Strong Hands'),
    done: (g, t) => hostOfCard(g, hammer(g, t)) === yev(g, t),
  },
  {
    title: 'Armed',
    next: 'Next',
    text: 'The Hammer hangs on Yevgeni: its card tucks behind his. While equipped, an attachment adds its printed stats and text to its character: '
      + 'here, a <b>Technique</b> (+2 Thrust) and a Reaction you\'ll see in the duel.<br><br>'
      + 'A character may carry <b>one Weapon, one Armor and one Attire</b> (plus one Offhand). Equipping a second Weapon would destroy the Hammer.',
    glow: (g, t) => [yev(g, t)?.uuid, hammer(g, t)?.uuid],
  },
  watching("Odette's turn", 'Odette takes her action…', (g, t) => g.priority === t.learner && g.awaitingTurn && !g.prompts.length),
  {
    title: 'To the Bazaar',
    text: 'Move <b>Yevgeni</b> to The Grand Bazaar, where Jean waits beside a City card: <b>Burnished Cuirass</b>, an Armor.',
    glow: (g, t) => [yev(g, t)?.uuid, 'bazaar', cuirass(g, t)?.uuid],
    allowAct: (a, g, t) => isAct(a, 'move', yev(g, t), (x) => x.kind === 'move' && x.to === 'bazaar'),
    demo: act((a, g, t) => isAct(a, 'move', yev(g, t), (x) => x.kind === 'move' && x.to === 'bazaar')),
    done: (g, t) => at(g, yev(g, t), 'bazaar'),
  },
  watching("Odette's turn", 'Odette takes her action…', (g, t) => g.priority === t.learner && g.awaitingTurn && !g.prompts.length),
  {
    title: 'Equip from the City',
    text: 'Attachments dealt to the City are <b>available</b> to anyone with a character at that location. '
      + 'Click <b>Burnished Cuirass</b> and choose <b>Equip to Yevgeni</b>. A Weapon and an Armor: no slot is taken twice.<br><br>'
      + 'It costs 1, and this time Yevgeni\'s Reaction isn\'t offered: <b>each Reaction works once per Day</b>. Pay with <b>Iaijutsu Strike</b>.',
    glow: (g, t) => [cuirass(g, t)?.uuid, yev(g, t)?.uuid],
    allowAct: (a, g, t) => isAct(a, 'equip', yev(g, t), (x) => x.kind === 'equip' && x.target === cuirass(g, t)?.uuid),
    demo: equipDemo(cuirass, 'Iaijutsu Strike'),
    done: (g, t) => hostOfCard(g, cuirass(g, t)) === yev(g, t),
  },
  watching("Odette's turn", 'Odette takes her action…', (g, t) => g.priority === t.learner && g.awaitingTurn && !g.prompts.length),
  {
    title: 'Challenge Jean',
    text: 'Now the blow. Click <b>Yevgeni</b> and choose <b>Challenge Jean Urbain</b>. Jean starts with 4 threat: Yevgeni\'s Combat.',
    glow: (g, t) => [yev(g, t)?.uuid, jeanB(g, t)?.uuid],
    allowAct: (a, g, t) => isAct(a, 'challenge', yev(g, t), (x) => x.kind === 'challenge' && x.target === jeanB(g, t)?.uuid),
    demo: act((a, g, t) => isAct(a, 'challenge', yev(g, t), (x) => x.kind === 'challenge' && x.target === jeanB(g, t)?.uuid)),
    done: (g) => !!g.duel && g.duel.round >= 1,
  },
  watching("Jean's round", 'Jean plays round 1…', (g, t) => !g.duel || (g.duel.round >= 2 && !!t.ask(g))),
  {
    title: 'Swing the Hammer',
    text: (g, t) => `Round 1: ${roundText(g, 0)} Yevgeni has <b>${threat(g, yev(g, t))} threat</b>.<br><br>`
      + 'Your round begins, and the Hammer\'s Reaction triggers: <i>unequip this card and play it as your combat card. Gain Lethal.</i> '
      + 'Use it. An attachment can be a combat card too: the Hammer has ⛨ 1 and ➹ 5, and Yevgeni adds +1 Thrust. '
      + '<b>Lethal</b> ignores Restricted Hostilities: all that threat will turn into wounds.',
    glow: () => ['ui:panel'],
    allowRespond: (p, choice) => (p.title.startsWith('Reaction?') && choice === 'pass' ? 'For this lesson, use the Hammer.' : null),
    demo: (g, t) => {
      const p = t.ask(g);
      if (!p) return null;
      if (p.title.startsWith('Reaction?')) return { type: 'respond', promptId: p.id, choice: button(p, "Grandfather") ?? 'pass', uuids: [] };
      if (p.buttons.some((b) => b.id === 'resolve')) return { type: 'respond', promptId: p.id, choice: 'resolve', uuids: [] };
      return null;
    },
    done: (g, t) => !g.duel || g.duel.history.some((h) => h.by === yev(g, t)?.uuid),
  },
  watching("Jean's round", 'Jean plays round 3…', (g) => !g.duel),
  {
    title: 'One blow',
    text: (g, t) => {
      const j = jeanB(g, t);
      const gone = !!j && g.player(t.bot)!.zones.locker.includes(j);
      return (gone ? 'Jean could not parry that much threat. With Lethal, it all became wounds: he is <b>destroyed</b>. ' : 'The duel is over. ')
        + 'That\'s Ussura: a few quiet turns of setting up, then one blow that ends it.<br><br>'
        + '<b>What you learned:</b> equipping from your hand and from the City, paying costs (and making them cheaper), '
        + 'the Weapon / Armor / Attire slots, and an attachment played as a combat card. The guide steps aside now: play on against Odette.';
    },
    next: 'Finish the lesson',
    glow: (g, t) => [yev(g, t)?.uuid],
  },
];

export const USSURA: Lesson = {
  kind: 'ussura', number: 3, faction: 'Ussura', title: 'Attachments',
  blurb: 'Yevgeni. Equip from your hand and from the City, slots, cheaper costs, and a hammer swung as a combat card.',
  steps: USSURA_STEPS,
  setup: () => ({
    learner: deck('Yevgeni · lesson deck', 'Yevgeni',
      ['Tomoe Sango', 'Pavel Ivanov', 'Valeri Mikhailov', 'Elina Georginova', "Ved'ma"],
      ['No Steel, No Surrender', 'Stand Your Ground', 'Curry Favor', 'Winter\'s Winds', 'Adrift in the Wind'],
      // Hand: Yevgeni's Panache 5.
      ["Grandfather's Hammer", 'Strong Hands', 'Iaijutsu Strike', 'Courageous', 'Mireli Sabre']),
    bot: deck('Odette · lesson deck', "Odette Dubois d'Arrent",
      ['Jean Urbain', 'Henri Michelet', 'Bastien Girard', 'Aimée Barrere', 'Maxime de Lafayette'],
      ['Épée Sanglante', 'Sworn Swords', 'Tea and Cakes', 'Hour of Blood', 'Diplomatic Envoy'],
      ['Valiant Spirit', 'Status Matters', 'A Costly Accord', 'Disarm', 'Gallant Deeds', 'Mastercrafted Rapier']),
    cityDeck: city(['Inauguration Day', 'Captain\'s Coat', 'Burnished Cuirass']),
    botName: '🤖 Odette (lesson bot)',
  }),
  position: (g, t) => dayTwo(g, t, { character: 'Tomoe Sango', scheme: 'Curry Favor' }, { character: 'Jean Urbain', scheme: 'Tea and Cakes' }),
  bot: scripted({
    plan: ['Épée Sanglante', 'Bastien Girard'],
    turn: (g, t) => {
      const j = jeanB(g, t);
      if (j && g.whereIs(j) === 'home') return { kind: 'move', performer: j.uuid, to: 'bazaar' };
      return null;
    },
    respond: 'accept',
    card: (g, t) => (g.duel?.round === 1 ? t.them(g, 'Valiant Spirit') : undefined),
    other: (p) => (p.title.includes('Épée Sanglante') ? 'bazaar' : null),
  }),
  farewell: '🎓 Lesson 3 complete! Play on against Odette, or pick the next lesson from the lobby.',
};
// ═════════════════════════════════════════════════════════════
// Lesson 4 · Vodacce: characters from hand
// ═════════════════════════════════════════════════════════════
// Don Constanzo starts with a Thug in hand (his setup text), brings Buratino into play from hand, sends him to
// The Docks, claims it with the Don's +1 for a Thug there, then spends Buratino: destroy him to wound Tomoe Sango.

const don = (g: Game, t: Tutorial) => t.me(g, 'Don Constanzo Scarpa');
const buratino = (g: Game, t: Tutorial) => t.me(g, 'Buratino');
const tomoe = (g: Game, t: Tutorial) => t.them(g, 'Tomoe Sango');

const VODACCE_STEPS: Step[] = [
  {
    title: 'Vodacce: the Red Hand',
    next: "Let's go",
    text: 'Vodacce wins by <b>taking more actions</b> than you can answer. Its gangsters, the <b>Red Hand Thugs</b>, are cheap and '
      + '<b>expendable</b>: spent for an effect, then replaced.<br><br>'
      + 'You lead <b>Don Constanzo Scarpa</b>. His text: <i>during setup, reveal a Red Hand Thug from your deck and put it into your hand</i>, '
      + 'and <i>during pressures, if you control a Thug at that location, add +1</i>.<br><br>'
      + 'This lesson starts on <b>Day 2</b>: Servo Scarpa joined your Crew yesterday, and Renown is 1–1. Across the table: Yevgeni (Ussura).',
    glow: (g, t) => [don(g, t)?.uuid],
  },
  {
    title: 'Pick your Thug',
    text: 'The Don\'s setup text asks you to choose a Red Hand Thug from your deck. Pick <b>Buratino</b> (Combat 3) and press <b>Take</b>.',
    glow: () => ['ui:panel'],
    allowRespond: (p, choice, uuids, g, t) => !p.title.startsWith('Don Constanzo') ? null
      : choice === 'ok' && uuids[0] === buratino(g, t)?.uuid ? null : 'For this lesson, take Buratino.',
    demo: answer('Don Constanzo', () => 'ok', (_p, g, t) => [buratino(g, t)!.uuid]),
    done: (g, t) => g.player(t.learner)!.zones.hand.includes(buratino(g, t)!),
  },
  {
    title: 'Planning',
    text: 'Pick <b>The Great Game</b> and <b>Danilo Danini</b>, then Confirm.<br><br>'
      + 'The Great Game adds Renown to The Docks and The Grand Bazaar. Below its bar: <i>after a character is destroyed, draw a card</i>. '
      + 'In a gang that spends its own Thugs, that adds up.',
    glow: (g, t) => [t.me(g, 'The Great Game')?.uuid, t.me(g, 'Danilo Danini')?.uuid, 'ui:panel'],
    allowRespond: planCheck('The Great Game', 'Danilo Danini'),
    demo: plan('The Great Game', 'Danilo Danini'),
    done: (g) => g.phase === 'highDrama' && g.awaitingTurn,
  },
  {
    title: 'Characters from your hand',
    text: 'Some characters live in your <b>Faction Deck</b> instead of your Approach Deck: you draw them, then bring them into play as an action, paying their cost. '
      + 'Thugs like Buratino have the <b>Brute</b> keyword:<br>'
      + '• they enter play at your Home;<br>'
      + '• they <b>don\'t count</b> against your Crew Cap;<br>'
      + '• when destroyed they go to your discard pile, not The Locker;<br>'
      + '• at the end of the Day they are discarded.<br><br>'
      + 'Click <b>Buratino</b> in your hand and choose <b>Bring into play at Home</b> (cost 1: discard one card).',
    glow: (g, t) => [buratino(g, t)?.uuid],
    allowAct: (a, g, t) => a.kind === 'playBrute' && a.target === buratino(g, t)?.uuid,
    allowRespond: (p, _c, uuids, g, t) => (p.title.startsWith('Pay ') && uuids.includes(t.me(g, 'For the Family')?.uuid ?? '-') ? 'Keep For the Family for later.' : null),
    demo: (g, t) => {
      const p = t.ask(g);
      if (p?.title.startsWith('Pay ')) return { type: 'respond', promptId: p.id, choice: 'pay', uuids: [t.me(g, 'Arrogant')!.uuid] };
      if (p) return null;
      return act((a, gg, tt) => a.kind === 'playBrute' && a.target === buratino(gg, tt)?.uuid)(g, t);
    },
    done: (g, t) => g.whereIs(buratino(g, t)!) === 'home',
  },
  watching("Yevgeni's turn", 'Yevgeni takes his action…', (g, t) => at(g, tomoe(g, t), 'docks')),
  {
    title: 'Send the Thug',
    text: 'Yevgeni sent <b>Tomoe Sango</b> to The Docks, where the Renown is. Move <b>Buratino</b> there too (free from Home).',
    glow: (g, t) => [buratino(g, t)?.uuid, 'docks'],
    allowAct: (a, g, t) => isAct(a, 'move', buratino(g, t), (x) => x.kind === 'move' && x.to === 'docks'),
    demo: act((a, g, t) => isAct(a, 'move', buratino(g, t), (x) => x.kind === 'move' && x.to === 'docks')),
    done: (g, t) => at(g, buratino(g, t), 'docks'),
  },
  watching("Yevgeni's turn", 'Yevgeni takes his action…', (g, t) => g.priority === t.learner && g.awaitingTurn && !g.prompts.length),
  {
    title: 'The Don arrives',
    text: 'Move <b>Don Constanzo</b> to The Docks.',
    glow: (g, t) => [don(g, t)?.uuid, 'docks'],
    allowAct: (a, g, t) => isAct(a, 'move', don(g, t), (x) => x.kind === 'move' && x.to === 'docks'),
    demo: act((a, g, t) => isAct(a, 'move', don(g, t), (x) => x.kind === 'move' && x.to === 'docks')),
    done: (g, t) => at(g, don(g, t), 'docks'),
  },
  watching("Yevgeni's turn", 'Yevgeni takes his action…', (g, t) => g.priority === t.learner && g.awaitingTurn && !g.prompts.length),
  {
    title: 'Claim, with the gang behind you',
    text: (g, t) => `Click <b>Don Constanzo</b> and choose <b>Claim The Docks</b>.<br><br>`
      + `Your total: the Don's Influence ${don(g, t) ? stat(don(g, t)!, 'influence') : 3}, Buratino adds none of his own, but the Don's text adds <b>+1</b> because a Thug of yours is there. `
      + `Against Tomoe's ${tomoe(g, t) ? stat(tomoe(g, t)!, 'influence') : 1}.`,
    glow: (g, t) => [don(g, t)?.uuid, 'docks'],
    allowAct: (a, g, t) => isAct(a, 'claim', don(g, t)),
    demo: act((a, g, t) => isAct(a, 'claim', don(g, t))),
    done: (g, t) => g.location('docks')!.controller === t.learner,
  },
  watching("Yevgeni's turn", 'Yevgeni takes his action…', (g, t) => g.priority === t.learner && g.awaitingTurn && !g.prompts.length),
  {
    title: 'Spend the Thug',
    text: 'The Docks are yours. Now Buratino earns his keep. Click <b>Buratino</b> and use his City Action: <b>destroy Buratino: wound a character there</b>. '
      + 'When it asks for a target, choose <b>Tomoe Sango</b>.<br><br>'
      + 'Destroying your own card is a <b>cost</b>: it\'s paid before the effect, and he\'s gone either way. Then The Great Game\'s Reaction offers you a card: '
      + 'press its button to draw.',
    glow: (g, t) => [buratino(g, t)?.uuid, tomoe(g, t)?.uuid],
    allowAct: (a, g, t) => a.kind === 'useAbility' && a.target === buratino(g, t)?.uuid,
    allowRespond: (p, choice, uuids, g, t) => (p.title.toLowerCase().includes('target') && !uuids.includes(tomoe(g, t)?.uuid ?? '-') && choice !== 'cancel' ? 'For this lesson, target Tomoe Sango.' : null),
    demo: (g, t) => {
      const p = t.ask(g);
      if (!p) return act((a, gg, tt) => a.kind === 'useAbility' && a.target === buratino(gg, tt)?.uuid)(g, t);
      if (p.title.startsWith('Reaction?')) return { type: 'respond', promptId: p.id, choice: button(p, 'The Great Game') ?? 'pass', uuids: [] };
      if (p.select?.uuids.includes(tomoe(g, t)?.uuid ?? '-')) return { type: 'respond', promptId: p.id, choice: p.buttons.find((b) => b.primary)?.id ?? p.buttons[0].id, uuids: [tomoe(g, t)!.uuid] };
      return null;
    },
    done: (g, t) => g.player(t.learner)!.zones.discard.includes(buratino(g, t)!) && !t.ask(g),
  },
  {
    title: 'Expendable',
    text: (g, t) => `Buratino went to your <b>discard pile</b> (a Brute never goes to The Locker), Tomoe has ${tomoe(g, t)?.wounds ?? 0} wound, `
      + 'and The Great Game paid you a card for it.<br><br>'
      + 'That\'s Vodacce: cheap bodies, lots of actions, and every Thug spent buys something. A Thug in play also gives the Don his +1 in every pressure there.<br><br>'
      + '<b>What you learned:</b> characters from your hand, the Brute keyword, the Don\'s pressure bonus, and spending your own cards as costs. '
      + 'The guide steps aside now: play on against Yevgeni.',
    next: 'Finish the lesson',
    glow: () => ['ui:home-me'],
  },
];

export const VODACCE: Lesson = {
  kind: 'vodacce', number: 4, faction: 'Vodacce', title: 'Characters from hand',
  blurb: 'Don Constanzo Scarpa. Brutes and Red Hand Thugs: bring them into play, push a claim, then spend them.',
  steps: VODACCE_STEPS,
  setup: () => ({
    learner: deck('Don Constanzo · lesson deck', 'Don Constanzo Scarpa',
      ['Servo Scarpa', 'Danilo Danini', 'Vittoria Anselmo', 'Sibella Scarpa', 'Vissenta Scarpa'],
      ['The Great Game', 'Plans within Plans', 'Blood Money', 'Denounced, Disgraced', 'No Mercy'],
      // The setup search takes Buratino out of the deck first; then the hand is the next 6 (Panache 6).
      ['Buratino', 'Arrogant', 'For the Family', 'Murder', 'Wrath of the Don', "Rough 'em Up", 'Angelo']),
    bot: deck('Yevgeni · lesson deck', 'Yevgeni',
      ['Tomoe Sango', 'Pavel Ivanov', 'Valeri Mikhailov', 'Elina Georginova', "Ved'ma"],
      ['No Steel, No Surrender', 'Stand Your Ground', 'Curry Favor', "Winter's Winds", 'Adrift in the Wind'],
      ['Courageous', 'Iaijutsu Strike', 'Strong Hands', 'Mireli Sabre', 'Astute']),
    cityDeck: city(['Inauguration Day', 'Burnished Cuirass', "Captain's Coat"]),
    botName: '🤖 Yevgeni (lesson bot)',
  }),
  // The setup search shuffled the deck: put the lesson's hand back on top.
  position: (g, t) => dayTwo(g, t, { character: 'Servo Scarpa', scheme: 'Blood Money', top: ['Arrogant', 'For the Family', 'Murder', 'Wrath of the Don', "Rough 'em Up", 'Angelo'] },
    { character: 'Tomoe Sango', scheme: 'Curry Favor' }),
  bot: scripted({
    plan: ['No Steel, No Surrender', 'Pavel Ivanov'],
    turn: (g, t) => {
      const tm = tomoe(g, t);
      if (tm && g.whereIs(tm) === 'home') return { kind: 'move', performer: tm.uuid, to: 'docks' };
      return null;
    },
    respond: 'accept',
  }),
  farewell: '🎓 Lesson 4 complete! Play on against Yevgeni, or pick the next lesson from the lobby.',
};
// ═════════════════════════════════════════════════════════════
// Lesson 5 · Castille: Risks, Reactions and winning
// ═════════════════════════════════════════════════════════════
// Soline slips around the City with her free move, takes The Grand Bazaar with a Risk (Adaptable), cancels
// Kaspar's Commanding with Night of Drinking, and the Crew claims the other two locations: at Plunder, a
// Dominance Victory.

const soline = (g: Game, t: Tutorial) => t.me(g, 'Soline el Gato');
const andare = (g: Game, t: Tutorial) => t.me(g, 'Andare de Castillo');
const dolores = (g: Game, t: Tutorial) => t.me(g, '"Madre" Dolores');
const kasparB = (g: Game, t: Tutorial) => t.them(g, 'Kaspar Dietrich');
const ctl = (g: Game, where: string) => g.location(where)!.controller;
const myTurn = (g: Game, t: Tutorial) => g.priority === t.learner && g.awaitingTurn && !g.prompts.length;

const CASTILLE_STEPS: Step[] = [
  {
    title: 'Castille: the long game',
    next: "Let's go",
    text: 'Castille doesn\'t win by the sword. It <b>takes away your opponent\'s options</b> (cancelling their cards, slipping past their guards) and wins on <b>Renown and control</b>.<br><br>'
      + 'You lead <b>Soline el Gato</b>, the cat burglar. Her text: <i>after an Action resolves, she may move to an adjacent City location</i>: a free move.<br><br>'
      + 'Today\'s goal is the biggest win there is: a <b>Dominance Victory</b>. Control <b>all three City locations at Plunder</b> and the game ends at once.<br><br>'
      + 'It\'s <b>Day 2</b>. "Madre" Dolores joined your Crew yesterday, and Renown is 1–1. Across the table: Kaspar (Eisen), with Terrell Brandt.',
    glow: (g, t) => [soline(g, t)?.uuid, 'docks', 'forums', 'bazaar'],
  },
  {
    title: 'Planning',
    text: 'Pick <b>When Least Expected</b> and <b>Andare de Castillo</b>, then Confirm. Its Initiative (66) makes you First Player: that matters today.',
    glow: (g, t) => [t.me(g, 'When Least Expected')?.uuid, andare(g, t)?.uuid, 'ui:panel'],
    allowRespond: planCheck('When Least Expected', 'Andare de Castillo'),
    demo: plan('When Least Expected', 'Andare de Castillo'),
    done: (g) => g.phase === 'highDrama' && g.awaitingTurn,
  },
  {
    title: 'Into the City',
    text: 'Move <b>Soline</b> to The Forums.',
    glow: (g, t) => [soline(g, t)?.uuid, 'forums'],
    allowAct: (a, g, t) => isAct(a, 'move', soline(g, t), (x) => x.kind === 'move' && x.to === 'forums'),
    demo: act((a, g, t) => isAct(a, 'move', soline(g, t), (x) => x.kind === 'move' && x.to === 'forums')),
    done: (g, t) => at(g, soline(g, t), 'forums'),
  },
  {
    title: 'A Reaction',
    text: 'Your move just <b>resolved</b>, and that opens a <b>window</b>: a moment when players may use <b>Reactions</b> that fit it. '
      + 'Soline\'s fits ("after an Action resolves"), so the game asks you.<br><br>'
      + 'Use it: press Soline\'s button, then choose <b>The Grand Bazaar</b>. Each Reaction can be used <b>once per Day</b>.',
    glow: () => ['ui:panel'],
    allowRespond: (p, choice, _u, g) => {
      if (p.title.startsWith('Reaction?')) return choice === 'pass' ? 'For this lesson, use Soline\'s Reaction.' : null;
      if (p.buttons.some((b) => b.id === 'bazaar')) return choice === 'bazaar' ? null : 'For this lesson, choose The Grand Bazaar.';
      return null;
    },
    demo: (g, t) => {
      const p = t.ask(g);
      if (!p) return null;
      if (p.title.startsWith('Reaction?')) return { type: 'respond', promptId: p.id, choice: button(p, 'Soline') ?? 'pass', uuids: [] };
      if (p.buttons.some((b) => b.id === 'bazaar')) return { type: 'respond', promptId: p.id, choice: 'bazaar', uuids: [] };
      return null;
    },
    done: (g, t) => at(g, soline(g, t), 'bazaar') && !t.ask(g),
  },
  watching("Kaspar's turn", 'Kaspar takes his action…', (g, t) => myTurn(g, t)),
  {
    title: 'Play a Risk',
    text: (g, t) => `Kaspar ${at(g, kasparB(g, t), 'forums') ? 'walked into The Forums himself' : 'took his turn'}. Your turn.<br><br>`
      + '<b>Risks</b> are the event cards of your Faction Deck: you play one as an action, pay its cost, and it goes to your discard pile. '
      + 'Click <b>Adaptable</b> in your hand and play it with Soline: <i>Pirate City Action: if you are the first player, claim your performer\'s location</i>. '
      + 'No pressure, no Influence: The Grand Bazaar is simply yours. Pay its cost (1) with <b>Siesta</b>.',
    glow: (g, t) => [t.me(g, 'Adaptable')?.uuid, soline(g, t)?.uuid],
    allowAct: (a, g, t) => a.kind === 'useAbility' && a.target === t.me(g, 'Adaptable')?.uuid,
    allowRespond: (p, choice, uuids, g, t) => (p.title.startsWith('Pay ') && uuids.includes(t.me(g, 'Night of Drinking')?.uuid ?? '-') ? 'Keep Night of Drinking: you\'ll need it.' : null),
    demo: (g, t) => {
      const p = t.ask(g);
      if (!p) return act((a, gg, tt) => a.kind === 'useAbility' && a.target === tt.me(gg, 'Adaptable')?.uuid)(g, t);
      if (p.title.startsWith('Pay ')) return { type: 'respond', promptId: p.id, choice: 'pay', uuids: [t.me(g, 'Siesta')!.uuid] };
      if (p.title.startsWith('Reaction?')) return { type: 'respond', promptId: p.id, choice: 'pass', uuids: [] };
      if (p.select) return { type: 'respond', promptId: p.id, choice: p.buttons.find((b) => b.primary)?.id ?? p.buttons[0].id, uuids: [p.select.uuids.includes(soline(g, t)!.uuid) ? soline(g, t)!.uuid : p.select.uuids[0]] };
      const first = p.buttons.find((b) => b.label.toLowerCase().includes('first player') || b.label.toLowerCase().includes('claim'));
      return first ? { type: 'respond', promptId: p.id, choice: first.id, uuids: [] } : null;
    },
    done: (g, t) => ctl(g, 'bazaar') === t.learner && !t.ask(g),
  },
  watching("Kaspar's turn", 'Kaspar takes his action…', (g, t) => myTurn(g, t)),
  {
    title: 'The Docks',
    text: (g, t) => 'One down. Terrell guards The Docks (Influence 1). Move <b>Andare de Castillo</b> (Influence 2) there.',
    glow: (g, t) => [andare(g, t)?.uuid, 'docks'],
    allowAct: (a, g, t) => isAct(a, 'move', andare(g, t), (x) => x.kind === 'move' && x.to === 'docks'),
    demo: act((a, g, t) => isAct(a, 'move', andare(g, t), (x) => x.kind === 'move' && x.to === 'docks')),
    done: (g, t) => at(g, andare(g, t), 'docks'),
  },
  watching("Kaspar's turn", 'Kaspar takes his action…', (g, t) => myTurn(g, t)),
  {
    title: 'Claim The Docks',
    text: 'Click <b>Andare</b> and choose <b>Claim The Docks</b>: 2 against Terrell\'s 1.',
    glow: (g, t) => [andare(g, t)?.uuid, 'docks'],
    allowAct: (a, g, t) => isAct(a, 'claim', andare(g, t)),
    demo: act((a, g, t) => isAct(a, 'claim', andare(g, t))),
    done: (g, t) => ctl(g, 'docks') === t.learner,
  },
  watching("Kaspar's turn", 'Kaspar takes his action…', (g, t) => myTurn(g, t)),
  {
    title: 'The Forums',
    text: 'Two down. Kaspar himself holds The Forums (Influence 2). Move <b>"Madre" Dolores</b> (Influence 3) there.',
    glow: (g, t) => [dolores(g, t)?.uuid, 'forums'],
    allowAct: (a, g, t) => isAct(a, 'move', dolores(g, t), (x) => x.kind === 'move' && x.to === 'forums'),
    demo: act((a, g, t) => isAct(a, 'move', dolores(g, t), (x) => x.kind === 'move' && x.to === 'forums')),
    done: (g, t) => at(g, dolores(g, t), 'forums'),
  },
  {
    title: 'Cancel it!',
    text: 'Kaspar sees what you\'re doing: he plays <b>Commanding</b> to send Dolores Home before she can claim.<br><br>'
      + 'When a card is <b>announced</b>, there is a window before it resolves. Your <b>Night of Drinking</b> is a Reaction for exactly that moment: '
      + '<i>when a non-Sorcery Risk is announced, cancel it</i>. Press its button and pay its cost (1) with <b>Curious</b>.<br><br>'
      + 'Taking away your opponent\'s best play: that\'s Castille.',
    glow: (g, t) => [t.me(g, 'Night of Drinking')?.uuid, 'ui:panel'],
    allowRespond: (p, choice, uuids, g, t) => {
      if (p.title.startsWith('Reaction?') && !p.buttons.some((b) => b.label.includes('Night of Drinking'))) return null;
      if (p.title.startsWith('Reaction?')) return choice === 'pass' ? 'For this lesson, use Night of Drinking.' : null;
      return null;
    },
    demo: (g, t) => {
      const p = t.ask(g);
      if (!p) return null;
      if (p.title.startsWith('Reaction?')) return { type: 'respond', promptId: p.id, choice: button(p, 'Night of Drinking') ?? 'pass', uuids: [] };
      if (p.title.startsWith('Pay ')) return { type: 'respond', promptId: p.id, choice: 'pay', uuids: [t.me(g, 'Curious')!.uuid] };
      return null;
    },
    done: (g, t) => myTurn(g, t) && at(g, dolores(g, t), 'forums'),
  },
  {
    title: 'Claim The Forums',
    text: (g, t) => 'Commanding was cancelled, and Kaspar\'s turn was spent for nothing. Dolores is still there. '
      + `Click <b>"Madre" Dolores</b> and choose <b>Claim The Forums</b>: ${dolores(g, t) ? stat(dolores(g, t)!, 'influence') : 3} against Kaspar's ${kasparB(g, t) ? stat(kasparB(g, t)!, 'influence') : 2}.`,
    glow: (g, t) => [dolores(g, t)?.uuid, 'forums'],
    allowAct: (a, g, t) => isAct(a, 'claim', dolores(g, t)),
    demo: act((a, g, t) => isAct(a, 'claim', dolores(g, t))),
    done: (g, t) => ctl(g, 'forums') === t.learner,
  },
  {
    title: 'Hold on until Plunder',
    text: 'All three locations fly your flag. Control is only counted at <b>Plunder</b>, so now you just need High Drama to end. '
      + 'Press <b>Pass</b> whenever it\'s your turn (Kaspar has nothing left to try).',
    glow: () => ['docks', 'forums', 'bazaar', 'ui:panel'],
    allowAct: (a) => a.kind === 'pass',
    demo: (g, t) => {
      const p = t.ask(g);
      if (p?.title.startsWith('Reaction?')) return { type: 'respond', promptId: p.id, choice: 'pass', uuids: [] };
      return myTurn(g, t) ? { type: 'act', action: { kind: 'pass' } } : null;
    },
    done: (g) => g.phase !== 'highDrama' || !!g.winner,
  },
  {
    title: 'Dominance Victory!',
    text: (g, t) => (g.winner === t.learner
      ? 'At Plunder the game checked <b>Dominance</b> first: you control The Docks, The Forums and The Grand Bazaar. <b>You win</b>, on Day 2!<br><br>'
      : 'High Drama is over.<br><br>')
      + 'The other ways to win: <b>Economic</b> (7 Renown at Plunder), <b>Assassination</b> (the only Leader left in play), or the most Renown after Day 5.<br><br>'
      + '<b>What you learned:</b> playing Risks for their Actions, Reaction windows (after a card resolves, when a card is announced), '
      + 'cancelling your opponent\'s card, and a Dominance Victory. That\'s the whole series: you know the game. Good luck at the table, Captain!',
    next: 'Finish the series',
    glow: () => ['ui:plaque-me'],
  },
];

export const CASTILLE: Lesson = {
  kind: 'castille', number: 5, faction: 'Castille', title: 'Risks, Reactions and winning',
  blurb: 'Soline el Gato. Play Risks, use and cancel with Reactions, and take all three locations for a Dominance Victory.',
  steps: CASTILLE_STEPS,
  setup: () => ({
    learner: deck('Soline · lesson deck', 'Soline el Gato',
      ['"Madre" Dolores', 'Andare de Castillo', 'Torvo Espada', 'Maya de La Rioja', 'Giacinto'],
      ['When Least Expected', 'Meeting of the Minds', 'Proper Study', 'Explosive Ultimatum', 'The Cat\'s Embargo'],
      // Hand: Soline's Panache 6.
      ['Adaptable', 'Night of Drinking', 'Siesta', 'Curious', 'Amour', 'Rapsodia']),
    bot: deck('Kaspar · lesson deck', 'Kaspar Dietrich',
      ['Terrell Brandt', 'Philip Hase', 'Rosine Friese', 'Otto Streit', 'Wilhelm Dünst'],
      ['Suffer Not the Wicked', "Kaspar's Occupation", 'Armed and Marshaled', 'The Song of Eisen', 'Forged for Battle'],
      ['Commanding', 'Langschwert', 'Yield', 'Precision', 'Breastplate', 'Seek Each Devil']),
    cityDeck: city(['Burnished Cuirass', "Captain's Coat", 'Silver Spine']),
    botName: '🤖 Kaspar (lesson bot)',
  }),
  position: (g, t) => dayTwo(g, t, { character: '"Madre" Dolores', scheme: 'Proper Study' }, { character: 'Terrell Brandt', scheme: "Kaspar's Occupation" }),
  bot: scripted({
    plan: ['Suffer Not the Wicked', 'Philip Hase'],
    turn: (g, t) => {
      const tb = t.them(g, 'Terrell Brandt'), k = kasparB(g, t), cmd = t.them(g, 'Commanding'), d = dolores(g, t);
      if (tb && g.whereIs(tb) === 'home') return { kind: 'move', performer: tb.uuid, to: 'docks' };
      if (k && g.whereIs(k) === 'home') return { kind: 'move', performer: k.uuid, to: 'forums' };
      if (cmd && g.player(t.bot)!.zones.hand.includes(cmd) && d && at(g, d, 'forums') && ctl(g, 'forums') !== t.learner) {
        const play = g.viewFor(t.bot).actions.find((x) => x.action.kind === 'useAbility' && x.action.target === cmd.uuid && !x.disabled);
        if (play) return play.action;
      }
      return null;
    },
    pick: (p, g, t) => {
      const d = dolores(g, t), k = kasparB(g, t);
      if (d && p.select!.uuids.includes(d.uuid)) return [d.uuid];
      if (k && p.select!.uuids.includes(k.uuid)) return [k.uuid];
      return null;
    },
  }),
  farewell: '🎓 Lesson 5 complete: that\'s the whole series. Good luck at the table, Captain!',
};

export type { LocationId };
