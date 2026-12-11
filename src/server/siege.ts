// ─────────────────────────────────────────────────────────────
// City Under Siege: the solo mode from Blood & Salt.
//
// You defend the City against Captain Reis and her Raiders. The rules
// insert (Pine Box, 2026) changes the normal game like this:
//
//   • The Raiders are a second "player" with no hand, no Approach Deck
//     and no Home. Their deck is the Siege deck (30 cards: three crews
//     of ten), which replaces the City Deck at Dawn. Your own City Deck
//     (characters and attachments only) is set aside for card effects.
//   • Captain Reis is the Raider Leader. She starts at The Docks, maybe
//     with her Scythe (the difficulty: SIEGE_DIFFICULTIES in types.ts).
//   • You are always the First Player. After every action you take, the
//     Raiders RAID: the top Siege card is discarded and its "Raid:"
//     ability resolves. Two passes in a row end High Drama.
//   • Which Raider performs: an en garde Raider, highest Bearing first.
//     Which of your characters they target: one they oppose, most wounds
//     first, then lowest Resolve. Ties: "Appeal to Drama": YOU choose,
//     because "if the Raider player would ever be required to make a
//     choice, choose for them". (Game.ask sends any question addressed
//     to the Raiders to you, marked "For the Raiders".)
//   • Plunder: the Raiders take 1 Renown per Raider at each uncontrolled
//     location. They win at 7 Renown (ties too), when no location is
//     controlled (Blockade), when your Leader dies (Execution), or when
//     nobody has won after Day 5 (Undaunted).
//
// The Raiders are an ordinary seat in Game.players, so every existing
// card that says "an opponent" just works against them. What differs is
// in flow.ts (calls into this file), duel.ts (Raiders always accept and
// only gamble one card), and effects.ts (no Home, Brute Squad).
// Card scripts for the Siege cards are in cards/siege.ts.
// Rulings and assumptions: docs/rulings.md, "City Under Siege".
// ─────────────────────────────────────────────────────────────
import type { Game, PlayerState } from './Game.ts';
import { hasKeyword, isCharacter, isLeader, num, stat, type CardInstance } from './rules/stats.ts';
import { pickCards, choose, turn, askAll, type Proc } from './engine/proc.ts';
import { happen } from './engine/events.ts';
import { collectRenown } from './engine/effects.ts';
import { expire, hasTrait } from './engine/modifiers.ts';
import { newCtx } from './engine/abilities.ts';
import { automationOf, scriptFor } from './engine/registry.ts';
import { declareWinner } from './rules/flow.ts';
import { actOf, perform } from './rules/actions.ts';
import { SIEGE } from './cards.ts';
import { LOCATIONS, SIEGE_DIFFICULTIES, type DeckList, type LocationId } from '../shared/types.ts';

/** What a City Under Siege game remembers (Game.siege; null in every other game). */
export interface SiegeState {
  raiders: string;          // the Raiders' player id
  difficulty: number;       // 1…6 (SIEGE_DIFFICULTIES)
  /** Extra Raids owed after the current action ("After a player claims this location • Raid": Alec Mercer). */
  pendingRaids: number;
}

export const RAIDERS_NAME = "⚔ Reis's Crew";
export const raidersIdFor = (gameId: string) => `raiders:${gameId}`;
export const difficultyOf = (tier: number) => SIEGE_DIFFICULTIES.find((d) => d.tier === tier) ?? SIEGE_DIFFICULTIES[0];

/** The Raiders' "deck list": Captain Reis (the side the difficulty asks for) and the 30 Siege cards. */
export function raidersDeck(tier: number): DeckList {
  if (!SIEGE) throw new Error('The Siege cards are missing (data/siege.json)');
  const d = difficultyOf(tier);
  return { name: `City Under Siege · ${d.name}`, leader: SIEGE.reis[d.reis], approach: [], faction: Object.values(SIEGE.crews).flat() };
}

// ── Who is who ───────────────────────────────────────────────

