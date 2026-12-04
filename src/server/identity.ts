// ─────────────────────────────────────────────────────────────
// Identity: a secret key and a public id.
//
// The browser keeps a random SECRET in localStorage (client/socket.ts) and
// sends it when it connects. That's how you get your seat back after a
// refresh. The secret must never be shown to anyone else: whoever has it IS
// that player (sees their hand, plays their cards).
//
// But the game state lists every player's id, and opponents and spectators
// receive it. So the server never uses the secret as the id. It uses a one-way
// hash of it: everyone can see the hash, and nobody can work back from it to
// the secret.
//
// (Bug found in the security review, 4 Dec 2026: the raw secret was the id,
// so an opponent could copy it into their own browser and take over your seat.)
// ─────────────────────────────────────────────────────────────
import { createHash } from 'node:crypto';

/**
 * The public id for a browser's secret. Anything that isn't a sensible string
 * (missing, a number, huge) uses `fallback` instead: the socket's own id, which
 * just means "a new visitor".
 * The result starts with 'p_', so it can never look like a bot's id ('bot:…')
 * or a hotseat's second seat ('…:2'): nobody can claim those by sending them.
 */
export function publicId(secret: unknown, fallback: string): string {
  const s = typeof secret === 'string' && secret.length > 0 && secret.length <= 100 ? secret : fallback;
  return 'p_' + createHash('sha256').update(s).digest('hex').slice(0, 32);
}
