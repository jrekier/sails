// The tutorial (src/server/tutorial.ts): a guided first Day against a scripted bot.
//  1. A learner who follows the guide reaches the end: every step's action is offered,
//     the bot does its part, and the lessons happen as written (recruit for 1, Jean destroyed…).
//  2. The guide holds the learner to the lesson: other actions, other answers and the manual
//     tools are refused, and the menus only offer what the step asks for.
//  3. Saving: a tutorial game restored from its journal comes back at the same step.
//  4. "Skip" ends the guide, and after it the game goes on as a normal game against the bot.
//   npm test        (VERBOSE=1 npx tsx test/tutorial.ts prints every step's text)
export {};
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.SAVE_DIR = mkdtempSync(path.join(tmpdir(), 'sails-tutorial-'));
process.env.CARDS_FILE = new URL('./fixtures/cards.json', import.meta.url).pathname;
const { Game } = await import('../src/server/Game.ts');
const { botHasTurn, botStep } = await import('../src/server/bot.ts');
const { Tutorial, tutorialSetup, TUTORIAL_STEPS, lessonOf, SERIES, availableLessons } = await import('../src/server/tutorial.ts');
const { track, load, saveFile } = await import('../src/server/store.ts');
type G = InstanceType<typeof Game>;

let failures = 0;
const check = (ok: boolean, msg: string) => { console.log(`${ok ? '✔' : '✘'} ${msg}`); if (!ok) failures++; };
const verbose = !!process.env.VERBOSE;
const plain = (s: string) => s.replace(/<br>/g, '\n    ').replace(/<[^>]+>/g, '');

/** A new tutorial game, set up the way the server does it (index.ts 'lobby:tutorial'). */
function newTutorial(): G {
  const { learner, bot, cityDeck } = tutorialSetup();
  const g = new Game('Learner', { cityDeck, stacked: true });
  g.botId = 'BOT';
  g.tutorial = new Tutorial('ME', 'BOT');
  track(g);
  g.addPlayer('ME', 'Learner', learner);
  g.addPlayer('BOT', 'Odette bot', bot);
  return g;
}

const card = (g: G, name: string, owner: string | null) => g.tutorial!.card(g, name, owner)!;
const act = (g: G, action: Parameters<G['handleAction']>[1]) => g.handleAction('ME', action);
const respond = (g: G, choice: string, uuids: string[] = []) => act(g, { type: 'respond', promptId: g.promptFor('ME')!.id, choice, uuids });
/** The first menu action of the learner's that matches. */
const offered = (g: G, pred: (label: string, a: any) => boolean) => g.viewFor('ME').actions.find((a) => pred(a.label, a.action));

/** What a learner following the guide does at the current step. Returns an error message, or null. */
function learnerMove(g: G): string | null {
  const t = g.viewFor('ME').tutorial!;
  if (t.next) return act(g, { type: 'tutorial', cmd: 'next' });
  const p = g.promptFor('ME');
  const me = (n: string) => card(g, n, 'ME');
  switch (t.title) {
    case 'Planning: choose your approach': return respond(g, 'choose', [me('Suffer Not the Wicked').uuid, me('Terrell Brandt').uuid]);
    case 'Move Terrell': return act(g, { type: 'act', action: offered(g, (l) => l === 'Move to The Forums')!.action });
    case 'Send Kaspar to The Forums': return act(g, { type: 'act', action: offered(g, () => true)!.action });
    case 'Recruit a Mercenary': return act(g, { type: 'act', action: offered(g, (l) => l.startsWith('Recruit'))!.action });
    case 'Parley': return respond(g, p!.buttons.find((b) => b.label.includes('Kaspar'))!.id);
    case 'Pay the rest': return respond(g, 'pay', [me('Stratege').uuid]);
    case 'Claim The Forums': return act(g, { type: 'act', action: offered(g, (l) => l.startsWith('Claim'))!.action });
    case 'Challenge!': return act(g, { type: 'act', action: offered(g, (l) => l.startsWith('Challenge'))!.action });
    case 'Your round': return respond(g, 'play', [me('Breastplate').uuid]);
    case 'Use a Technique': {
      const tech = p!.buttons.find((b) => b.label.startsWith('Technique: Terrell'));
      return respond(g, tech && (g.duel?.played?.thrust ?? 0) <= 1 ? tech.id : 'resolve');
    }
    case 'Gamble': return respond(g, 'gamble');
    case 'Pick your card':
      if (p?.title.startsWith('Gamble')) return respond(g, 'ok', [me('Fight Through the Pain').uuid]);
      return respond(g, 'resolve');
    case 'End High Drama': return act(g, { type: 'act', action: { kind: 'pass' } });
  }
  return `the test doesn't know how to do step "${t.title}"`;
}

