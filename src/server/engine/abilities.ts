// ─────────────────────────────────────────────────────────────
// Using an ability: the rulebook's pipeline, step by step.
//
//   1. Announce it.
//   2. Choose the performer (the character doing it).
//   3. Choose targets and pay costs. If either is impossible, the
//      ability can't be announced at all, so we check first (canUse).
//   4. Targets are "targeted" (event: Silver Spine, Maryam…), and the
//      ability is announced (event: cancel Reactions like Night of
//      Drinking). Costs stay paid even if cancelled (ruling).
//   5. Resolve the effects in order, doing as much as possible.
//   6. Finish: a Risk goes to its owner's discard pile.
//
// Usage limits: Actions and Reactions once per Day per card, Techniques
// once per duel, Forced and Maneuvers as often as they trigger.
// ─────────────────────────────────────────────────────────────
import type { Game } from '../Game.ts';
import { isCharacter, isMercenary, stat, wealthValue, num, type CardInstance } from '../rules/stats.ts';
import { ask, confirm, pickCards, type Proc } from './proc.ts';
import { scriptFor } from './registry.ts';
import { allMods, gameOf, hasTrait, isBlank, modsOf } from './modifiers.ts';
import { happen } from './events.ts';
import type { Ability, Ctx, PayRule } from './types.ts';
import type { LocationId } from '../../shared/types.ts';

/**
 * A card's abilities: its own (from its script), then any granted by other cards
 * ("Your other Musketeers here gain 'Technique: …'"). Granted ones come last, so
 * printed abilities keep their index (used to track once-per-Day limits).
 */
export const abilitiesOf = (c: CardInstance): Ability[] => {
  const own = scriptFor(c.def)?.abilities ?? [];
  const g = gameOf(c);
  if (!g) return own;
  if (isBlank(g, c)) return []; // "treats their text box as blank" (Fate's Silence)
  const granted = modsOf(g, 'grant').filter((m) => m.applies(c)).map((m) => m.ability);
  return granted.length ? [...own, ...granted] : own;
};

/** What `player` pays for `card`: printed cost, the card's own "−1 cost if…", and other cards' cost changes. */
export function costOf(g: Game, card: CardInstance, player: string, host?: CardInstance): number {
  let n = Math.max(0, num(card.def.cost));
  n += scriptFor(card.def)?.costMod?.(g, card, player) ?? 0;
  for (const m of allMods(g)) if (m.kind === 'cost' && m.applies(card, player, host)) n += m.n;
  return Math.max(0, n);
}

export function newCtx(g: Game, self: CardInstance, ability: Ability, player: string, ev?: Ctx['ev']): Ctx {
  return { g, self, ability, player, performer: null, targets: {}, ev, cancelled: false, data: {} };
}

/** Abilities whose wealth cost is paid when used: a Risk played (from hand, or from elsewhere), or a Maneuver. */
export const inHand = (g: Game, c: CardInstance) => g.players.some((p) => p.zones.hand.includes(c));

/**
 * The wealth this use of an ability costs, or null when no wealth cost is paid.
 * A Risk's Action or Reaction played from hand pays the card's cost; so does a Maneuver
 * ("To use a Maneuver, the player must pay any and all costs", rulebook p. 20), even though
 * the card's combat values are free. Techniques and abilities of cards in play pay nothing.
 */
export function wealthDue(g: Game, ctx: Ctx, opts: PlayOpts = {}): number | null {
  const { self, ability: a } = ctx;
  const riskPlayed = self.def.type === 'risk' && (opts.playFrom || inHand(g, self) || g.limbo.includes(self));
  if (!riskPlayed && a.type !== 'maneuver') return null;
  return Math.max(0, costOf(g, self, ctx.player) + (a.costMod?.(ctx) ?? 0));
}

