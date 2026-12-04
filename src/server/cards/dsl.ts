// ─────────────────────────────────────────────────────────────
// A small toolkit for writing card scripts.
//
// Card text has a regular shape ("Cost • Effect"), and the same costs,
// targets and choices come back on many cards. These helpers keep each
// script close to the printed text, so it can be checked by eye:
//
//   City Action: Engage this card • Move the equipped character…
//   → { type: 'action', city: true, costs: [engageSelf], effect: … }
// ─────────────────────────────────────────────────────────────
import type { Game } from '../Game.ts';
import { isCharacter, stat, type CardInstance } from '../rules/stats.ts';
import { choose, pickCards, type Proc } from '../engine/proc.ts';
import { ADJACENT, addRenown, destroy, discardFromHand, engage, moveRenown, sink, wound } from '../engine/effects.ts';
import { chooseTargets, hostOf, newCtx } from '../engine/abilities.ts';
import { hasTrait } from '../engine/modifiers.ts';
import { adversaryOf, type Duel } from '../rules/duel.ts';
import type { Ability, Cost, Ctx, Delayed, TargetSpec, Where } from '../engine/types.ts';
import type { LocationId, StatName } from '../../shared/types.ts';

// ── Where things are ─────────────────────────────────────────

export const whereOf = (ctx: Ctx, c: CardInstance | null = ctx.self) => (c ? ctx.g.whereIs(hostOf(ctx.g, c) ?? c) : null);
export const cityLocations = (g: Game): LocationId[] => g.locations.map((l) => l.id);
/** City locations adjacent to `w` (from Home: all of them). */
export const adjacentCity = (w: Where | null): LocationId[] => (w === null ? [] : w === 'home' ? ['docks', 'forums', 'bazaar'] : ADJACENT[w]);

/** Characters at a City location (controlled by a player). */
export const charactersAt = (g: Game, w: Where | null) =>
  w && w !== 'home' ? g.location(w)!.cards.filter((c) => isCharacter(c) && c.controller !== null && !c.faceDown) : [];

/** "Opposing": enemy characters at the same City location as `c`. */
export const opposing = (g: Game, c: CardInstance | null) => {
  if (!c) return [];
  const w = g.whereIs(c);
  return charactersAt(g, w).filter((x) => x.controller !== c.controller);
};

/** Characters a player controls at a location. */
export const mineAt = (g: Game, player: string, w: Where | null) => charactersAt(g, w).filter((c) => c.controller === player);

export const locName = (g: Game, w: Where) => (w === 'home' ? 'Home' : g.location(w)!.name);

// ── Costs ────────────────────────────────────────────────────

export const engageSelf: Cost = {
  label: 'Engage this card',
  can: (ctx) => !ctx.self.engaged,
  *pay(ctx) { return yield* engage(ctx.g, ctx.self, ctx); },
};

export const engagePerformer: Cost = {
  label: 'Engage your performer',
  can: (ctx) => !!ctx.performer && !ctx.performer.engaged,
  *pay(ctx) { return yield* engage(ctx.g, ctx.performer!, ctx); },
};

export const woundPerformer: Cost = {
  label: 'Wound your performer',
  can: (ctx) => !!ctx.performer,
  *pay(ctx) { yield* wound(ctx.g, ctx.performer!, 1, ctx, ctx.self.def.name); return true; },
};

export const discardCards = (n: number): Cost => ({
  label: `Discard ${n === 1 ? 'a card' : `${n} cards`}`,
  can: (ctx) => ctx.g.player(ctx.player)!.zones.hand.filter((c) => c !== ctx.self).length >= n,
  *pay(ctx) { return (yield* discardFromHand(ctx.g, ctx.player, n, ctx, { filter: (c) => c !== ctx.self })).length === n; },
});

export const destroySelf: Cost = {
  label: 'Destroy this card',
  can: (ctx) => !!ctx.g.find(ctx.self.uuid),
  *pay(ctx) { return yield* destroy(ctx.g, ctx.self, ctx); },
};

export const sinkSelf: Cost = {
  label: 'Sink this card',
  can: () => true,
  *pay(ctx) { sink(ctx.g, ctx.self); ctx.g.addLog(`${ctx.self.def.name} sinks to the bottom of its deck.`); return true; },
};

