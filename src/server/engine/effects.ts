// ─────────────────────────────────────────────────────────────
// The effect library: everything cards (and the rules) DO.
//
// Each effect is a small process that goes through `happen()`, so any
// card can listen to it ("After a character moves…", "When a character
// would be wounded…"). Rules and card scripts use the same functions,
// which is why a Reaction to "moves" works whether the move came from
// the Move action, a card, or Dusk.
//
// Rule of thumb from the rulebook: do as much as possible. If a target
// has left play, effects on it are skipped and the rest still happens.
// ─────────────────────────────────────────────────────────────
import type { Game } from '../Game.ts';
import { hasKeyword, isBrute, isCharacter, isLeader, isOffhand, slotOf, stat, type CardInstance } from '../rules/stats.ts';
import { checkAssassination } from '../rules/flow.ts';
import { happen } from './events.ts';
import { addLasting, allMods, cannot, modsOf } from './modifiers.ts';
import { pickCards, type Proc } from './proc.ts';
import { scriptFor } from './registry.ts';
import type { Ctx, Mod, Until, Where } from './types.ts';
import type { LocationId, StatName } from '../../shared/types.ts';
import { isRaiderSeat, raidersDiscard } from '../siege.ts';

type Src = Ctx | null;
const inPlay = (g: Game, c: CardInstance) => g.whereIs(c) !== null;
const where = (g: Game, w: Where | null | undefined) => (w === 'home' ? 'Home' : w ? g.location(w)!.name : '?');

// ── Movement and states ──────────────────────────────────────

/** The Forums sits between The Docks and The Grand Bazaar. Every Home touches all three. */
export const ADJACENT: Record<LocationId, LocationId[]> = { docks: ['forums'], forums: ['docks', 'bazaar'], bazaar: ['forums'] };
export const adjacent = (a: Where, b: Where) => a === 'home' ? b !== 'home' : b === 'home' ? true : ADJACENT[a].includes(b);

export function* move(g: Game, c: CardInstance, to: Where, source: Src, opts: { log?: string; quiet?: boolean } = {}): Proc<boolean> {
  const from = g.whereIs(c);
  if (!from || from === to) return false;
  // City Under Siege: "Raiders do not have a Home, and therefore any part of an ability that would move a Raider Home is cancelled."
  if (to === 'home' && isRaiderSeat(g, c.controller)) { g.addLog(`${c.def.name} has no Home to go to: the Raiders stay in the City.`); return false; }
  if (cannot(g, 'move', c) || (to === 'home' && cannot(g, 'moveHome', c))
    || modsOf(g, 'protect').some((m) => (m.what === 'move' || (m.what === 'moveHome' && to === 'home')) && m.applies(c, source))) { g.addLog(`${c.def.name} cannot be moved.`); return false; }
  return yield* happen(g, { type: 'move', card: c, from, to, source }, () => {
    if (!inPlay(g, c)) return;
    g.relocate(c, to === 'home' ? g.homeOf(c) : g.location(to)!.cards);
    g.addLog(opts.log ?? `${c.def.name} moves to ${where(g, to)}.`, { quiet: opts.quiet });
  });
}

/** Engage a card. `reason: 'move'` = the engage that comes with the Move action (Angeline: "would engage from moving"). */
export function* engage(g: Game, c: CardInstance, source: Src, opts: { reason?: string } = {}): Proc<boolean> {
  if (c.engaged) return false;
  if (modsOf(g, 'protect').some((m) => m.what === 'engage' && m.applies(c, source))) { g.addLog(`${c.def.name} cannot be engaged.`); return false; }
  const ok = yield* happen(g, { type: 'engage', card: c, source, data: { reason: opts.reason } }, () => { c.engaged = true; });
  // Remember what an ability engaged ("a Sorcery that engaged Ved'ma").
  if (ok && source) (source.data.engaged ??= []).push(c);
  return ok;
}

export function* enGarde(g: Game, c: CardInstance, source: Src): Proc<boolean> {
  if (!c.engaged) return false;
  return yield* happen(g, { type: 'enGarde', card: c, source }, () => { c.engaged = false; g.addLog(`${c.def.name} is en garde.`); });
}

