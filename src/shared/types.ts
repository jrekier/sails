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
  deck?: 'leader' | 'approach' | 'faction' | 'city' | 'siege'; // which deck it's built into (siege: City Under Siege, the solo mode)
  image?: string;       // URL of the card art (hosted by SailsDB / Pine Box)
  set?: string;
  illustrator?: string;
  faction?: string;
  traits?: string[];
  text?: string;        // rules text; may contain <b>, <i> and <br> only
  cost?: Stat;          // wealth cost
  wealth?: boolean;     // counts double when discarded to pay
  keywords?: string[];  // Brute, Negotiable, Wealth, ... (read from the rules text)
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
  // City Under Siege (solo mode, src/server/siege.ts)
  bearing?: Stat;       // Raiders: who acts first (highest Bearing)
  flag?: LocationId;    // Siege cards: the location their flag names ("Flag a location")
  crew?: string;        // Siege cards: which crew they belong to (Corsairs, No Quarter, Powder Keg)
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
  attachments?: CardView[];      // equipped cards
  stats?: Partial<Record<StatName, number>>; // current values incl. attachments & modifiers (characters only)
  mods?: Partial<Record<StatName, number>>;  // manual modifiers for this Day
  auto?: 'full' | 'partial' | 'none';        // is the card's text automated?
  manual?: string;                           // if partial: what is still resolved by hand
}

export type StatName = 'resolve' | 'combat' | 'finesse' | 'influence';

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
  renown: number;            // Renown tokens sitting on this location
  controller: string | null;
  cards: CardView[];
}

/**
 * A line of the log. `refs` marks the card names in a game line (Game.addLog), so the page can highlight them
 * and show the card on hover: `at` and `len` are character positions in `text`, `card` the card's id
 * (its face is in GameView.logCards).
 */
export interface LogEntry {
  time: number; text: string; kind: 'game' | 'chat'; refs?: LogRef[];
  // ── For the log's layout (Board.tsx, Log). `text` always reads on its own; these only decide how it's drawn. ──
  /** This line opens a High Drama action (or a Raid): drawn as a header, with its lines (`grp`) indented under it. */
  act?: LogAct;
  /** The action this line happened during (the `act` header's `grp`). */
  grp?: number;
  /** Red for losses (wounds, destroyed, a failed claim), green for gains (control, Renown, a recruit). */
  tone?: 'good' | 'bad';
  /** A phase divider, a duel round, the end of a phase or the game. */
  style?: 'section' | 'round' | 'end' | 'banner';
  /** Already said by its action's header ("Learner passes."): not drawn under it. */
  quiet?: boolean;
  /** Draw only the first `cut` characters of `text`, then the chips below (combat values, a pressure). */
  cut?: number;
  combat?: { riposte: number; parry: number; thrust: number; lethal?: boolean };
  pressure?: { stat: StatName; mine: number; best: number; success: boolean };
}
export interface LogRef { at: number; len: number; card: string }
/** A High Drama action, as the log's header names it: who (a card's or player's name), what, and where/whom. */
export interface LogAct {
  player: string;            // whose action (its dot takes their color)
  kind: 'move' | 'claim' | 'challenge' | 'recruit' | 'equip' | 'brute' | 'risk' | 'action' | 'pass' | 'raid';
  actor: string;             // "Kaspar Dietrich", "A Costly Accord", "Captain"
  detail?: string;           // "The Forums", "Terrell Brandt", "Kaspar Dietrich"
}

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
  logCards: Record<string, CardView>; // the cards the log names, by card id, to preview on hover (uuid 'log:<id>')
  priority: string | null;   // whose turn it is in High Drama
  prompt: PromptView | null; // what the server is asking YOU right now
  waitingOn: string | null;  // e.g. "Waiting for Bob to respond to the challenge"
  actions: AvailableAction[]; // what you may do right now (High Drama)
  duel: DuelView | null;
  winner: string | null;     // player id, or 'draw'
  watchers: string[];        // names of the spectators watching right now
  tutorial: TutorialView | null; // the guide's current step (tutorial games only, for the learner)
  siege: SiegeView | null;   // City Under Siege (the solo mode): who the Raiders are, the difficulty
}

/** City Under Siege, the solo mode (src/server/siege.ts). */
export interface SiegeView {
  raiders: string;           // the Raiders' player id
  difficulty: number;        // 1 (Squall) … 6 (Cataclysm)
  label: string;             // "Squall", "Storm"…
}

