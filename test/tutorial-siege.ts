// The City Under Siege tutorial (src/server/tutorial-siege.ts): a guided first Day of the solo mode.
//  1. A learner who follows the guide reaches the end, and every lesson happens as written
//     (Julius challenges Terrell and is destroyed, Cutthroats arrive, Mary targets Kaspar…).
//  2. The guide holds the learner to the lesson.
//  3. A restored game comes back at the same step, and can be finished.
//   npm test        (VERBOSE=1 npx tsx test/tutorial-siege.ts prints every step's text)
export {};
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.SAVE_DIR = mkdtempSync(path.join(tmpdir(), 'sails-siege-tutorial-'));
process.env.CARDS_FILE = new URL('./fixtures/cards.json', import.meta.url).pathname;
const { Game } = await import('../src/server/Game.ts');
const { botStep } = await import('../src/server/bot.ts');
const { Tutorial } = await import('../src/server/tutorial.ts');
const { siegeTutorialSetup, SIEGE_STEPS } = await import('../src/server/tutorial-siege.ts');
const { raidersIdFor, RAIDERS_NAME } = await import('../src/server/siege.ts');
const { track, load, saveFile } = await import('../src/server/store.ts');
type G = InstanceType<typeof Game>;

let failures = 0;
const check = (ok: boolean, msg: string) => { console.log(`${ok ? '✔' : '✘'} ${msg}`); if (!ok) failures++; };
const verbose = !!process.env.VERBOSE;
const plain = (s: string) => s.replace(/<br>/g, '\n    ').replace(/<[^>]+>/g, '');

/** A new siege tutorial game, set up the way the server does it (index.ts 'lobby:tutorial', kind 'siege'). */
function newTutorial(): G {
  const { learner, raiders, cityDeck } = siegeTutorialSetup();
  const g = new Game('Learner', { cityDeck, stacked: true, siege: { difficulty: 1 } });
  const R = raidersIdFor(g.id);
  g.tutorial = new Tutorial('ME', R, 'siege');
  track(g);
  g.addPlayer('ME', 'Learner', learner);
  g.addPlayer(R, RAIDERS_NAME, raiders);
  return g;
}

const R = (g: G) => g.siege!.raiders;
const me = (g: G, n: string) => g.tutorial!.card(g, n, 'ME')!;
const them = (g: G, n: string) => g.tutorial!.card(g, n, R(g));
const act = (g: G, action: Parameters<G['handleAction']>[1]) => g.handleAction('ME', action);
const respond = (g: G, choice: string, uuids: string[] = []) => act(g, { type: 'respond', promptId: g.promptFor('ME')!.id, choice, uuids });
const offered = (g: G, pred: (label: string) => boolean) => g.viewFor('ME').actions.find((a) => pred(a.label));
const logHas = (g: G, part: string) => g.log.some((l) => l.text.includes(part));

/** What a learner following the guide does at the current step. Returns an error message, or null. */
function learnerMove(g: G): string | null {
  const t = g.viewFor('ME').tutorial!;
  if (t.next) return act(g, { type: 'tutorial', cmd: 'next' });
  const p = g.promptFor('ME');
  const play = (name: string) => (p?.title.startsWith('Duel round') ? respond(g, 'play', [me(g, name).uuid]) : respond(g, 'resolve'));
  switch (t.title) {
    case 'Planning': return respond(g, 'choose', [me(g, 'Suffer Not the Wicked').uuid, me(g, 'Terrell Brandt').uuid]);
    case 'Go after Julius':
    case 'Kaspar to The Docks':
    case 'Claim The Grand Bazaar':
    case 'Challenge the Reavers': return act(g, { type: 'act', action: offered(g, () => true)!.action });
    case 'The Raiders strike back': return respond(g, 'accept');
    case 'Your round': return play('Langschwert');
    case 'How Raiders duel': return play('Yield');
    case 'Targeted': return respond(g, 'wound');
    case "Kaspar's round": return play('Precision');
    case 'Their last gamble': return play('Stratege');
    case 'Blood Moon': return p ? respond(g, 'ok', [p.select!.uuids[0]]) : 'no discard question';
    case 'Pass':
    case 'End the Day': return act(g, { type: 'act', action: { kind: 'pass' } });
  }
  return `the test doesn't know how to do step "${t.title}"`;
}

/** Follow the guide until the step titled `until` (or the end). */
function playTutorial(g: G, until?: string, seen = new Set<number>()): string | null {
  let last = -1;
  for (let i = 0; i < 300; i++) {
    const t = g.viewFor('ME').tutorial;
    if (!t) return null;
    if (t.step !== last) {
      last = t.step; seen.add(t.step);
      if (verbose) console.log(`  [${t.step}/${t.total}] ${t.title}${t.next ? ` (${t.next})` : ''}\n    ${plain(t.text)}`);
    }
    if (until && t.title === until) return null;
    if (g.winner) return `the game ended at "${t.title}": ${g.log.at(-1)?.text}`;
    const err = learnerMove(g);
    if (err) return `at "${t.title}": ${err}`;
  }
  return 'too many steps';
}

