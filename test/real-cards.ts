// Real cards, played by bots: a fuzz test for every card script.
//
// Bots build decks out of the scripted cards and play complete games,
// using card Actions, Reactions and Techniques at random. A script bug
// shows up as an engine error ("⚠" in the log), a stuck game, or a game
// that never ends. It can't prove a card does the RIGHT thing (that's
// test/engine.ts), but it finds crashes and dead ends fast.
//   npm test   (or: npx tsx test/real-cards.ts 100   for more games)
export {};
process.env.CARDS_FILE = new URL('./fixtures/cards.json', import.meta.url).pathname;
const { Game } = await import('../src/server/Game.ts');
const { ALL_CARDS, SAMPLE_DECKS, CITY_DECK } = await import('../src/server/cards.ts');
const { botHasTurn, botStep } = await import('../src/server/bot.ts');
const { scriptFor, scriptCount } = await import('../src/server/engine/registry.ts');
import type { DeckList } from '../src/shared/types.ts';

let failures = 0;
const check = (ok: boolean, msg: string) => { console.log(`${ok ? '✔' : '✘'} ${msg}`); if (!ok) failures++; };

// Decks: 15 scripted risks and attachments picked at random for each game (×3), topped up with the
// starter deck. With ~200 scripted Faction Deck cards, a deck of all of them would be too thin to
// draw any card twice; random picks give every card its turn across the games.
const scripted = [...ALL_CARDS.values()].filter((d) => d.deck === 'faction' && (d.type === 'risk' || d.type === 'attachment') && scriptFor(d));
const schemes = [...ALL_CARDS.values()].filter((d) => d.type === 'scheme' && scriptFor(d)).map((d) => d.id);
// Approach decks get 5 random characters; the City Deck mixes in the old City Mercenaries and events.
const characters = [...ALL_CARDS.values()].filter((d) => d.type === 'character' && d.deck === 'approach' && scriptFor(d)).map((d) => d.id);
const oldCity = [...ALL_CARDS.values()].filter((d) => d.deck === 'city' && (d.type === 'mercenary' || d.type === 'event') && scriptFor(d) && !CITY_DECK.includes(d.id)).map((d) => d.id);
const currentCity = [...CITY_DECK];
const shuffled = <T,>(xs: T[]) => [...xs].sort(() => Math.random() - 0.5);
const deckFor = (base: DeckList): DeckList => {
  const picks = shuffled(scripted).slice(0, 15);
  const faction = picks.flatMap((d) => [d.id, d.id, d.id]);
  for (const id of base.faction) if (faction.length < 50) faction.push(id);
  const approach = [...shuffled(characters).slice(0, 5), ...schemes, ...base.approach.filter((id) => ALL_CARDS.get(id)?.type === 'scheme')];
  return { ...base, name: `${base.name} + scripted cards`, faction, approach };
};

const GAMES = Number(process.argv[2] ?? 40);
let stuck = 0, errors = 0, unfinished = 0;
const used = new Map<string, number>();
for (let n = 0; n < GAMES; n++) {
  CITY_DECK.splice(0, CITY_DECK.length, ...shuffled([...currentCity, ...oldCity]).slice(0, 30));
  const g = new Game('A');
  g.addPlayer('A', 'Bot A', deckFor(SAMPLE_DECKS[n % SAMPLE_DECKS.length]));
  g.addPlayer('B', 'Bot B', deckFor(SAMPLE_DECKS[(n + 3) % SAMPLE_DECKS.length]));
  let steps = 0;
  while (!g.winner && steps < 10000) {
    const who = ['A', 'B'].find((id) => botHasTurn(g, id));
    if (!who) { stuck++; console.log(`  stuck in game ${n}: ${g.phase}, day ${g.day}. Last: ${g.log.slice(-2).map((l) => l.text).join(' | ')}`); break; }
    if (!botStep(g, who, { chaos: who === 'A' })) {
      stuck++;
      console.log(`  bot cannot answer in game ${n}: ${g.promptFor(who)?.title}. Hand: ${g.player(who)!.zones.hand.map((c) => c.def.name).join(', ')}`);
      console.log(`    ${g.log.slice(-8).map((l) => l.text).join('\n    ')}`);
      break;
    }
    steps++;
  }
  if (!g.winner && steps >= 10000) { unfinished++; console.log(`  game ${n} did not finish: ${g.phase}, day ${g.day}, prompts: ${g.prompts.map((p) => p.title).join(' | ')}`); }
  for (const l of g.log) {
    if (l.text.startsWith('⚠')) { errors++; console.log(`  game ${n}: ${l.text}`); }
    const m = l.text.match(/ uses (.+?)(?: \(performer: .*?\))?: /);
    if (m) used.set(m[1], (used.get(m[1]) ?? 0) + 1);
  }
}

console.log(`\n${scriptCount()} card scripts. Abilities used across ${GAMES} games:`);
console.log([...used.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' · '));
check(errors === 0, 'No engine errors');
check(stuck === 0, 'No stuck games');
check(unfinished === 0, 'Every game finishes');
console.log(failures ? `\n${failures} real-card check(s) FAILED` : '\nAll real-card checks passed');
process.exit(failures ? 1 : 0);