/** The six difficulties of City Under Siege: which side of Captain Reis, and which side of her Scythe (if any). */
export const SIEGE_DIFFICULTIES = [
  { tier: 1, name: 'Squall', reis: 'Scarlet Reaper', scythe: null },
  { tier: 2, name: 'Storm', reis: 'Scarlet Reaper', scythe: 'Waning' },
  { tier: 3, name: 'Tempest', reis: 'Scarlet Reaper', scythe: 'Waxing' },
  { tier: 4, name: 'Maelstrom', reis: 'Penultimate Horror', scythe: null },
  { tier: 5, name: 'Hurricane', reis: 'Penultimate Horror', scythe: 'Waning' },
  { tier: 6, name: 'Cataclysm', reis: 'Penultimate Horror', scythe: 'Waxing' },
] as const;

// ── The tutorial (a guided first game: src/server/tutorial.ts) ──

export interface TutorialView {
  step: number;              // 1-based
  total: number;
  title: string;
  text: string;              // may contain <b>/<i>/<br>
  /** What to make glow: card uuids, location ids ('docks'…), or parts of the screen ('ui:hand', 'ui:panel'…). */
  glow: string[];
  /** An explanation step: the guide waits for "Next" (with this label). Otherwise it waits for you to act. */
  next: string | null;
  /** Nothing for you to do: the guide is watching your opponent. */
  watching: boolean;
}

// ── Prompts: the server asking a player to decide something ──

export interface PromptButton { id: string; label: string; primary?: boolean; disabled?: boolean }
export interface PromptView {
  id: string;
  title: string;
  text?: string;               // may contain <b>/<i>/<br> (already cleaned)
  buttons: PromptButton[];
  select?: { uuids: string[]; min: number; max: number }; // cards you may pick
  reveal?: CardView[];         // cards shown inside the prompt (e.g. gambled cards)
}

// ── High Drama actions ───────────────────────────────────────

export type HDAction =
  | { kind: 'move'; performer: string; to: LocationId | 'home' }
  | { kind: 'claim'; performer: string }
  | { kind: 'challenge'; performer: string; target: string }
  | { kind: 'recruit'; target: string }
  | { kind: 'equip'; performer: string; target: string }
  | { kind: 'playBrute'; target: string }
  | { kind: 'playRisk'; target: string }
  | { kind: 'useAbility'; target: string; ability?: number } // ability index for scripted cards
  | { kind: 'pass' };

export interface AvailableAction {
  label: string;
  card: string | null;     // which card's menu shows it (null = the prompt bar)
  action: HDAction;
  disabled?: string;       // reason, if shown but not possible (e.g. can't afford)
}

// ── Duels ────────────────────────────────────────────────────

export interface DuelView {
  challenger: string;      // card uuids
  target: string;
  stat: StatName;
  stage: 'response' | 'round' | 'resolve';
  round: number;
  active: string | null;   // whose round it is (card uuid)
  pools: Record<string, number>;   // threat per participant
  gambles: Record<string, number>; // gambles used per participant
  played: { uuid: string; riposte: number; parry: number; thrust: number; lethal: boolean } | null;
  location: string | null;         // where the duel is happening
  gambled: string[];               // card uuids that came from gambling
  history: DuelExchange[];         // what happened each round, newest last
}

/** One round of a duel, for the arena to show. */
export interface DuelExchange {
  round: number;
  by: string;              // participant card uuid
  card: string | null;     // combat card played (null = played nothing)
  gambled: boolean;
  riposte: number;         // threat actually moved back to the adversary
  parry: number;           // threat actually removed
  thrust: number;          // threat added to the adversary
  lethal: boolean;
  wounds: number;          // wounds suffered at the end of the round
}

export interface LobbyGame {
  id: string; host: string; players: string[]; started: boolean; watching: number;
  /** The players' public ids (identity.ts), so a browser can spot its own games. */
  playerIds: string[];
  /** Players who have removed this finished game from their list. */
  closedBy: string[];
  /** A game against a friend, or a practice game that belongs to one person. */
  mode: 'friend' | 'bot' | 'hotseat' | 'tutorial' | 'siege';
  day: number; phase: Phase;
  /** Set when the game is over: the winner's name, or 'draw'. */
  winner: string | null;
}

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
  | { type: 'chat'; text: string }
  | { type: 'concede' }
  // rules engine
  | { type: 'respond'; promptId: string; choice: string; uuids?: string[] }
  | { type: 'act'; action: HDAction }
  // more manual tools
  | { type: 'locationRenown'; location: LocationId; delta: number }
  | { type: 'statMod'; uuid: string; stat: StatName; delta: number }
  | { type: 'destroy'; uuid: string }
  // the tutorial's guide: next step, or leave the guide and play on freely
  | { type: 'tutorial'; cmd: 'next' | 'skip' };
