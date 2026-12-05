import { useState } from 'react';
import { socket } from '../socket.ts';
import { SIEGE_DIFFICULTIES, type LobbyGame } from '../../shared/types.ts';
import { endLabel } from '../ending.ts';
import { PHASE_LABEL } from './Board.tsx';
import { PhoneNotice } from './PhoneNotice.tsx';

export function Lobby({ games, me, decks, source, status, tutorial }: {
  games: LobbyGame[]; me: string | null; decks: { index: number; name: string }[]; source: string; status: string | null;
  tutorial: boolean; // the server has the cards the tutorial needs
}) {
  const [name, setName] = useState(localStorage.getItem('name') ?? '');
  const [deckIndex, setDeckIndex] = useState(0);
  const [link, setLink] = useState(localStorage.getItem('deckLink') ?? '');
  const [difficulty, setDifficulty] = useState(Number(localStorage.getItem('siegeDifficulty') ?? 1) || 1);
  const remember = () => { localStorage.setItem('name', name); localStorage.setItem('deckLink', link); };
  // A pasted SailsDB link wins over the starter-deck dropdown.
  const deck = link.trim() ? link.trim() : deckIndex;

  // Your games (ones you play in and haven't removed), and everyone else's open tables.
  const isMine = (g: LobbyGame) => !!me && g.playerIds.includes(me) && !g.closedBy.includes(me);
  const mine = games.filter(isMine);
  const others = games.filter((g) => !isMine(g) && !g.winner);

  return (
    <div className="lobby">
      <h1>City of Five Sails</h1>
      <p className="subtitle">Online table · fan project</p>
      <PhoneNotice />

      {tutorial && (
        <div className="panel learn">
          <div>
            <b>New to Five Sails?</b>
            <p className="muted">Play a guided first Day against the bot. A guide explains each step as you play it, from choosing your approach to your first duel. About 15 minutes.</p>
          </div>
          <button className="primary" disabled={!!status} onClick={() => { remember(); socket.emit('lobby:tutorial', { name: name || 'Captain' }); }}>
            🎓 Learn to play
          </button>
        </div>
      )}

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
          New game (wait for a friend)
        </button>
        <div className="solo-buttons">
          <button disabled={!name || !!status} onClick={() => { remember(); socket.emit('lobby:solo', { name, deck, mode: 'bot' }); }}>
            🤖 Practice vs bot
          </button>
          <button disabled={!name || !!status} onClick={() => { remember(); socket.emit('lobby:solo', { name, deck, mode: 'hotseat' }); }}>
            ⇄ Play both sides
          </button>
        </div>
      </div>

      {/* City Under Siege: the solo mode from Blood & Salt (src/server/siege.ts). */}
      <div className="panel siege-panel">
        <div>
          <b>⚔ City Under Siege</b>
          <p className="muted">Solo mode from <i>Blood &amp; Salt</i>. Defend the City against Captain Reis and her Raiders: after each of your actions, they Raid. Your deck above, against the Siege deck.</p>
        </div>
        <label>Difficulty
          <select value={difficulty} onChange={(e) => { setDifficulty(Number(e.target.value)); localStorage.setItem('siegeDifficulty', e.target.value); }}>
            {SIEGE_DIFFICULTIES.map((d) => (
              <option key={d.tier} value={d.tier}>{d.tier}. {d.name}: Reis, {d.reis}{d.scythe ? ` + Scythe (${d.scythe})` : ''}</option>
            ))}
          </select>
        </label>
        <div className="solo-buttons">
          {tutorial && (
            <button disabled={!!status} onClick={() => { remember(); socket.emit('lobby:tutorial', { name: name || 'Captain', kind: 'siege' }); }}>
              🎓 Learn City Under Siege
            </button>
          )}
          <button className="primary" disabled={!name || !!status} onClick={() => { remember(); socket.emit('lobby:siege', { name, deck, difficulty }); }}>
            ⚔ Defend the City
          </button>
        </div>
      </div>

      {mine.length > 0 && (
        <>
          <h2>Your games</h2>
          <ul className="games mine">
            {mine.map((g) => {
              const end = endLabel(g)!;
              return (
                <li key={g.id}>
                  <span><b>{describe(g, me)}</b> · <span className="muted">{standing(g)}</span></span>
                  <span className="game-buttons">
                    <button className="primary" onClick={() => socket.emit('game:open', g.id)}>{g.winner ? 'View' : 'Resume'}</button>
                    <button onClick={() => { if (!end.confirm || window.confirm(end.confirm)) socket.emit('game:end', g.id); }}>{end.label}</button>
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}

      <h2>Open tables</h2>
      {others.length === 0 && <p className="muted">No games yet. Create one, then send a friend this page.</p>}
      <ul className="games">
        {others.map((g) => (
          <li key={g.id}>
            <span><b>{g.host}</b>'s table · {g.players.join(' vs ') || '—'}</span>
            {g.started ? (
              // Anyone can watch a game in progress: no hands, nothing facedown, no buttons.
              <button onClick={() => { remember(); socket.emit('game:spectate', { gameId: g.id, name: name || undefined }); }}>
                👁 Watch{g.watching ? ` (${g.watching} watching)` : ''}
              </button>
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

/** "vs Odette", "🤖 vs the bot", "Waiting for an opponent"… */
function describe(g: LobbyGame, me: string | null): string {
  if (g.mode === 'tutorial') return '🎓 Tutorial';
  if (g.mode === 'bot') return '🤖 Practice vs bot';
  if (g.mode === 'hotseat') return '⇄ Playing both sides';
  if (g.mode === 'siege') return '⚔ City Under Siege';
  const opp = g.players.find((_, i) => g.playerIds[i] !== me);
  return opp ? `vs ${opp}` : 'Your table';
}

/** Where the game stands: waiting, Day and phase, or the result. */
function standing(g: LobbyGame): string {
  if (g.winner) return g.winner === 'draw' ? 'Finished: a draw' : `Finished: ${g.winner} won`;
  if (!g.started) return 'Waiting for an opponent to join';
  return `Day ${g.day} · ${PHASE_LABEL[g.phase] ?? g.phase}`;
}
