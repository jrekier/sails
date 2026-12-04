// Saving and restoring games (src/server/store.ts).
//  1. A game replayed from its journal ends in exactly the same state: every player's
//     view is identical, prompts included (seeded randomness, rng.ts).
//  2. A journal that no longer fits the rules stops early, keeps what fitted and says so.
//  3. Over the network: a server restart brings a practice game back, and the player rejoins it.
//   npm test
export {};
import { mkdtempSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { publicId } from '../src/server/identity.ts';
const DIR = mkdtempSync(path.join(tmpdir(), 'sails-saves-'));
process.env.SAVE_DIR = DIR;
process.env.CARDS_FILE = new URL('./fixtures/cards.json', import.meta.url).pathname;
const { Game } = await import('../src/server/Game.ts');
const { SAMPLE_DECKS } = await import('../src/server/cards.ts');
const { botHasTurn, botStep } = await import('../src/server/bot.ts');
const { track, load, saveFile } = await import('../src/server/store.ts');
/** Restore one saved game (null if it was finished, and so not kept). */
const reload = (g: G) => { try { return load(saveFile(g.id)); } catch { return null; } };

let failures = 0;
const check = (ok: boolean, msg: string) => { console.log(`${ok ? '✔' : '✘'} ${msg}`); if (!ok) failures++; };
type G = InstanceType<typeof Game>;

/** A player's view without the clock times in the log (those may differ by a few milliseconds). */
const view = (g: G, id: string) => JSON.stringify({ ...g.viewFor(id), log: g.viewFor(id).log.map((l) => l.text) });
/** Let two bots play `steps` decisions. */
function play(g: G, steps: number) {
  for (let i = 0; i < steps && !g.winner; i++) {
    const who = ['A', 'B'].find((id) => botHasTurn(g, id));
    if (!who || !botStep(g, who)) break;
  }
}

// ── 1. Replays end in the same place ─────────────────────────
let same = 0, total = 0, midDuel = 0, finished = 0, gone = 0;
for (let n = 0; n < 24; n++) {
  const g = new Game(`Game ${n}`);
  track(g);
  g.addPlayer('A', 'Alice', SAMPLE_DECKS[n % SAMPLE_DECKS.length]);
  g.addPlayer('B', 'Bob', SAMPLE_DECKS[(n + 2) % SAMPLE_DECKS.length]);
  play(g, 15 + n * 9);
  if (g.duel) midDuel++;
  const back = reload(g);
  if (g.winner) { finished++; if (!back) gone++; continue; }
  total++;
  if (back && view(back, 'A') === view(g, 'A') && view(back, 'B') === view(g, 'B')) same++;
  else if (back) {
    const a = view(back, 'A'), b = view(g, 'A');
    let k = 0; while (k < a.length && a[k] === b[k]) k++;
    console.log(`  game ${n} differs near: …${b.slice(Math.max(0, k - 80), k + 80)}…`);
  }
}
check(total > 0 && same === total, `${same}/${total} unfinished games come back identical, for both players (${midDuel} stopped mid-duel)`);
check(gone === finished, `Finished games are not brought back (${finished})`);

// The restored game carries on, and is still saved.
{
  // Bots sometimes win quickly; a finished game isn't kept, so try again until one is still running.
  let ok: boolean | null = null;
  for (let tries = 0; tries < 10 && ok === null; tries++) {
    const g = new Game('Carry on');
    track(g);
    g.addPlayer('A', 'Alice', SAMPLE_DECKS[0]);
    g.addPlayer('B', 'Bob', SAMPLE_DECKS[1]);
    play(g, 60);
    const back = reload(g);
    if (!back) continue;
    play(back, 40);
    if (back.winner) continue;
    const again = reload(g);
    ok = !!again && view(again, 'A') === view(back, 'A');
  }
  check(ok === true, 'A restored game keeps being saved: a second restore matches it');
}

// The seed stays on the server.
{
  const g = new Game('Secret');
  g.addPlayer('A', 'Alice', SAMPLE_DECKS[0]);
  g.addPlayer('B', 'Bob', SAMPLE_DECKS[1]);
  check(!view(g, 'A').includes(g.seed), "The seed never appears in a player's view");
  const g2 = new Game('Twin', { seed: g.seed });
  g2.addPlayer('A', 'Alice', SAMPLE_DECKS[0]);
  g2.addPlayer('B', 'Bob', SAMPLE_DECKS[1]);
  check(g2.players[0].zones.factionDeck.map((c) => c.def.id).join() === g.players[0].zones.factionDeck.map((c) => c.def.id).join(), 'Same seed, same shuffle');
}

// ── 2. A journal that doesn't fit any more ───────────────────
{
  const g = new Game('Changed rules');
  track(g);
  g.addPlayer('A', 'Alice', SAMPLE_DECKS[0]);
  g.addPlayer('B', 'Bob', SAMPLE_DECKS[1]);
  play(g, 50);
  const file = path.join(DIR, `${g.id}.jsonl`);
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  // Pretend an old version allowed an action that the rules now refuse.
  lines.splice(20, 0, JSON.stringify({ t: 'act', player: 'A', action: { type: 'act', action: { kind: 'move', performer: 'nobody', to: 'docks' } } }));
  writeFileSync(file, lines.join('\n') + '\n');
  const back = reload(g)!;
  check(!!back && back.log.some((l) => l.text.includes('rules changed since')), 'The replay stops at the refused action and says so in the log');
  const kept = readFileSync(file, 'utf8').split('\n').filter(Boolean).length;
  check(kept === 20, `The save keeps only what replayed (${kept - 1} steps), so new actions follow the real state`);
}

// ── 3. Over the network: restart the server ──────────────────
{
  const { spawn } = await import('node:child_process');
  const { io } = await import('socket.io-client');
  const PORT = 3996;
  const env = { ...process.env, PORT: String(PORT), BOT_DELAY: '20', SAVE_DIR: path.join(DIR, 'net') };
  const start = () => {
    // node + the tsx loader directly (not npx), so that kill() stops the server itself.
    const s = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], { env, stdio: 'pipe' });
    return new Promise<typeof s>((ok) => s.stdout!.on('data', (d: Buffer) => String(d).includes('listening') && ok(s)));
  };
  const wait = (ms = 300) => new Promise((r) => setTimeout(r, ms));
  let lastTable: string | null = null; // the page's localStorage 'table'
  const connect = () => {
    const s = io(`http://localhost:${PORT}`, { auth: { playerId: 'jeremy' }, reconnection: false });
    const st: { game?: any } = {};
    // Like the page: say which table we were at (App.tsx keeps it in localStorage).
    s.on('connect', () => s.emit('hello', { resume: lastTable }));
    s.on('game:state', (g: any) => { lastTable = g.id; });
    s.on('game:state', (g: any) => { st.game = g; });
    return { s, st };
  };
  let server = await start();
  let c = connect();
  await wait();
  c.s.emit('lobby:solo', { name: 'Jeremy', deck: 0, mode: 'bot' });
  await wait(600);
  const g0 = c.st.game;
  const ad = g0.players.find((p: any) => p.id === g0.you).zones.approachDeck;
  c.s.emit('game:action', g0.id, { type: 'respond', promptId: g0.prompt.id, choice: 'choose', uuids: [ad.find((x: any) => x.def.type === 'scheme').uuid, ad.find((x: any) => x.def.type === 'character').uuid] });
  await wait(1500);
  const before = c.st.game;
  c.s.close(); server.kill(); await wait(500);
  check(readdirSync(path.join(DIR, 'net')).length === 1, 'The practice game is saved on disk');

  server = await start();
  c = connect();
  await wait(800);
  const after = c.st.game;
  check(!!after && after.id === before.id, 'After a restart, refreshing the page rejoins the same game');
  check(!!after && after.phase === before.phase && after.day === before.day && JSON.stringify(after.players.find((p: any) => p.id === publicId('jeremy', '')).zones.hand.map((x: any) => x.uuid)) === JSON.stringify(before.players.find((p: any) => p.id === publicId('jeremy', '')).zones.hand.map((x: any) => x.uuid)),
    `Same phase (${after?.phase}, Day ${after?.day}) and the same cards in hand`);
  c.s.close(); server.kill();
}

console.log(failures ? `\n${failures} save check(s) FAILED` : '\nAll save checks passed');
process.exit(failures ? 1 : 0);
