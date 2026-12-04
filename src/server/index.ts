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
import { CARD_SOURCE, SAMPLE_DECKS, registerCards } from './cards.ts';
import { fetchDeck } from './sailsdb.ts';
import { botHasTurn, botStep } from './bot.ts';
import { forget, restoreAll, track } from './store.ts';
import { Tutorial, tutorialAvailable, tutorialSetup } from './tutorial.ts';
import type { DeckList, GameAction, LobbyGame } from '../shared/types.ts';

/** A deck choice from the lobby: a starter deck number, or a SailsDB link. */
type DeckChoice = number | string;

const PORT = Number(process.env.PORT ?? 3001);
const app = express();
const http = createServer(app);
const io = new Server(http);
const games = new Map<string, Game>(); // all live games, in memory (and saved to disk: store.ts)

// Railway (and other hosts) ping this to know the server is alive.
app.get('/health', (_req, res) => { res.json({ ok: true, games: games.size }); });

// In production the built React app is served from /dist.
if (process.env.NODE_ENV === 'production') {
  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist');
  app.use(express.static(dist));
  app.get('/{*any}', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

const lobbyList = (): LobbyGame[] => [...games.values()].map((g) => ({
  id: g.id, host: g.host, players: g.players.map((p) => p.name), started: g.started, watching: g.watchers.length,
}));

/** Is this browser one of the players (or the hotseat owner)? Otherwise it is a spectator. */
const plays = (game: Game, playerId: string) => game.hotseatOwner === playerId || game.players.some((p) => p.id === playerId);

/** The seats a browser controls: normally one; in a hotseat game, both. */
function seatsOf(game: Game, playerId: string): string[] {
  return game.hotseatOwner === playerId ? [playerId, `${playerId}:2`] : [playerId];
}

/** Has this seat something to do right now? (a question, or it's their turn) */
const busy = (game: Game, id: string) => !!game.promptFor(id) || (game.priority === id && game.prompts.length === 0);

/** Send each person in a game the version of the state THEY may see. */
async function broadcast(game: Game) {
  const sockets = await io.in(game.id).fetchSockets();
  // Who is watching right now: connected browsers in the room that aren't players.
  const watching = [...new Set(sockets.map((s) => s.data.playerId as string).filter((id) => !plays(game, id) && game.spectators.has(id)))];
  const names = watching.map((id) => game.spectators.get(id)!);
  const changed = names.join('|') !== game.watchers.join('|');
  game.watchers = names;
  if (changed) io.emit('lobby:list', lobbyList()); // the lobby shows how many are watching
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
  const playerId = String(socket.handshake.auth.playerId ?? socket.id);
  socket.data.playerId = playerId;

  // The page says 'hello' once its listeners are ready. (If we sent data
  // the instant the socket connected, React might not be listening yet.)
  socket.on('hello', () => {
    socket.emit('lobby:list', lobbyList());
    socket.emit('lobby:decks', SAMPLE_DECKS.map((d, i) => ({ index: i, name: d.name })));
    socket.emit('lobby:source', CARD_SOURCE);
    socket.emit('lobby:tutorial', tutorialAvailable());
    // Rejoin a game you were already in (e.g. after refreshing the page), as a player or a spectator.
    for (const g of games.values()) {
      if (g.players.some((p) => p.id === playerId)) {
        socket.join(g.id);
        for (const id of seatsOf(g, playerId)) g.setConnected(id, true);
        broadcast(g);
      } else if (g.spectators.has(playerId)) {
        socket.join(g.id);
        broadcast(g);
      }
    }
  });

  socket.on('lobby:create', async ({ name, deck }: { name: string; deck: DeckChoice }) => {
    const list = await resolveDeck(deck);
    if (!list) return;
    const game = new Game(String(name).slice(0, 30) || 'Anonymous');
    games.set(game.id, game);
    track(game);
    join(game, name, list);
  });

  // Practice: against the bot, or playing both sides yourself.
  socket.on('lobby:solo', async ({ name, deck, mode }: { name: string; deck: DeckChoice; mode: 'bot' | 'hotseat' }) => {
    const list = await resolveDeck(deck);
    if (!list) return;
    const game = new Game(String(name).slice(0, 30) || 'Anonymous');
    games.set(game.id, game);
    const other = SAMPLE_DECKS[Math.floor(Math.random() * SAMPLE_DECKS.length)];
    if (mode === 'bot') game.botId = `bot:${game.id}`;
    else game.hotseatOwner = playerId;
    track(game); // after the bot/hotseat setting, which the saved header records
    game.addPlayer(playerId, String(name).slice(0, 30) || 'Anonymous', list);
    game.addPlayer(mode === 'bot' ? game.botId! : `${playerId}:2`, mode === 'bot' ? '🤖 Practice Bot' : 'Opponent (you)', other);
    socket.join(game.id);
    broadcast(game);
    io.emit('lobby:list', lobbyList());
  });

  // The tutorial: a guided first Day against a scripted bot, with stacked decks (tutorial.ts).
  socket.on('lobby:tutorial', ({ name }: { name: string }) => {
    if (!tutorialAvailable()) return socket.emit('error:message', 'The tutorial needs the real cards from SailsDB (npm run import-cards).');
    const who = String(name ?? '').slice(0, 30) || 'Captain';
    const { learner, bot, cityDeck } = tutorialSetup();
    const game = new Game(who, { cityDeck, stacked: true });
    games.set(game.id, game);
    game.botId = `bot:${game.id}`;
    game.tutorial = new Tutorial(playerId, game.botId);
    track(game); // after the bot and tutorial settings, which the saved header records
    game.addLog('🎓 Tutorial: follow the guide at the top right.');
    game.addPlayer(playerId, who, learner);
    game.addPlayer(game.botId, '🤖 Odette (tutorial bot)', bot);
    socket.join(game.id);
    broadcast(game);
    io.emit('lobby:list', lobbyList());
  });

  socket.on('game:switchSeat', (gameId: string) => {
    const game = games.get(gameId);
    if (!game) return;
    const seats = seatsOf(game, playerId);
    socket.data.seat ??= {};
    const cur = socket.data.seat[gameId] ?? seats[0];
    socket.data.seat[gameId] = seats[(seats.indexOf(cur) + 1) % seats.length];
    socket.emit('game:state', game.viewFor(socket.data.seat[gameId]));
    socket.emit('game:seats', { gameId, active: socket.data.seat[gameId], seats: seats.map((id) => ({ id, name: game.player(id)?.name ?? id })) });
  });

  socket.on('lobby:join', async ({ gameId, name, deck }: { gameId: string; name: string; deck: DeckChoice }) => {
    const game = games.get(gameId);
    if (!game) return socket.emit('error:message', 'That game no longer exists');
    const list = await resolveDeck(deck);
    if (list) join(game, name, list);
  });

  // Watch a game. (Older pages sent just the game id.)
  socket.on('game:spectate', (arg: string | { gameId: string; name?: string }) => {
    const { gameId, name } = typeof arg === 'string' ? { gameId: arg, name: undefined } : arg;
    const game = games.get(gameId);
    if (!game) return socket.emit('error:message', 'That game no longer exists');
    socket.join(game.id);
    if (!plays(game, playerId)) {
      const n = String(name ?? '').trim().slice(0, 30) || 'A spectator';
      if (!game.spectators.has(playerId)) game.addLog(`👁 ${n} is watching.`);
      game.spectators.set(playerId, n);
    }
    broadcast(game);
  });

  // Spectators can chat (players chat through game:action, which spectators can't use).
  socket.on('game:chat', (gameId: string, text: string) => {
    const game = games.get(gameId);
    if (!game || !game.spectators.has(playerId)) return;
    game.spectatorChat(playerId, String(text));
    broadcast(game);
  });

  socket.on('game:leave', () => {
    for (const room of socket.rooms) {
      if (room === socket.id) continue;
      socket.leave(room);
      const g = games.get(room);
      // A spectator who leaves stops watching (a player who leaves can still come back).
      if (g?.spectators.has(playerId)) { g.addLog(`👁 ${g.spectators.get(playerId)} stops watching.`); g.spectators.delete(playerId); broadcast(g); }
    }
    socket.emit('game:left');
  });

  socket.on('game:action', (gameId: string, action: GameAction) => {
    const game = games.get(gameId);
    if (!game) return;
    const seat = socket.data.seat?.[gameId] ?? playerId;
    if (!seatsOf(game, playerId).includes(seat)) return;
    const error = game.handleAction(seat, action);
    if (error) socket.emit('error:message', error);
    broadcast(game);
  });

  socket.on('disconnect', () => {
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

http.listen(PORT, () => console.log(`7s5s server listening on http://localhost:${PORT}`));
