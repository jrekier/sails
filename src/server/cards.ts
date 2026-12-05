// ─────────────────────────────────────────────────────────────
// Card database.
//
// If data/cards.json exists (made by `npm run import-cards` from
// SailsDB), we use the real cards. Otherwise we fall back to invented
// placeholder cards so the table still works offline.
// ─────────────────────────────────────────────────────────────
import { existsSync, readFileSync } from 'node:fs';
import type { CardDef, DeckList } from '../shared/types.ts';
import { keywordsOf } from './sailsdb.ts';

interface CardFile { importedAt: string; cityDeck: string[]; locations: Record<string, string>; cards: CardDef[] }

/** Every card definition we know, by id. Deck imports can add more. */
export const ALL_CARDS = new Map<string, CardDef>();
export function registerCards(defs: CardDef[]) { for (const d of defs) ALL_CARDS.set(d.id, d); }

export let CITY_DECK: string[] = [];
export let LOCATION_IMAGES: Record<string, string> = {};
export let SAMPLE_DECKS: DeckList[] = [];
export let CARD_SOURCE = 'placeholder';

const file = process.env.CARDS_FILE ? new URL(`file://${process.env.CARDS_FILE}`) : new URL('../../data/cards.json', import.meta.url);
if (existsSync(file)) {
  const data = JSON.parse(readFileSync(file, 'utf8')) as CardFile;
  // Re-read keywords from the text, so an older card file gets newer keyword rules.
  for (const c of data.cards) { const k = keywordsOf(c.text); if (k.length) c.keywords = k; else delete c.keywords; }
  registerCards(data.cards);
  CITY_DECK = data.cityDeck;
  LOCATION_IMAGES = data.locations;
  SAMPLE_DECKS = buildStarterDecks(data.cards);
  CARD_SOURCE = `SailsDB (imported ${data.importedAt.slice(0, 10)}, ${data.cards.length} cards)`;
} else {
  loadPlaceholders();
}
console.log(`Cards: ${CARD_SOURCE}`);

// ── City Under Siege (the solo mode): the Siege cards ─────────
//
// The 30 Siege cards, Captain Reis and her Scythe aren't on SailsDB. They were transcribed
// by hand from the card images (December 2026) into data/siege.json; their art is in
// src/client/public/siege/. See src/server/siege.ts for the rules that use them.

interface SiegeFile {
  crews: Record<string, string[]>;                 // crew name → its 10 card ids (copies repeated)
  reis: Record<string, string>;                    // side ("Scarlet Reaper") → card id
  scythe: Record<string, string>;                  // side ("Waning") → card id
  cards: (CardDef & { copies?: number; code?: string })[];
}
export let SIEGE: SiegeFile | null = null;
const siegeFile = new URL('../../data/siege.json', import.meta.url);
if (existsSync(siegeFile)) {
  SIEGE = JSON.parse(readFileSync(siegeFile, 'utf8')) as SiegeFile;
  // Brute Squad isn't a keyword the importer knows (the text isn't SailsDB's), so it is set here.
  for (const c of SIEGE.cards) if (/^Brute Squad/.test(c.text ?? '')) c.keywords = ['Brute Squad'];
  registerCards(SIEGE.cards);
}

/**
 * The City Deck for a City Under Siege game. The rules: "Alter the contents of the City deck however
 * you like, but never include events. It will be made entirely of characters and attachments… at least
 * 20 cards… Also, remove Julius Caligari." By default: today's City Deck without its events and Julius
 * (exactly 20 cards with the 2026 City Update).
 */
export function siegeCityDeck(): string[] {
  return CITY_DECK.filter((id) => {
    const d = ALL_CARDS.get(id);
    return d && d.type !== 'event' && d.type !== 'location' && d.name !== 'Julius Caligari';
  });
}

/**
 * A quick test deck for every Leader: their faction's cards first,
 * topped up with Neutral cards. Good for trying the table out.
 * NOT tournament-legal; real decks come from SailsDB links.
 */