/** "Engage your performer or discard a card": the player picks one they can pay. */
export const either = (a: Cost, b: Cost): Cost => ({
  label: `${a.label} or ${b.label.toLowerCase()}`,
  can: (ctx) => a.can(ctx) || b.can(ctx),
  *pay(ctx) {
    const options = [a, b].filter((c) => c.can(ctx));
    if (options.length === 1) return yield* options[0].pay(ctx);
    const pick = yield* choose(ctx.g, ctx.player, `${ctx.self.def.name}: pay which cost?`, options.map((c, i) => ({ id: String(i), label: c.label, primary: i === 0 })));
    return yield* options[Number(pick)].pay(ctx);
  },
});

/** A cost that is really an action with a result (e.g. "Pressure this location with [Fin] •"). */
export const doAsCost = (label: string, run: (ctx: Ctx) => Proc<unknown>, can: (ctx: Ctx) => boolean = () => true): Cost => ({
  label, can,
  *pay(ctx) { yield* run(ctx); return true; },
});

// ── Targets ──────────────────────────────────────────────────

export const target = (label: string, options: (ctx: Ctx) => CardInstance[], extra: Partial<TargetSpec> = {}): TargetSpec => ({ label, options, ...extra });

/** "target opposing character" (opposing your performer). */
export const opposingCharacter = (filter: (ctx: Ctx, c: CardInstance) => boolean = () => true, label = 'target an opposing character'): TargetSpec =>
  target(label, (ctx) => opposing(ctx.g, ctx.performer ?? ctx.self).filter((c) => filter(ctx, c)));

// ── Choices inside effects ───────────────────────────────────

/** Choose a location from a list (buttons). */
export function* pickLocation(ctx: Ctx, options: Where[], title: string): Proc<Where | null> {
  if (!options.length) return null;
  if (options.length === 1) return options[0];
  const pick = yield* choose(ctx.g, ctx.player, title, options.map((w, i) => ({ id: w, label: locName(ctx.g, w), primary: i === 0 })));
  return options.includes(pick as Where) ? (pick as Where) : options[0];
}

/** Choose one card (returns null if none). */
export function* pickOne(ctx: Ctx, cards: CardInstance[], title: string, opts: { optional?: boolean; chooser?: string; reveal?: boolean } = {}): Proc<CardInstance | null> {
  const ids = yield* pickCards(ctx.g, opts.chooser ?? ctx.player, title, cards.map((c) => c.uuid),
    { optional: opts.optional, reveal: opts.reveal ? cards.map((c) => ctx.g.cardView(c)) : undefined });
  return cards.find((c) => c.uuid === ids[0]) ?? null;
}

/** Choose between named options. */
export function* pickOption(ctx: Ctx, title: string, options: { id: string; label: string }[], chooser = ctx.player): Proc<string> {
  return yield* choose(ctx.g, chooser, title, options.map((o, i) => ({ ...o, primary: i === 0 })));
}

export const lowerStat = (a: CardInstance, b: CardInstance, s: StatName) => stat(a, s) < stat(b, s);

// ── Renown placement (scheme text above the bar) ─────────────

/** "Add a Renown to [The Docks] and [The Grand Bazaar]". */
export function* addTo(ctx: Ctx, ...locs: LocationId[]): Proc { for (const l of locs) yield* addRenown(ctx.g, l, 1, ctx); }

/** "Add a Renown to any location" (optionally: not these, only these). Returns where. */
export function* addAnywhere(ctx: Ctx, title = 'Add a Renown to which location?', opts: { exclude?: Where[]; only?: (l: LocationId) => boolean; chooser?: string } = {}): Proc<LocationId | null> {
  const options = cityLocations(ctx.g).filter((l) => !opts.exclude?.includes(l) && (opts.only?.(l) ?? true));
  const w = yield* pickLocation({ ...ctx, player: opts.chooser ?? ctx.player }, options, `${ctx.self.def.name}: ${title}`);
  if (w && w !== 'home') { yield* addRenown(ctx.g, w, 1, ctx); return w; }
  return null;
}

/** "Add a Renown to two different locations" (n different). */
export function* addDifferent(ctx: Ctx, n: number, only?: (l: LocationId) => boolean): Proc<LocationId[]> {
  const done: LocationId[] = [];
  for (let i = 0; i < n; i++) {
    const w = yield* addAnywhere(ctx, i ? 'add a Renown to a different location' : 'add a Renown to which location?', { exclude: done, only });
    if (w) done.push(w);
  }
  return done;
}

/** "Move a Renown to an adjacent location". Returns false if there was none to move. */
export function* moveAdjacentRenown(ctx: Ctx): Proc<boolean> {
  const from = yield* pickLocation(ctx, cityLocations(ctx.g).filter((l) => ctx.g.location(l)!.renown > 0), `${ctx.self.def.name}: move a Renown from where?`);
  if (!from || from === 'home') return false;
  const to = yield* pickLocation(ctx, adjacentCity(from).filter((l) => l !== from), `${ctx.self.def.name}: move it to which adjacent location?`);
  return !!to && to !== 'home' && (yield* moveRenown(ctx.g, from, to, 1, ctx));
}

