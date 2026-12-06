// ─────────────────────────────────────────────────────────────
// Server entry point: the lobby and the live connections.
//
// HTTP serves the web page. Socket.IO keeps a permanent two-way
// connection open with each browser, so the server can PUSH updates
// the instant anything changes (no refreshing).
//
// Message flow for every click in the game:
//   browser ──'game:action'──▶ server → Game.handleAction()
//   server  ──'game:state'───▶ every browser in that game,
//                              each with its own filtered viewFor()
// ─────────────────────────────────────────────────────────────
import express from 'express';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Server, type Socket } from 'socket.io';
import { Game } from './Game.ts';
import { CARD_SOURCE, SAMPLE_DECKS, SIEGE, registerCards, siegeCityDeck } from './cards.ts';
import { RAIDERS_NAME, raidersDeck, raidersIdFor } from './siege.ts';
import { fetchDeck } from './sailsdb.ts';
import { botHasTurn, botStep } from './bot.ts';
import { forget, restoreAll, track } from './store.ts';
import { publicId } from './identity.ts';
import { Tutorial, tutorialAvailable, availableLessons, lessonOf, SERIES, type TutorialKind } from './tutorial.ts';
import { siegeTutorialSetup } from './tutorial-siege.ts';
import type { DeckList, GameAction, LobbyGame } from '../shared/types.ts';

/** A deck choice from the lobby: a starter deck number, or a SailsDB link. */
type DeckChoice = number | string;

const PORT = Number(process.env.PORT ?? 3001);
const app = express();
app.disable('x-powered-by'); // don't advertise "Express" to the world
const http = createServer(app);
// Every message we expect is small. Refuse anything over 100 kB (the default is 1 MB),
// so nobody can make the server chew on huge payloads.
const io = new Server(http, { maxHttpBufferSize: 100_000 });

// ── Abuse limits ──
// Anyone on the internet can open the page, so cap how many games exist at once
// (each one takes memory and a save file) and how many one browser may have going.
const MAX_GAMES = Number(process.env.MAX_GAMES ?? 300);
const MAX_GAMES_PER_PLAYER = 5;

// Identity: the browser's secret key becomes a public id (identity.ts).

/** Small helpers to check what a browser sent us (never trust it). */
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
/** A deck choice is a starter-deck number or a link (string). Anything else: starter deck 0. */
const deckChoice = (v: unknown): DeckChoice => (typeof v === 'number' && Number.isInteger(v) ? v : typeof v === 'string' ? v.slice(0, 300) : 0);
const games = new Map<string, Game>(); // all live games, in memory (and saved to disk: store.ts)

// Railway (and other hosts) ping this to know the server is alive.
app.get('/health', (_req, res) => { res.json({ ok: true, games: games.size }); });