export const isRaiderSeat = (g: Game, id: string | null | undefined) => !!g.siege && id === g.siege.raiders;
export const raidersSeat = (g: Game) => g.player(g.siege?.raiders ?? null)!;
/** The one human player. */
export const defender = (g: Game): PlayerState => g.players.find((p) => p.id !== g.siege?.raiders)!;

/**
 * A Raider: a character on the Raiders' side. Nearly every Siege character has the Raider trait; Deargh Kilgore
 * (Villain - Mercenary - Highland Marches) doesn't, but he plainly fights for Reis, so we count every character
 * the Raiders control (docs/rulings.md). A character of yours that somehow gained the trait doesn't count.
 */
export const isRaider = (g: Game, c: CardInstance | null | undefined): boolean =>
  !!c && !!g.siege && isCharacter(c) && (c.controller === g.siege.raiders || (c.controller === null && hasTrait(c, 'Raider')));
export const nonRaider = (g: Game, c: CardInstance) => isCharacter(c) && !isRaider(g, c);

/** Every Raider in play (they are always at a City location: they have no Home). */
export const raidersInPlay = (g: Game) => (g.siege ? g.charactersOf(g.siege.raiders) : []);
export const raiderLeader = (g: Game) => (g.siege ? g.leaderOf(g.siege.raiders) : null);
export const bearing = (c: CardInstance) => num(c.def.bearing);

/** Characters opposing `c`: enemy characters at the same City location. */
export function opposingOf(g: Game, c: CardInstance): CardInstance[] {
  const w = g.whereIs(c);
  if (!w || w === 'home') return [];
  return g.location(w)!.cards.filter((x) => isCharacter(x) && x.controller !== null && !x.faceDown && x.controller !== c.controller);
}

// ── Appeal to Drama: the player chooses for the Raiders ──────

/** Pick one card among tied options. With one option, no question. */
export function* drama(g: Game, options: CardInstance[], title: string, text?: string): Proc<CardInstance | null> {
  if (options.length <= 1) return options[0] ?? null;
  const ids = yield* pickCards(g, defender(g).id, `⚔ Appeal to Drama: ${title}`, options.map((c) => c.uuid), {
    text: (text ? `${text}<br>` : '') + '<i>The Raiders are tied: choose what makes the most dramatic story.</i>',
    okLabel: 'This one',
    reveal: options.some((c) => !g.whereIs(c)) ? options.map((c) => g.cardView(c)) : undefined,
  });
  return options.find((c) => c.uuid === ids[0]) ?? options[0];
}

/** Pick one location among tied options. */
export function* dramaLocation(g: Game, options: LocationId[], title: string): Proc<LocationId | null> {
  if (options.length <= 1) return options[0] ?? null;
  const pick = yield* choose(g, defender(g).id, `⚔ Appeal to Drama: ${title}`,
    options.map((l, i) => ({ id: l, label: g.location(l)!.name, primary: i === 0 })), '<i>The Raiders are tied: choose what makes the most dramatic story.</i>');
  return options.includes(pick as LocationId) ? (pick as LocationId) : options[0];
}

/**
 * "Determining a Performing Raider": en garde Raiders only (unless `engaged`), that can do it (`eligible`),
 * then the highest Bearing, then Appeal to Drama. Null when no Raider can: the ability doesn't resolve.
 */
export function* performingRaider(g: Game, what: string, eligible: (r: CardInstance) => boolean = () => true, opts: { engaged?: boolean } = {}): Proc<CardInstance | null> {
  const pool = raidersInPlay(g).filter((r) => (opts.engaged || !r.engaged) && eligible(r));
  if (!pool.length) return null;
  const top = Math.max(...pool.map(bearing));
  return yield* drama(g, pool.filter((r) => bearing(r) === top), `which Raider ${what}?`, `Highest Bearing (${top}).`);
}

/**
 * "Targeting Non-Raiders": among the candidates (characters the Raider opposes), the most wounds,
 * then the lowest Resolve, then Appeal to Drama.
 */
