import { useState } from 'react';
import { socket } from '../socket.ts';
import type { LobbyGame } from '../../shared/types.ts';

export function Lobby({ games, decks }: { games: LobbyGame[]; decks: { index: number; name: string }[] }) {
  const [name, setName] = useState(localStorage.getItem('name') ?? '');
  const [deck, setDeck] = useState(0);
  const remember = () => localStorage.setItem('name', name);

  return (
    <div className="lobby">
      <h1>City of Five Sails</h1>
      <p className="subtitle">Online table · fan project</p>

      <div className="panel">
        <label>Your name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="Captain…" /></label>
        <label>Deck
          <select value={deck} onChange={(e) => setDeck(Number(e.target.value))}>
            {decks.map((d) => <option key={d.index} value={d.index}>{d.name}</option>)}
          </select>
        </label>
        <button className="primary" disabled={!name} onClick={() => { remember(); socket.emit('lobby:create', { name, deck }); }}>
          New game
        </button>
      </div>

      <h2>Open tables</h2>
      {games.length === 0 && <p className="muted">No games yet. Create one, then send a friend this page.</p>}
      <ul className="games">
        {games.map((g) => (
          <li key={g.id}>
            <span><b>{g.host}</b>'s table · {g.players.join(' vs ') || '—'}</span>
            {g.started ? (
              <button onClick={() => socket.emit('game:spectate', g.id)}>Watch</button>
            ) : (
              <button className="primary" disabled={!name} onClick={() => { remember(); socket.emit('lobby:join', { gameId: g.id, name, deck }); }}>Join</button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