// ── Wounds, healing, leaving play ────────────────────────────

/** Wound a character. 'before' listeners may reduce ev.amount (Breastplate) or cancel. */
export function* wound(g: Game, c: CardInstance, n: number, source: Src, why?: string): Proc<number> {
  if (n <= 0 || !inPlay(g, c) || !isCharacter(c)) return 0;
  if (modsOf(g, 'ignoreWound').some((m) => m.applies(c, source))) { g.addLog(`${c.def.name} ignores the wound${n > 1 ? 's' : ''}${why ? ` from ${why}` : ''}.`); return 0; }
  const ev = { type: 'wound' as const, card: c, amount: n, source };
  let dealt = 0;
  yield* happen(g, ev, () => {
    dealt = Math.max(0, ev.amount);
    if (!dealt || !inPlay(g, c)) return;
    c.wounds += dealt;
    if (g.duel && (c === g.duel.challenger || c === g.duel.target) && !g.duel.wounded.includes(c.uuid)) g.duel.wounded.push(c.uuid); // "was wounded this duel"
    g.addLog(`${c.def.name} suffers ${dealt} wound${dealt === 1 ? '' : 's'} (${c.wounds}/${stat(c, 'resolve')})${why ? ` from ${why}` : ''}.`);
  });
  if (dealt && inPlay(g, c) && c.wounds >= stat(c, 'resolve')) yield* destroy(g, c, source);
  return dealt;
}

export function* heal(g: Game, c: CardInstance, n: number, source: Src): Proc<number> {
  const k = Math.min(n, c.wounds);
  if (k <= 0) return 0;
  yield* happen(g, { type: 'heal', card: c, amount: k, source }, () => { c.wounds -= k; g.addLog(`${c.def.name} heals ${k} wound${k === 1 ? '' : 's'}.`); });
  return k;
}

/** Destroyed characters go to The Locker (Brutes to the discard pile); attachments are discarded. */
export function* destroy(g: Game, c: CardInstance, source: Src): Proc<boolean> {
  if (!inPlay(g, c) && !g.players.some((p) => p.zones.duelingLine.includes(c))) return false;
  if (cannot(g, 'destroy', c)) { g.addLog(`${c.def.name} cannot be destroyed.`); return false; }
  const wasLeader = isLeader(c);
  const ok = yield* happen(g, { type: 'destroy', card: c, source }, function* () {
    g.addLog(`💀 ${c.def.name} is destroyed.`);
    if (g.duel) {
      g.duel.pools[c.uuid] = 0;
      if (c === g.duel.challenger || c === g.duel.target) g.duel.destroyed.push(c.uuid); // "a duel where your adversary was destroyed"
    }
    // Brutes, and Raiders with Brute Squad ("goes to the discard pile when destroyed"), go to the discard pile.
    if (isCharacter(c) && !isBrute(c) && !hasKeyword(c.def, 'Brute Squad')) yield* sendToLocker(g, c, source);
    else yield* discardFromPlay(g, c, source);
  });
  if (ok && wasLeader) checkAssassination(g);
  return ok;
}

export function* sendToLocker(g: Game, c: CardInstance, source: Src): Proc<boolean> {
  return yield* happen(g, { type: 'toLocker', card: c, source }, () => { g.toLocker(c); });
}

export function* discardFromPlay(g: Game, c: CardInstance, source: Src): Proc<boolean> {
  return yield* happen(g, { type: 'discardFromPlay', card: c, source }, () => { g.discard(c); });
}

// ── Hands and decks ──────────────────────────────────────────

export function* draw(g: Game, player: string, n: number, source: Src): Proc<number> {
  let got = 0;
  yield* happen(g, { type: 'draw', player, amount: n, source }, () => { got = g.draw(g.player(player)!, n); g.addLog(`${g.player(player)!.name} draws ${got} card${got === 1 ? '' : 's'}.`); });
  return got;
}