export function* raiderTarget(g: Game, candidates: CardInstance[], what: string): Proc<CardInstance | null> {
  if (!candidates.length) return null;
  const most = Math.max(...candidates.map((c) => c.wounds));
  let pool = candidates.filter((c) => c.wounds === most);
  const low = Math.min(...pool.map((c) => stat(c, 'resolve')));
  pool = pool.filter((c) => stat(c, 'resolve') === low);
  return yield* drama(g, pool, `which of your characters do the Raiders target ${what}?`, 'Most wounds, then lowest Resolve.');
}

/**
 * When a Raider is challenged, who steps in for them? "Brute Squad (This character intervenes when a Raider Leader is
 * challenged at this location…)" and Jemy ("When a Raider at this location is challenged • Jemy intervenes, if able.
 * (Characters must engage to intervene.)"). `interveners` are the characters duel.ts allows to intervene (en garde,
 * at that location…). Several: highest Bearing, then Appeal to Drama. Null: the target accepts itself.
 */
export function* raiderIntervener(g: Game, target: CardInstance, interveners: CardInstance[]): Proc<CardInstance | null> {
  const must = interveners.filter((c) => (hasKeyword(c.def, 'Brute Squad') && isLeader(target)) || (c.def.id === 'siege-jemy' && isRaider(g, target)));
  if (!must.length) return null;
  const top = Math.max(...must.map(bearing));
  return yield* drama(g, must.filter((c) => bearing(c) === top), 'which Raider intervenes?', `${target.def.name} is challenged.`);
}

// ── The Siege deck ───────────────────────────────────────────

/** The top Siege card ("If the Siege deck is ever empty, shuffle the Siege discard pile to form a new Siege deck"). */
function topSiegeCard(g: Game): CardInstance | null {
  const r = raidersSeat(g);
  if (!r.zones.factionDeck.length) {
    if (!r.zones.discard.length) return null;
    g.reshuffleDiscard(r); // shuffles the discard pile into a new deck, and logs it
  }
  return r.zones.factionDeck[0] ?? null;
}

/**
 * "Flag a Location": discard the top Siege card and read the flag in its top left corner.
 * Returns the location it names (null if the Siege deck and discard pile are both empty).
 */
export function flagLocation(g: Game): LocationId | null {
  const c = topSiegeCard(g);
  if (!c) return null;
  g.discard(c);
  const flag = c.def.flag ?? null;
  g.addLog(`🏴 Flag: ${c.def.name} is discarded; its flag shows ${flag ? g.location(flag)!.name : 'nothing'}.`);
  return flag;
}

/**
 * "Add a Siege card to a location": the top Siege card is placed there as if it were a City card.
 * Raider characters enter play en garde, under the Raiders' control; events stay uncontrolled.
 * It is revealed ('reveal' event), so "Portent (When this card is revealed…)" works.
 */
export function* addSiegeCard(g: Game, loc: LocationId, source: unknown = null, verb = 'arrives at'): Proc<CardInstance | null> {
  const c = topSiegeCard(g);
  if (!c) return null;
  g.detach(c);
  c.engaged = false; c.faceDown = false;
  c.controller = isCharacter(c) ? g.siege!.raiders : null;
  g.location(loc)!.cards.push(c);
  yield* happen(g, { type: 'reveal', card: c, location: loc, source: source as never }, () => { g.addLog(`⚔ ${c.def.name} ${verb} ${g.location(loc)!.name}.`); });
  return c;
}

/** A Raid: discard the top Siege card and resolve its "Raid:" ability. */
export function* raid(g: Game): Proc {
  if (g.winner) return;
  const c = topSiegeCard(g);
  if (!c) { g.addLog('The Siege deck is empty: no Raid.'); return; }
  g.discard(c);
  const r = scriptFor(c.def)?.raid;
  // In the log, a Raid is a group of its own, like a player's action: its header, then what it did.
  g.beginAct({ player: g.siege!.raiders, kind: 'raid', actor: c.def.name.trim(), detail: r?.label }, `⚔ Raid: ${c.def.name}${r ? ` (${r.label})` : ''}.`);
  if (r) {
    const ctx = newCtx(g, c, { type: 'forced', label: r.label, performer: 'none', effect: r.effect }, g.siege!.raiders);
    yield* r.effect(ctx);
  }
  g.endAct();
}

