// ─────────────────────────────────────────────────────────────
// Seeded randomness, so a saved game can be replayed exactly.
//
// A game is saved as its starting point (players, decks, a secret seed)
// plus every action taken (store.ts). To bring it back after a restart,
// the server replays those actions. For the replay to end in the same
// place, every random choice (shuffles, "discard at random", a tied
// Initiative, card ids) must come out the same the second time: so each
// game draws from its own random generator, started from its seed.
//
// The rules code and card scripts just call Math.random(). Rather than
// change every call, Game swaps Math.random for its own generator while
// it runs (`withRandom`), and puts the real one back afterwards. Node runs
// one thing at a time, so no other game can be affected meanwhile.
//
// The seed never leaves the server: knowing it would let a player predict
// the shuffles.
// ─────────────────────────────────────────────────────────────
import { randomBytes } from 'node:crypto';

/** A new secret seed (hex). */
export const newSeed = () => randomBytes(16).toString('hex');

/**
 * sfc32, a small fast generator with good statistical quality (not for cryptography:
 * fine for shuffling cards). Its state is four 32-bit numbers taken from the seed.
 */
export function generator(seed: string): () => number {
  const h = (i: number) => parseInt(seed.slice(i * 8, i * 8 + 8).padEnd(8, '0'), 16) >>> 0;
  let a = h(0), b = h(1), c = h(2), d = h(3) || 1;
  const next = () => {
    a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
    const t = (a + b) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    d = (d + 1) | 0;
    const r = (t + d) | 0;
    c = (c + r) | 0;
    return (r >>> 0) / 4294967296;
  };
  for (let i = 0; i < 12; i++) next(); // warm up, so similar seeds don't start alike
  return next;
}

/** Run `fn` with Math.random replaced by `rand`. */
export function withRandom<T>(rand: () => number, fn: () => T): T {
  const real = Math.random;
  Math.random = rand;
  try { return fn(); } finally { Math.random = real; }
}

/** A random-looking id from the generator (looks like a UUID, but comes from the game's seed). */
export function idFrom(rand: () => number, length = 32): string {
  let s = '';
  while (s.length < length) s += Math.floor(rand() * 0x100000000).toString(16).padStart(8, '0');
  s = s.slice(0, length);
  return length === 32 ? `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}` : s;
}