/** How much the player's hand could pay for `card` (its pay rule may forbid or upgrade some cards). */
export function handValue(g: Game, player: string, card: CardInstance | undefined, rule = card ? scriptFor(card.def)?.payRule : undefined): number {
  return g.player(player)!.zones.hand.filter((c) => c !== card && (rule?.spendable?.(c) ?? true)).reduce((s, c) => s + valueOf(c, rule), 0);
}
const valueOf = (c: CardInstance, rule?: PayRule) => (rule?.wealth?.(c) ? 2 : wealthValue(c));

const limitOf = (a: Ability) => a.limit ?? (a.type === 'technique' ? 'duel' : a.type === 'action' || a.type === 'reaction' ? 'day' : 'unlimited');
const useKey = (c: CardInstance, a: Ability) => `${c.uuid}#${abilitiesOf(c).indexOf(a)}`;

export function isUsed(g: Game, c: CardInstance, a: Ability): boolean {
  const lim = limitOf(a);
  if (lim === 'day') return g.usedDay.has(useKey(c, a));
  if (lim === 'duel') return g.usedDuel.has(useKey(c, a));
  return false;
}
function markUsed(g: Game, c: CardInstance, a: Ability) {
  const lim = limitOf(a);
  if (lim === 'day') g.usedDay.add(useKey(c, a));
  if (lim === 'duel') g.usedDuel.add(useKey(c, a));
}

/** Where the card is, for the ability's `zone` requirement. */
function inZone(g: Game, c: CardInstance, a: Ability): boolean {
  // A Risk's Action is played from hand; everything else defaults to "in play".
  const zone = a.zone ?? (c.def.type === 'risk' && a.type === 'action' ? 'hand' : 'play');
  if (zone === 'any') return true;
  if (zone === 'hand') return g.players.some((p) => p.zones.hand.includes(c));
  if (zone === 'home') return g.players.some((p) => p.zones.home.includes(c));
  if (g.limbo?.includes(c)) return true;           // a Risk being played
  if (c.faceDown) return false;
  const host = hostOf(g, c);
  if (host) return g.whereIs(host) !== null;       // attachments: their character is in play
  if (g.whereIs(c) !== null) return true;          // at a location or Home
  return g.players.some((p) => p.zones.duelingLine.includes(c)); // combat cards (Maneuvers)
}

export function hostOf(g: Game, c: CardInstance): CardInstance | null {
  for (const x of [...g.locations.flatMap((l) => l.cards), ...g.players.flatMap((p) => p.zones.home)]) if (x.attachments.includes(c)) return x;
  return null;
}

/** The characters who could perform this ability for `player`. */
export function performers(g: Game, ctx: Ctx): (CardInstance | null)[] {
  const { self, ability: a, player } = ctx;
  const kind = a.performer ?? (isCharacter(self) ? 'self' : self.def.type === 'attachment' ? 'equipped' : 'yours');
  // An extra action that "must be performed by" one character (Bloody Entrance): only Actions they perform.
  if (kind === 'none') return a.type === 'action' && g.turnPerformer ? [] : [null];
  let list: CardInstance[];
  // In a duel, Techniques and Maneuvers belong to the ACTIVE participant (rulebook);
  // a "Duelist Maneuver" needs that participant to be a Duelist.
  if (a.type === 'maneuver') {
    const act = g.duel?.active;
    return act && act.controller === player && (!a.trait || hasTrait(act, a.trait)) ? [act] : [];
  }
  if (kind === 'self') list = [self];
  else if (kind === 'equipped') { const h = hostOf(g, self); list = h ? [h] : []; }
  else list = g.charactersOf(player);
  // A City card at a location (Knives Out, Crabs in a Bucket): its performer must be there too.
  const at = !isCharacter(self) && self.def.type !== 'attachment' ? g.whereIs(self) : null;
  return list.filter((c) => {
    if (a.type === 'action' && g.turnPerformer && c.uuid !== g.turnPerformer) return false;
    if (c.controller !== player && !(a.type === 'forced')) return false;
    const where = g.whereIs(c);
    if (!where) return false;
    if (at && at !== 'home' && where !== at) return false;
    if (a.city && where === 'home') return false;
    if (a.home && where !== 'home') return false;
    if (a.enGarde && c.engaged) return false;
    if (a.trait && !hasTrait(c, a.trait)) return false;
    if (a.leader && c.def.type !== 'leader') return false;
    if (a.type === 'technique' && g.duel?.active !== c) return false;
    return true;
  });
}

