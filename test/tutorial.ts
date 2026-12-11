// The tutorial (src/server/tutorial.ts): a guided Day against a scripted bot that plays every turn, up to Day 2's Planning.
//  1. A learner who follows the guide (each step's `demo`) reaches the end: the bot does its part on every
//     turn, and the lesson happens as written (Greed cancels Odette's Reaction, Jean destroyed, A Costly Accord…).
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
const { Tutorial, basicSetup, TUTORIAL_STEPS, lessonOf } = await import('../src/server/tutorial.ts');
const { track, load, saveFile } = await import('../src/server/store.ts');
type G = InstanceType<typeof Game>;

let failures = 0;
const check = (ok: boolean, msg: string) => { console.log(`${ok ? '✔' : '✘'} ${msg}`); if (!ok) failures++; };
const verbose = !!process.env.VERBOSE;
const plain = (s: string) => s.replace(/<br>/g, '\n    ').replace(/<[^>]+>/g, '');

/** A new tutorial game, set up the way the server does it (index.ts 'lobby:tutorial'). */
function newTutorial(): G {
  const { learner, bot, cityDeck, botName } = basicSetup();
  const g = new Game('Learner', { cityDeck, stacked: true });
  g.botId = 'BOT';
  g.tutorial = new Tutorial('ME', 'BOT', 'basic');
  track(g);
  g.addPlayer('ME', 'Learner', learner);
  g.addPlayer('BOT', botName, bot);
  return g;
}

const card = (g: G, name: string, owner: string | null) => g.tutorial!.card(g, name, owner)!;
const act = (g: G, action: Parameters<G['handleAction']>[1]) => g.handleAction('ME', action);
const respond = (g: G, choice: string, uuids: string[] = []) => act(g, { type: 'respond', promptId: g.promptFor('ME')!.id, choice, uuids });
const logged = (g: G, text: string) => g.log.some((l) => l.text.includes(text));

/**
 * Play the tutorial: the bot acts when it may, the learner does what each step's `demo` does (what the guide asks).
 * Stops at `until` (a step title) or the end. Returns an error message, or null. `bot` counts the bot's turns of High Drama.
 */
function playTutorial(g: G, until?: string, log = new Set<number>(), bot = { turns: 0, passes: 0 }): string | null {
  let last = -1;
  for (let i = 0; i < 600; i++) {
    const t = g.viewFor('ME').tutorial;
    if (!t) return null;                                         // the guide is finished
    if (t.step !== last) {
      last = t.step;
      log.add(t.step);
      if (verbose) console.log(`  [${t.step}/${t.total}] ${t.title}${t.next ? ` (${t.next})` : ''}\n    ${plain(t.text)}`);
    }
    if (until && t.title === until) return null;
    if (botHasTurn(g, 'BOT')) {
      const turn = g.phase === 'highDrama' && g.priority === 'BOT' && g.awaitingTurn && !g.prompts.length;
      const before = g.log.length;
      if (!botStep(g, 'BOT')) return `the bot is stuck at "${t.title}": ${g.promptFor('BOT')?.title ?? 'its turn'}`;
      if (turn) { bot.turns++; if (g.log.slice(before).some((l) => l.text.endsWith(' passes.'))) bot.passes++; }
      continue;
    }
    if (t.watching) return `the guide waits for the bot at "${t.title}", but the bot has nothing to do`;
    if (t.next) { const err = act(g, { type: 'tutorial', cmd: 'next' }); if (err) return err; continue; }
    const a = g.tutorial!.current.demo?.(g, g.tutorial!) ?? null;
    if (!a) return `nothing to do at "${t.title}" (${g.promptFor('ME')?.title ?? 'no question'})`;
    const err = act(g, a);
    if (err) return `at "${t.title}": ${err}`;
  }
  return 'too many steps';
}

