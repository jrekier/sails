// ─────────────────────────────────────────────────────────────
// The vocabulary of the engine: events, abilities, costs, targets and
// modifiers. Card scripts are written with these types.
//
// These names come from the card-language survey (docs/card-language.csv):
// every trigger wording on a card maps to one EventType + a Moment, and
// every always-on rule maps to a Mod.
// ─────────────────────────────────────────────────────────────
import type { Game } from '../Game.ts';
import type { CardInstance } from '../rules/stats.ts';
import type { Proc } from './proc.ts';
import type { LocationId, Phase, StatName } from '../../shared/types.ts';

export type Where = LocationId | 'home';

/** Everything that can happen in the game that a card might listen to. */
export type EventType =
  // movement & states
  | 'move' | 'engage' | 'enGarde'
  // wounds & leaving play
  | 'wound' | 'heal' | 'destroy' | 'toLocker' | 'discardFromPlay'
  // cards entering play
  | 'recruit' | 'muster' | 'equip' | 'reveal' | 'enterPlay'
  // hands & decks
  | 'draw' | 'discardFromHand' | 'search'
  // locations
  | 'pressure' | 'claim' | 'uncontrolled' | 'renownAdded' | 'renownMoved' | 'renownGained'
  // duels
  | 'challenge' | 'accept' | 'refuse' | 'intervene' | 'duelStart' | 'roundStart' | 'roundEnd' | 'duelEnd'
  | 'gamble' | 'combatCard' | 'technique' | 'maneuver'
  // abilities, costs & turns
  | 'ability' | 'abilityResolved' | 'target' | 'pass' | 'payCost' | 'actionResolved'
  // Renown taken by a player from a location (Plunder, "collect a Renown")
  | 'collect'
  // the Day
  | 'setup' | 'phaseStart' | 'phaseEnd'
  | 'endOfDay';   // during Dusk, after everyone moved Home, before Brutes are discarded

/**
 * Card wording → moment:
 *   "Before X", "When X would…", "When X" (if it can still change X) → 'before'
 *   "After X", "When X" (once it has happened)                         → 'after'
 * A 'before' listener can set `ev.cancelled` or change `ev.amount`.
 */
export type Moment = 'before' | 'after';

export interface GameEvent {
  type: EventType;
  card?: CardInstance;            // the card it happens to
  player?: string;                // the player it concerns (who draws, who claims…)
  from?: Where | null;
  to?: Where | null;
  location?: LocationId;
  amount?: number;
  stat?: StatName;
  phase?: Phase;
  source?: Ctx | null;            // the ability that caused it (null = a game rule)
  cancelled?: boolean;
  data?: Record<string, unknown>;
  /** "These effects cannot be cancelled" (Unsanctioned Duel, Celerity): a cancel in the 'before' window is ignored. */
  uncancellable?: boolean;
  /** Last known information: what the card was like when the event started. */
  was?: { controller: string | null; where: Where | null; traits: string[] };
}

export interface Trigger { event: EventType; moment: Moment }

/** Everything a running ability knows about itself. */
export interface Ctx {
  g: Game;
  self: CardInstance;             // the card the ability is printed on (or granted to)
  ability: Ability;
  player: string;                 // who uses it
  performer: CardInstance | null; // the character performing it
  targets: Record<string, any>;   // chosen targets, by name
  ev?: GameEvent;                 // the triggering event (Reactions, Forced)
  cancelled: boolean;             // "cancel the effects"
  data: Record<string, any>;      // results that later effects depend on ("if you do")
}

/** A cost: checked before the ability can be announced, paid after targets. */
export interface Cost {
  label: string;
  can(ctx: Ctx): boolean;
  pay(ctx: Ctx): Proc<boolean>;   // false = the player backed out (only possible for choices)
}

export interface TargetSpec {
  label: string;                                  // shown in the prompt
  options(ctx: Ctx): CardInstance[];              // the legal targets
  chooser?: 'me' | 'opponent';
  optional?: boolean;
}

export type AbilityType = 'action' | 'reaction' | 'forced' | 'technique' | 'maneuver';