/** How a Risk is being played when it isn't from its owner's hand (Penya, Improvising…). */
export interface PlayOpts { playFrom?: boolean; afterwards?: 'discard' | 'sink' | 'locker' }

/** Remove targets a card says can't be targeted by this ability ("Sorcerer abilities cannot target Mourad"). */
const targetable = (g: Game, ctx: Ctx, cards: CardInstance[]) => {
  const mods = modsOf(g, 'untargetable');
  return mods.length ? cards.filter((c) => !mods.some((m) => m.applies(c, ctx))) : cards;
};

/** Can this ability be announced right now? (Limit, zone, condition, performer, costs, targets.) */
export function canUse(g: Game, ctx: Ctx, opts: PlayOpts = {}): boolean {
  const a = ctx.ability;
  if (isUsed(g, ctx.self, a) || (!opts.playFrom && !inZone(g, ctx.self, a))) return false;
  if (a.type === 'action' && g.duel) return false; // Actions can't be used during a duel
  return performers(g, ctx).some((p) => {
    const t = { ...ctx, performer: p, targets: {} };
    if (a.when && !a.when(t)) return false;
    const waivable = !!a.waiver?.can(t);   // "ignore all costs"
    if (a.costs && !waivable && !a.costs.every((c) => c.can(t))) return false;
    if (a.targets && !Object.values(a.targets).every((spec) => spec.optional || targetable(g, t, spec.options(t)).length > 0)) return false;
    // Wealth cost (Risks from hand, Maneuvers). It may depend on the performer (costMod).
    const due = wealthDue(g, t, opts);
    if (due !== null && !waivable && due > handValue(g, ctx.player, ctx.self)) return false;
    return true;
  });
}

/**
 * Use an ability (the whole pipeline). Returns true if it was announced.
 * For Actions the player may still back out while choosing the performer
 * or targets: then nothing happened.
 */