/** The player discards n cards of their choice (or at random). Returns the discarded cards. */
export function* discardFromHand(g: Game, player: string, n: number, source: Src, opts: { random?: boolean; chooser?: string; filter?: (c: CardInstance) => boolean } = {}): Proc<CardInstance[]> {
  const p = g.player(player)!;
  // City Under Siege: the Raiders have no hand; the top Siege card is revealed and sunk or returned instead.
  if (isRaiderSeat(g, player)) return yield* raidersDiscard(g, n);
  const pool = p.zones.hand.filter(opts.filter ?? (() => true));
  const k = Math.min(n, pool.length);
  if (!k) return [];
  let chosen: CardInstance[];
  if (opts.random) chosen = [...pool].sort(() => Math.random() - 0.5).slice(0, k);
  else {
    const ids = yield* pickCards(g, opts.chooser ?? player, `Discard ${k} card${k > 1 ? 's' : ''}`, pool.map((c) => c.uuid), { min: k, max: k, okLabel: 'Discard' });
    chosen = pool.filter((c) => ids.includes(c.uuid));
  }
  yield* happen(g, { type: 'discardFromHand', player, amount: k, source, data: { cards: chosen } }, () => {
    for (const c of chosen) g.discard(c);
    g.addLog(`${p.name} discards ${chosen.map((c) => c.def.name).join(', ')}.`);
  });
  return chosen;
}

/** Put a card on the bottom of its owner's deck (City cards: the City Deck). */
export function sink(g: Game, c: CardInstance) {
  g.detach(c);
  c.engaged = false; c.wounds = 0; c.faceDown = false;
  if (c.owner) g.player(c.owner)!.zones.factionDeck.push(c);
  else { c.controller = null; g.cityDeck.push(c); }
}

/** Search a player's deck for a card matching `filter`; returns it (or null), deck shuffled. */
export function* search(g: Game, player: string, filter: (c: CardInstance) => boolean, title: string, source: Src): Proc<CardInstance | null> {
  const p = g.player(player)!;
  const hits = p.zones.factionDeck.filter(filter);
  const reveal = hits.map((c) => g.cardView(c));
  const ids = yield* pickCards(g, player, title, hits.map((c) => c.uuid), { optional: true, reveal, okLabel: 'Take' });
  const found = hits.find((c) => c.uuid === ids[0]) ?? null;
  yield* happen(g, { type: 'search', player, source, card: found ?? undefined }, () => {});
  p.zones.factionDeck.sort(() => Math.random() - 0.5);
  return found;
}

// ── Locations and Renown ─────────────────────────────────────

/** Location rules from cards (Leshiye of the Wood, Motion to Delay). */
const locRule = (g: Game, loc: LocationId) => modsOf(g, 'location').filter((m) => m.location === loc);
export const canControl = (g: Game, loc: LocationId) => !locRule(g, loc).some((m) => m.noControl);
export const renownLocked = (g: Game, loc: LocationId) => locRule(g, loc).some((m) => m.noRenown);

export function* addRenown(g: Game, loc: LocationId, n: number, source: Src): Proc {
  if (renownLocked(g, loc)) { g.addLog(`Renown cannot be added to ${g.location(loc)!.name}.`); return; }
  const ev = { type: 'renownAdded' as const, location: loc, amount: n, source, data: {} as { redirect?: LocationId } };
  yield* happen(g, ev, () => {
    g.location(loc)!.renown += n;
    g.dayLog.push({ type: 'renownAdded', location: loc, player: source?.player ?? null });
    g.addLog(`${n} Renown is added to ${g.location(loc)!.name} (${g.location(loc)!.renown}).`);
    redirectOne(g, loc, ev.data.redirect);
  });
}

export function* gainRenown(g: Game, player: string, n: number, source: Src): Proc {
  yield* happen(g, { type: 'renownGained', player, amount: n, source }, () => {
    const p = g.player(player)!; p.renown += n;
    g.addLog(`${p.name} gains ${n} Renown (${p.renown}).`);
  });
}

