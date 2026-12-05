// Practice modes + a stress test.
//  1. Bot vs bot: play many complete games and make sure every one
//     finishes with a winner, without crashes or stuck states.
//  2. Over the network: "Practice vs bot" and "Play both sides".
//   npm test
export {};
process.env.CARDS_FILE ??= '/nonexistent/cards.json';
process.env.BOT_DELAY = '20';
const { Game } = await import('../src/server/Game.ts');
const { SAMPLE_DECKS } = await import('../src/server/cards.ts');
const { botHasTurn, botStep } = await import('../src/server/bot.ts');
const { spawn } = await import('node:child_process');
const { io } = await import('socket.io-client');

let failures = 0;
const check = (ok: boolean, msg: string) => { console.log(`${ok ? '✔' : '✘'} ${msg}`); if (!ok) failures++; };

// ── 1. Bot vs bot ────────────────────────────────────────────
const GAMES = 40;
const results: Record<string, number> = {};
let stuck = 0, crashed = 0, totalSteps = 0, duels = 0;
for (let n = 0; n < GAMES; n++) {
  const g = new Game('A');
  g.addPlayer('A', 'Bot A', SAMPLE_DECKS[n % SAMPLE_DECKS.length]);
  g.addPlayer('B', 'Bot B', SAMPLE_DECKS[(n + 1) % SAMPLE_DECKS.length]);
  let steps = 0;
  try {
    while (!g.winner && steps < 5000) {
      const who = ['A', 'B'].find((id) => botHasTurn(g, id));
      if (!who) { stuck++; console.log(`  stuck in game ${n}: phase ${g.phase}, day ${g.day}, prompts ${g.prompts.map((p) => p.title).join(' | ')}`); break; }
      const ok = botStep(g, who);
      if (!ok) { stuck++; console.log(`  bot ${who} could not act in game ${n}: ${g.promptFor(who)?.title ?? 'priority'}`); break; }
      if (g.duel && g.duel.round === 1 && g.duel.stage === 'round') duels++;
      steps++;
    }
  } catch (e) { crashed++; console.log(`  crash in game ${n}:`, (e as Error).stack?.split('\n').slice(0, 4).join('\n')); }
  totalSteps += steps;
  const reason = g.log.findLast((l) => l.text.startsWith('🏆') || l.text.startsWith('🏁'))?.text.replace(/^.*?(wins!|draw\.)\s*/, '').split(':')[0] ?? 'unfinished';
  results[reason] = (results[reason] ?? 0) + 1;
}
check(crashed === 0, `${GAMES} bot-vs-bot games: no crashes`);
check(stuck === 0, `${GAMES} bot-vs-bot games: never stuck`);
check((results.unfinished ?? 0) === 0, `Every game ended with a result (${Object.entries(results).map(([k, v]) => `${k}: ${v}`).join(', ')})`);
console.log(`  (${Math.round(totalSteps / GAMES)} decisions per game on average; duels started: ${duels})`);

// ── 2. Over the network ──────────────────────────────────────
const PORT = 3997;
const server = spawn('npx', ['tsx', 'src/server/index.ts'], { env: { ...process.env, SAVE_DIR: (await import('node:fs')).mkdtempSync((await import('node:os')).tmpdir() + '/sails-test-saves-'), PORT: String(PORT) }, stdio: 'pipe' });
await new Promise<void>((ok) => server.stdout!.on('data', (d: Buffer) => String(d).includes('listening') && ok()));
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));
function connect(id: string) {
  const s = io(`http://localhost:${PORT}`, { auth: { playerId: id } });
  const st: { game?: any; seats?: any; errors: string[] } = { errors: [] };
  s.on('connect', () => s.emit('hello'));
  s.on('game:state', (g: any) => { st.game = g; });
  s.on('game:seats', (x: any) => { st.seats = x; });
  s.on('error:message', (m: string) => st.errors.push(m));
  return { s, st };
}
const answerApproach = (c: ReturnType<typeof connect>) => {
  const me = c.st.game.players.find((p: any) => p.id === c.st.game.you);
  const ad = me.zones.approachDeck;
  const pick = [ad.find((x: any) => x.def.type === 'scheme').uuid, ad.find((x: any) => x.def.type === 'character').uuid];
  c.s.emit('game:action', c.st.game.id, { type: 'respond', promptId: c.st.game.prompt.id, choice: 'choose', uuids: pick });
};

