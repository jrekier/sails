// End-to-end test over the network: start the real server, connect two
// fake players, play through Planning and a few actions, and check that
// hidden information stays hidden and prompts arrive.
//   npm test
import { spawn } from 'node:child_process';
import { io, type Socket } from 'socket.io-client';
import type { GameAction, GameView, LobbyGame } from '../src/shared/types.ts';

const PORT = 3999;
const server = spawn('npx', ['tsx', 'src/server/index.ts'], {
  env: { ...process.env, PORT: String(PORT), CARDS_FILE: '/nonexistent/cards.json' }, stdio: 'pipe',
});
await new Promise<void>((ok) => server.stdout.on('data', (d) => String(d).includes('listening') && ok()));

let failures = 0;
const check = (ok: boolean, msg: string) => { console.log(`${ok ? '✔' : '✘'} ${msg}`); if (!ok) failures++; };

function connect(id: string) {
  const s = io(`http://localhost:${PORT}`, { auth: { playerId: id } });
  let state: GameView | null = null;
  let lobby: LobbyGame[] = [];
  const errors: string[] = [];
  s.on('connect', () => s.emit('hello'));
  s.on('game:state', (g: GameView) => { state = g; });
  s.on('lobby:list', (l: LobbyGame[]) => { lobby = l; });
  s.on('error:message', (m: string) => errors.push(m));
  return { s, errors, get state() { return state!; }, get lobby() { return lobby; } };
}
type Client = ReturnType<typeof connect>;
const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms));
const send = (p: Client, a: GameAction) => p.s.emit('game:action', p.state.id, a);
const answer = (p: Client, choice: string, uuids: string[] = []) => send(p, { type: 'respond', promptId: p.state.prompt!.id, choice, uuids });
const me = (p: Client, id: string) => p.state.players.find((x) => x.id === id)!;

const alice = connect('alice-id');
const bob = connect('bob-id');
await wait();
alice.s.emit('lobby:create', { name: 'Alice', deck: 0 });
await wait();
check(alice.lobby.length === 1, 'game appears in the lobby');
bob.s.emit('lobby:join', { gameId: alice.lobby[0].id, name: 'Bob', deck: 1 });
await wait();

check(alice.state.phase === 'planning' && alice.state.day === 1, 'game starts: Dawn done, Planning of Day 1');
check(alice.state.locations.every((l) => l.cards.length === 1), 'Dawn dealt one City card to each location');
check(me(alice, 'bob-id').zones.approachDeck.every((c) => !c.def), "Alice CANNOT see Bob's Approach Deck");
check(me(alice, 'alice-id').zones.factionDeck.every((c) => !c.def), 'Nobody sees Faction Deck order');
check(alice.state.prompt?.title.includes('approach') === true, 'Alice receives the approach prompt');

// Both choose: Alice takes her Initiative-9 scheme.
const pick = (p: Client, id: string, schemeIdx: number) => {
  const ad = me(p, id).zones.approachDeck;
  return [ad.filter((c) => c.def?.type === 'scheme')[schemeIdx].uuid, ad.find((c) => c.def?.type === 'character')!.uuid];
};
const aliceChoice = pick(alice, 'alice-id', 4);
answer(alice, 'choose', aliceChoice);
await wait();
const schemeName = me(alice, 'alice-id').zones.home.find((c) => c.uuid === aliceChoice[0])!.def!.name;
check(me(bob, 'alice-id').zones.home.find((c) => c.uuid === aliceChoice[0])?.def === undefined, "Bob sees Alice's chosen scheme only facedown");
check(!bob.state.log.some((l) => l.text.includes(schemeName)), 'The log does not leak the scheme name');
check(alice.state.waitingOn?.includes('Bob') === true, 'Alice sees she is waiting for Bob');
answer(bob, 'choose', pick(bob, 'bob-id', 0));
await wait();
check(me(bob, 'alice-id').zones.home.find((c) => c.uuid === aliceChoice[0])?.def?.name === schemeName, 'After the reveal, Bob can read the scheme');
check(alice.state.firstPlayer === 'alice-id', 'Alice won Initiative');
answer(alice, 'done'); await wait();
answer(bob, 'done'); await wait();
check(alice.state.phase === 'highDrama' && alice.state.priority === 'alice-id', 'High Drama, Alice to act');
check(me(alice, 'alice-id').zones.hand.length === 5 && me(alice, 'alice-id').zones.hand.every((c) => c.def), 'Alice drew 5 and can read them');
check(me(bob, 'alice-id').zones.hand.every((c) => !c.def), "Bob sees only the backs of Alice's hand");
check(alice.state.actions.some((a) => a.action.kind === 'move') && bob.state.actions.length === 0, 'Only the player with priority gets actions');

// Cheating attempts
const aliceLeader = me(alice, 'alice-id').zones.home.find((c) => c.def?.type === 'leader')!;
send(bob, { type: 'moveCard', uuid: aliceLeader.uuid, to: { kind: 'player', zone: 'locker' } });
send(bob, { type: 'act', action: { kind: 'pass' } });
await wait();
check(bob.errors.length === 2 && me(alice, 'alice-id').zones.home.some((c) => c.uuid === aliceLeader.uuid), "Server refuses Bob touching Alice's card or acting out of turn");

// A real action over the network
const move = alice.state.actions.find((a) => a.card === aliceLeader.uuid && a.action.kind === 'move' && (a.action as any).to === 'forums')!;
send(alice, { type: 'act', action: move.action });
await wait();
check(alice.state.locations.find((l) => l.id === 'forums')!.cards.some((c) => c.uuid === aliceLeader.uuid), 'Alice moves her Leader to The Forums');
check(bob.state.priority === 'bob-id' && bob.state.actions.length > 0, 'Now Bob has priority and actions');

// Reconnect: Alice refreshes the page.
const gameId = alice.state.id;
alice.s.disconnect();
await wait();
const alice2 = connect('alice-id');
await wait(300);
check(alice2.state?.id === gameId, 'Alice rejoins her game after a refresh');

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll network checks passed');
alice2.s.disconnect(); bob.s.disconnect(); server.kill();
process.exit(failures ? 1 : 0);
