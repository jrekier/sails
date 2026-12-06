// ─────────────────────────────────────────────────────────────
// Saving games, so a restart or a redeploy doesn't wipe them.
//
// A running game can't be written to disk as it is: its rules run as one
// paused generator (engine/proc.ts), and a paused function can't be saved.
// So we save how to get back there instead — the game's JOURNAL:
//
//   line 1   the header: game id, host, secret seed, the City Deck, bot or hotseat
//   line 2…  one line per thing that happened: a player sat down (with their deck),
//            or a player did something (the same action a browser sends)
//
// To restore a game, the server creates it again from the header and replays
// the journal through Game.handleAction, exactly as if the players were clicking
// very fast. Every random draw comes from the game's seeded generator (rng.ts),
// so the replay ends in the same place: same shuffles, same card ids, same prompt.
//
// The journal is append-only (one JSON object per line, "JSON Lines"), so saving an
// action is one small write, and a crash can at worst lose the last line.
//
// If the code changed between the save and the restore (a new card script, a rules
// fix), the replay may not fit any more: an old action is refused. We then stop
// replaying, keep the game where it got to, and say so in its log; the manual tools
// and "Skip phase" are there to set things right.
//
// Where: the folder in SAVE_DIR (default ./saves). On Railway, mount a Volume there,
// or the files vanish with each deploy like everything else on the container's disk.
// ─────────────────────────────────────────────────────────────
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Game, type JournalEntry } from './Game.ts';
import { Tutorial, type TutorialKind } from './tutorial.ts';
import { ALL_CARDS, registerCards } from './cards.ts';
import type { CardDef, DeckList } from '../shared/types.ts';

export interface Header {
  v: 1;
  id: string;
  host: string;
  seed: string;
  cityDeck: string[];
  botId: string | null;
  hotseatOwner: string | null;
  created: number;
  /** Decks dealt in order, not shuffled (tutorial games). */
  stacked?: boolean;
  /** A tutorial game: who the learner is (the guide's progress comes back by replaying the journal). */
  tutorial?: { learner: string; bot: string; kind?: TutorialKind };
  /** City Under Siege (the solo mode): the difficulty. The Raiders' seat is re-created from the journal like any player. */
  siege?: { difficulty: number };
}

/** A journal line as saved: a join also carries the card texts of that deck (it may come from SailsDB). */
type Line = JournalEntry & { cards?: CardDef[] };

const DIR = path.resolve(process.env.SAVE_DIR ?? 'saves');
/** Saved games untouched for this long are not restored (and their files are removed). */
const MAX_AGE_DAYS = Number(process.env.SAVE_MAX_AGE_DAYS ?? 14);

const fileOf = (id: string) => path.join(DIR, `${id.replace(/[^a-zA-Z0-9-]/g, '')}.jsonl`);
const deckIds = (d: DeckList) => [d.leader, ...d.approach, ...d.faction];

/** Start saving a game: write its header, and save every join and action from now on. */
export function track(game: Game) {
  mkdirSync(DIR, { recursive: true });
  const header: Header = {
    v: 1, id: game.id, host: game.host, seed: game.seed, cityDeck: game.cityDeckIds,
    botId: game.botId, hotseatOwner: game.hotseatOwner, created: Date.now(),
    ...(game.stacked ? { stacked: true } : {}),
    ...(game.tutorial ? { tutorial: { learner: game.tutorial.learner, bot: game.tutorial.bot, kind: game.tutorial.kind } } : {}),
    ...(game.siege ? { siege: { difficulty: game.siege.difficulty } } : {}),
  };
  writeFileSync(fileOf(game.id), JSON.stringify(header) + '\n');
  game.recorder = (e) => save(game.id, e);
}

function save(id: string, e: JournalEntry) {
  const line: Line = e.t === 'join'
    ? { ...e, cards: [...new Set(deckIds(e.deck))].map((c) => ALL_CARDS.get(c)).filter((d): d is CardDef => !!d) }
    : e;
  try { appendFileSync(fileOf(id), JSON.stringify(line) + '\n'); }
  catch (err) { console.error(`[save] could not save game ${id}:`, (err as Error).message); }
}

/** Forget a game (finished, or abandoned). */
export function forget(id: string) {
  try { if (existsSync(fileOf(id))) unlinkSync(fileOf(id)); } catch { /* already gone */ }
}

/** Rebuild one game from its journal. Returns the game, how many lines replayed, and whether it all fitted. */
export function restore(header: Header, lines: Line[]): { game: Game; replayed: number; complete: boolean } {
  for (const l of lines) if (l.t === 'join' && l.cards) registerCards(l.cards);
  const game = new Game(header.host, { id: header.id, seed: header.seed, cityDeck: header.cityDeck, stacked: header.stacked, siege: header.siege });
  game.botId = header.botId;
  game.hotseatOwner = header.hotseatOwner;
  if (header.tutorial) game.tutorial = new Tutorial(header.tutorial.learner, header.tutorial.bot, header.tutorial.kind ?? 'basic');
  let replayed = 0;
  for (const l of lines) {
    let err: string | null;
    try {
      err = l.t === 'join' ? game.addPlayer(l.id, l.name, l.deck) : game.handleAction(l.player, replayable(game, l));
    } catch (e) { err = (e as Error).message; }
    if (err) {
      game.addLog(`⚠ This game was restored after a server restart, but the rules changed since: it stops ${lines.length - replayed} step(s) short (${err}). Use the manual tools to fix anything that's off.`);
      return { game, replayed, complete: false };
    }
    replayed++;
  }
  return { game, replayed, complete: true };
}

/**
 * Prompt ids come from the game's generator too, so they should match. If an earlier line
 * was skipped, though, we still want the answer to go to the question being asked now.
 */
function replayable(game: Game, l: Extract<Line, { t: 'act' }>) {
  const a = l.action;
  if (a.type !== 'respond') return a;
  const p = game.promptFor(l.player);
  return p ? { ...a, promptId: p.id } : a;
}

/** Load one saved game from its file (null if it is too old or finished; then the file is removed). */
export function load(file: string): Game | null {
  const ageDays = (Date.now() - statSync(file).mtimeMs) / 86_400_000;
  if (ageDays > MAX_AGE_DAYS) { unlinkSync(file); return null; }
  const [first, ...rest] = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const header = JSON.parse(first) as Header;
  const lines = rest.map((x) => JSON.parse(x) as Line);
  const { game, replayed, complete } = restore(header, lines);
  if (game.winner) { unlinkSync(file); return null; }
  // Keep only what replayed: new actions must follow the state the game is really in.
  if (!complete) writeFileSync(file, [first, ...rest.slice(0, replayed)].join('\n') + '\n');
  console.log(`[save] restored game ${game.id} (${replayed} step${replayed === 1 ? '' : 's'}${complete ? '' : ', stopped early'})`);
  game.recorder = (e) => save(game.id, e);
  return game;
}

/** The saved file of a game. */
export const saveFile = fileOf;

/** Load every saved game worth bringing back. Old or finished ones are removed. */
export function restoreAll(): Game[] {
  if (!existsSync(DIR)) return [];
  const out: Game[] = [];
  for (const f of readdirSync(DIR).filter((x) => x.endsWith('.jsonl'))) {
    try { const g = load(path.join(DIR, f)); if (g) out.push(g); }
    catch (err) { console.error(`[save] could not restore ${f}:`, (err as Error).message); }
  }
  return out;
}