// ── 1. Following the guide to the end ────────────────────────
{
  const g = newTutorial();
  check(g.viewFor('ME').tutorial?.step === 1 && g.viewFor('ME').tutorial?.total === SIEGE_STEPS.length, `The guide starts at step 1 of ${SIEGE_STEPS.length}`);
  check(g.location('docks')!.cards.some((c) => c.def.name === 'Reavers') && g.location('bazaar')!.cards.some((c) => c.def.name === 'Julius Caligari'),
    'Stacked Siege deck: Reavers at The Docks, Julius Caligari at The Grand Bazaar');
  const seen = new Set<number>();

  let err = playTutorial(g, 'Reis makes landfall', seen);
  const reis = g.leaderOf(R(g))!;
  check(!err && g.whereIs(reis) === 'forums', `Reis flags The Forums and moves there${err ? `: ${err}` : ''}`);
  check(g.location('forums')!.renown === 2 && g.location('docks')!.renown === 1 && g.location('bazaar')!.renown === 1, 'Renown: Forums 2, Docks 1, Bazaar 1');

  err = playTutorial(g, 'Out of gambles', seen);
  check(!err, `The learner follows the guide through the first duel${err ? `: ${err}` : ''}`);
  check(logHas(g, 'Julius Caligari challenges Terrell Brandt'), "The Reavers' Raid: Julius challenges Terrell");
  check(g.player(R(g))!.zones.locker.includes(them(g, 'Julius Caligari')!), 'Julius is destroyed (out of gambles)');

  err = playTutorial(g, 'Targeted', seen);
  check(!err && g.location('bazaar')!.controller === 'ME', `Terrell claimed The Grand Bazaar${err ? `: ${err}` : ''}`);
  check(g.location('forums')!.cards.some((c) => c.def.name === 'Cutthroats'), "Jemy's Raid: Cutthroats join Reis at The Forums");

  err = playTutorial(g, 'They score too', seen);
  check(!err, `…through the second duel and Blood Moon${err ? `: ${err}` : ''}`);
  const kaspar = g.leaderOf('ME')!;
  check(kaspar.wounds >= 1 && kaspar.wounds < 9, `Kaspar took Mary's wound and survives (${kaspar.wounds}/9)`);
  check(logHas(g, '💀 Reavers is destroyed.') && !g.location('docks')!.cards.some((c) => c.def.name === 'Reavers') && !g.player(R(g))!.zones.locker.some((c) => c.def.name === 'Reavers'),
    'The Reavers are destroyed and go to the discard pile, not The Locker (Brute Squad)');
  check(g.player(R(g))!.renown === 1 && logHas(g, 'Pressure at The Forums with combat'), "Dread's Raid: the Raiders pressure The Forums and collect a Renown");

  err = playTutorial(g, 'Plunder', seen);
  check(!err && g.day === 2 && g.phase === 'planning', `Day 1 is over: Day ${g.day}, ${g.phase}${err ? `: ${err}` : ''}`);
  check(g.player('ME')!.renown === 1 && g.player(R(g))!.renown === 2, `Plunder: you 1, the Raiders 2 (${g.player('ME')!.renown}–${g.player(R(g))!.renown})`);
  check(!g.winner, 'No Blockade: you controlled The Grand Bazaar');

  err = playTutorial(g, undefined, seen);
  check(!err && !g.tutorial!.active, `The guide finishes${err ? `: ${err}` : ''}`);
  check(seen.size === SIEGE_STEPS.length, `Every step was shown (${seen.size} of ${SIEGE_STEPS.length})`);
  let n = 0;
  while (!g.winner && n++ < 3000) if (!botStep(g, 'ME')) break;
  check(!!g.winner, `The game plays on to the end after the guide (${g.log.findLast((l) => l.text.startsWith('🏆'))?.text ?? 'no result'})`);
}

// ── 2. The guide holds the learner to the lesson ─────────────
{
  const g = newTutorial();
  check(act(g, { type: 'renown', delta: 1 }) !== null, 'The manual tools are off during the tutorial');
  playTutorial(g, 'Go after Julius');
  const acts = g.viewFor('ME').actions;
  check(acts.length === 1 && acts[0].label === 'Move to The Grand Bazaar', `The menus only offer the step's action (${acts.map((a) => a.label).join(', ')})`);
  check(!!act(g, { type: 'act', action: { kind: 'pass' } }), 'Passing is refused');
  playTutorial(g, 'The Raiders strike back');
  check(!!respond(g, 'refuse'), 'Refusing the challenge is refused');
}

// ── 3. Saving and restoring ──────────────────────────────────
{
  const g = newTutorial();
  playTutorial(g, 'Targeted');
  const before = g.viewFor('ME').tutorial!;
  const back = load(saveFile(g.id))!;
  const after = back?.viewFor('ME').tutorial;
  check(!!back?.tutorial && back.tutorial.kind === 'siege' && after?.step === before.step, `A restored siege tutorial comes back at the same step ("${after?.title}")`);
  const err = playTutorial(back);
  check(!err && !back.tutorial!.active, `…and can be finished${err ? `: ${err}` : ''}`);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll City Under Siege tutorial checks passed');
process.exit(failures ? 1 : 0);
