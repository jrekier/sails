// Tests the SailsDB importer and deck links against a FAKE SailsDB
// server that answers in the same format as the real API
// (records below are shaped exactly like real responses).
//   npm test
import { createServer } from 'node:http';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, rmSync } from 'node:fs';
import { io } from 'socket.io-client';
import type { GameView } from '../src/shared/types.ts';
import { publicId } from '../src/server/identity.ts';

let failures = 0;
const check = (ok: boolean, msg: string) => { console.log(`${ok ? '✔' : '✘'} ${msg}`); if (!ok) failures++; };
const IMG = 'https://5simagebucket.s3.amazonaws.com/full/';

// ── Fake data in SailsDB's format ────────────────────────────
const leader = { id: '4515bcca-9211-405c-b0ab-6ca472266f43', name: 'Yevgeni', title: 'The Boar', faction: 'Ussura', set: '7S5S',
  deck_type: 'Leader', card_type: 'Character', resolve: '12', combat: '4', finesse: '2', influence: '1', crew_cap: 5, panache: '5',
  traits: ['Leader', 'Ussura'], card_text: 'When Yevgeni plays a combat card, it gains +1[Thrust].<br><br><b>Reaction:</b> Draw 1.<script>alert(1)</script>',
  image_location: `${IMG}01116.webp`, illustrator: 'Sally Grew' };
const scheme = { id: '175fcf8c-ddf8-4872-b52d-ad62a12297a3', name: 'Adrift in the Wind', faction: 'Ussura', set: 'BAS', deck_type: 'Approach',
  card_type: 'Scheme', initiative: '65', panache: '0', card_text: '<b>Leader Reaction:<\\b> Their location becomes uncontrolled.', image_location: `${IMG}04044.png` };
const character = { id: '69d3a6de-bc6b-400c-99ad-b102111f093f', name: 'Aja', title: 'Vicious and Useful', faction: 'Ussura', set: 'FAF',
  deck_type: 'Approach', card_type: 'Character', combat: '2', finesse: '4', influence: '-', resolve: '3', image_location: `${IMG}03002.webp` };
const risk = { id: '56a9a332-cc85-49f9-8dcd-494cbd4cbb16', name: 'A Costly Accord', faction: 'Ussura', set: 'BAS', deck_type: 'Faction',
  card_type: 'Risk', cost: '1', riposte: '-', parry: '2', thrust: '2', image_location: `${IMG}04027.png` };
const armor = { id: '431e75e1-7a9f-4abd-a9c4-c69fbfd357f3', name: 'Burnished Cuirass', faction: 'Neutral', set: '7S5S', deck_type: 'City',
  card_type: 'Attachment', city_deck_number: 17, cost: '1', resolve: '+1', combat: '-', image_location: `${IMG}01193.webp` };
const locations = ['The Forums', 'The Grand Bazaar', 'The Docks'].map((name, i) => ({
  id: `00000000-0000-4000-8000-00000000000${i}`, name, faction: 'City', set: '7S5S', deck_type: 'City', card_type: 'Location',
  image_location: `${IMG}0100${i + 1}.webp` }));