/** Play the tutorial: the bot acts when it may, the learner follows the guide. Stops at `until` (a step title) or the end. */
function playTutorial(g: G, until?: string, log = new Set<number>()): string | null {
  let last = -1;
  for (let i = 0; i < 400; i++) {
    const t = g.viewFor('ME').tutorial;
    if (!t) return null;                                         // the guide is finished
    if (t.step !== last) {
      last = t.step;
      log.add(t.step);
      if (verbose) console.log(`  [${t.step}/${t.total}] ${t.title}${t.next ? ` (${t.next})` : ''}\n    ${plain(t.text)}`);
    }
    if (until && t.title === until) return null;
    if (botHasTurn(g, 'BOT')) { if (!botStep(g, 'BOT')) return `the bot is stuck at "${t.title}": ${g.promptFor('BOT')?.title ?? 'its turn'}`; continue; }
    if (t.watching) return `the guide waits for the bot at "${t.title}", but the bot has nothing to do`;
    const err = learnerMove(g);
    if (err) return `at "${t.title}": ${err}`;
  }
  return 'too many steps';
}

// ── 1. Following the guide to the end ────────────────────────
{
  const g = newTutorial();
  check(g.viewFor('ME').tutorial?.step === 1 && g.viewFor('ME').tutorial?.total === TUTORIAL_STEPS, `The guide starts at step 1 of ${TUTORIAL_STEPS}`);
  check(g.viewFor('BOT').tutorial === null, 'Only the learner sees the guide');
  check(g.location('forums')!.cards[0]?.def.name === 'Angeline Demone', 'Stacked City Deck: Angeline Demone is dealt to The Forums');

  const steps = new Set<number>();
  const err = playTutorial(g, 'The duel', steps);
  check(!err, `The learner follows the guide to the duel${err ? `: ${err}` : ''}`);
  const me = g.player('ME')!;
  check(g.firstPlayer === 'ME', 'Suffer Not the Wicked wins the Initiative: the learner is First Player');
  check(card(g, 'Angeline Demone', null).controller === 'ME', 'Angeline was recruited');
  check(g.log.some((l) => l.text.includes('Kaspar Dietrich parleys: the cost drops to 1')), 'Kaspar parleyed for 4 (2 Influence + 2 from his text): the cost dropped to 1');
  check(g.location('forums')!.controller === 'ME' && g.location('docks')!.controller === 'BOT', 'The learner claimed The Forums, Odette The Docks');
  check(me.zones.hand.length === 5, `The learner paid one card (hand: ${me.zones.hand.length})`);

  const err2 = playTutorial(g, 'Plunder', steps);
  check(!err2, `…through the duel to Plunder${err2 ? `: ${err2}` : ''}`);
  const jean = card(g, 'Jean Urbain', 'BOT');
  check(g.player('BOT')!.zones.locker.includes(jean), 'Jean Urbain was destroyed in the duel');
  check(me.zones.hand.some((c) => c.def.name === 'Breastplate'), "Terrell's text brought Breastplate back to the hand");
  check(g.day === 2 && g.phase === 'planning', `Day 1 is over: now Day ${g.day}, ${g.phase}`);
  check(me.renown === 1 && g.player('BOT')!.renown === 1, `Plunder: 1 Renown each (${me.renown}–${g.player('BOT')!.renown})`);
  check(g.location('bazaar')!.renown === 1, 'The Grand Bazaar keeps its uncollected Renown');

  const err3 = playTutorial(g, undefined, steps);
  check(!err3 && !g.tutorial!.active, `The guide finishes${err3 ? `: ${err3}` : ''}`);
  check(steps.size === TUTORIAL_STEPS, `Every step was shown (${steps.size} of ${TUTORIAL_STEPS})`);
  check(g.viewFor('ME').tutorial === null, 'After the guide, no tutorial view');
  // From here on it's a normal game: the manual tools work, the normal bot plays.
  check(act(g, { type: 'renown', delta: 1 }) === null && act(g, { type: 'renown', delta: -1 }) === null, 'After the guide, the manual tools work again');
  let n = 0;
  while (!g.winner && n++ < 3000) {
    if (botHasTurn(g, 'BOT')) { botStep(g, 'BOT'); continue; }
    if (botHasTurn(g, 'ME')) { botStep(g, 'ME'); continue; } // the learner plays on (as a bot, for the test)
    break;
  }
  check(!!g.winner, `The game plays on to the end after the tutorial (${g.log.findLast((l) => l.text.startsWith('🏆') || l.text.startsWith('🏁'))?.text ?? 'no result'})`);
}