// ── 1. Following the guide to the end ────────────────────────
{
  const g = newTutorial();
  const t = g.tutorial!;
  check(g.viewFor('ME').tutorial?.step === 1 && g.viewFor('ME').tutorial?.total === TUTORIAL_STEPS, `The guide starts at step 1 of ${TUTORIAL_STEPS}`);
  check(g.viewFor('BOT').tutorial === null, 'Only the learner sees the guide');
  check(g.location('forums')!.cards[0]?.def.name === 'Angeline Demone', 'Stacked City Deck: Angeline Demone is dealt to The Forums');
  for (const s of lessonOf('basic').steps) if (!s.next && !s.watch && !s.demo) check(false, `step "${s.title}" has a demo`);

  const steps = new Set<number>();
  const bot = { turns: 0, passes: 0 };
  const err = playTutorial(g, 'The duel', steps, bot);
  check(!err, `The learner follows the guide to the duel${err ? `: ${err}` : ''}`);
  const me = g.player('ME')!;
  check(g.firstPlayer === 'ME', 'Suffer Not the Wicked wins the Initiative: the learner is First Player');
  check(card(g, 'Angeline Demone', null).controller === 'ME', 'Angeline was recruited');
  check(logged(g, 'Kaspar Dietrich parleys: the cost drops to 1'), 'Kaspar parleyed for 4 (2 Influence + 2 from his text): the cost dropped to 1');
  check(logged(g, 'moves Jean Urbain to The Forums') && logged(g, "moves Odette Dubois d'Arrent to The Forums"), 'The bot sent Jean, then Odette, to The Forums');
  check(logged(g, 'Jean Urbain challenges Terrell Brandt'), 'The bot challenged Terrell');
  check(logged(g, 'Learner uses Greed') && g.location('bazaar')!.renown === 1, "Greed cancelled Odette's Reaction: The Grand Bazaar keeps its Renown");

  const err2 = playTutorial(g, 'Plunder', steps, bot);
  check(!err2, `…through the duel to Plunder${err2 ? `: ${err2}` : ''}`);
  check(g.player('BOT')!.zones.locker.includes(t.them(g, 'Jean Urbain')!), 'Jean Urbain was destroyed in the duel');
  check(logged(g, 'uses A Costly Accord') && !!t.me(g, 'Terrell Brandt') && g.log.some((l) => l.text.startsWith('Pressure at The Forums') && l.text.includes('success')),
    'The bot played A Costly Accord, and the learner kept The Forums');
  check(g.find(t.me(g, 'Breastplate')!.uuid) !== null && logged(g, 'equips Breastplate to Kaspar Dietrich'), 'The learner equipped Breastplate');
  check(logged(g, "equips Éventail to Odette Dubois d'Arrent"), 'The bot equipped Éventail');
  {
    // The log marks card names, so the page can show the card on hover (Game.addLog, LogEntry.refs).
    const line = g.log.find((l) => l.text.includes('uses A Costly Accord'))!;
    const names = (line.refs ?? []).map((r) => line.text.slice(r.at, r.at + r.len));
    check(names.includes('A Costly Accord') && names.includes("Odette Dubois d'Arrent"), `The log marks the card names in a line (${names.join(', ')})`);
    const view = g.viewFor('ME');
    const accord = line.refs!.find((r) => line.text.slice(r.at, r.at + r.len) === 'A Costly Accord')!;
    check(view.logCards[accord.card]?.def?.name.trim() === 'A Costly Accord', '…and the view carries that card, to show on hover');
    check(!g.log.some((l) => l.refs?.some((r) => /^(The Forums|Captain|Learner)$/.test(l.text.slice(r.at, r.at + r.len)))), 'Places and player names are not marked as cards');
  }
  {
    // The log's layout hints (LogEntry: act, grp, tone, combat, pressure…), which the page draws as headers and chips.
    const heads = g.log.filter((l) => l.act);
    const kinds = heads.map((l) => l.act!.kind);
    check(['move', 'recruit', 'challenge', 'claim', 'risk', 'equip', 'pass'].every((k) => kinds.includes(k as never)),
      `Each High Drama action opens a group in the log (${[...new Set(kinds)].join(', ')})`);
    const ch = heads.find((l) => l.act!.kind === 'challenge')!;
    check(ch.act!.actor === 'Jean Urbain' && ch.act!.detail === 'Terrell Brandt' && ch.act!.player === 'BOT', 'The challenge header: Jean Urbain → Terrell Brandt, Odette\'s');
    const inDuel = g.log.filter((l) => l.grp === ch.grp && !l.act);
    check(inDuel.some((l) => l.text.includes('Greed')) && inDuel.some((l) => l.text.includes('is destroyed')), "The duel's lines, Greed included, sit under the challenge's header");
    check(inDuel.some((l) => l.combat?.thrust === 5 && l.text.slice(0, l.cut) === 'Terrell Brandt plays Yield'), 'A played combat card carries its values as chips');
    check(g.log.some((l) => l.pressure?.success && l.tone === 'good') && inDuel.some((l) => l.text.includes('is destroyed') && l.tone === 'bad'), 'Gains are green, losses red');
    check(g.log.some((l) => l.quiet && l.text === 'Learner passes.'), 'A line its header already says is marked quiet');
    check(g.log.filter((l) => l.style === 'section').length >= 5 && g.log.some((l) => l.style === 'round'), 'Phase headings and duel rounds are marked');
  }
  check(logged(g, "Odette Dubois d'Arrent moves to Home"), 'Commanding sent Odette Home');
  check(bot.turns >= 6 && bot.passes === 1, `The bot acted on every turn but its last (${bot.turns} turns, ${bot.passes} pass)`);
  check(g.day === 2 && g.phase === 'planning', `Day 1 is over: now Day ${g.day}, ${g.phase}`);
  check(me.renown === 2 && g.player('BOT')!.renown === 0, `Plunder: the learner collected The Forums (${me.renown}–${g.player('BOT')!.renown})`);
  check(g.location('bazaar')!.renown === 1, 'The Grand Bazaar keeps its uncollected Renown');

  const err3 = playTutorial(g, "You're ready!", steps, bot);
  check(!err3, `…to the Day 2 pick${err3 ? `: ${err3}` : ''}`);
  check(g.day === 2 && g.phase === 'highDrama' || !g.prompts.some((p) => p.player === 'ME' && p.title.startsWith('Planning')), 'The learner picked a Day 2 approach freely');
  const err4 = playTutorial(g, undefined, steps, bot);
  check(!err4 && !t.active && t.completed, `The guide finishes${err4 ? `: ${err4}` : ''}`);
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
  playTutorial(g, 'You are challenged!');
  check(!!respond(g, 'refuse'), 'Refusing the challenge is refused');
  respond(g, 'accept');
  playTutorial(g, 'A Reaction against you, and yours');
  check(!!respond(g, 'pass'), "Letting Odette's Reaction through is refused");
}

