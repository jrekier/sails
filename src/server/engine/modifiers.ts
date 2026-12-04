// ─────────────────────────────────────────────────────────────
// Always-on rules ("constants") and lasting effects.
//
// Nothing here is stored on the cards. Every time the game asks "what
// is this character's Influence?" or "can this character refuse?", we
// recompute it from:
//   1. printed values and attachments (rules/stats.ts),
//   2. the constant text of every active scripted card (Jack Trades,
//      Knives Out, Guild Triskelion…),
//   3. lasting effects created by abilities ("until the end of the Day").
// Recomputing is slower than caching but can never go stale, so a card
// leaving play automatically stops affecting the game.
// ─────────────────────────────────────────────────────────────
import type { Game } from '../Game.ts';
import { hooks, isCharacter, type CardInstance } from '../rules/stats.ts';
import { scriptFor } from './registry.ts';
import type { Mod, Restriction, Lasting, Until } from './types.ts';
import type { StatName } from '../../shared/types.ts';

// Each card instance belongs to one game; stat() only receives the card,
// so we remember which game it belongs to.
const GAME = new WeakMap<CardInstance, Game>();
export const bindCard = (c: CardInstance, g: Game) => { GAME.set(c, g); };
export const gameOf = (c: CardInstance) => GAME.get(c);

/** Cards whose constant text is active: in play at a location or Home, equipped, or in a dueling line. */
export function activeCards(g: Game): CardInstance[] {
  const out: CardInstance[] = [];
  const add = (c: CardInstance) => { if (!c.faceDown) { out.push(c); c.attachments.forEach(add); } };
  for (const l of g.locations) l.cards.forEach(add);
  for (const p of g.players) { p.zones.home.forEach(add); p.zones.duelingLine.forEach(add); }
  return out;
}

// While computing one card's constant we must not ask that same card
// again (e.g. Jack Trades asks for traits, and Jack's own text gives
// traits). This set breaks such loops.
const computing = new Set<string>();

export function allMods(g: Game): Mod[] {
  // Each active card's constant text, remembered per card so that a "blank text box" (Fate's Silence)
  // can switch a card's own text off afterwards.
  const perCard: [CardInstance, Mod[]][] = [];
  for (const c of activeCards(g)) {
    const s = scriptFor(c.def);
    if (!s?.constant || computing.has(c.uuid)) continue;
    computing.add(c.uuid);
    try { perCard.push([c, s.constant(g, c)]); } finally { computing.delete(c.uuid); }
  }
  const lasting = g.lasting.map((l) => l.mod);
  // "Treats their text box as blank": that card's constant text doesn't count. A blank card can't
  // blank anything itself, so one pass is enough (the blanking card is the attachment, not the host).
  const blanks = [...perCard.flatMap(([, m]) => m), ...lasting].filter((m): m is Extract<Mod, { kind: 'blank' }> => m.kind === 'blank');
  const out: Mod[] = [];
  for (const [c, mods] of perCard) if (!blanks.some((b) => b.applies(c))) out.push(...mods);
  out.push(...lasting);
  return out;
}

/** Is this card's text box blank (Fate's Silence)? Then it has no abilities and no constant text. */
export const isBlank = (g: Game, c: CardInstance) => allMods(g).some((m) => m.kind === 'blank' && m.applies(c));

export function statBonus(c: CardInstance, s: StatName): number {
  const g = gameOf(c);
  if (!g) return 0;
  let n = 0;
  for (const m of allMods(g)) if (m.kind === 'stat' && m.stat === s && m.applies(c)) n += m.n;
  return n;
}

export function traitsOf(c: CardInstance): string[] {
  const printed = c.def.traits ?? [];
  const g = gameOf(c);
  if (!g) return printed;
  const extra = allMods(g).filter((m): m is Extract<Mod, { kind: 'trait' }> => m.kind === 'trait' && m.applies(c)).map((m) => m.trait);
  return extra.length ? [...new Set([...printed, ...extra])] : printed;
}

export const hasTrait = (c: CardInstance, t: string) => traitsOf(c).includes(t);

/** All modifiers of one kind. */
export const modsOf = <K extends Mod['kind']>(g: Game, kind: K) => allMods(g).filter((m) => m.kind === kind) as Extract<Mod, { kind: K }>[];

/** Has trait `t` from the point of view of `user`'s abilities ("may be considered a Sorcerer", Daniella Dietrich). */
export function hasTraitFor(c: CardInstance, t: string, user: string): boolean {
  if (hasTrait(c, t)) return true;
  const g = gameOf(c);
  return !!g && modsOf(g, 'traitFor').some((m) => m.trait === t && m.applies(c, user));
}

/** Is `c` forbidden from doing / suffering `what`? ("can't" always wins.) */
export function cannot(g: Game, what: Restriction, c: CardInstance): boolean {
  return allMods(g).some((m) => m.kind === 'cannot' && m.what === what && m.applies(c));
}

export function addLasting(g: Game, mod: Mod, until: Until, source: string) {
  g.lasting.push({ mod, until, source } satisfies Lasting);
}

/**
 * End lasting effects (and delayed effects) at the end of a round / duel / action / phase / Day.
 * Longer periods also end shorter ones. A duel is part of the action that started it, so
 * ending a duel doesn't end "until the action resolves".
 */
const PERIODS: Until[] = ['round', 'duel', 'action', 'phase', 'day'];
export function expire(g: Game, period: Until) {
  const k = PERIODS.indexOf(period);
  g.lasting = g.lasting.filter((l) => PERIODS.indexOf(l.until) > k);
  g.delayed = g.delayed.filter((d) => !d.until || PERIODS.indexOf(d.until) > k);
}

// Plug into stats.ts so that stat() and isMercenary() see modifiers everywhere.
hooks.statBonus = statBonus;
hooks.traits = traitsOf;
const setting = new Set<string>(); // "set his [Com] as equal to his [Inf]" must not ask for [Com] again while computing it
hooks.statSet = (c, s) => {
  const g = gameOf(c);
  const key = `${c.uuid}:${s}`;
  if (!g || setting.has(key)) return undefined;
  setting.add(key);
  try {
    const m = allMods(g).find((x) => x.kind === 'setStat' && x.stat === s && x.applies(c));
    if (!m || m.kind !== 'setStat') return undefined;
    return typeof m.value === 'function' ? m.value(c) : m.value;
  } finally { setting.delete(key); }
};
hooks.keywordGained = (c, k) => { const g = gameOf(c); return !!g && allMods(g).some((m) => m.kind === 'keyword' && m.keyword === k && m.applies(c)); };

// ── Small selectors used by scripts and rules ────────────────

export const charactersAt = (g: Game, where: string) =>
  (where === 'home' ? [] : g.location(where)?.cards ?? []).filter((c) => isCharacter(c) && c.controller !== null && !c.faceDown);