// In production the built React app is served from /dist.
if (process.env.NODE_ENV === 'production') {
  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist');
  app.use(express.static(dist));
  app.get('/{*any}', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

/** What kind of game this is, for the lobby. Practice games belong to one person. */
const modeOf = (g: Game): LobbyGame['mode'] => (g.tutorial ? 'tutorial' : g.siege ? 'siege' : g.botId ? 'bot' : g.hotseatOwner ? 'hotseat' : 'friend');
// (A City Under Siege tutorial is a 'tutorial' in the lobby list.)

const lobbyList = (): LobbyGame[] => [...games.values()].map((g) => ({
  id: g.id, host: g.host, players: g.players.map((p) => p.name), started: g.started, watching: g.watchers.length,
  playerIds: g.players.map((p) => p.id), closedBy: [...g.dismissed], mode: modeOf(g), day: g.day, phase: g.phase,
  winner: g.winner ? (g.winner === 'draw' ? 'draw' : g.player(g.winner)?.name ?? '?') : null,
}));

/** The people who own a game: its players, minus the bot and a hotseat's second seat. */
const ownersOf = (g: Game) => g.players.map((p) => p.id).filter((id) => id !== g.botId && id !== `${g.hotseatOwner}:2` && id !== g.siege?.raiders);

/**
 * Delete a game for good: from memory, from disk, and from everyone's screen.
 * Anyone still at the table (players or spectators) is sent back to the lobby.
 */
function removeGame(game: Game, why: string) {
  games.delete(game.id);
  forget(game.id);
  const t = botTimers.get(game.id);
  if (t) { clearTimeout(t); botTimers.delete(game.id); }
  io.in(game.id).emit('error:message', why);
  io.in(game.id).emit('game:left');
  io.in(game.id).socketsLeave(game.id);
  io.emit('lobby:list', lobbyList());
}

// Finished games stay a while, so both players can look at the final table, then go.
// Every 10 minutes, delete those finished more than 2 hours ago.
const FINISHED_KEEP_MS = 2 * 60 * 60 * 1000;
setInterval(() => {
  for (const g of [...games.values()]) {
    if (g.finishedAt && Date.now() - g.finishedAt > FINISHED_KEEP_MS) removeGame(g, 'That game has been cleared away.');
  }
}, 10 * 60 * 1000).unref();

/** Is this browser one of the players (or the hotseat owner)? Otherwise it is a spectator. */
const plays = (game: Game, playerId: string) => game.hotseatOwner === playerId || game.players.some((p) => p.id === playerId);

/** The seats a browser controls: normally one; in a hotseat game, both. */
function seatsOf(game: Game, playerId: string): string[] {
  return game.hotseatOwner === playerId ? [playerId, `${playerId}:2`] : [playerId];
}

/** Has this seat something to do right now? (a question, or it's their turn) */
const busy = (game: Game, id: string) => !!game.promptFor(id) || (game.priority === id && game.prompts.length === 0);

const lobbySummary = new Map<string, string>(); // what the lobby last heard about each game

/** Send each person in a game the version of the state THEY may see. */
async function broadcast(game: Game) {
  const sockets = await io.in(game.id).fetchSockets();
  // Who is watching right now: connected browsers in the room that aren't players.
  const watching = [...new Set(sockets.map((s) => s.data.playerId as string).filter((id) => !plays(game, id) && game.spectators.has(id)))];
  const names = watching.map((id) => game.spectators.get(id)!);
  const changed = names.join('|') !== game.watchers.join('|');
  game.watchers = names;
  // The lobby shows each game's watchers, Day, phase and result: tell everyone when one of those changed.
  if (game.winner && !game.finishedAt) game.finishedAt = Date.now();
  const summary = `${game.watchers.join('|')}#${game.started}#${game.day}#${game.phase}#${game.winner}#${game.players.length}`;
  if (changed || summary !== lobbySummary.get(game.id)) { lobbySummary.set(game.id, summary); io.emit('lobby:list', lobbyList()); }
  for (const s of sockets) {
    // Spectators see the table as nobody in particular: no hands, nothing facedown.
    if (!plays(game, s.data.playerId)) { s.emit('game:state', game.viewFor(null)); continue; }
    const seats = seatsOf(game, s.data.playerId);
    s.data.seat ??= {};
    let seat: string = s.data.seat[game.id] ?? seats[0];
    // Hotseat: hand the screen to whichever side has to act.
    if (seats.length > 1 && !busy(game, seat)) seat = seats.find((id) => busy(game, id)) ?? seat;
    s.data.seat[game.id] = seat;
    s.emit('game:state', game.viewFor(seat));
    s.emit('game:seats', { gameId: game.id, active: seat, seats: seats.map((id) => ({ id, name: game.player(id)?.name ?? id })) });
  }
  scheduleBot(game);
  if (game.winner) forget(game.id); // a finished game needn't come back after a restart
}

/** If a bot has something to do, let it act after a short pause (so humans can follow). */
const botTimers = new Map<string, NodeJS.Timeout>();
function scheduleBot(game: Game, stuck = 0) {
  const bot = game.botId;
  if (!bot || botTimers.has(game.id) || !botHasTurn(game, bot)) return;
  botTimers.set(game.id, setTimeout(() => {
    botTimers.delete(game.id);
    if (!games.has(game.id)) return;
    const ok = botStep(game, bot);
    if (!ok && stuck >= 3) { game.addLog('🤖 The bot is stuck: use the manual tools or Skip phase.'); void broadcast(game); return; }
    void broadcast(game).then(() => { if (!ok) scheduleBot(game, stuck + 1); });
  }, Number(process.env.BOT_DELAY ?? 700)));
}

io.on('connection', (socket: Socket) => {
  // The browser keeps a random id in localStorage and sends it here.
  // That's our (very) lightweight identity: it lets you reconnect after a refresh.
  const playerId = publicId(socket.handshake.auth?.playerId, socket.id);
  socket.data.playerId = playerId;

  /**
   * Listen for a message, safely. A bug or a malformed message must never take the
   * whole server down (that would end every game in progress), so every handler runs
   * inside try/catch, async ones included. The player just gets an error message.
   */
  const on = (event: string, handler: (...args: any[]) => unknown) => {
    socket.on(event, (...args: unknown[]) => {
      const fail = (e: unknown) => {
        console.error(`Error handling '${event}':`, e);
        socket.emit('error:message', 'Something went wrong with that request.');
      };
      try { const r = handler(...args); if (r instanceof Promise) r.catch(fail); } catch (e) { fail(e); }
    });
  };

  /** Can this browser start another game? (See the abuse limits at the top.) */
  function canCreate(): boolean {
    if (games.size >= MAX_GAMES) { socket.emit('error:message', 'The server is full right now. Try again later.'); return false; }
    const mine = [...games.values()].filter((g) => !g.winner && g.players.some((p) => p.id === playerId)).length;
    if (mine >= MAX_GAMES_PER_PLAYER) { socket.emit('error:message', `You already have ${mine} games going. Finish or leave one first.`); return false; }
    return true;
  }

  // The page says 'hello' once its listeners are ready. (If we sent data
  // the instant the socket connected, React might not be listening yet.)
  /**
   * Step away from whatever table this browser is at (back to the lobby).
   * The game carries on without you: as a player you show as away, and you can
   * come back from "Your games". A spectator simply stops watching.
   */
  function leaveTables(except?: string) {
    for (const room of [...socket.rooms]) {
      if (room === socket.id || room === except) continue;
      socket.leave(room);
      const g = games.get(room);
      if (!g) continue;
      if (g.spectators.has(playerId)) { g.addLog(`👁 ${g.spectators.get(playerId)} stops watching.`); g.spectators.delete(playerId); }
      else if (plays(g, playerId)) for (const id of seatsOf(g, playerId)) g.setConnected(id, false);
      void broadcast(g);
    }
  }

  /** Sit back down at one of your games (or keep watching one). Returns false if you can't. */
  function openTable(game: Game | undefined): boolean {
    if (!game || (!plays(game, playerId) && !game.spectators.has(playerId))) return false;
    leaveTables(game.id); // one table at a time
    socket.join(game.id);
    if (plays(game, playerId)) for (const id of seatsOf(game, playerId)) game.setConnected(id, true);
    void broadcast(game);
    return true;
  }

  // The page says 'hello' once its listeners are ready. (If we sent data
  // the instant the socket connected, React might not be listening yet.)
  // It also says which table it was at, if any (kept in its localStorage):
  // a refresh puts you back at that table, and only that one. Your other
  // games wait for you in the lobby, under "Your games".
  on('hello', (arg: unknown) => {
    socket.emit('lobby:me', playerId); // so the lobby can tell which games are yours
    socket.emit('lobby:list', lobbyList());
    socket.emit('lobby:decks', SAMPLE_DECKS.map((d, i) => ({ index: i, name: d.name })));
    socket.emit('lobby:source', CARD_SOURCE);
    socket.emit('lobby:tutorial', tutorialAvailable());
    socket.emit('lobby:lessons', availableLessons()); // the tutorial series, for the lesson picker
    const resume = str(obj(arg).resume, 100);
    if (resume && !openTable(games.get(resume))) socket.emit('game:left'); // that table is gone: show the lobby
  });

  // "Resume" in the lobby.
  on('game:open', (gameId: unknown) => {
    if (!openTable(games.get(str(gameId, 100)))) socket.emit('error:message', 'That game no longer exists');
  });

  /**
   * End one of your games, from the lobby or the table. What "end" means depends on the game:
   *  - a practice game (bot, both sides, tutorial), or a game still waiting for an opponent: deleted;
   *  - a game against a friend in progress: you concede, and they win;
   *  - a finished game: it leaves your list (deleted once every player has removed it).
   */
  on('game:end', (gameId: unknown) => {
    const game = games.get(str(gameId, 100));
    if (!game || !plays(game, playerId)) return;
    if (game.winner) {
      game.dismissed.add(playerId);
      if (ownersOf(game).every((id) => game.dismissed.has(id))) removeGame(game, 'The table has been cleared.');
      else { if (socket.rooms.has(game.id)) { socket.leave(game.id); socket.emit('game:left'); } io.emit('lobby:list', lobbyList()); }
    } else if (modeOf(game) !== 'friend' || !game.started) {
      removeGame(game, 'The game has ended.');
    } else {
      const err = game.handleAction(seatsOf(game, playerId)[0], { type: 'concede' });
      if (err) socket.emit('error:message', err);
      void broadcast(game);
    }
  });

  on('lobby:create', async (arg: unknown) => {
    const name = str(obj(arg).name, 30);
    if (!canCreate()) return;
    const list = await resolveDeck(deckChoice(obj(arg).deck));
    if (!list || !canCreate()) return; // check again: the deck download takes a while
    const game = new Game(name || 'Anonymous');
    games.set(game.id, game);
    track(game);
    join(game, name, list);
  });

  // Practice: against the bot, or playing both sides yourself.
  on('lobby:solo', async (arg: unknown) => {
    const name = str(obj(arg).name, 30);
    const mode = obj(arg).mode === 'hotseat' ? 'hotseat' : 'bot';
    if (!canCreate()) return;
    const list = await resolveDeck(deckChoice(obj(arg).deck));
    if (!list || !canCreate()) return;
    const game = new Game(name || 'Anonymous');
    games.set(game.id, game);
    const other = SAMPLE_DECKS[Math.floor(Math.random() * SAMPLE_DECKS.length)];
    if (mode === 'bot') game.botId = `bot:${game.id}`;
    else game.hotseatOwner = playerId;
    track(game); // after the bot/hotseat setting, which the saved header records
    game.addPlayer(playerId, name || 'Anonymous', list);
    game.addPlayer(mode === 'bot' ? game.botId! : `${playerId}:2`, mode === 'bot' ? '🤖 Practice Bot' : 'Opponent (you)', other);
    leaveTables(game.id); // one table at a time
    socket.join(game.id);
    broadcast(game);
    io.emit('lobby:list', lobbyList());
  });

  // City Under Siege, the solo mode (siege.ts): you against Captain Reis and the Siege deck.
  on('lobby:siege', async (arg: unknown) => {
    if (!SIEGE) return socket.emit('error:message', 'The Siege cards are missing on this server (data/siege.json).');
    const name = str(obj(arg).name, 30);
    const difficulty = Math.min(6, Math.max(1, Math.floor(Number(obj(arg).difficulty) || 1)));
    if (!canCreate()) return;
    const list = await resolveDeck(deckChoice(obj(arg).deck));
    if (!list || !canCreate()) return;
    const game = new Game(name || 'Anonymous', { cityDeck: siegeCityDeck(), siege: { difficulty } });
    games.set(game.id, game);
    track(game); // after the siege setting, which the saved header records
    game.addPlayer(playerId, name || 'Anonymous', list);
    game.addPlayer(raidersIdFor(game.id), RAIDERS_NAME, raidersDeck(difficulty));
    leaveTables(game.id); // one table at a time
    socket.join(game.id);
    broadcast(game);
    io.emit('lobby:list', lobbyList());
  });

  // The tutorial: a guided first Day against a scripted bot, with stacked decks (tutorial.ts).
  on('lobby:tutorial', (arg: unknown) => {
    if (!tutorialAvailable()) return socket.emit('error:message', 'The tutorial needs the real cards from SailsDB (npm run import-cards).');
    if (!canCreate()) return;
    const who = str(obj(arg).name, 30) || 'Captain';
    // The City Under Siege tutorial (tutorial-siege.ts): a first Day of the solo mode, against the Raiders.
    if (obj(arg).kind === 'siege') {
      if (!SIEGE) return socket.emit('error:message', 'The Siege cards are missing on this server (data/siege.json).');
      const { learner, raiders, cityDeck } = siegeTutorialSetup();
      const game = new Game(who, { cityDeck, stacked: true, siege: { difficulty: 1 } });
      games.set(game.id, game);
      game.tutorial = new Tutorial(playerId, raidersIdFor(game.id), 'siege');
      track(game); // after the siege and tutorial settings, which the saved header records
      game.addLog('🎓 City Under Siege tutorial: follow the guide at the top right.');
      game.addPlayer(playerId, who, learner);
      game.addPlayer(raidersIdFor(game.id), RAIDERS_NAME, raiders);
      leaveTables(game.id);
      socket.join(game.id);
      broadcast(game);
      io.emit('lobby:list', lobbyList());
      return;
    }
    // A lesson of the series (lesson 1 if none is named): its decks, its bot, its guide.
    const kind = (SERIES.find((l) => l.kind === obj(arg).kind)?.kind ?? 'basic') as TutorialKind;
    const lesson = lessonOf(kind);
    let decks;
    try { decks = lesson.setup(); } catch { return socket.emit('error:message', `This lesson needs cards this server doesn't have.`); }
    const { learner, bot, cityDeck, botName } = decks;
    const game = new Game(who, { cityDeck, stacked: true });
    games.set(game.id, game);
    game.botId = `bot:${game.id}`;
    game.tutorial = new Tutorial(playerId, game.botId, kind);
    track(game); // after the bot and tutorial settings, which the saved header records
    game.addLog(`🎓 ${lesson.number > 1 ? `Lesson ${lesson.number} · ${lesson.faction}: ${lesson.title}` : 'Tutorial'}: follow the guide at the top right.`);
    game.addPlayer(playerId, who, learner);
    game.addPlayer(game.botId, botName, bot);
    leaveTables(game.id); // one table at a time
    socket.join(game.id);
    broadcast(game);
    io.emit('lobby:list', lobbyList());
  });

  on('game:switchSeat', (gameId: unknown) => {
    const game = games.get(str(gameId, 100));
    if (!game || !plays(game, playerId)) return; // spectators have no seat to switch
    const seats = seatsOf(game, playerId);
    socket.data.seat ??= {};
    const cur = socket.data.seat[game.id] ?? seats[0];
    socket.data.seat[game.id] = seats[(seats.indexOf(cur) + 1) % seats.length];
    socket.emit('game:state', game.viewFor(socket.data.seat[game.id]));
    socket.emit('game:seats', { gameId: game.id, active: socket.data.seat[game.id], seats: seats.map((id) => ({ id, name: game.player(id)?.name ?? id })) });
  });

  on('lobby:join', async (arg: unknown) => {
    const game = games.get(str(obj(arg).gameId, 100));
    if (!game) return socket.emit('error:message', 'That game no longer exists');
    // Bot, hotseat and tutorial games belong to one person: nobody else can sit down.
    if (game.botId || game.hotseatOwner || game.siege) return socket.emit('error:message', 'That is a practice game: you can only watch it.');
    const list = await resolveDeck(deckChoice(obj(arg).deck));
    if (list) join(game, str(obj(arg).name, 30), list);
  });

  // Watch a game. (Older pages sent just the game id.)
  on('game:spectate', (arg: unknown) => {
    const gameId = typeof arg === 'string' ? arg : str(obj(arg).gameId, 100);
    const name = typeof arg === 'string' ? '' : str(obj(arg).name, 30);
    const game = games.get(gameId.slice(0, 100));
    if (!game) return socket.emit('error:message', 'That game no longer exists');
    leaveTables(game.id); // one table at a time
    socket.join(game.id);
    if (!plays(game, playerId)) {
      const n = name.trim() || 'A spectator';
      if (!game.spectators.has(playerId)) game.addLog(`👁 ${n} is watching.`);
      game.spectators.set(playerId, n);
    }
    broadcast(game);
  });

  // Spectators can chat (players chat through game:action, which spectators can't use).
  on('game:chat', (gameId: unknown, text: unknown) => {
    const game = games.get(str(gameId, 100));
    if (!game || !game.spectators.has(playerId)) return;
    game.spectatorChat(playerId, str(text, 1000));
    broadcast(game);
  });

  // "⟵ Lobby": back to the lobby. The game keeps going (see leaveTables).
  on('game:leave', () => {
    leaveTables();
    socket.emit('game:left');
  });

  on('game:action', (gameId: unknown, action: unknown) => {
    const game = games.get(str(gameId, 100));
    if (!game) return;
    // An action is always an object with a string 'type'. The rules check the rest.
    if (!action || typeof action !== 'object' || typeof (action as GameAction).type !== 'string') return;
    const seat = socket.data.seat?.[game.id] ?? playerId;
    if (!seatsOf(game, playerId).includes(seat)) return;
    const error = game.handleAction(seat, action as GameAction);
    if (error) socket.emit('error:message', error);
    broadcast(game);
  });

  on('disconnect', () => {
    for (const g of games.values()) {
      if (g.players.some((p) => p.id === playerId)) { for (const id of seatsOf(g, playerId)) g.setConnected(id, false); broadcast(g); }
      else if (g.spectators.has(playerId)) broadcast(g); // updates who's watching
    }
  });

  /** Turn the lobby's deck choice into a deck list (fetching from SailsDB if it's a link). */
  async function resolveDeck(choice: DeckChoice): Promise<DeckList | null> {
    if (typeof choice === 'number') return SAMPLE_DECKS[choice] ?? SAMPLE_DECKS[0];
    try {
      socket.emit('lobby:status', 'Loading your deck from SailsDB…');
      const { deck, cards } = await fetchDeck(choice);
      registerCards(cards); // so the game knows every card in it
      socket.emit('lobby:status', null);
      return deck;
    } catch (e) {
      socket.emit('lobby:status', null);
      socket.emit('error:message', (e as Error).message);
      return null;
    }
  }

  function join(game: Game, name: string, deck: DeckList) {
    const err = game.addPlayer(playerId, String(name).slice(0, 30) || 'Anonymous', deck);
    if (err) return socket.emit('error:message', err);
    leaveTables(game.id); // one table at a time
    socket.join(game.id);
    broadcast(game);
    io.emit('lobby:list', lobbyList());
  }
});

// Bring back the games saved before the last restart (store.ts). Players rejoin by refreshing the page:
// their browser still has the same player id.
for (const g of restoreAll()) {
  for (const p of g.players) p.connected = false;
  g.addLog('↻ The server restarted: this game was restored from its save.');
  games.set(g.id, g);
  scheduleBot(g);
}

// Last line of defence: log a stray error instead of letting it end every game.
process.on('unhandledRejection', (e) => console.error('Unhandled rejection:', e));
process.on('uncaughtException', (e) => console.error('Uncaught exception:', e));

http.listen(PORT, () => console.log(`7s5s server listening on http://localhost:${PORT}`));