export interface Ability {
  type: AbilityType;
  label: string;                  // short name for buttons and the log
  // performer requirements (from the ability header)
  city?: boolean;                 // City Action / City Reaction
  home?: boolean;                 // Home Action
  enGarde?: boolean;              // En Garde …: performer must be en garde
  trait?: string;                 // e.g. "Sorcerer City Action"
  leader?: boolean;               // "Leader City Action": performed by your Leader
  gambling?: boolean;             // Gambling Technique/Maneuver: only on a gambled card / when gambling
  /** Who performs: the card itself (characters), the equipped character (attachments), or one of yours (risks, events). */
  performer?: 'self' | 'equipped' | 'yours' | 'none';
  /** Triggered abilities (Reaction, Forced). Several triggers = "After X or Y". */
  on?: Trigger | Trigger[];
  /** Extra condition, checked when offered (and with ctx.ev for triggered abilities). */
  when?: (ctx: Ctx) => boolean;
  /** Default: Action/Reaction once per Day, Technique once per duel, Forced/Maneuver unlimited. */
  limit?: 'day' | 'duel' | 'unlimited';
  costs?: Cost[];
  targets?: Record<string, TargetSpec>;
  effect(ctx: Ctx): Proc;
  /** Where the card must be: in play (default), in hand (Reaction risks), in its owner's Home, or anywhere ("When equipping this card"). */
  zone?: 'play' | 'hand' | 'home' | 'any';
  /**
   * A change to the card's wealth cost that depends on who performs it or what it targets
   * ("If your performer is a Hero or Knight, this card has −1 cost", "While this card is targeting a Hero…").
   * Only matters when the wealth cost is paid: a Risk played from hand, or a Maneuver (rulebook p. 20).
   * Called once with no targets yet (to check the card is affordable at all) and again once targets are chosen.
   */
  costMod?: (ctx: Ctx) => number;
  /** "You may engage your performer. If you do, ignore all costs" (Matushka's Efficiency, Matushka's Song). */
  waiver?: Cost;
  /** Repeatable: once it resolves, you may pay the costs again and resolve it again (rulebook p. 30). */
  repeatable?: boolean;
  /** "These effects cannot be cancelled": cancels of the ability, and of the events it causes, are ignored. */
  uncancellable?: boolean;
}