export function* useAbility(g: Game, self: CardInstance, ability: Ability, player: string, ev?: Ctx['ev'], opts: PlayOpts = {}): Proc<boolean> {
  const ctx = newCtx(g, self, ability, player, ev);
  if (!canUse(g, ctx, opts)) return false;
  const me = g.player(player)!;
  const optional = ability.type === 'action' || ability.type === 'technique';

  // 2. Performer.
  const options = performers(g, ctx).filter((p) => {
    const t = { ...ctx, performer: p };
    return (!ability.when || ability.when(t)) && (!ability.costs || ability.costs.every((c) => c.can(t)));
  });
  if (options.length === 1 || options[0] === null) ctx.performer = options[0];
  else {
    const picked = yield* pickCards(g, player, `${self.def.name}: choose your performer`, options.map((c) => c!.uuid), { optional, okLabel: 'Perform' });
    if (!picked.length) return false;
    ctx.performer = options.find((c) => c!.uuid === picked[0]) ?? null;
  }

  // 3a. Targets.
  if (!(yield* chooseTargets(g, ctx, optional))) return false;

  // 1. Announce (logged now that the choices are final).
  markUsed(g, self, ability);
  if (fromHandNow(g, self, opts)) ctx.data.fromHand = true; // "a Sorcery played from your hand" (Ved'ma)
  g.addLog(`⚙ ${me.name} uses ${self.def.name}${ctx.performer && ctx.performer !== self ? ` (performer: ${ctx.performer.def.name})` : ''}: ${ability.label}.`);

  // The wealth cost (a Risk played, or a Maneuver), now that performer and targets are known.
  const due = wealthDue(g, ctx, opts) ?? 0;
  // A Risk being played (from hand, or from elsewhere): keep it aside while it resolves.
  const fromHand = self.def.type === 'risk' && (opts.playFrom || me.zones.hand.includes(self));
  const back = g.find(self.uuid)?.list;
  const undo = () => {          // the cost turned out to be unaffordable: as if nothing happened
    if (fromHand && g.limbo.includes(self)) { g.limbo.splice(g.limbo.indexOf(self), 1); (back ?? me.zones.hand).push(self); }
    unmarkUsed(g, self, ability);
    return false;
  };
  if (fromHand) {
    g.detach(self);
    g.limbo.push(self);
    if (opts.afterwards) ctx.data.afterwards = opts.afterwards;
  }
  // "You may engage your performer. If you do, ignore all costs" (Matushka's Efficiency).
  let waived = false;
  if (ability.waiver?.can(ctx) && (due > 0 || (ability.costs?.length ?? 0) > 0)
    && (yield* confirm(g, player, `${self.def.name}: ${ability.waiver.label.toLowerCase()} to ignore all costs?`))) {
    waived = yield* ability.waiver.pay(ctx);
    if (waived) g.addLog(`${self.def.name}: all costs are ignored.`);
  }
  if (due > 0 && !waived) {
    const rule = scriptFor(self.def)?.payRule;
    if (!canAfford(g, player, due, { exclude: self, rule })) { g.addLog(`${me.name} cannot pay ${due} for ${self.def.name}.`); return undo(); }
    const paid = yield* payWealth(g, player, due, self.def.name, { cancellable: false, card: self, exclude: self, rule });
    if (!paid) return undo();
  }

  // 3b. Costs.
  if (!waived) {
    for (const cost of ability.costs ?? []) {
      if (!cost.can(ctx)) { g.addLog(`${self.def.name}: the cost "${cost.label}" can no longer be paid.`); return finish(g, ctx, fromHand); }
      const ok = yield* cost.pay(ctx);
      if (!ok) return finish(g, ctx, fromHand);
    }
  }

  // 4. Targeting and announcement events (where cancels happen).
  for (const t of Object.values(ctx.targets)) {
    if (t && typeof t === 'object' && 'uuid' in t) yield* happen(g, { type: 'target', card: t, player, source: ctx }, () => {});
  }
  yield* happen(g, { type: 'ability', card: self, player, source: ctx }, () => {});

  // 5. Effects. "Repeatable": afterwards you may pay the costs again (new targets) and resolve it again.
  for (;;) {
    if (ctx.cancelled && ability.uncancellable) { ctx.cancelled = false; g.addLog(`${self.def.name} cannot be cancelled.`); }
    if (ctx.cancelled) { g.addLog(`The effects of ${self.def.name} are cancelled.`); break; }
    yield* ability.effect(ctx);
    if (!ability.repeatable || g.winner) break;
    const again = { ...ctx, targets: {} };
    if (!canRepeat(g, again)) break;
    if (!(yield* confirm(g, player, `${self.def.name}: repeat it?`, 'Repeatable: pay the costs again and resolve the effects again.', 'Repeat', 'Stop'))) break;
    ctx.targets = {};
    if (!(yield* chooseTargets(g, ctx, true))) break;
    let paid = true;
    for (const cost of ability.costs ?? []) if (!(yield* cost.pay(ctx))) { paid = false; break; }
    if (!paid) break;
    g.addLog(`⚙ ${me.name} repeats ${self.def.name}.`);
  }

  // 6. Finish.
  finish(g, ctx, fromHand);
  yield* happen(g, { type: 'abilityResolved', card: self, player, source: ctx }, () => {});
  return true;
}

const fromHandNow = (g: Game, c: CardInstance, opts: PlayOpts) => !opts.playFrom && inHand(g, c);

/** Choose the ability's targets in order. False = no legal target, or the player backed out. */
export function* chooseTargets(g: Game, ctx: Ctx, optional: boolean): Proc<boolean> {
  const { self, ability, player } = ctx;
  for (const [name, spec] of Object.entries(ability.targets ?? {})) {
    const opts = targetable(g, ctx, spec.options(ctx));
    const chooser = spec.chooser === 'opponent' ? g.opponentOf(player).id : player;
    if (!opts.length) { if (spec.optional) continue; return false; }
    // Targets that aren't on the table (a discard pile, The Locker…) are shown in the prompt itself.
    const offTable = opts.some((c) => !g.whereIs(c));
    const picked = yield* pickCards(g, chooser, `${self.def.name}: ${spec.label}`, opts.map((c) => c.uuid),
      { optional: spec.optional || (optional && chooser === player), okLabel: 'Target', reveal: offTable ? opts.map((c) => g.cardView(c)) : undefined });
    if (!picked.length) { if (spec.optional) continue; return false; }
    ctx.targets[name] = opts.find((c) => c.uuid === picked[0]);
  }
  return true;
}