/** A player collects Renown from a location (Plunder, "collect a Renown"). Card rules may change the amount. */
export function* collectRenown(g: Game, player: string, loc: LocationId, n: number, source: Src): Proc<number> {
  const ev = { type: 'collect' as const, location: loc, player, amount: n, source };
  let got = 0;
  yield* happen(g, ev, () => {
    const extra = modsOf(g, 'collect').filter((m) => m.applies(loc, player)).reduce((s, m) => s + m.n, 0);
    got = Math.max(0, Math.min(g.location(loc)!.renown, ev.amount + extra));
    if (!got) return;
    g.location(loc)!.renown -= got;
    g.player(player)!.renown += got;
    g.addLog(`${g.player(player)!.name} collects ${got} Renown from ${g.location(loc)!.name} (total ${g.player(player)!.renown}).`);
  });
  return got;
}

/** "You cannot lose control of it for as long as your performer is there" (Indomitable Will). */
export const lockedFor = (g: Game, loc: LocationId) => modsOf(g, 'keepControl').find((m) => m.location === loc && g.location(loc)!.controller === m.player && m.active())?.player ?? null;

export function* claim(g: Game, loc: LocationId, player: string, source: Src): Proc<boolean> {
  if (isRaiderSeat(g, player)) { g.addLog('The Raiders cannot control locations.'); return false; }
  if (!canControl(g, loc)) { g.addLog(`${g.location(loc)!.name} cannot be controlled.`); return false; }
  const keeper = lockedFor(g, loc);
  if (keeper && keeper !== player) { g.addLog(`${g.player(keeper)!.name} cannot lose control of ${g.location(loc)!.name}.`); return false; }
  return yield* happen(g, { type: 'claim', location: loc, player, source }, () => {
    g.location(loc)!.controller = player;
    g.addLog(`${g.player(player)!.name} controls ${g.location(loc)!.name}.`);
  });
}

export function* makeUncontrolled(g: Game, loc: LocationId, source: Src): Proc<boolean> {
  if (!g.location(loc)!.controller) return false;
  if (lockedFor(g, loc)) { g.addLog(`${g.player(lockedFor(g, loc))!.name} cannot lose control of ${g.location(loc)!.name}.`); return false; }
  return yield* happen(g, { type: 'uncontrolled', location: loc, source }, () => {
    g.location(loc)!.controller = null;
    g.addLog(`${g.location(loc)!.name} becomes uncontrolled.`);
  });
}

/**
 * Each player's pressure total at a location with a stat. Card rules can
 * change who counts (Inauguration Day) and add bonuses (Astrid de Martinez).
 */
export function pressureTotals(g: Game, loc: LocationId, s: StatName, by: string, performer: CardInstance | null, only?: (c: CardInstance) => boolean, countFor?: (c: CardInstance) => string | null): Record<string, number> {
  const mods = allMods(g);
  const counts = mods.filter((m): m is Extract<Mod, { kind: 'pressureCount' }> => m.kind === 'pressureCount' && m.location === loc);
  const bonus = mods.filter((m): m is Extract<Mod, { kind: 'pressureBonus' }> => m.kind === 'pressureBonus');
  const out: Record<string, number> = Object.fromEntries(g.players.map((p) => [p.id, 0]));
  for (const c of g.location(loc)!.cards) {
    if (!c.controller || !isCharacter(c) || c.faceDown) continue;
    if (!counts.every((m) => m.counts(c, performer))) continue;
    if (only && !only(c)) continue;
    let v = stat(c, s);
    for (const b of bonus) if (b.applies(c, by)) v += b.n;
    // "Pressures at this location also add [Com]" (So It Begins).
    for (const a of mods) if (a.kind === 'pressureAlso' && a.location === loc && a.stat !== s) v += stat(c, a.stat);
    out[countFor?.(c) ?? c.controller] += v;   // "Target opposing character adds to your total instead" (Pull the Strand)
  }
  return out;
}