/** An always-on rule, from a card's constant text or from a lasting effect. */
export type Mod =
  | { kind: 'stat'; applies: (c: CardInstance) => boolean; stat: StatName; n: number }
  | { kind: 'trait'; applies: (c: CardInstance) => boolean; trait: string }
  | { kind: 'cannot'; what: Restriction; applies: (c: CardInstance) => boolean }
  /** "Count only the performer and en garde characters" (pressure at a location). */
  | { kind: 'pressureCount'; location: LocationId; counts: (c: CardInstance, performer: CardInstance | null) => boolean }
  /** "+1 [Inf] during pressures initiated by an opponent". */
  | { kind: 'pressureBonus'; applies: (c: CardInstance, by: string) => boolean; n: number }
  /** "reveal an additional card" when gambling. */
  | { kind: 'gambleExtra'; applies: (c: CardInstance) => boolean; n: number }
  /** "You may reveal cards from the bottom of the deck instead of the top. If you do, cards sink to the top" (Devil Jonah's Bones). */
  | { kind: 'gambleFromBottom'; applies: (c: CardInstance) => boolean }
  /** Cost changes from OTHER cards ("When an opposing character recruits a Mercenary, they gain +1 cost"). */
  | { kind: 'cost'; applies: (card: CardInstance, player: string, host?: CardInstance) => boolean; n: number }  // host: who it's being equipped to (Makepeace, Kalla)
  /** Parley: extra Influence when parleying (Kaspar +2), and parleying while engaged. */
  | { kind: 'parley'; applies: (c: CardInstance, forCard: CardInstance | undefined) => boolean; n?: number; whileEngaged?: boolean }
  /** Intervening differently: without engaging (Odette's Musketeers), or while engaged (Mourad). */
  | { kind: 'intervene'; applies: (c: CardInstance, duel: DuelLike) => boolean; free?: boolean; whileEngaged?: boolean; engageInstead?: (c: CardInstance) => CardInstance | null }  // Rena: engage her Weapon instead
  /** Changes to a participant's combat card ("Yevgeni's combat cards gain +1 [Thrust]", "gain Lethal"). */
  | { kind: 'combat'; applies: (participant: CardInstance, card: CardInstance, duel: DuelLike) => boolean; riposte?: number; parry?: number; thrust?: number; lethal?: boolean }
  /** "May be considered a Sorcerer" only while `user` uses their own abilities (Daniella Dietrich). */
  | { kind: 'traitFor'; applies: (c: CardInstance, user: string) => boolean; trait: string }
  /** Wounds a character ignores ("Opponents' abilities cannot wound Kaspar"). */
  | { kind: 'ignoreWound'; applies: (c: CardInstance, source: Ctx | null) => boolean }
  /** Renown collected from a location changes ("they collect one fewer"). */
  | { kind: 'collect'; applies: (location: LocationId, player: string) => boolean; n: number }
  /** Rules on a location: "It cannot be controlled", "Renown cannot be added or moved to or from it". */
  | { kind: 'location'; location: LocationId; noControl?: boolean; noRenown?: boolean }
  /** A character gains an ability ("Your other Musketeers here gain 'Technique: +1 [Riposte]'"). */
  | { kind: 'grant'; applies: (c: CardInstance) => boolean; ability: Ability; from: string }
  /** A card gains a keyword ("Your Mercenaries gain Brute"). */
  | { kind: 'keyword'; applies: (c: CardInstance) => boolean; keyword: string }
  /** "Sorcerer abilities cannot target Mourad". */
  | { kind: 'untargetable'; applies: (c: CardInstance, by: Ctx) => boolean }
  /** "Cannot be moved / engaged by an opponent's abilities" (Henri Michelet). */
  | { kind: 'protect'; what: 'move' | 'moveHome' | 'engage'; applies: (c: CardInstance, source: Ctx | null) => boolean }
  /** "The equipped character's [Inf] is set to 0" (Corpse Speak): replaces the value, whatever else modifies it. */
  | { kind: 'setStat'; applies: (c: CardInstance) => boolean; stat: StatName; value: number | ((c: CardInstance) => number) }
  /** "Servo may issue challenges to characters opposing your Red Hands at locations adjacent to him. When he does, move him there." */
  | { kind: 'challengeReach'; applies: (c: CardInstance) => boolean; targets: (c: CardInstance) => CardInstance[] }
  /** "Wilhelm may only issue [Com] challenges to Villains, Sorcerers, and Monsters" (the Challenge action). */
  | { kind: 'challengeLimit'; applies: (c: CardInstance) => boolean; allowed: (target: CardInstance) => boolean }
  /** "While Vladislav is en garde, he must be the target of enemy challenges at this location." */
  | { kind: 'mustTarget'; applies: (c: CardInstance) => boolean }
  /** "Daichi cannot refuse challenges issued by characters with greater [Com]", "Villains and Scoundrels cannot refuse" (Jesse). */
  | { kind: 'noRefuse'; applies: (target: CardInstance, challenger: CardInstance) => boolean }
  /** "Carmella may issue a challenge or intervene in one even while engaged" (once per Day: `oncePerDay` is a usage key). */
  | { kind: 'whileEngaged'; applies: (c: CardInstance) => boolean; oncePerDay?: string }
  /** "Add +1 to your total during [Inf] pressures at adjacent locations" (Solomonia). */
  | { kind: 'pressureTotal'; applies: (location: LocationId, stat: StatName, player: string) => number }
  /** "Pressures at this location also add [Com]" (So It Begins). */
  | { kind: 'pressureAlso'; location: LocationId; stat: StatName }
  /** "The equipped character treats their text box as blank" (Fate's Silence): no abilities, no constant text. */
  | { kind: 'blank'; applies: (c: CardInstance) => boolean }
  /** "You cannot lose control of it for as long as your performer is there" (Indomitable Will). */
  | { kind: 'keepControl'; location: LocationId; player: string; active: () => boolean };

/** What modifiers may know about a duel (the full type lives in rules/duel.ts). */
export interface DuelLike { challenger: CardInstance; target: CardInstance; stat: StatName; gambled: string[]; round: number }