// ── 2. The guide holds the learner to the lesson ─────────────
{
  const g = newTutorial();
  const err = respond(g, 'choose', [card(g, 'Suffer Not the Wicked', 'ME').uuid, card(g, 'Terrell Brandt', 'ME').uuid]);
  check(!!err && err.startsWith('Read the guide'), 'While the guide explains, answers are refused until "Next"');
  check(act(g, { type: 'renown', delta: 1 }) !== null && g.player('ME')!.renown === 0, 'The manual tools are off during the tutorial');
  playTutorial(g, 'Planning: choose your approach');
  check(!!respond(g, 'choose', [card(g, "Kaspar's Occupation", 'ME').uuid, card(g, 'Philip Hase', 'ME').uuid]), 'Another approach is refused');
  playTutorial(g, 'Move Terrell');
  const acts = g.viewFor('ME').actions;
  check(acts.length === 1 && acts[0].label === 'Move to The Forums', `The menus only offer the step's action (${acts.map((a) => a.label).join(', ')})`);
  const kaspar = card(g, 'Kaspar Dietrich', 'ME');
  check(!!act(g, { type: 'act', action: { kind: 'move', performer: kaspar.uuid, to: 'docks' } }), 'A legal but different move is refused');
  check(!!act(g, { type: 'act', action: { kind: 'pass' } }), 'Passing is refused');
  check(act(g, { type: 'tutorial', cmd: 'next' }) !== null, '"Next" does nothing while the guide waits for an action');
  check(!botHasTurn(g, 'BOT') || g.priority !== 'BOT', 'The bot waits its turn');
}

// ── 3. Saving and restoring a tutorial game ──────────────────
{
  const g = newTutorial();
  playTutorial(g, 'Pay the rest');
  const before = g.viewFor('ME').tutorial!;
  const back = load(saveFile(g.id))!;
  const after = back?.viewFor('ME').tutorial;
  check(!!back?.tutorial && after?.step === before.step && after.title === before.title, `A restored tutorial comes back at the same step ("${after?.title}")`);
  check(JSON.stringify(back.viewFor('ME').prompt?.buttons) === JSON.stringify(g.viewFor('ME').prompt?.buttons), '…with the same question waiting');
  const err = playTutorial(back);
  check(!err && !back.tutorial!.active, `…and can be finished${err ? `: ${err}` : ''}`);
}

// ── 4. Skipping ──────────────────────────────────────────────
{
  const g = newTutorial();
  playTutorial(g, 'Move Terrell');
  check(act(g, { type: 'tutorial', cmd: 'skip' }) === null && !g.tutorial!.active, '"Skip" ends the guide');
  check(g.viewFor('ME').actions.length > 3, `After skipping, every legal action is offered again (${g.viewFor('ME').actions.length})`);
  check(g.tutorial!.botMove(g) === null, 'After skipping, the normal bot takes over');
}

// ── 5. The series: lessons 2–5 ───────────────────────────────
// Each lesson starts from its set-up position (Day 2), and a learner following the guide (each step's `demo`)
// reaches the end. The checks after each one are the lesson's point.

/** A new game of a lesson, set up the way the server does it (index.ts 'lobby:tutorial'). */
function newLesson(kind: string): G {
  const lesson = lessonOf(kind as any);
  const { learner, bot, cityDeck, botName } = lesson.setup();
  const g = new Game('Learner', { cityDeck, stacked: true });
  g.botId = 'BOT';
  g.tutorial = new Tutorial('ME', 'BOT', kind as any);
  track(g);
  g.addPlayer('ME', 'Learner', learner);
  g.addPlayer('BOT', botName, bot);
  return g;
}

/** Play a lesson with its demos (stop at the step titled `until`). Returns an error message, or null. */
function playLesson(g: G, until?: string): string | null {
  let last = -1;
  for (let i = 0; i < 600; i++) {
    const t = g.viewFor('ME').tutorial;
    if (!t) return null;
    if (t.step !== last) { last = t.step; if (verbose) console.log(`  [${t.step}/${t.total}] ${t.title}\n    ${plain(t.text)}`); }
    if (until && t.title === until) return null;
    if (botHasTurn(g, 'BOT')) { if (!botStep(g, 'BOT')) return `the bot is stuck at "${t.title}"`; continue; }
    if (t.next) { act(g, { type: 'tutorial', cmd: 'next' }); continue; }
    let a = g.tutorial!.current.demo?.(g, g.tutorial!) ?? null;
    const p = g.promptFor('ME');
    if (!a && p?.title.startsWith('Reaction?')) a = { type: 'respond', promptId: p.id, choice: 'pass', uuids: [] };
    if (!a) return `nothing to do at "${t.title}" (${t.watching ? 'watching the bot' : p?.title ?? 'no question'})`;
    const err = act(g, a);
    if (err) return `at "${t.title}": ${err}`;
  }
  return 'too many steps';
}