/** Available City cards: at a City location, controlled by no player. */
export const available = (g: Game, filter: (c: CardInstance) => boolean = () => true) =>
  g.locations.flatMap((l) => l.cards).filter((c) => c.owner === null && c.controller === null && filter(c));

/** "Look at the top N cards of a deck. Sink any (at least `minSink`) and replace the rest in any order." */
export function* lookSinkReorder(ctx: Ctx, deckOwner: string, n: number, opts: { minSink?: number; maxSink?: number; discardInstead?: boolean } = {}): Proc {
  const g = ctx.g, deck = g.player(deckOwner)!.zones.factionDeck;
  const top = deck.slice(0, n);
  if (!top.length) return;
  const min = Math.min(opts.minSink ?? 0, top.length);
  const verb = opts.discardInstead ? 'discard' : 'sink';
  const gone = yield* pickCards(g, ctx.player, `${ctx.self.def.name}: choose cards to ${verb} (the rest go back on top)`, top.map((c) => c.uuid),
    { min, max: Math.min(top.length, opts.maxSink ?? top.length), reveal: top.map((c) => g.cardView(c)), okLabel: verb === 'sink' ? 'Sink these' : 'Discard these' });
  for (const c of top.filter((x) => gone.includes(x.uuid))) {
    if (opts.discardInstead) { g.detach(c); g.player(deckOwner)!.zones.discard.push(c); } else sink(g, c);
  }
  let rest = top.filter((c) => !gone.includes(c.uuid));
  const ordered: CardInstance[] = [];
  while (rest.length > 1) {
    const ids = yield* pickCards(g, ctx.player, `${ctx.self.def.name}: which card goes ${ordered.length ? 'next' : 'on top'}?`, rest.map((c) => c.uuid), { reveal: rest.map((c) => g.cardView(c)) });
    const c = rest.find((x) => x.uuid === ids[0]) ?? rest[0];
    ordered.push(c); rest = rest.filter((x) => x !== c);
  }
  ordered.push(...rest);
  for (const c of [...ordered].reverse()) { g.detach(c); deck.unshift(c); }
  g.addLog(`${g.player(ctx.player)!.name} looks at the top of ${deckOwner === ctx.player ? 'their' : `${g.player(deckOwner)!.name}'s`} deck and ${verb}s ${gone.length} card${gone.length === 1 ? '' : 's'}.`);
}

/** The player(s) with strictly the fewest of something ("Fewest cannot tie"). */
export const strictlyFewest = (g: Game, count: (pid: string) => number): string | null => {
  const vals = g.players.map((p) => ({ id: p.id, n: count(p.id) })).sort((a, b) => a.n - b.n);
  return vals.length > 1 && vals[0].n < vals[1].n ? vals[0].id : null;
};

// ── Characters ───────────────────────────────────────────────

/** Every character in play (City locations and Homes). */
export const allCharacters = (g: Game) => g.players.flatMap((p) => g.charactersOf(p.id));

/** "Enemy": a character an opponent controls, anywhere (assumption, docs/rulings.md). */
export const enemiesOf = (g: Game, player: string) => allCharacters(g).filter((c) => c.controller !== player);

/** Does the character have one of these traits? */
export const isA = (c: CardInstance | null | undefined, ...traits: string[]) => !!c && traits.some((t) => hasTrait(c, t));

/** Does the character carry an attachment with ALL these traits ("a Ranged Weapon", "an Eisenfaust attachment")? */
export const equippedWith = (c: CardInstance | null | undefined, ...traits: string[]) =>
  !!c && c.attachments.some((a) => !a.faceDown && traits.every((t) => hasTrait(a, t)));

/** Unique cards (a trait on this game's cards). */
export const isUnique = (c: CardInstance) => hasTrait(c, 'Unique') || (c.def.keywords ?? []).includes('Unique');

/** How many City locations a player controls. */
export const controlledCount = (g: Game, player: string) => g.locations.filter((l) => l.controller === player).length;

/** A cost-change helper: "If your performer is a Hero or Knight, this card has −1 cost". */
export const cheaperIfPerformer = (...traits: string[]) => (ctx: Ctx) => (isA(ctx.performer, ...traits) ? -1 : 0);

// ── Costs (more) ─────────────────────────────────────────────

/** "Spend a Renown": a Renown from your pool goes back to the supply. */
export const spendRenown: Cost = {
  label: 'Spend a Renown',
  can: (ctx) => ctx.g.player(ctx.player)!.renown > 0,
  *pay(ctx) { const p = ctx.g.player(ctx.player)!; p.renown--; ctx.g.addLog(`${p.name} spends a Renown (${p.renown}).`); return true; },
};

/** "Engage your performer" offered as "you may… if you do, ignore all costs" (Ability.waiver). */
export const engagePerformerWaiver: Cost = { ...engagePerformer, label: 'Engage your performer' };

// ── Choices that the OTHER player makes ──────────────────────

/** "Target character may engage. If they do not, …": their controller decides. True if they engaged. */
export function* mayEngage(ctx: Ctx, c: CardInstance, otherwise: string): Proc<boolean> {
  if (c.engaged || !c.controller || !ctx.g.whereIs(c)) return false;
  const pick = yield* pickOption(ctx, `${ctx.self.def.name}: ${c.def.name} may engage. If not: ${otherwise}`,
    [{ id: 'engage', label: `Engage ${c.def.name}` }, { id: 'no', label: `Don't (${otherwise})` }], c.controller);
  return pick === 'engage' && (yield* engage(ctx.g, c, ctx));
}

// ── Duels ────────────────────────────────────────────────────

/** In a Maneuver or Technique the performer is your participant; this is the other one. */
export const adversary = (ctx: Ctx): CardInstance | null => (ctx.g.duel && ctx.performer ? adversaryOf(ctx.g.duel, ctx.performer) : null);

/** Add threat to a participant's pool. */
export function addThreat(g: Game, d: Duel, c: CardInstance, n: number) {
  if (!g.whereIs(c)) return;
  d.pools[c.uuid] = (d.pools[c.uuid] ?? 0) + n;
  g.addLog(`${n} threat is added to ${c.def.name} (${d.pools[c.uuid]}).`);
}

/** Set up an effect for later (see Delayed in engine/types.ts). */
export const later = (g: Game, d: Delayed) => { g.delayed.push(d); };

/**
 * "Final Strike • …": the effect only happens if your participant is destroyed during the round
 * this card is played (rulebook p. 26). We wait for their destruction until the round ends.
 */
export function finalStrike(ctx: Ctx, label: string, effect: (ctx: Ctx) => Proc) {
  const me = ctx.performer;
  if (!me) return;
  ctx.g.addLog(`${ctx.self.def.name}: Final Strike, if ${me.def.name} is destroyed this round.`);
  later(ctx.g, {
    label: `${ctx.self.def.name} (Final Strike): ${label}`, player: ctx.player, until: 'round',
    on: { event: 'destroy', moment: 'after' }, when: (ev) => ev.card === me, effect: () => effect(ctx),
  });
}

/**
 * "Take two more actions" / "they may perform another action" (must be performed by `performer`):
 * the player acts again right after this action (rules/flow.ts highDrama).
 */
export function grantActions(g: Game, player: string, n: number, performer: CardInstance | null = null) {
  for (let i = 0; i < n; i++) g.extraTurns.push({ player, performer: performer?.uuid ?? null });
}

/**
 * "Copy the effects of a Technique" (I Know that Trick!): resolve another ability's effects as if it
 * were printed on the copying card (self-referentials mean the copying card, rulebook p. 28), performed
 * by our performer. Costs aren't effects, so they are not paid.
 */
export function* copyEffects(ctx: Ctx, ability: Ability): Proc {
  const c: Ctx = { ...newCtx(ctx.g, ctx.self, ability, ctx.player, ctx.ev), performer: ctx.performer };
  if (!(yield* chooseTargets(ctx.g, c, false))) { ctx.g.addLog(`${ctx.self.def.name}: nothing to copy onto.`); return; }
  yield* ability.effect(c);
}

/**
 * "Cesca performs a copy of it, paying all costs. (Can choose new targets.)": resolve an ability again with a new
 * performer, choosing new targets and paying its costs (not the card's wealth cost). True if it resolved.
 */
export function* performCopy(ctx: Ctx, ability: Ability, performer: CardInstance): Proc<boolean> {
  const c: Ctx = { ...newCtx(ctx.g, ctx.self, ability, ctx.player, ctx.ev), performer };
  if (ability.when && !ability.when(c)) return false;
  if (!(yield* chooseTargets(ctx.g, c, true))) return false;
  for (const cost of ability.costs ?? []) { if (!cost.can(c) || !(yield* cost.pay(c))) return false; }
  yield* ability.effect(c);
  return true;
}
