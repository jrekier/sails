import { useState } from 'react';
import { socket } from '../socket.ts';
import type { LobbyGame } from '../../shared/types.ts';

export function Lobby({ games, decks, source, status }: {
  games: LobbyGame[]; decks: { index: number; name: string }[]; source: string; status: string | null;
}) {
  const [name, setName] = useState(localStorage.getItem('name') ?? '');
  const [deckIndex, setDeckIndex] = useState(0);
  const [link, setLink] = useState(localStorage.getItem('deckLink') ?? '');
  const remember = () => { localStorage.setItem('name', name); localStorage.setItem('deckLink', link); };
  // A pasted SailsDB link wins over the starter-deck dropdown.
  const deck = link.trim() ? link.trim() : deckIndex;

  return (
    <div className="lobby">
      <h1>City of Five Sails</h1>
      <p className="subtitle">Online table · fan project</p>

      <div className="panel">
        <label>Your name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="Captain…" /></label>
        <label>SailsDB deck link <span className="deck-link">(paste from sailsdb.onrender.com/decks/…)</span>
          <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://sailsdb.onrender.com/decks/…" />
        </label>
        <label>…or a quick test deck
          <select value={deckIndex} disabled={!!link.trim()} onChange={(e) => setDeckIndex(Number(e.target.value))}>
            {decks.map((d) => <option key={d.index} value={d.index}>{d.name}</option>)}
          </select>
        </label>
        {status && <p className="muted">{status}</p>}
        <button className="primary" disabled={!name || !!status} onClick={() => { remember(); socket.emit('lobby:create', { name, deck }); }}>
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
              <button className="primary" disabled={!name || !!status} onClick={() => { remember(); socket.emit('lobby:join', { gameId: g.id, name, deck }); }}>Join</button>
            )}
          </li>
        ))}
      </ul>

      <p className="credits">
        7th Sea: City of Five Sails © Pine Box Entertainment, used with permission. 7th Sea © Chaosium.<br />
        Card data and images from <a href="https://sailsdb.onrender.com" target="_blank" rel="noreferrer">SailsDB</a>.
        Cards loaded: {source || '…'}
      </p>
    </div>
  );
}