/**
 * "The Raiders do not have a hand, but can still be affected by discard effects. When the Raiders must
 * discard a card, reveal the top card of the Siege deck for each card that would be discarded. Then,
 * choose to sink or return that card."
 */
export function* raidersDiscard(g: Game, n: number): Proc<CardInstance[]> {
  const r = raidersSeat(g);
  const shown: CardInstance[] = [];
  for (let i = 0; i < n; i++) {
    const c = topSiegeCard(g);
    if (!c || shown.includes(c)) break;
    const pick = yield* choose(g, defender(g).id, `⚔ The Raiders discard: ${c.def.name} is revealed`, [
      { id: 'sink', label: 'Sink it (to the bottom)', primary: true },
      { id: 'return', label: 'Return it (stays on top)' },
    ], 'The Raiders have no hand: for each card they would discard, the top Siege card is revealed, and you choose to sink or return it.');
    if (pick === 'sink') { g.relocate(c, r.zones.factionDeck); g.addLog(`${c.def.name} sinks to the bottom of the Siege deck.`); }
    else { g.addLog(`${c.def.name} stays on top of the Siege deck.`); break; } // the next reveal would show the same card
    shown.push(c);
  }
  return shown;
}

// ── Setup and the Day ────────────────────────────────────────

/** "Place Captain Reis at the Docks (Choose side and Scythe set by difficulty)." Runs after the normal setup. */
export function siegeSetup(g: Game) {
  const r = raidersSeat(g);
  const reis = r.zones.home.find((c) => c.def.type === 'leader');
  if (reis) { g.relocate(reis, g.location('docks')!.cards); reis.engaged = false; }
  const d = difficultyOf(g.siege!.difficulty);
  if (reis && d.scythe && SIEGE) {
    const scythe = g.make(SIEGE.scythe[d.scythe], r.id);
    reis.attachments.push(scythe);
  }
  g.firstPlayer = defender(g).id;
  g.addLog(`⚔ City Under Siege, ${d.name} (tier ${d.tier}): Captain Reis, ${d.reis}${d.scythe ? `, with her Scythe (${d.scythe})` : ''}, lands at The Docks. ${defender(g).name} is always the First Player.`);
}

/** Dawn: "Add a Siege card to each City location. Start with the Docks and proceed away from it." */
export function* siegeDawn(g: Game): Proc {
  for (const l of LOCATIONS) { yield* addSiegeCard(g, l.id); if (g.winner) return; }
}

/** High Drama: you act, the Raiders Raid after each of your actions; two passes in a row end it. */
export function* siegeHighDrama(g: Game): Proc {
  const me = defender(g);
  g.priority = me.id;
  g.passes = 0;
  g.extraTurns = []; g.turnPerformer = null; g.siege!.pendingRaids = 0;
  g.addLog(`${me.name} acts. After each of your actions, the Raiders Raid; pass twice in a row to end High Drama.`);
  while (!g.winner) {
    const action = yield* turn(me.id);
    g.beginAct(actOf(g, me, action));          // the log groups this action's lines under one header
    const done = yield* perform(g, me, action);
    if (g.winner) return;
    if (!done) { g.endAct(); continue; }       // backed out: still your turn, no Raid
    if (action.kind !== 'pass') yield* happen(g, { type: 'actionResolved', player: me.id, data: { kind: action.kind } }, () => {});
    expire(g, 'action');
    g.endAct();
    if (g.winner) return;
    g.passes = action.kind === 'pass' ? g.passes + 1 : 0;
    // Extra actions from your cards: you act again (the Raiders still Raid after each action you take).
    g.turnPerformer = null;
    if (action.kind === 'pass') g.extraTurns = g.extraTurns.filter((t) => t.player !== me.id);
    const extra = g.extraTurns[0]?.player === me.id ? g.extraTurns.shift()! : null;
    if (extra && !(extra.performer && !g.charactersOf(me.id).some((c) => c.uuid === extra.performer))) { g.turnPerformer = extra.performer; g.passes = 0; }
    // "After you pass twice consecutively, the day ends. (No additional Raid effect occurs.)"
    if (g.passes >= 2) break;
    // Raids owed by a card (Alec Mercer), then the Raid that follows every action.
    while (g.siege!.pendingRaids > 0 && !g.winner) { g.siege!.pendingRaids--; yield* raid(g); }
    yield* raid(g);
    g.priority = me.id;
  }
  g.priority = null; g.turnPerformer = null; g.extraTurns = [];
  if (!g.winner) g.addLog(`${me.name} has passed twice in a row: High Drama ends.`);
}