// Base City Deck slots 1–30, then updates replacing slots 1 & 2 (CU2024) and slot 2 again (CU2026).
const base = Array.from({ length: 30 }, (_, i) => ({ id: `11111111-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, name: `Base City ${i + 1}`,
  faction: 'Neutral', set: '7S5S', deck_type: 'City', card_type: i % 2 ? 'Event' : 'Character', city_deck_number: i + 1 }));
base[16] = { ...base[16], ...armor, city_deck_number: 17 };
const cu2024 = [1, 2].map((n) => ({ id: `22222222-0000-4000-8000-00000000000${n}`, name: `CU2024 slot ${n}`, faction: 'City', set: 'CU2024',
  deck_type: 'City', card_type: 'Event', city_deck_number: n }));
const cu2024zero = { id: '22222222-0000-4000-8000-000000000099', name: 'CU2024 unnumbered', faction: 'City', set: 'CU2024', deck_type: 'City', card_type: 'Event', city_deck_number: 0 };
const cu2026 = { id: '33333333-0000-4000-8000-000000000002', name: 'CU2026 slot 2', faction: 'City', set: 'CU2026', deck_type: 'City', card_type: 'Event', city_deck_number: 2 };
const all: Record<string, any>[] = [leader, scheme, character, risk, ...locations, ...base, ...cu2024, cu2024zero, cu2026];
const deck = { id: '6f4bb380-7b6a-415d-bf63-e9940ce3c8e4', name: "Valeri's Duelists", faction: 'Ussura', leader,
  approachList: { decklistCards: [{ ...scheme, DeckCard: { count: 5 } }, { ...character, DeckCard: { count: 5 } }] },
  factionList: { decklistCards: [{ ...risk, DeckCard: { count: 40 } }] } };

const fake = createServer((req, res) => {
  const url = req.url ?? '';
  const send = (code: number, body: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (url === '/api/cards') return send(200, all.map(({ card_text, ...short }) => short)); // list omits text, like the real one
  const card = url.match(/^\/api\/cards\/(.+)$/);
  if (card) { const c = all.find((x) => x.id === card[1]); return c ? send(200, c) : send(404, {}); }
  if (url === `/api/decks/${deck.id}`) return send(200, deck);
  send(404, { error: 'not found' });
});
await new Promise<void>((ok) => fake.listen(4555, ok));
const env = { ...process.env, SAILSDB_API: 'http://localhost:4555/api', CARDS_FILE: '/tmp/test-cards.json' };

// ── 1. Importer ──────────────────────────────────────────────
rmSync('/tmp/test-cards.json', { force: true });
// Must be async: a blocking call would freeze this process, which is also running the fake SailsDB.
await promisify(execFile)('npx', ['tsx', 'scripts/import-sailsdb.ts'], { env });
const file = JSON.parse(readFileSync('/tmp/test-cards.json', 'utf8'));
const byName = (n: string) => file.cards.find((c: any) => c.name === n);
check(file.cards.length === all.length, `imported all ${all.length} cards`);
check(byName('Yevgeni').type === 'leader' && byName('Yevgeni').panache === 5 && byName('Yevgeni').crewCap === 5, 'Leader recognised, Panache/Crew Cap parsed');
check(byName('Aja').type === 'character' && byName('Aja').influence === '-', 'Approach character; "-" stat kept as text');
check(byName('Adrift in the Wind').type === 'scheme' && byName('Adrift in the Wind').initiative === 65 && byName('Adrift in the Wind').panacheMod === 0, 'Scheme Initiative and Panache modifier');
check(byName('Burnished Cuirass').type === 'attachment' && byName('Burnished Cuirass').resolve === '+1', 'City attachment keeps "+1" modifier');
check(byName('Base City 1').type === 'mercenary', 'City Deck character becomes a Mercenary');

// keyword detection (real SailsDB text style)
const { keywordsOf } = await import('../src/server/sailsdb.ts');
check(keywordsOf('Negotiable <i>(You may parley when paying for this card.)</i><br><br><b>City Action:</b> x').join() === 'Negotiable', 'Keyword Negotiable detected');
check(keywordsOf('Brute <i>(Brutes do not count against your Crew Cap)</i>').join() === 'Brute', 'Keyword Brute detected');
check(keywordsOf('While you have a character with Brute at the location').length === 0, 'A keyword mentioned mid-sentence is ignored');
check(keywordsOf('Offhand <i>(Offhand attachments do not count against the limit…)</i>  <b>Duelist Technique:</b> x').join() === 'Offhand', 'Keyword Offhand detected');
check(byName('Aja').deck === 'approach' && byName('A Costly Accord').deck === 'faction', 'Each card remembers which deck it belongs to');
check(!byName('Yevgeni').text.includes('<script>') && byName('Yevgeni').text.includes('&lt;script&gt;') && byName('Yevgeni').text.includes('<b>Reaction:</b>'),
  'Rules text: <b> kept, <script> neutralised');
check(byName('Adrift in the Wind').text.includes('</b>'), 'Typo <\\b> fixed to </b>');
check(byName('Yevgeni').image === `${IMG}01116.webp`, 'Image URL kept');
check(file.cityDeck.length === 30, 'City Deck has 30 cards');
const ids = (n: string) => all.find((c) => c.name === n)!.id;
check(file.cityDeck[0] === ids('CU2024 slot 1') && file.cityDeck[1] === ids('CU2026 slot 2'), 'City Updates applied in order (2024, then 2026)');
check(!file.cityDeck.includes(ids('CU2024 unnumbered')), 'Unnumbered update cards are not in the City Deck');
check(file.locations['The Docks'] === `${IMG}01003.webp`, 'Location art recorded');

// ── 2. Server with real-format cards + deck link ─────────────
const server = spawn('npx', ['tsx', 'src/server/index.ts'], { env: { ...env, PORT: '3998' }, stdio: 'pipe' });
await new Promise<void>((ok) => server.stdout.on('data', (d) => String(d).includes('listening') && ok()));
const wait = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const connect = (id: string) => {
  const s = io('http://localhost:3998', { auth: { playerId: id } });
  const st: { game?: GameView; decks?: { name: string }[]; source?: string; errors: string[] } = { errors: [] };
  s.on('connect', () => s.emit('hello'));
  s.on('game:state', (g) => { st.game = g; });
  s.on('lobby:decks', (d) => { st.decks = d; });
  s.on('lobby:source', (x) => { st.source = x; });
  s.on('error:message', (m) => st.errors.push(m));
  return { s, st };
};
const a = connect('a'); const b = connect('b');
await wait();
check(!!a.st.source?.startsWith('SailsDB'), `Lobby reports card source: ${a.st.source}`);
check(a.st.decks?.[0]?.name.includes('Yevgeni') ?? false, 'Quick test deck built for the Leader');
a.s.emit('lobby:create', { name: 'A', deck: 'https://sailsdb.onrender.com/decks/not-a-deck' });
await wait();
check(a.st.errors.some((e) => e.includes("doesn't look like")), 'Bad deck link gives a clear error');
a.s.emit('lobby:create', { name: 'A', deck: `https://sailsdb.onrender.com/decks/${deck.id}` });
await wait(600);
const gid = a.st.game?.id;
b.s.emit('lobby:join', { gameId: gid, name: 'B', deck: 0 });
await wait(600);
const me = a.st.game!.players.find((p) => p.id === publicId('a', ''))!;
check(me.zones.home[0]?.def?.name === 'Yevgeni', "Deck from a SailsDB link: Leader is at Home");
check(me.zones.approachDeck.length === 10 && me.zones.factionDeck.length === 40, 'Approach Deck 10, Faction Deck 40 (counts expanded)');
check(a.st.game!.locations.find((l) => l.id === 'docks')?.image === `${IMG}01003.webp`, 'The Docks shows its card art');
check(a.st.game!.cityDeck.length === 27, 'City Deck built from imported data (30 − 3 dealt at Dawn)');

a.s.disconnect(); b.s.disconnect(); server.kill(); fake.close();
console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll SailsDB checks passed');
process.exit(failures ? 1 : 0);
