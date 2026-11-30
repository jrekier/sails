// ─────────────────────────────────────────────────────────────
// Card database (PLACEHOLDER).
// These invented cards let us test the table before the real
// SailsDB data is imported. Replace `ALL_CARDS` with an importer
// later; nothing else in the code needs to change.
// ─────────────────────────────────────────────────────────────
import type { CardDef, DeckList } from '../shared/types.ts';

const cards: CardDef[] = [];
const add = (c: CardDef) => { cards.push(c); return c.id; };

function buildFaction(faction: string, prefix: string): DeckList {
  const leader = add({
    id: `${prefix}-leader`, name: `${faction} Captain`, type: 'leader', faction,
    resolve: 5, combat: 3, finesse: 2, influence: 2, panache: 5, crewCap: 5,
    text: 'Placeholder leader.',
  });

  const approach: string[] = [];
  const charNames = ['Duelist', 'Spy', 'Bravo', 'Scholar', 'Smuggler'];
  charNames.forEach((n, i) => approach.push(add({
    id: `${prefix}-char-${i}`, name: `${faction} ${n}`, type: 'character', faction,
    resolve: 2 + (i % 3), combat: 1 + (i % 4), finesse: 1 + (i % 2), influence: 1 + ((i + 1) % 3),
    cost: 0,
  })));
  const schemeNames = ['Midnight Raid', 'Grand Ball', 'Quiet Bribe', 'Harbor Gambit', 'Old Debts'];
  schemeNames.forEach((n, i) => approach.push(add({
    id: `${prefix}-scheme-${i}`, name: n, type: 'scheme', faction,
    initiative: 1 + i * 2, panacheMod: (i % 3) - 1, text: 'Placeholder scheme.',
  })));

  const faction40: string[] = [];
  for (let i = 0; i < 20; i++) {
    const isAttachment = i % 4 === 0;
    const id = add({
      id: `${prefix}-fc-${i}`,
      name: isAttachment ? `${faction} Blade ${i}` : `${faction} Maneuver ${i}`,
      type: isAttachment ? 'attachment' : 'risk', faction,
      cost: i % 3, wealth: i % 7 === 0,
      riposte: i % 3, parry: (i + 1) % 4, thrust: 1 + (i % 3),
      text: isAttachment ? '+1 Combat.' : 'Placeholder risk.',
    });
    faction40.push(id, id); // two copies each = 40 cards
  }
  return { name: `${faction} starter`, leader, approach, faction: faction40 };
}

export const SAMPLE_DECKS: DeckList[] = [
  buildFaction('Castille', 'cas'),
  buildFaction('Vodacce', 'vod'),
];

/** The shared City Deck: exactly 30 cards. */
export const CITY_DECK: string[] = [];
for (let i = 0; i < 15; i++) {
  CITY_DECK.push(add({
    id: `city-merc-${i}`, name: `Hired Sword ${i + 1}`, type: 'mercenary', traits: ['Mercenary'],
    cost: 1 + (i % 4), resolve: 2, combat: 1 + (i % 3), finesse: 1, influence: i % 2,
  }));
  CITY_DECK.push(add({
    id: `city-event-${i}`, name: `City Event ${i + 1}`, type: 'event',
    text: 'Placeholder event: affects only this location.',
  }));
}

export const ALL_CARDS = new Map(cards.map((c) => [c.id, c]));
