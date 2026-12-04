// ─────────────────────────────────────────────────────────────
// Stats and keywords: small pure functions every rule uses.
//
// Printed stats can be numbers, a dash ("-"), or a modifier like "+1"
// on attachments. The rulebook says a dash counts as 0 when a value is
// needed, but a dash ALSO means "can't do this" (e.g. a character with
// a dash Influence cannot claim). So we keep both questions separate:
// `stat()` gives the number, `isDash()` answers "is it a dash?".
// ─────────────────────────────────────────────────────────────
import type { CardDef, Stat, StatName } from '../../shared/types.ts';

/** The server-side card on the table (one physical copy). */
export interface CardInstance {
  uuid: string;
  def: CardDef;
  owner: string | null;      // whose deck it came from (null = City Deck)
  controller: string | null; // who commands it now
  faceDown: boolean;
  engaged: boolean;
  wounds: number;
  attachments: CardInstance[];                 // equipped cards
  mods: Partial<Record<StatName, number>>;     // manual modifiers, cleared at Dusk
}

export const STATS: StatName[] = ['resolve', 'combat', 'finesse', 'influence'];

/**
 * The engine (engine/modifiers.ts) plugs in here so that every stat and
 * trait check also sees always-on card text and lasting effects. Without
 * the engine loaded, these are just the printed values.
 */
export const hooks = {
  statBonus: (_c: CardInstance, _s: StatName) => 0,
  traits: (c: CardInstance): string[] => c.def.traits ?? [],
  keywordGained: (_c: CardInstance, _k: string) => false,   // "Your Mercenaries gain Brute"
  statSet: (_c: CardInstance, _s: StatName): number | undefined => undefined, // "[Inf] is set to 0" (Corpse Speak)
};

/**
 * "4" → 4, "+1" → 1, "-1" → -1, "-" → 0, missing → 0.
 * "*+1" → 1: on a few cards an asterisk marks a bonus whose condition is
 * in the card text; we count the number and leave the condition to the players.
 */
export function num(v: Stat | undefined): number {
  if (v === undefined) return 0;
  if (typeof v === 'number') return v;
  const m = v.match(/[+-]?\d+/);
  return m ? parseInt(m[0], 10) : 0;
}

export const isDash = (c: CardInstance, s: StatName) => c.def[s] === '-' || c.def[s] === undefined;

/** Current value: printed + attachments + manual modifiers + card effects (never below 0). */
export function stat(c: CardInstance, s: StatName): number {
  // A dash can't be set or modified (rulebook p. 28); otherwise "set to X" wins over every modifier.
  const set = c.def[s] === '-' ? undefined : hooks.statSet(c, s);
  if (set !== undefined) return set;
  let v = num(c.def[s]);
  for (const a of c.attachments) v += num(a.def[s]);
  v += c.mods[s] ?? 0;
  v += hooks.statBonus(c, s);
  return Math.max(0, v);
}

/** The printed value only (for "base [Fin]"). */
export const baseStat = (c: CardInstance, s: StatName) => Math.max(0, num(c.def[s]));

export const hasKeyword = (def: CardDef, k: string) => def.keywords?.includes(k) ?? false;
export const isCharacter = (c: CardInstance) => c.def.type === 'character' || c.def.type === 'leader' || c.def.type === 'mercenary';
export const isBrute = (c: CardInstance) => hasKeyword(c.def, 'Brute') || hooks.keywordGained(c, 'Brute');
export const traits = (c: CardInstance) => hooks.traits(c);
export const isMercenary = (c: CardInstance) => c.def.type === 'mercenary' || traits(c).includes('Mercenary');
export const isLeader = (c: CardInstance) => c.def.type === 'leader';

/** Discarding a card to pay is worth 1, or 2 for Wealth cards. */
export const wealthValue = (c: CardInstance) => (c.def.wealth || hasKeyword(c.def, 'Wealth') ? 2 : 1);

/** Faction Deck cards have Riposte/Parry/Thrust and can be played in duels. */
export const isCombatCard = (def: CardDef) => def.riposte !== undefined || def.parry !== undefined || def.thrust !== undefined;
export const combatValues = (def: CardDef) => ({
  riposte: Math.max(0, num(def.riposte)), parry: Math.max(0, num(def.parry)), thrust: Math.max(0, num(def.thrust)),
});

/**
 * Which equipment slot (if any) an attachment uses: max one of each.
 * Offhand attachments don't count against the Armor/Weapon limit, but a
 * character can have only one Offhand attachment, so Offhand is its own slot.
 */
export const isOffhand = (def: CardDef) => hasKeyword(def, 'Offhand') || /^[\s"“]*(<[^>]+>[\s"“]*)*Offhand\b/.test(def.text ?? '');
export const slotOf = (def: CardDef) =>
  isOffhand(def) ? 'Offhand' : (['Armor', 'Attire', 'Weapon'] as const).find((t) => def.traits?.includes(t)) ?? null;