const CORE: LocationId[] = ['docks', 'forums', 'bazaar'];

/**
 * Plunder. Dominance (yours) and Blockade (theirs) first, as the rulebook checks Dominance first; then you
 * collect the locations you control and the Raiders take 1 Renown per Raider at each uncontrolled one; then
 * Economic (yours) / Pillage (theirs, who also win ties); then, on Day 5, Undaunted.
 */
export function* siegePlunder(g: Game): Proc {
  g.priority = null;
  const me = defender(g), them = raidersSeat(g);
  if (CORE.every((id) => g.location(id)!.controller === me.id)) return declareWinner(g, me.id, 'Dominance Victory: the Raiders are driven from all three locations');
  if (CORE.every((id) => !g.location(id)!.controller)) return declareWinner(g, them.id, 'Blockade: no location is controlled');
  for (const loc of g.locations) if (loc.controller === me.id && loc.renown > 0) yield* collectRenown(g, me.id, loc.id, loc.renown, null);
  for (const loc of g.locations) {
    if (loc.controller || loc.renown === 0) continue;
    const n = loc.cards.filter((c) => isRaider(g, c)).length;
    if (n) yield* collectRenown(g, them.id, loc.id, n, null);
  }
  // Conditional Renown from your scheme or Leader, if not automated (as in a normal game).
  if ([g.leaderOf(me.id), g.today[me.id]?.scheme].some((c) => c && automationOf(c.def) !== 'full')) {
    yield* askAll([{
      player: me.id, title: 'Plunder: conditional Renown',
      text: 'Location Renown has been collected. If your scheme or Leader gives conditional Renown, add it now with the Renown + button, then continue.',
      buttons: [{ id: 'ok', label: 'Continue', primary: true }], waiting: `Waiting for ${me.name} to finish Plunder`,
    }]);
  }
  if (them.renown >= 7 && them.renown >= me.renown) return declareWinner(g, them.id, `Pillage: the Raiders have ${them.renown} Renown`);
  if (me.renown >= 7) return declareWinner(g, me.id, `Economic Victory with ${me.renown} Renown`);
  if (g.day >= 5) undaunted(g);
}

/** "If no victory conditions have been achieved by any players at the end of Plunder on the fifth Day, the Raiders escape the City with what plunder they have and win." */
export function undaunted(g: Game) {
  if (!g.winner) declareWinner(g, g.siege!.raiders, 'Undaunted: the Raiders escape the City with their plunder at the end of Day 5');
}

/** Leaders destroyed: Assassination (Reis falls) or Execution (yours does). */
export function siegeAssassination(g: Game) {
  if (g.winner) return;
  const me = defender(g);
  if (!g.leaderOf(me.id)) return declareWinner(g, g.siege!.raiders, `Execution: ${me.name}'s Leader has fallen`);
  if (!raiderLeader(g)) return declareWinner(g, me.id, 'Assassination Victory: Captain Reis is destroyed');
}
