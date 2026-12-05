// ─────────────────────────────────────────────────────────────
// The card-script registry: card name → script.
//
// Scripts are keyed by NAME, not SailsDB id, because the same card
// is reprinted with different ids (base set, City Updates). Names are
// normalised (lower case, no accents or quotes) so "Éventail" and
// "Eventail" match.
// ─────────────────────────────────────────────────────────────
import type { CardDef } from '../../shared/types.ts';
import type { CardScript } from './types.ts';

const SCRIPTS = new Map<string, CardScript>();

export const normName = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/["'’“”]/g, '').replace(/\s+/g, ' ').trim();

/**
 * Every Leader shares its name with a character card (Cesca del Rosso, Kaspar Dietrich…), so Leaders get their own key.
 * The same goes for the old City Mercenary "Angeline Demone" and the character "Angeline Dèmone" (same name once accents
 * are removed): such a card is registered with its type ('mercenary') as the kind.
 */
const keyOf = (name: string, kind: string) => normName(name) + (kind === 'card' ? '' : `#${kind}`);

export function register(name: string, script: CardScript, kind: 'card' | 'leader' | 'mercenary' = 'card') {
  const k = keyOf(name, kind);
  if (SCRIPTS.has(k)) throw new Error(`Card script registered twice: ${name}`);
  SCRIPTS.set(k, script);
}

/**
 * Siege cards (City Under Siege) are keyed by their card id: the two sides of Captain Reis share a name,
 * and so do "Julius Caligari" the Raider and Julius Caligari the City Mercenary.
 */
const SIEGE_SCRIPTS = new Map<string, CardScript>();
export function registerSiege(id: string, script: CardScript) {
  if (SIEGE_SCRIPTS.has(id)) throw new Error(`Siege script registered twice: ${id}`);
  SIEGE_SCRIPTS.set(id, script);
}

export function scriptFor(def: CardDef): CardScript | undefined {
  if (def.deck === 'siege') return SIEGE_SCRIPTS.get(def.id);
  if (def.type === 'leader') return SCRIPTS.get(keyOf(def.name, 'leader'));
  return SCRIPTS.get(keyOf(def.name, def.type)) ?? SCRIPTS.get(keyOf(def.name, 'card'));
}

/** Keywords the rules engine handles by itself (rules/actions.ts, rules/stats.ts). */
const BUILT_IN = /\b(Negotiable|Brute|Wealth|Offhand|Unlimited)\b/g;

/** Text left once tags, reminder text in brackets and built-in keywords are removed. */
const rulesText = (t = '') => t.replace(/<[^>]+>/g, ' ').replace(/\([^)]*\)?/g, ' ').replace(BUILT_IN, ' ').replace(/[\s.,"]+/g, ' ').trim();

/** For the automation badge: 'full', 'partial' (some text still by hand) or 'none'. */
export function automationOf(def: CardDef): 'full' | 'partial' | 'none' {
  const s = scriptFor(def);
  if (!s) return rulesText(def.text) ? 'none' : 'full'; // nothing beyond keywords: nothing to automate
  return s.manual ? 'partial' : 'full';
}

export const scriptCount = () => SCRIPTS.size;