{
  check(SERIES.length === 5 && SERIES.map((l) => l.number).join() === '1,2,3,4,5', 'The series has five lessons, numbered 1 to 5');
  check(new Set(SERIES.map((l) => l.faction)).size === 5, `One faction each (${SERIES.map((l) => l.faction).join(', ')})`);
  check(availableLessons().length === 5, 'All five are available with the real cards');
  for (const lesson of SERIES.slice(1)) {
    for (const s of lesson.steps) if (!s.next && !s.watch && !s.demo) check(false, `${lesson.faction}: step "${s.title}" has a demo`);
  }
}
{
  const g = newLesson('montaigne');
  const t = g.tutorial!;
  check(g.day === 2 && g.player('ME')!.renown === 1 && g.player('ME')!.zones.home.some((c) => c.def.name === 'Jean Urbain'),
    'Lesson 2 starts on Day 2, 1–1, with Jean Urbain at Home');
  check(!g.viewFor('ME').prompt?.select?.uuids.includes(t.me(g, 'Jean Urbain')!.uuid), '…and Planning no longer offers Jean (he left the Approach Deck)');
  const err = playLesson(g);
  check(!err && t.completed, `Lesson 2 (Montaigne) plays through${err ? `: ${err}` : ''}`);
  check(g.log.some((l) => l.text === 'Jean Urbain intervenes without engaging.'), 'Jean intervened for Odette without engaging');
  check(g.log.some((l) => l.text.startsWith('⚙ Learner uses Master of Valroux Style')), 'The learner used a Maneuver');
  check(g.log.some((l) => l.text.startsWith('Terrell Brandt refuses')), 'Kaspar refused the second challenge');
  check(g.viewFor('ME').tutorialDone === 'montaigne', 'The lobby is told the lesson is complete');
}
{
  const g = newLesson('ussura');
  const err = playLesson(g);
  const t = g.tutorial!;
  check(!err && t.completed, `Lesson 3 (Ussura) plays through${err ? `: ${err}` : ''}`);
  check(g.log.some((l) => l.text === 'The cost of Grandfather\'s Hammer is now 1.'), "Yevgeni's Reaction made the Hammer cost 1");
  check(g.find(t.city(g, 'Burnished Cuirass')!.uuid)?.host === t.me(g, 'Yevgeni'), 'Yevgeni equipped Burnished Cuirass from the City');
  check(g.log.some((l) => l.text.includes('plays Grandfather\'s Hammer') && l.text.includes('(Lethal)')), 'The Hammer was played as a combat card, with Lethal');
  check(g.player('BOT')!.zones.locker.includes(t.them(g, 'Jean Urbain')!), 'Jean Urbain was destroyed');
}
{
  const g = newLesson('vodacce');
  const err = playLesson(g);
  const t = g.tutorial!;
  check(!err && t.completed, `Lesson 4 (Vodacce) plays through${err ? `: ${err}` : ''}`);
  check(g.log.some((l) => l.text.includes('brings Buratino into play at Home')), 'Buratino came into play from hand');
  check(g.log.some((l) => l.text.includes('Pressure at The Docks with influence: 4 vs 1')), "The Don's +1 for a Thug counted in the claim (4 vs 1)");
  check(g.player('ME')!.zones.discard.includes(t.me(g, 'Buratino')!), 'Buratino, a Brute, went to the discard pile when destroyed');
}
{
  const g = newLesson('castille');
  const err = playLesson(g);
  check(!err && g.tutorial!.completed, `Lesson 5 (Castille) plays through${err ? `: ${err}` : ''}`);
  check(g.log.some((l) => l.text === 'The effects of Commanding are cancelled.'), 'Night of Drinking cancelled Commanding');
  check(g.winner === 'ME' && g.log.some((l) => l.text.includes('Dominance Victory')), 'The lesson ends with a Dominance Victory on Day 2');
}
{
  // A lesson restored from its save comes back at the same step, set-up position included.
  const g = newLesson('ussura');
  playLesson(g, 'Swing the Hammer');
  const back = load(saveFile(g.id))!;
  check(back?.viewFor('ME').tutorial?.title === 'Swing the Hammer' && back.day === 2, 'A restored lesson comes back at the same step, on Day 2');
  const err = back ? playLesson(back) : 'no game';
  check(!err && back.tutorial!.completed, `…and can be finished${err ? `: ${err}` : ''}`);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll tutorial checks passed');
process.exit(failures ? 1 : 0);
