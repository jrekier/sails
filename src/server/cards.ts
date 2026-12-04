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
  SAMPLE_DECKS.splice(0, SAMPLE_DECKS.length, ...buildStarterDecks([...ALL_CARDS.values()], rank));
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