/** Pressure a location. Success = strictly more than every other player. */
export interface PressureOpts {
  tieWins?: boolean;                        // "You succeed even if tied"
  counts?: (c: CardInstance) => boolean;    // "counting only non-Mercenary characters"
  bonus?: Record<string, number>;           // "Add +1 to your total for each Thug moved this way" (Pack Tactics)
  countFor?: (c: CardInstance) => string | null; // a character whose value counts for another player (Pull the Strand)
}
export interface PressureData {
  success: boolean;
  force?: boolean;                          // a card decides the result
  performer: CardInstance | null;
  bonus: Record<string, number>;            // "+1 to your total" from 'before' Reactions (Meeting of the Minds)
  then: ((success: boolean) => Proc)[];     // "If the opponent's pressure succeeds, draw a card" (Crash the Party)
  /** "Count only the performer and en garde characters", set by a 'before' Reaction (Claude de la Roche). */
  counts?: (c: CardInstance) => boolean;
  /** The final totals, for 'after' Reactions ("succeeds with a difference of 1 or less": Objection!). */
  mine?: number;
  best?: number;
}

/** Pressure a location. Success = strictly more than every other player (or a tie, with tieWins). */
export function* pressure(g: Game, loc: LocationId, player: string, s: StatName, performer: CardInstance | null, source: Src, opts: PressureOpts = {}): Proc<boolean> {
  const data: PressureData = { success: false, performer, bonus: { ...opts.bonus }, then: [] };
  const ev = { type: 'pressure' as const, location: loc, player, stat: s, source, data: data as unknown as Record<string, unknown> };
  yield* happen(g, ev, () => {
    const only = opts.counts && data.counts ? (c: CardInstance) => opts.counts!(c) && data.counts!(c) : opts.counts ?? data.counts;
    const t = pressureTotals(g, loc, s, player, performer, only, opts.countFor);
    // "Add +1 to your total" from always-on text (Solomonia).
    for (const m of modsOf(g, 'pressureTotal')) for (const p of g.players) t[p.id] = (t[p.id] ?? 0) + m.applies(loc, s, p.id);
    for (const [id, n] of Object.entries(data.bonus)) t[id] = (t[id] ?? 0) + n;
    const mine = t[player];
    const best = Math.max(0, ...Object.entries(t).filter(([id]) => id !== player).map(([, v]) => v));
    data.success = data.force ?? (opts.tieWins ? mine >= best : mine > best);
    data.mine = mine; data.best = best;
    const lead = `Pressure at ${g.location(loc)!.name}`; // the log draws the totals as chips after it
    g.addLog(`${lead} with ${s}: ${mine} vs ${best}, ${data.success ? 'success' : 'failure'}.`,
      { cut: lead.length, pressure: { stat: s, mine, best, success: data.success } });
  });
  for (const f of data.then) yield* f(data.success);
  return data.success;
}

// ── Cards entering play ──────────────────────────────────────

export function* equip(g: Game, host: CardInstance, a: CardInstance, player: string, source: Src): Proc<boolean> {
  // "May only equip to your Duelist" and friends (CardScript.canEquip).
  const rule = scriptFor(a.def)?.canEquip;
  if ((rule && !rule(g, a, host, player)) || (isOffhand(a.def) && cannot(g, 'equipOffhand', host))) { g.addLog(`${a.def.name} cannot be equipped to ${host.def.name}.`); return false; }
  const ev = { type: 'equip' as const, card: a, player, source, data: { host } };
  return yield* happen(g, ev, () => {
    const h = ev.data.host; // a 'before' listener may redirect it (Object of Wonder)
    if (!inPlay(g, h)) return;
    g.detach(a);
    a.controller = h.controller; a.engaged = false; a.faceDown = false;
    const slot = slotOf(a.def);
    if (slot) for (const old of h.attachments.filter((x) => slotOf(x.def) === slot)) {
      g.addLog(`${old.def.name} is destroyed: ${h.def.name} can only have one ${slot}.`);
      g.discard(old);
    }
    h.attachments.push(a);
    g.addLog(`${g.player(player)!.name} equips ${a.def.name} to ${h.def.name}.`);
  });
}

export function* recruit(g: Game, m: CardInstance, player: string, source: Src): Proc<boolean> {
  return yield* happen(g, { type: 'recruit', card: m, player, source }, () => {
    m.controller = player; m.engaged = false;
    g.addLog(`${g.player(player)!.name} recruits ${m.def.name}.`);
  });
}