/** Could a Repeatable ability go again (costs payable, targets available)? */
function canRepeat(g: Game, ctx: Ctx): boolean {
  const a = ctx.ability;
  if (a.when && !a.when(ctx)) return false;
  if (a.costs && !a.costs.every((c) => c.can(ctx))) return false;
  return !a.targets || Object.values(a.targets).every((spec) => spec.optional || targetable(g, ctx, spec.options(ctx)).length > 0);
}

function unmarkUsed(g: Game, c: CardInstance, a: Ability) { g.usedDay.delete(useKey(c, a)); g.usedDuel.delete(useKey(c, a)); }

function finish(g: Game, ctx: Ctx, fromHand: boolean): boolean {
  if (fromHand && g.limbo.includes(ctx.self)) {
    g.limbo.splice(g.limbo.indexOf(ctx.self), 1);
    const owner = g.player(ctx.self.owner)!;
    if (ctx.data.afterwards === 'locker') { owner.zones.locker.push(ctx.self); g.addLog(`${ctx.self.def.name} goes to The Locker.`); }
    else if (ctx.data.afterwards === 'sink') { owner.zones.factionDeck.push(ctx.self); g.addLog(`${ctx.self.def.name} sinks to the bottom of ${owner.name}'s deck.`); }
    else if (!ctx.data.keepRisk) owner.zones.discard.push(ctx.self);
  }
  return true;
}

/**
 * Pay a wealth cost by discarding cards from hand (Wealth cards count 2
 * and go to The Locker). For Negotiable cards, characters at the location
 * may parley: engage to reduce the cost by their Influence.
 * Returns false if the player cancels (only when `cancellable`).
 */
export interface PayOpts {
  exclude?: CardInstance;
  negotiableAt?: LocationId | null;
  cancellable?: boolean;
  card?: CardInstance;              // what is being paid for (for "while paying for a Sorcery…")
  parleyEngaged?: CardInstance[];   // these may parley even while engaged (Kaspar Dietrich)
  parleyFree?: boolean;             // "They may parley without engaging" (Silver Tongue)
  rule?: PayRule;                   // which cards may be spent / count as Wealth (Bravos, Panacea)
}

/** Characters who may parley for `card` at a location, and how much each takes off. */
export function parleyers(g: Game, player: string, opts: PayOpts): { c: CardInstance; value: number }[] {
  if (!opts.negotiableAt) return [];
  const mods = modsOf(g, 'parley');
  return g.location(opts.negotiableAt)!.cards
    .filter((c) => c.controller === player && isCharacter(c) && !isMercenary(c))
    .filter((c) => !c.engaged || opts.parleyEngaged?.includes(c) || mods.some((m) => m.whileEngaged && m.applies(c, opts.card)))
    .map((c) => ({ c, value: stat(c, 'influence') + mods.filter((m) => m.n && m.applies(c, opts.card)).reduce((s, m) => s + m.n!, 0) }));
}