// Practice vs bot
const human = connect('human');
await wait();
human.s.emit('lobby:solo', { name: 'Human', deck: 0, mode: 'bot' });
await wait(400);
check(human.st.game?.players.length === 2 && human.st.game.players.some((p: any) => p.name.includes('Bot')), 'Practice vs bot: the bot takes the second seat');
answerApproach(human);
await wait(600);
check(human.st.game.players.find((p: any) => p.name.includes('Bot')).zones.home.some((c: any) => c.def?.type === 'scheme'), 'The bot chose its approach by itself');
// Keep answering "Done"/pass until the bot has had a High Drama turn.
for (let i = 0; i < 20 && !human.st.game.log.some((l: any) => /Practice Bot (moves|passes|claims)|Bot.*challenges/.test(l.text)); i++) {
  const g = human.st.game;
  if (g.prompt) human.s.emit('game:action', g.id, { type: 'respond', promptId: g.prompt.id, choice: g.prompt.buttons.find((b: any) => b.primary)?.id ?? g.prompt.buttons[0].id, uuids: [] });
  else if (g.priority === g.you) human.s.emit('game:action', g.id, { type: 'act', action: { kind: 'pass' } });
  await wait(300);
}
check(human.st.game.log.some((l: any) => /Practice Bot (moves|passes|claims)/.test(l.text)), 'The bot takes High Drama actions on its turn');
human.s.disconnect();

// Play both sides
const solo = connect('solo');
await wait();
solo.s.emit('lobby:solo', { name: 'Solo', deck: 0, mode: 'hotseat' });
await wait(400);
check(solo.st.seats?.seats.length === 2, 'Hotseat: one browser controls two seats');
const first = solo.st.game.you;
answerApproach(solo);
await wait(300);
check(solo.st.game.you !== first, 'After choosing, the view switches to the other side automatically');
answerApproach(solo);
await wait(300);
check(solo.st.game.phase === 'planning' && !!solo.st.game.prompt, 'Both approaches chosen from one browser');
const before = solo.st.game.you;
solo.s.emit('game:switchSeat', solo.st.game.id);
await wait(200);
check(solo.st.game.you !== before, 'The switch button changes sides');
solo.s.disconnect();

// City Under Siege (the solo mode): you against Captain Reis and the Siege deck
const defender = connect('defender');
await wait();
defender.s.emit('lobby:siege', { name: 'Defender', deck: 0, difficulty: 3 });
await wait(400);
{
  const g = defender.st.game;
  const raiders = g?.players.find((p: any) => p.id === g.siege?.raiders);
  check(!!g?.siege && g.siege.label === 'Tempest' && !!raiders, 'City Under Siege: the Raiders take the second seat (Tempest)');
  check(g.locations.find((l: any) => l.id === 'docks').cards.some((c: any) => c.def?.name === 'Captain Reis' && c.attachments?.[0]?.def?.title === 'Waxing'), 'Captain Reis is at The Docks with her Scythe (Waxing)');
  check(raiders.zones.factionDeck.every((c: any) => !c.def), 'the Siege deck stays hidden from you');
  check(g.firstPlayer === g.you && g.prompt?.title.startsWith('Planning'), 'you are the First Player, choosing your approach');
  answerApproach(defender);
  for (let i = 0; i < 10 && defender.st.game.phase !== 'highDrama'; i++) {
    const p = defender.st.game.prompt;
    if (p) defender.s.emit('game:action', defender.st.game.id, { type: 'respond', promptId: p.id, choice: p.buttons.find((b: any) => b.primary)?.id ?? p.buttons[0].id, uuids: p.select ? p.select.uuids.slice(0, p.select.min) : [] });
    await wait(200);
  }
  const before = defender.st.game.log.filter((l: any) => l.text.startsWith('⚔ Raid:')).length;
  defender.s.emit('game:action', defender.st.game.id, { type: 'act', action: { kind: 'pass' } });
  await wait(400);
  check(defender.st.game.log.filter((l: any) => l.text.startsWith('⚔ Raid:')).length === before + 1, 'you pass: the Raiders Raid');
}
defender.s.disconnect();
server.kill();

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll practice checks passed');
process.exit(failures ? 1 : 0);
