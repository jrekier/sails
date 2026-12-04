// Bot against bot: the smart bot (the practice opponent) against the chaos bot
// (the old random one), to check that a change to bot.ts makes it play better.
// Seats and decks are swapped every game, so neither side gets the better deck.
//   npx tsx scripts/bot-match.ts [games=100]
export {};
process.env.CARDS_FILE ??= new URL('../test/fixtures/cards.json', import.meta.url).pathname;
process.env.SAVE_DIR ??= (await import('node:fs')).mkdtempSync((await import('node:os')).tmpdir() + '/sails-match-');
const { Game } = await import('../src/server/Game.ts');
const { SAMPLE_DECKS } = await import('../src/server/cards.ts');
const { botHasTurn, botStep } = await import('../src/server/bot.ts');

const GAMES = Number(process.argv[2] ?? 100);
const tally = { smart: 0, chaos: 0, draw: 0, stuck: 0 };
const how: Record<string, number> = {};
const stats = { smart: { challenges: 0, intervenes: 0, claims: 0 }, chaos: { challenges: 0, intervenes: 0, claims: 0 } };

for (let n = 0; n < GAMES; n++) {
  const smartSeat = n % 2 === 0 ? 'A' : 'B';                       // swap seats every game
  const deckA = SAMPLE_DECKS[Math.floor(n / 2) % SAMPLE_DECKS.length];
  const deckB = SAMPLE_DECKS[(Math.floor(n / 2) + 1) % SAMPLE_DECKS.length];
  const g = new Game('A');
  // Same pair of decks two games in a row, once from each seat.
  const [a, b] = n % 2 === 0 ? [deckA, deckB] : [deckB, deckA];
  g.addPlayer('A', 'A', a);
  g.addPlayer('B', 'B', b);
  let steps = 0;
  while (!g.winner && steps < 6000) {
    const who = (['A', 'B'] as const).find((id) => botHasTurn(g, id));
    if (!who || !botStep(g, who, { chaos: who !== smartSeat })) break;
    steps++;
  }
  if (!g.winner) { tally.stuck++; continue; }
  const side = (id: string) => (id === smartSeat ? 'smart' : 'chaos');
  if (g.winner === 'draw') tally.draw++; else tally[side(g.winner)]++;
  const reason = g.log.findLast((l) => l.text.startsWith('🏆') || l.text.startsWith('🏁'))?.text.replace(/^.*?(wins!|draw\.)\s*/, '').split(':')[0] ?? '?';
  how[reason] = (how[reason] ?? 0) + 1;
  // What each side did, read from the log (a character's name tells whose it is).
  for (const id of ['A', 'B'] as const) {
    const s = stats[side(id)];
    const theirs = [...g.charactersOf(id), ...g.player(id)!.zones.locker].map((c) => c.def.name);
    for (const l of g.log) {
      if (theirs.some((nm) => l.text.startsWith(`⚔ ${nm} challenges`))) s.challenges++;
      if (theirs.some((nm) => l.text === `${nm} intervenes and accepts the challenge.`)) s.intervenes++;
      if (theirs.some((nm) => l.text.startsWith(`${nm} tries to claim`))) s.claims++;
    }
  }
}
console.log(`${GAMES} games, smart vs chaos: smart won ${tally.smart}, chaos won ${tally.chaos}, draws ${tally.draw}, unfinished ${tally.stuck}`);
console.log('How games ended:', Object.entries(how).map(([k, v]) => `${k}: ${v}`).join(', '));
for (const k of ['smart', 'chaos'] as const) console.log(`${k}: ${stats[k].challenges} challenges, ${stats[k].intervenes} interventions, ${stats[k].claims} claim attempts`);