export type Restriction =
  | 'refuse'            // cannot refuse challenges
  | 'refuseUnlessLeader'
  | 'move' | 'moveHome' | 'moveHomeAtDusk' | 'leaveEquipped'
  | 'destroy' | 'beTargeted'
  | 'intervene'         // cannot intervene
  | 'beChallenged'      // cannot be issued challenges
  | 'discardAtDusk'     // a Brute that "loses Brute": not discarded at Dusk
  | 'beChallengedCombat' // cannot be issued [Com] challenges
  | 'issueCombatChallenge' // cannot issue [Com] challenges (Térence Rois)
  | 'performManeuver'  // as a participant (Raven)
  | 'swap'             // "cannot be swapped" out of a duel (Harpoon)
  | 'issueChallenge'   // "cannot issue challenges" (Sigurd)
  | 'equipOffhand';    // "Wayland cannot equip Offhand attachments"

/**
 * How long a lasting effect lasts. 'action' = until the current High Drama action resolves
 * ("until the action resolves", Fraternité); a duel is part of the action that started it.
 */
export type Until = 'round' | 'duel' | 'action' | 'phase' | 'day';

/**
 * A delayed effect: something an ability sets up to happen LATER, when an event occurs
 * ("When that character is destroyed, put that risk into your hand", "At the end of the Day,
 * if you control that location…", Final Strike). It works like a Forced ability that isn't
 * printed on any card in play: emit() resolves it right after the Forced abilities.
 */
export interface Delayed {
  label: string;                 // for the log: "Fate's Kiss: put the risk into your hand"
  player: string;                // who it belongs to
  on: Trigger;
  when: (ev: GameEvent) => boolean;
  effect: (ev: GameEvent) => Proc;
  /** Expires with this period (like a lasting effect). Omit: lasts until it fires. */
  until?: Until;
  /** Fires once (default) or every time. */
  once?: boolean;
}

/** A lasting effect created by an ability ("until the end of the Day"). */
export interface Lasting { mod: Mod; until: Until; source: string }

/** What a card's script provides. */
export interface CardScript {
  abilities?: Ability[];
  constant?: (g: Game, self: CardInstance) => Mod[];
  /** A scheme's text above the bar, resolved during Planning. */
  scheme?: (ctx: Ctx) => Proc;
  /** "This card has −1 cost if…": works wherever the card is (usually in hand). */
  costMod?: (g: Game, self: CardInstance, player: string) => number;
  /** If part of the card is still resolved by hand, say which part (shown on the card). */
  manual?: string;
  /**
   * Rules for paying THIS card's wealth cost: "While paying for this card, Thugs cannot be spent" (Bravos),
   * "When paying for this card, Alquimia and Discovery cards gain Wealth" (Panacea).
   */
  payRule?: PayRule;
  /**
   * Equip restrictions: "May only equip to your Duelist", "Cannot equip to Sorcerers", "This card may only
   * equip to an opposing character that has less [Fin] than your performer". Checked by the Equip action and
   * by every equip effect. `player` is who equips it.
   */
  canEquip?: (g: Game, self: CardInstance, host: CardInstance, player: string) => boolean;
  /** "May equip to any non-Leader character" (Legion's Caress, Shackles): the Equip action also offers opponents' characters. */
  equipsOpponents?: boolean;
  /** "If they lose their Weapon, destroy this card" (Unsavory Salve): checked after every event while equipped. */
  mustStay?: (g: Game, self: CardInstance, host: CardInstance) => boolean;
  /**
   * Replaces or follows going to a discard pile: "When this card would be put in the discard pile, sink it instead"
   * (Mysta), "After this card enters a discard pile • Add it to The Grand Bazaar" (Eager Blade).
   * Return true if the card went somewhere else (the discard pile is then skipped).
   */
  whenDiscarded?: (g: Game, self: CardInstance) => boolean;
  /** "This card can only be discarded if it has no Renown. (Even during Dusk.)" (Siren's Scream): stays at its location at Dusk. */
  staysAtDusk?: (g: Game, self: CardInstance) => boolean;
  /**
   * City Under Siege: the card's "Raid:" ability. It resolves when the card is turned over from the top of the
   * Siege deck to Raid (src/server/siege.ts), never while the card is in play. `ctx.self` is the card,
   * `ctx.player` the Raiders.
   */
  raid?: { label: string; effect: (ctx: Ctx) => Proc };
}

/** Which hand cards may be spent on a cost, and which count as Wealth (worth 2, then The Locker). */
export interface PayRule {
  spendable?: (c: CardInstance) => boolean;
  wealth?: (c: CardInstance) => boolean;
}
