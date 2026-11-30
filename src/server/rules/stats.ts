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

/** "4" → 4, "+1" → 1, "-1" → -1, "-" → 0, missing → 0 */
export function num(v: Stat | undefined): number {
  if (v === undefined) return 0;
  if (typeof v === 'number') return v;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : 0;
}

export const isDash = (c: CardInstance, s: StatName) => c.def[s] === '-' || c.def[s] === undefined;

/** Current value: printed + attachments + manual modifiers (never below 0). */
export function stat(c: CardInstance, s: StatName): number {
  let v = num(c.def[s]);
  for (const a of c.attachments) v += num(a.def[s]);
  v += c.mods[s] ?? 0;
  return Math.max(0, v);
}

export const hasKeyword = (def: CardDef, k: string) => def.keywords?.includes(k) ?? false;
export const isCharacter = (c: CardInstance) => c.def.type === 'character' || c.def.type === 'leader' || c.def.type === 'mercenary';
export const isBrute = (c: CardInstance) => hasKeyword(c.def, 'Brute');
export const isMercenary = (c: CardInstance) => c.def.type === 'mercenary' || (c.def.traits ?? []).includes('Mercenary');

/** Discarding a card to pay is worth 1, or 2 for Wealth cards. */
export const wealthValue = (c: CardInstance) => (c.def.wealth || hasKeyword(c.def, 'Wealth') ? 2 : 1);

/** Faction Deck cards have Riposte/Parry/Thrust and can be played in duels. */
export const isCombatCard = (def: CardDef) => def.riposte !== undefined || def.parry !== undefined || def.thrust !== undefined;
export const combatValues = (def: CardDef) => ({
  riposte: Math.max(0, num(def.riposte)), parry: Math.max(0, num(def.parry)), thrust: Math.max(0, num(def.thrust)),
});

/** Which equipment slot (if any) an attachment uses: max one of each. */
export const slotOf = (def: CardDef) => (['Armor', 'Attire', 'Weapon'] as const).find((t) => def.traits?.includes(t)) ?? null;
