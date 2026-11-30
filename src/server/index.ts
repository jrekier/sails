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
import type { DeckList, GameAction, LobbyGame } from '../shared/types.ts';

/** A deck choice from the lobby: a starter deck number, or a SailsDB link. */
type DeckChoice = number | string;

const PORT = Number(process.env.PORT ?? 3001);
const app = express();
const http = createServer(app);
const io = new Server(http);
const games = new Map<string, Game>(); // all live games, in memory

// Railway (and other hosts) ping this to know the server is alive.
app.get('/health', (_req, res) => { res.json({ ok: true, games: games.size }); });

// In production the built React app is served from /dist.
if (process.env.NODE_ENV === 'production') {
  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist');
  app.use(express.static(dist));
  app.get('/{*any}', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

const lobbyList = (): LobbyGame[] => [...games.values()].map((g) => ({
  id: g.id, host: g.host, players: g.players.map((p) => p.name), started: g.started,
}));

/** Send each person in a game the version of the state THEY may see. */
async function broadcast(game: Game) {
  const sockets = await io.in(game.id).fetchSockets();
  for (const s of sockets) s.emit('game:state', game.viewFor(s.data.playerId));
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
    // Rejoin a game you were already in (e.g. after refreshing the page).
    for (const g of games.values()) {
      if (g.players.some((p) => p.id === playerId)) {
        socket.join(g.id);
        g.setConnected(playerId, true);
        broadcast(g);
      }
    }
  });

  socket.on('lobby:create', async ({ name, deck }: { name: string; deck: DeckChoice }) => {
    const list = await resolveDeck(deck);
    if (!list) return;
    const game = new Game(String(name).slice(0, 30) || 'Anonymous');
    games.set(game.id, game);
    join(game, name, list);
  });

  socket.on('lobby:join', async ({ gameId, name, deck }: { gameId: string; name: string; deck: DeckChoice }) => {
    const game = games.get(gameId);
    if (!game) return socket.emit('error:message', 'That game no longer exists');
    const list = await resolveDeck(deck);
    if (list) join(game, name, list);
  });

  socket.on('game:spectate', (gameId: string) => {
    const game = games.get(gameId);
    if (!game) return;
    socket.join(game.id);
    socket.emit('game:state', game.viewFor(null));
  });

  socket.on('game:leave', () => {
    for (const room of socket.rooms) if (room !== socket.id) socket.leave(room);
    socket.emit('game:left');
  });

  socket.on('game:action', (gameId: string, action: GameAction) => {
    const game = games.get(gameId);
    if (!game) return;
    const error = game.handleAction(playerId, action);
    if (error) socket.emit('error:message', error);
    broadcast(game);
  });

  socket.on('disconnect', () => {
    for (const g of games.values()) {
      if (g.players.some((p) => p.id === playerId)) { g.setConnected(playerId, false); broadcast(g); }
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

http.listen(PORT, () => console.log(`7s5s server listening on http://localhost:${PORT}`));
