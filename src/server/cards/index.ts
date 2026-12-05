// Every card script, registered by importing its file.
// One file per group keeps them easy to find; add new files here.
import './city.ts';     // the City Deck (30 cards, in every game)
import './neutral.ts';  // Neutral deck cards
import './factions.ts'; // faction cards
import './leaders.ts';  // the 10 Leaders
import './schemes.ts';  // schemes (all 57)
import './characters.ts'; // characters, most-played first
import './risks.ts';      // Risks, most-played first
import './attachments.ts'; // attachments, most-played first
import './characters-more.ts'; // the remaining characters, old City Mercenaries and events
import './siege.ts';           // City Under Siege (solo mode): Captain Reis, her Scythe and the Siege cards

// Practice decks prefer scripted cards (fully, then partly automated), then vanilla ones, so a
// practice game shows the engine at work.
import { rankStarterDecks } from '../cards.ts';
import { automationOf, scriptFor } from '../engine/registry.ts';
rankStarterDecks((d) => (scriptFor(d) ? (scriptFor(d)!.manual ? 2 : 3) : automationOf(d) === 'full' ? 1 : 0));
