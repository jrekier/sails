// One Socket.IO connection for the whole app.
// The random playerId in localStorage is how the server recognises
// you again after a page refresh, so you drop back into your game.
import { io } from 'socket.io-client';

let playerId = localStorage.getItem('playerId');
if (!playerId) {
  playerId = crypto.randomUUID();
  localStorage.setItem('playerId', playerId);
}

export const socket = io({ auth: { playerId } });
export const myId = playerId;