function buildStarterDecks(cards: CardDef[], rank: (c: CardDef) => number = () => 0): DeckList[] {
  const leaders = cards.filter((c) => c.type === 'leader');
  // Higher rank first (e.g. cards the engine automates), keeping database order otherwise.
  const byRank = (list: CardDef[]) => list.map((c, i) => ({ c, i })).sort((a, b) => rank(b.c) - rank(a.c) || a.i - b.i).map((x) => x.c);
  return leaders.map((leader) => {
    const f = leader.faction;
    const pool = (deck: string, types: string[], max: number) => {
      const fits = (c: CardDef) => c.deck === deck && types.includes(c.type);
      const own = byRank(cards.filter((c) => fits(c) && c.faction === f));
      const neutral = byRank(cards.filter((c) => fits(c) && c.faction === 'Neutral'));
      return [...own, ...neutral].slice(0, max).map((c) => c.id);
    };
    const factionCards = pool('faction', ['risk', 'attachment', 'character'], 40);
    const faction: string[] = [];
    while (faction.length < 40 && factionCards.length) faction.push(factionCards[faction.length % factionCards.length]);
    return {
      name: `${leader.name} · quick ${f} deck`,
      leader: leader.id,
      approach: [...pool('approach', ['character'], 5), ...pool('approach', ['scheme'], 5)],
      faction,
    };
  });
}

/**
 * Rebuild the quick decks once card scripts are known, so practice games
 * use cards the engine automates (called from cards/index.ts).
 */
export function rankStarterDecks(rank: (c: CardDef) => number) {
  if (!CARD_SOURCE.startsWith('SailsDB')) return;
  // Siege cards (City Under Siege) only ever play for the Raiders: Captain Reis is not a Leader you can pick.
  SAMPLE_DECKS.splice(0, SAMPLE_DECKS.length, ...buildStarterDecks([...ALL_CARDS.values()].filter((c) => c.deck !== 'siege'), rank));
}

function loadPlaceholders() {
  const add = (c: CardDef) => { ALL_CARDS.set(c.id, c); return c.id; };
  const buildFaction = (faction: string, prefix: string): DeckList => {
    const leader = add({ id: `${prefix}-leader`, name: `${faction} Captain`, type: 'leader', faction,
      resolve: 5, combat: 3, finesse: 2, influence: 2, panache: 5, crewCap: 5, text: 'Placeholder leader.' });
    const approach: string[] = [];
    ['Duelist', 'Spy', 'Bravo', 'Scholar', 'Smuggler'].forEach((n, i) => approach.push(add({
      id: `${prefix}-char-${i}`, name: `${faction} ${n}`, type: 'character', faction,
      resolve: 2 + (i % 3), combat: 1 + (i % 4), finesse: 1 + (i % 2), influence: 1 + ((i + 1) % 3), cost: 0 })));
    ['Midnight Raid', 'Grand Ball', 'Quiet Bribe', 'Harbor Gambit', 'Old Debts'].forEach((n, i) => approach.push(add({
      id: `${prefix}-scheme-${i}`, name: n, type: 'scheme', faction,
      initiative: 1 + i * 2, panacheMod: (i % 3) - 1, text: 'Placeholder scheme.' })));
    const factionCards: string[] = [];
    for (let i = 0; i < 20; i++) {
      const isAtt = i % 4 === 0;
      const id = add({ id: `${prefix}-fc-${i}`, name: isAtt ? `${faction} Blade ${i}` : `${faction} Maneuver ${i}`,
        type: isAtt ? 'attachment' : 'risk', faction, cost: i % 3, keywords: i % 7 === 0 ? ['Wealth'] : undefined,
        traits: isAtt ? ['Weapon'] : undefined, combat: isAtt ? '+1' : undefined,
        riposte: i % 3, parry: (i + 1) % 4, thrust: 1 + (i % 3),
        text: isAtt ? '+1 Combat.' : i % 5 === 1 ? '<b>Action:</b> Placeholder action.' : 'Placeholder risk.' });
      factionCards.push(id, id);
    }
    return { name: `${faction} starter (placeholder)`, leader, approach, faction: factionCards };
  };
  SAMPLE_DECKS = [buildFaction('Castille', 'cas'), buildFaction('Vodacce', 'vod')];
  for (let i = 0; i < 15; i++) {
    CITY_DECK.push(add({ id: `city-merc-${i}`, name: `Hired Sword ${i + 1}`, type: 'mercenary', traits: ['Mercenary'],
      cost: 1 + (i % 4), resolve: 2, combat: 1 + (i % 3), finesse: 1, influence: i % 2,
      keywords: i % 2 ? ['Negotiable'] : undefined, text: i % 2 ? 'Negotiable <i>(You may parley when paying for this card.)</i>' : undefined }));
    CITY_DECK.push(add({ id: `city-event-${i}`, name: `City Event ${i + 1}`, type: 'event',
      text: 'Placeholder event: affects only this location.' }));
  }
}
