// ─────────────────────────────────────────────────────────────
// Shared types: imported by BOTH the server and the browser.
// This file is the "contract" between them. If you change a shape
// here, TypeScript will flag every place on either side that breaks.
// ─────────────────────────────────────────────────────────────

/** Card types from the 7s5s comprehensive rulebook. */
export type CardType =
  | 'leader'      // starts in Home, determines faction
  | 'character'   // Approach Deck
  | 'scheme'      // Approach Deck
  | 'risk'        // Faction Deck, played from hand then discarded
  | 'attachment'  // Faction Deck, equipped to a character
  | 'mercenary'   // City Deck character, recruited for wealth
  | 'event'       // City Deck, affects its location
  | 'location';   // The Docks, The Forums, ... (printed as cards)

/**
 * A card *definition*: the printed card. There is one per card in the
 * database. When SailsDB data arrives, an importer converts it to this shape.
 */
/** A stat as printed: a number, or something like "-" or "+1" on attachments. */
export type Stat = number | string;

export interface CardDef {
  id: string;
  name: string;
  title?: string;       // subtitle, e.g. "The Boar"
  type: CardType;
  deck?: 'leader' | 'approach' | 'faction' | 'city'; // which deck it's built into
  image?: string;       // URL of the card art (hosted by SailsDB / Pine Box)
  set?: string;
  illustrator?: string;
  faction?: string;
  traits?: string[];
  text?: string;        // rules text; may contain <b>, <i> and <br> only
  cost?: Stat;          // wealth cost
  wealth?: boolean;     // counts double when discarded to pay
  // character stats
  resolve?: Stat;
  combat?: Stat;
  finesse?: Stat;
  influence?: Stat;
  panache?: Stat;       // leaders
  crewCap?: Stat;       // leaders
  // scheme stats
  initiative?: Stat;
  panacheMod?: Stat;
  // combat values on Faction Deck cards
  riposte?: Stat;
  parry?: Stat;
  thrust?: Stat;
}

/** A deck list: card ids, repeated for multiple copies. */
export interface DeckList {
  name: string;
  leader: string;
  approach: string[]; // exactly 5 characters + 5 schemes
  faction: string[];  // 40+ risks and attachments
}

export type PlayerZone =
  | 'factionDeck' | 'approachDeck' | 'hand' | 'discard'
  | 'locker' | 'duelingLine' | 'home';

export type LocationId = 'docks' | 'forums' | 'bazaar';
export const LOCATIONS: { id: LocationId; name: string; image?: string }[] = [
  { id: 'docks', name: 'The Docks' },
  { id: 'forums', name: 'The Forums' },
  { id: 'bazaar', name: 'The Grand Bazaar' },
];

/** Where a card can be. */
export type ZoneRef =
  | { kind: 'player'; zone: PlayerZone }   // always YOUR zone
  | { kind: 'location'; location: LocationId }
  | { kind: 'cityDeck' }
  | { kind: 'cityDiscard' };

export type Phase = 'setup' | 'dawn' | 'planning' | 'highDrama' | 'plunder' | 'dusk' | 'finished';
export const PHASES: Phase[] = ['dawn', 'planning', 'highDrama', 'plunder', 'dusk'];

// ── What the server SENDS to a browser ───────────────────────

/**
 * One card as a particular viewer sees it. If `def` is missing,
 * the viewer isn't allowed to know what the card is; they just see a card back.
 */
export interface CardView {
  uuid: string;
  owner: string | null;      // player id, or null for City Deck cards
  controller: string | null; // who commands it now
  def?: CardDef;
  faceDown: boolean;
  engaged: boolean;
  wounds: number;
}

export interface PlayerView {
  id: string;
  name: string;
  renown: number;
  connected: boolean;
  zones: Record<PlayerZone, CardView[]>;
}

export interface LocationView {
  id: LocationId;
  name: string;
  image?: string;
  controller: string | null;
  cards: CardView[];
}

export interface LogEntry { time: number; text: string; kind: 'game' | 'chat' }

export interface GameView {
  id: string;
  you: string | null;      // your player id (null = spectator)
  phase: Phase;
  day: number;
  firstPlayer: string | null;
  players: PlayerView[];
  locations: LocationView[];
  cityDeck: CardView[];
  cityDiscard: CardView[];
  log: LogEntry[];
}

export interface LobbyGame { id: string; host: string; players: string[]; started: boolean }

// ── What a browser SENDS to the server ───────────────────────
// Intentions only. The server checks each one before applying it.

export type GameAction =
  | { type: 'moveCard'; uuid: string; to: ZoneRef; position?: 'top' | 'bottom'; faceDown?: boolean }
  | { type: 'draw'; count: number }
  | { type: 'shuffle'; zone: 'factionDeck' | 'cityDeck' }
  | { type: 'toggleEngaged'; uuid: string }
  | { type: 'flip'; uuid: string }
  | { type: 'wound'; uuid: string; delta: number }
  | { type: 'renown'; delta: number }
  | { type: 'setController'; location: LocationId; player: string | null }
  | { type: 'recruit'; uuid: string }   // take (or release) control of a City card
  | { type: 'takeFirstPlayer' }
  | { type: 'nextPhase' }
  | { type: 'chat'; text: string };
