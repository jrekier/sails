// Play one lesson of the tutorial series with its demos and print every step and log line:
//   npx tsx test/play-lesson.ts montaigne      (REAL=1 uses data/cards.json instead of the test fixture)
export {};
process.env.SAVE_DIR = '/tmp/sim-saves';
process.env.CARDS_FILE = process.env.REAL ? "" : new URL("./fixtures/cards.json", import.meta.url).pathname;
const { Game } = await import('../src/server/Game.ts');
const { botHasTurn, botStep } = await import('../src/server/bot.ts');
const { Tutorial, lessonOf } = await import('../src/server/tutorial.ts');
const kind = process.argv[2] as any;
const lesson = lessonOf(kind);
const { learner, bot, cityDeck, botName } = lesson.setup();
const g = new Game('L', { cityDeck, stacked: true });
g.botId = 'BOT';
g.tutorial = new Tutorial('ME', 'BOT', kind);
g.addPlayer('ME', 'Learner', learner);
g.addPlayer('BOT', botName, bot);
const plain = (s: string) => s.replace(/<br>/g, '\n    ').replace(/<[^>]+>/g, '');
let last = -1, logAt = 0;
const flushLog = () => { for (; logAt < g.log.length; logAt++) console.log('      | ' + g.log[logAt].text); };
for (let i = 0; i < 600; i++) {
  const t = g.viewFor('ME').tutorial;
  if (!t) { console.log('== guide finished'); break; }
  if (t.step !== last) { flushLog(); last = t.step; console.log(`\n[${t.step}/${t.total}] ${t.title}${t.next ? ` (${t.next})` : ''}${t.watching ? ' (watch)' : ''}\n    ${plain(t.text)}`); }
  if (botHasTurn(g, 'BOT')) { if (!botStep(g, 'BOT')) { console.log('BOT STUCK', g.promptFor('BOT')?.title); break; } continue; }
  if (t.next) { g.handleAction('ME', { type: 'tutorial', cmd: 'next' }); continue; }
  const step = g.tutorial!.current;
  let a = step.demo?.(g, g.tutorial!) ?? null;
  const p = g.promptFor('ME');
  if (!a && p?.title.startsWith('Reaction?')) a = { type: 'respond', promptId: p.id, choice: 'pass', uuids: [] };
  if (!a) { console.log(JSON.stringify(g.viewFor("ME").actions.map((x) => [x.label, x.action, x.disabled]))); flushLog(); console.log('LEARNER STUCK at', t.title, 'prompt:', p?.title, p?.buttons.map((b) => b.id + '=' + b.label), 'priority', g.priority, 'phase', g.phase); break; }
  const err = g.handleAction('ME', a);
  if (err) { flushLog(); console.log('ERR', err, JSON.stringify(a)); break; }
}
flushLog();
console.log('day', g.day, 'phase', g.phase, 'winner', g.winner, 'renown', g.players.map((p) => p.renown));
process.exit(0);