/** A character joins its controller's Crew at a location (or Home). */
export function* muster(g: Game, c: CardInstance, player: string, to: Where, source: Src): Proc<boolean> {
  return yield* happen(g, { type: 'muster', card: c, player, to, source }, () => {
    g.detach(c);
    c.controller = player; c.faceDown = false; c.engaged = false;
    (to === 'home' ? g.player(player)!.zones.home : g.location(to)!.cards).push(c);
    g.addLog(`${c.def.name} musters at ${where(g, to)}.`);
  });
}

/** "Put target Thug from your discard pile into play at your performer's location" (Bravos): not a muster. */
export function* putIntoPlay(g: Game, c: CardInstance, player: string, to: Where, source: Src): Proc<boolean> {
  return yield* happen(g, { type: 'enterPlay', card: c, player, to, source }, () => {
    g.detach(c);
    c.controller = player; c.faceDown = false; c.engaged = false; c.wounds = 0;
    (to === 'home' ? g.player(player)!.zones.home : g.location(to)!.cards).push(c);
    g.addLog(`${c.def.name} enters play at ${where(g, to)}.`);
  });
}

// ── Lasting effects ──────────────────────────────────────────

/** "Until the end of the …": a modifier that ends with the round, duel, phase or Day. */
export function lasting(g: Game, mod: Mod, until: Until, source: string) { addLasting(g, mod, until, source); }

/** "+N [stat]" for one character until the end of a period. */
export function boost(g: Game, c: CardInstance, s: StatName, n: number, until: Until, source: string) {
  addLasting(g, { kind: 'stat', stat: s, n, applies: (x) => x === c }, until, source);
  g.addLog(`${c.def.name} gets ${n >= 0 ? '+' : ''}${n} ${s} until the end of the ${until === 'day' ? 'Day' : until}.`);
}

/** Move Renown tokens between locations. */
export function* moveRenown(g: Game, from: LocationId, to: LocationId, n: number, source: Src): Proc<boolean> {
  const k = Math.min(n, g.location(from)!.renown);
  if (!k || from === to) return false;
  if (renownLocked(g, from) || renownLocked(g, to)) { g.addLog('Renown cannot be moved there.'); return false; }
  const ev = { type: 'renownMoved' as const, location: to, amount: k, source, data: { from } as { from: LocationId; redirect?: LocationId } };
  return yield* happen(g, ev, () => {
    g.location(from)!.renown -= k; g.location(to)!.renown += k;
    g.dayLog.push({ type: 'renownMoved', location: to, player: source?.player ?? null });
    g.addLog(`${k} Renown moves from ${g.location(from)!.name} to ${g.location(to)!.name}.`);
    redirectOne(g, to, ev.data.redirect);
  });
}

/** "Move one of that Renown to their location instead" (Ussuran Intrigue): set by a 'before' Reaction as ev.data.redirect. */
function redirectOne(g: Game, from: LocationId, to: LocationId | undefined) {
  if (!to || to === from || g.location(from)!.renown <= 0 || renownLocked(g, to)) return;
  g.location(from)!.renown--; g.location(to)!.renown++;
  g.addLog(`One of that Renown goes to ${g.location(to)!.name} instead.`);
}

/** Remove Renown from a location (back to the supply): "Remove a Renown" (Arson). */
export function removeRenown(g: Game, loc: LocationId, n: number): number {
  const k = Math.min(n, g.location(loc)!.renown);
  if (k <= 0 || renownLocked(g, loc)) return 0;
  g.location(loc)!.renown -= k;
  g.addLog(`${k} Renown is removed from ${g.location(loc)!.name}.`);
  return k;
}

/** "Add a City Card to this location": reveal the top of the City Deck there. */
export function* addCityCard(g: Game, loc: LocationId, source: Src): Proc<CardInstance | null> {
  if (g.cityDeck.length === 0 && g.cityDiscard.length) { g.cityDeck = g.cityDiscard; g.cityDiscard = []; g.cityDeck.sort(() => Math.random() - 0.5); }
  const c = g.cityDeck.shift();
  if (!c) return null;
  g.location(loc)!.cards.push(c);
  yield* happen(g, { type: 'reveal', card: c, location: loc, source }, () => { g.addLog(`${c.def.name} is added to ${g.location(loc)!.name}.`); });
  return c;
}
