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
import { Lobby } from './components/Lobby.tsx';
import { Board } from './components/Board.tsx';
import type { GameAction, GameView, LobbyGame } from '../shared/types.ts';

export function App() {
  const [game, setGame] = useState<GameView | null>(null);
  const [lobby, setLobby] = useState<LobbyGame[]>([]);
  const [decks, setDecks] = useState<{ index: number; name: string }[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [connected, setConnected] = useState(socket.connected);
  const [source, setSource] = useState('');
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    const handlers: Record<string, (...args: any[]) => void> = {
      connect: () => { setConnected(true); socket.emit('hello'); },
      disconnect: () => setConnected(false),
      'lobby:list': setLobby,
      'lobby:decks': setDecks,
      'lobby:source': setSource,
      'lobby:status': setStatus,
      'game:state': setGame,
      'game:left': () => setGame(null),
      'error:message': (msg: string) => { setToast(msg); setTimeout(() => setToast(null), 3000); },
    };
    for (const [ev, fn] of Object.entries(handlers)) socket.on(ev, fn);
    if (socket.connected) socket.emit('hello'); // already connected before we started listening
    return () => { for (const [ev, fn] of Object.entries(handlers)) socket.off(ev, fn); };
  }, []);

  const send = (action: GameAction) => game && socket.emit('game:action', game.id, action);

  return (
    <>
      {!connected && <div className="banner">Connecting to server…</div>}
      {game ? (
        <Board game={game} send={send} onLeave={() => socket.emit('game:leave')} />
      ) : (
        <Lobby games={lobby} decks={decks} source={source} status={status} />
      )}
      {toast && <div className="toast">{toast}</div>}
    </>
  );
}