export function* payWealth(g: Game, player: string, amount: number, forName: string, opts: PayOpts = {}): Proc<boolean> {
  const me = g.player(player)!;
  let remaining = amount;
  let extraWealth: { test: (c: CardInstance) => boolean; max: number } | undefined;
  // Paying is an event: "While paying for a non-character card • It has −1 cost" (Yevgeni) reacts here.
  if (remaining > 0) {
    const ev = { type: 'payCost' as const, card: opts.card, player, amount: remaining, data: {} as { wealth?: { test: (c: CardInstance) => boolean; max: number } } };
    yield* happen(g, ev, () => {});
    // "One of your attachments discarded this way gains Wealth" (Grand Merchant Anghos).
    if (ev.data.wealth) extraWealth = ev.data.wealth;
    if (ev.amount !== remaining) g.addLog(`The cost of ${forName} is now ${Math.max(0, ev.amount)}.`);
    remaining = Math.max(0, ev.amount);
  }
  const worth = (c: CardInstance) => valueOf(c, opts.rule);
  /** Value of a set of cards, counting at most `extraWealth.max` of the cards it names as Wealth. */
  const total = (cards: CardInstance[]) => {
    let bonus = 0;
    return cards.reduce((s, c) => {
      const base = worth(c);
      if (base === 1 && extraWealth?.test(c) && bonus < extraWealth.max) { bonus++; return s + 2; }
      return s + base;
    }, 0);
  };
  while (remaining > 0) {
    const hand = me.zones.hand.filter((c) => c !== opts.exclude && (opts.rule?.spendable?.(c) ?? true));
    const parley = parleyers(g, player, opts);
    const cancellable = opts.cancellable ?? true;
    const need = remaining;
    const a = yield* ask({
      player,
      title: `Pay ${remaining} wealth for ${forName}`,
      text: 'Select cards from your hand to discard. Each is worth 1; <b>Wealth</b> cards are worth 2 and go to The Locker.'
        + (parley.length ? '<br>Negotiable: you may <b>parley</b>: engage a non-Mercenary character here to reduce the cost by their Influence.' : ''),
      select: { uuids: hand.map((c) => c.uuid), min: 0, max: hand.length },
      buttons: [
        { id: 'pay', label: 'Pay', primary: true },
        ...parley.map(({ c, value }) => ({ id: `parley:${c.uuid}`, label: `Parley: ${c.engaged || opts.parleyFree ? '' : 'engage '}${c.def.name} (−${value})` })),
        ...(cancellable ? [{ id: 'cancel', label: 'Cancel' }] : []),
      ],
      waiting: `Waiting for ${me.name} to pay a cost`,
      validate: ({ choice, uuids }) => {
        if (choice === 'cancel') return cancellable ? null : 'This cost must be paid';
        if (choice.startsWith('parley:')) return parley.some(({ c }) => `parley:${c.uuid}` === choice) ? null : 'That character cannot parley';
        const chosen = hand.filter((c) => uuids.includes(c.uuid));
        const value = total(chosen);
        if (value < need) return `Not enough: you selected ${value}, the cost is ${need}`;
        if (chosen.some((c) => total(chosen.filter((x) => x !== c)) >= need)) return 'You selected more cards than you need';
        return null;
      },
    });
    if (a.choice === 'cancel') { g.addLog(`${me.name} changes their mind.`); return false; }
    if (a.choice.startsWith('parley:')) {
      const { c, value } = parley.find((x) => `parley:${x.c.uuid}` === a.choice)!;
      if (!opts.parleyFree) c.engaged = true; // engaging to parley is part of paying, not an effect
      remaining = Math.max(0, remaining - value);
      g.addLog(`${c.def.name} parleys: the cost drops to ${remaining}.`);
      continue;
    }
    const chosen = hand.filter((c) => a.uuids.includes(c.uuid));
    let bonus = 0;
    for (const c of chosen) {
      const asWealth = worth(c) === 2 || (!!extraWealth?.test(c) && bonus++ < extraWealth.max);
      if (asWealth) g.toLocker(c); else g.discard(c);
    }
    g.addLog(`${me.name} pays ${remaining} by discarding ${chosen.map((c) => c.def.name).join(', ')}.`);
    remaining = 0;
  }
  return true;
}

/** Can the player afford `amount` (hand value + possible parley)? */
export function canAfford(g: Game, player: string, amount: number, opts: PayOpts = {}) {
  const hand = handValue(g, player, opts.exclude, opts.rule);
  const parley = parleyers(g, player, opts).reduce((s, p) => s + p.value, 0);
  return hand + parley >= amount;
}
