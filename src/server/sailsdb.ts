// ─────────────────────────────────────────────────────────────
// SailsDB adapter.
//
// SailsDB (https://sailsdb.onrender.com) is the official 7s5s card
// database. Its backend has a public JSON API:
//   GET /api/cards        → list of all cards (short form)
//   GET /api/cards/:id    → one card with stats and rules text
//   GET /api/decks/:id    → a published deck, cards included
//
// Their data uses their own field names ("card_type", "deck_type",
// stats as strings like "4" or "-"). This file translates it into
// OUR CardDef shape, so the rest of the app never needs to know
// SailsDB exists. That's called an "adapter".
// ─────────────────────────────────────────────────────────────
import type { CardDef, CardType, DeckList, Stat } from '../shared/types.ts';

export const SAILSDB_API = process.env.SAILSDB_API ?? 'https://sailsdb-backend.onrender.com/api';

/** The fields we use from a SailsDB card. */
export interface SailsCard {
  id: string;
  name: string;
  title?: string | null;
  faction?: string | null;
  card_type: string;   // Character, Scheme, Risk, Attachment, Event, Location
  deck_type: string;   // Leader, Approach, Faction, City
  traits?: string[] | null;
  set?: string | null;
  card_text?: string | null;
  cost?: string | null;
  resolve?: string | null; combat?: string | null; finesse?: string | null; influence?: string | null;
  panache?: string | null; crew_cap?: number | string | null; initiative?: string | null;
  riposte?: string | null; parry?: string | null; thrust?: string | null;
  image_location?: string | null;
  city_deck_number?: number | null;
  illustrator?: string | null;
}

/** Their (deck_type, card_type) pair tells us what kind of card it is. */
function cardType(c: SailsCard): CardType {
  if (c.deck_type === 'Leader') return 'leader';
  if (c.card_type === 'Location') return 'location';
  if (c.card_type === 'Scheme') return 'scheme';
  if (c.card_type === 'Event') return 'event';
  if (c.card_type === 'Risk') return 'risk';
  if (c.card_type === 'Attachment') return 'attachment';
  if (c.deck_type === 'City') return 'mercenary'; // City Deck characters
  return 'character';
}

/** "4" → 4, "-" → "-", "+1" → "+1", null → undefined */
function stat(v: string | number | null | undefined): Stat | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) && !String(v).startsWith('+') ? n : String(v);
}

/**
 * Card text comes as HTML. We only allow <b>, <i>, <br> and <hr>, and
 * escape everything else, so a stray tag can never inject code into
 * our page. (Also fixes a few typos in the source, like "<\b>".)
 */
export function cleanText(html: string | null | undefined): string | undefined {
  if (!html) return undefined;
  let s = html.replace(/<\\b>/g, '</b>').replace(/<\/?br\s*\/?>/gi, '<br>').replace(/<hr\s*\/?>/gi, '<hr>');
  s = s.replace(/&bull;/g, '•').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
  // Escape everything, then un-escape the allowed tags.
  s = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  s = s.replace(/&lt;(\/?)(b|i)&gt;/gi, (_m, slash, tag) => `<${slash}${tag.toLowerCase()}>`)
       .replace(/&lt;br&gt;/g, '<br>').replace(/&lt;hr&gt;/g, '<hr>');
  return s.replace(/\n/g, ' ').replace(/(<br>\s*){3,}/g, '<br><br>').trim();
}

/**
 * Keywords like "Brute", "Negotiable", "Wealth" open a line of rules text,
 * often followed by reminder text in italics. We look for them at the
 * start of the text or right after a line break.
 */
const KEYWORDS = ['Brute', 'Negotiable', 'Wealth', 'Offhand', 'Unlimited'];
export function keywordsOf(text: string | undefined): string[] {
  if (!text) return [];
  const lines = text.split(/<br>|<hr>/).map((l) => l.replace(/<[^>]+>/g, '').trim());
  return KEYWORDS.filter((k) => lines.some((l) => new RegExp(`^${k}\\b`).test(l)));
}

