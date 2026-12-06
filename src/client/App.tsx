// ─────────────────────────────────────────────────────────────
// App: decides what to show (lobby or table) and holds the latest
// state pushed by the server.
//
// Note the direction of data: the browser NEVER edits `game` itself.
// It sends an action, the server applies it, and a fresh `game:state`
// arrives, which React re-renders. One-way flow = fewer bugs.
// ─────────────────────────────────────────────────────────────
import { useEffect, useState } from 'react';
import { socket } from './socket.ts';
import { Lobby, markLessonDone } from './components/Lobby.tsx';
import { Board } from './components/Board.tsx';
import type { GameAction, GameView, LessonInfo, LobbyGame } from '../shared/types.ts';
import { endLabel } from './ending.ts';

// The table this browser is at, remembered across refreshes. 'hello' sends it to the
// server, which puts you back at that table (and only that one). In the lobby: empty.
const TABLE_KEY = 'table';
const hello = () => socket.emit('hello', { resume: localStorage.getItem(TABLE_KEY) });

export function App() {
  const [game, setGame] = useState<GameView | null>(null);
  const [lobby, setLobby] = useState<LobbyGame[]>([]);
  const [decks, setDecks] = useState<{ index: number; name: string }[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [connected, setConnected] = useState(socket.connected);
  const [source, setSource] = useState('');
  const [tutorial, setTutorial] = useState(false);
  const [lessons, setLessons] = useState<LessonInfo[]>([]); // the tutorial series (server/tutorial.ts)
  const [status, setStatus] = useState<string | null>(null);
  const [seats, setSeats] = useState<{ active: string; seats: { id: string; name: string }[] } | null>(null);
  const [me, setMe] = useState<string | null>(null); // my public id (server/identity.ts)

  useEffect(() => {
    const handlers: Record<string, (...args: any[]) => void> = {
      connect: () => { setConnected(true); hello(); },
      disconnect: () => setConnected(false),
      'lobby:list': setLobby,
      'lobby:decks': setDecks,
      'lobby:source': setSource,
      'lobby:tutorial': setTutorial,
      'lobby:lessons': setLessons,
      'lobby:status': setStatus,
      'lobby:me': setMe,
      'game:state': (g: GameView) => {
        localStorage.setItem(TABLE_KEY, g.id);
        if (g.tutorialDone) markLessonDone(g.tutorialDone); // the lesson picker ticks it off
        setGame(g);
      },
      'game:left': () => { localStorage.removeItem(TABLE_KEY); setGame(null); setSeats(null); },
      'game:seats': setSeats,
      'error:message': (msg: string) => { setToast(msg); setTimeout(() => setToast(null), 3000); },
    };
    for (const [ev, fn] of Object.entries(handlers)) socket.on(ev, fn);
    // Already connected before we started listening: the 'connect' event was missed, so do its job here.
    if (socket.connected) { setConnected(true); hello(); }
    return () => { for (const [ev, fn] of Object.entries(handlers)) socket.off(ev, fn); };
  }, []);

  const send = (action: GameAction) => game && socket.emit('game:action', game.id, action);

  // Ending the game at this table (players only; a spectator just goes back to the lobby).
  const end = game && game.you !== null ? endLabel(lobby.find((g) => g.id === game.id)) : null;
  const onEnd = end && game ? () => { if (!end.confirm || window.confirm(end.confirm)) socket.emit('game:end', game.id); } : null;

  return (
    <>
      {!connected && <div className="banner">Connecting to server…</div>}
      {game ? (
        <Board game={game} send={send} onLeave={() => socket.emit('game:leave')} onEnd={onEnd} endText={end?.label ?? ''}
          onSpectatorChat={(text) => socket.emit('game:chat', game.id, text)}
          seats={seats && seats.seats.length > 1 ? seats.seats : null} onSwitchSeat={() => socket.emit('game:switchSeat', game.id)} />
      ) : (
        <Lobby games={lobby} me={me} decks={decks} source={source} status={status} tutorial={tutorial} lessons={lessons} />
      )}
      {toast && <div className="toast">{toast}</div>}
    </>
  );
}