// ── 3. Saving and restoring a tutorial game ──────────────────
{
  const g = newTutorial();
  playTutorial(g, 'Gamble');
  const before = g.viewFor('ME').tutorial!;
  const back = load(saveFile(g.id))!;
  const after = back?.viewFor('ME').tutorial;
  check(!!back?.tutorial && after?.step === before.step && after.title === before.title, `A restored tutorial comes back at the same step ("${after?.title}")`);
  check(JSON.stringify(back.viewFor('ME').prompt?.buttons) === JSON.stringify(g.viewFor('ME').prompt?.buttons), '…with the same question waiting');
  const err = playTutorial(back);
  check(!err && !back.tutorial!.active && back.tutorial!.completed, `…and can be finished${err ? `: ${err}` : ''}`);
}

// ── 4. Skipping ──────────────────────────────────────────────
{
  const g = newTutorial();
  playTutorial(g, 'Move Terrell');
  check(act(g, { type: 'tutorial', cmd: 'skip' }) === null && !g.tutorial!.active, '"Skip" ends the guide');
  check(g.viewFor('ME').actions.length > 3, `After skipping, every legal action is offered again (${g.viewFor('ME').actions.length})`);
  check(g.tutorial!.botMove(g) === null, 'After skipping, the normal bot takes over');
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll tutorial checks passed');
process.exit(failures ? 1 : 0);