export function toCardDef(c: SailsCard): CardDef {
  const type = cardType(c);
  const def: CardDef = {
    id: c.id,
    name: c.name,
    title: c.title ?? undefined,
    type,
    deck: (c.deck_type?.toLowerCase() as CardDef['deck']) ?? undefined,
    faction: c.faction ?? undefined,
    traits: c.traits ?? undefined,
    set: c.set ?? undefined,
    image: c.image_location ?? undefined,
    illustrator: c.illustrator ?? undefined,
    text: cleanText(c.card_text),
    cost: stat(c.cost),
    resolve: stat(c.resolve), combat: stat(c.combat), finesse: stat(c.finesse), influence: stat(c.influence),
    riposte: stat(c.riposte), parry: stat(c.parry), thrust: stat(c.thrust),
  };
  const keywords = keywordsOf(def.text);
  if (keywords.length) def.keywords = keywords;
  if (type === 'leader') { def.panache = stat(c.panache); def.crewCap = stat(c.crew_cap as string); }
  if (type === 'scheme') { def.initiative = stat(c.initiative); def.panacheMod = stat(c.panache); }
  // Drop empty fields to keep the data file small.
  for (const k of Object.keys(def) as (keyof CardDef)[]) if (def[k] === undefined) delete def[k];
  return def;
}

/**
 * The City Deck is 30 numbered slots. The base set fills slots 1–30,
 * and each City Update (CU2024, then CU2026) replaces some slots.
 * We apply the updates in order to get today's City Deck.
 */
export const CITY_UPDATES = (process.env.CITY_UPDATES ?? 'CU2024,CU2026').split(',').filter(Boolean);

export function buildCityDeck(cards: SailsCard[]): string[] {
  const slots = new Map<number, string>();
  const citySlot = (set: string) => cards
    .filter((c) => c.deck_type === 'City' && c.card_type !== 'Location' && c.set === set && (c.city_deck_number ?? 0) > 0);
  for (const c of citySlot('7S5S')) slots.set(c.city_deck_number!, c.id);
  for (const set of CITY_UPDATES) for (const c of citySlot(set)) slots.set(c.city_deck_number!, c.id);
  return [...slots.entries()].sort((a, b) => a[0] - b[0]).map(([, id]) => id);
}

// ── Decks ──────────────────────────────────────────────────────

interface SailsDeck {
  id: string;
  name: string;
  faction?: string;
  leader: SailsCard;
  approachList?: { decklistCards: (SailsCard & { DeckCard?: { count?: number } })[] };
  factionList?: { decklistCards: (SailsCard & { DeckCard?: { count?: number } })[] };
}

/** Accepts a full SailsDB deck link or just the deck id. */
export function deckIdFrom(input: string): string | null {
  const m = input.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  return m ? m[0].toLowerCase() : null;
}

/**
 * Fetch a published deck. Returns the deck list plus the card
 * definitions it uses (so it works even if our card file is older
 * than the deck).
 */
export async function fetchDeck(idOrUrl: string): Promise<{ deck: DeckList; cards: CardDef[] }> {
  const id = deckIdFrom(idOrUrl);
  if (!id) throw new Error("That doesn't look like a SailsDB deck link");
  const res = await fetch(`${SAILSDB_API}/decks/${id}`, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`SailsDB answered ${res.status} for that deck`);
  const d = (await res.json()) as SailsDeck;
  if (!d.leader) throw new Error('That deck has no Leader');

  const cards: CardDef[] = [toCardDef(d.leader)];
  const expand = (list?: SailsDeck['approachList']) => (list?.decklistCards ?? []).flatMap((c) => {
    cards.push(toCardDef(c));
    return Array(c.DeckCard?.count ?? 1).fill(c.id) as string[];
  });
  return {
    deck: { name: d.name, leader: d.leader.id, approach: expand(d.approachList), faction: expand(d.factionList) },
    cards,
  };
}
