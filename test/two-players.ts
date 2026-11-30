// End-to-end test: start the real server, connect two fake players,
// play a few actions, and check that hidden information stays hidden.
// Run with:  npm test
import { spawn } from 'node:child_process';
import { io, type Socket } from 'socket.io-client';
import type { GameAction, GameView, LobbyGame } from '../src/shared/types.ts';

const PORT = 3999;
const server = spawn('npx', ['tsx', 'src/server/index.ts'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'pipe' });
await new Promise<void>((ok) => server.stdout.on('data', (d) => String(d).includes('listening') && ok()));

let failures = 0;
const check = (ok: boolean, msg: string) => { console.log(`${ok ? '✔' : '✘'} ${msg}`); if (!ok) failures++; };

function connect(id: string) {
  const s = io(`http://localhost:${PORT}`, { auth: { playerId: id } });
  let state: GameView | null = null;
  let lobby: LobbyGame[] = [];
  s.on('game:state', (g: GameView) => { state = g; });
  s.on('lobby:list', (l: LobbyGame[]) => { lobby = l; });
  s.on('connect', () => s.emit('hello'));
  return { s, get state() { return state!; }, get lobby() { return lobby; } };
}
const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const act = (p: { s: Socket; state: GameView }, a: GameAction) => p.s.emit('game:action', p.state.id, a);

const alice = connect('alice-id');
const bob = connect('bob-id');
await wait();
alice.s.emit('lobby:create', { name: 'Alice', deck: 0 });
await wait();
check(alice.lobby.length === 1, 'game appears in the lobby');
bob.s.emit('lobby:join', { gameId: alice.lobby[0].id, name: 'Bob', deck: 1 });
await wait();

const a = alice.state, b = bob.state;
check(a.phase === 'dawn' && a.day === 1, 'game starts on Day 1, Dawn');
check(a.locations.every((l) => l.cards.length === 1), 'Dawn dealt one City card to each location');
check(a.cityDeck.length === 27, 'City Deck has 27 left');
const aliceSeen = a.players.find((p) => p.id === 'alice-id')!;
const bobSeenByAlice = a.players.find((p) => p.id === 'bob-id')!;
check(aliceSeen.zones.home[0].def?.type === 'leader', 'Leader starts at Home');
check(aliceSeen.zones.approachDeck.every((c) => c.def), 'Alice can see her own Approach Deck');
check(bobSeenByAlice.zones.approachDeck.every((c) => !c.def), "Alice CANNOT see Bob's Approach Deck");
check(aliceSeen.zones.factionDeck.every((c) => !c.def), 'Nobody sees Faction Deck order');

act(alice, { type: 'nextPhase' }); // → planning
await wait();
check(alice.state.phase === 'planning', 'advanced to Planning');

// Alice secretly chooses a scheme: facedown at Home.
const scheme = alice.state.players[0].zones.approachDeck.find((c) => c.def?.type === 'scheme')!;
act(alice, { type: 'moveCard', uuid: scheme.uuid, to: { kind: 'player', zone: 'home' }, faceDown: true });
await wait();
const schemeForBob = bob.state.players.find((p) => p.id === 'alice-id')!.zones.home.find((c) => c.uuid === scheme.uuid)!;
check(!schemeForBob.def, "Bob sees Alice's chosen scheme only as a facedown card");
check(!bob.state.log.some((l) => l.text.includes(scheme.def!.name)), 'The log does not leak the scheme name');

act(alice, { type: 'flip', uuid: scheme.uuid });
await wait();
check(bob.state.players.find((p) => p.id === 'alice-id')!.zones.home.find((c) => c.uuid === scheme.uuid)!.def?.name === scheme.def!.name,
  'After reveal, Bob can read the scheme');

act(alice, { type: 'draw', count: 5 });
await wait();
check(alice.state.players[0].zones.hand.length === 5 && alice.state.players[0].zones.hand.every((c) => c.def), 'Alice drew 5 and can read them');
check(bob.state.players.find((p) => p.id === 'alice-id')!.zones.hand.every((c) => !c.def), "Bob sees only the backs of Alice's hand");

// Cheating attempt: Bob tries to move Alice's leader.
const errors: string[] = [];
bob.s.on('error:message', (m: string) => errors.push(m));
const aliceLeader = alice.state.players[0].zones.home.find((c) => c.def?.type === 'leader')!;
act(bob, { type: 'moveCard', uuid: aliceLeader.uuid, to: { kind: 'player', zone: 'locker' } });
await wait();
check(errors.length === 1 && alice.state.players[0].zones.home.some((c) => c.uuid === aliceLeader.uuid), "Server refuses Bob moving Alice's card");

// Move leader to The Docks, engage, then Dusk should bring her home en garde.
act(alice, { type: 'moveCard', uuid: aliceLeader.uuid, to: { kind: 'location', location: 'docks' } });
act(alice, { type: 'toggleEngaged', uuid: aliceLeader.uuid });
act(alice, { type: 'setController', location: 'docks', player: 'alice-id' });
await wait();
check(alice.state.locations[0].cards.some((c) => c.uuid === aliceLeader.uuid && c.engaged), 'Leader moved to The Docks and engaged');

// Recruit the Mercenary/event at the Forums
const cityCard = alice.state.locations[1].cards[0];
act(alice, { type: 'recruit', uuid: cityCard.uuid });
await wait();
check(alice.state.locations[1].cards[0].controller === 'alice-id', 'Alice recruited a City card');

for (let i = 0; i < 3; i++) act(alice, { type: 'nextPhase' }); // highDrama, plunder, dusk
await wait();
const home = alice.state.players[0].zones.home;
check(alice.state.phase === 'dusk', 'reached Dusk');
check(home.some((c) => c.uuid === aliceLeader.uuid && !c.engaged), 'Dusk: Leader returned Home en garde');
check(home.some((c) => c.uuid === cityCard.uuid), 'Dusk: recruited City card came Home with Alice');
check(!home.some((c) => c.uuid === scheme.uuid) && alice.state.players[0].zones.locker.some((c) => c.uuid === scheme.uuid), 'Dusk: scheme went to The Locker');
check(alice.state.locations.every((l) => l.controller === null && l.cards.length === 0), 'Dusk: locations cleared and uncontrolled');
check(alice.state.cityDiscard.length === 2, 'Dusk: the 2 leftover City cards were discarded');

act(alice, { type: 'nextPhase' });
await wait();
check(alice.state.day === 2 && alice.state.phase === 'dawn', 'Day 2 Dawn begins');

// Reconnect: Alice refreshes the page.
alice.s.disconnect();
await wait();
const alice2 = connect('alice-id');
await wait(300);
check(alice2.state?.id === a.id, 'Alice rejoins her game after a refresh');

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed');
alice2.s.disconnect(); bob.s.disconnect(); server.kill();
process.exit(failures ? 1 : 0);
