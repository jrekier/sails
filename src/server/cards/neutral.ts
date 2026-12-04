// ─────────────────────────────────────────────────────────────
// Neutral cards, most-played first (SailsDB public decks, Nov 2026).
// Each script quotes the card's text above it.
// ─────────────────────────────────────────────────────────────
import { register } from '../engine/registry.ts';
import {
  addCityCard, addRenown, destroy, discardFromHand, draw, enGarde, engage, move, moveRenown, wound,
} from '../engine/effects.ts';
import { hasTrait } from '../engine/modifiers.ts';
import { hostOf } from '../engine/abilities.ts';
import { pickCards } from '../engine/proc.ts';
import { adversaryOf } from '../rules/duel.ts';
import { isLeader, isMercenary, stat, type CardInstance } from '../rules/stats.ts';
import {
  adjacentCity, charactersAt, cityLocations, discardCards, opposingCharacter, pickLocation, pickOption, target, woundPerformer,
} from './dsl.ts';
import type { Ability, Cost, Ctx } from '../engine/types.ts';
import type { LocationId } from '../../shared/types.ts';

const leaderHas = (ctx: { g: Ctx['g'] }, player: string, ...traits: string[]) => {
  const l = ctx.g.leaderOf(player);
  return !!l && traits.some((t) => hasTrait(l, t));
};

/** Every character in play (City locations and Homes). */
const allCharacters = (g: Ctx['g']) => g.players.flatMap((p) => g.charactersOf(p.id));

/** "Maneuver: +N [Riposte]" etc. */
export const boostPlayed = (ctx: Ctx, v: Partial<Record<'riposte' | 'parry' | 'thrust', number>>) => {
  const p = ctx.g.duel?.played;
  if (!p) return;
  for (const [k, n] of Object.entries(v) as ['riposte' | 'parry' | 'thrust', number][]) p[k] = Math.max(0, p[k] + n);
  ctx.g.addLog(`${ctx.self.def.name}: ${Object.entries(v).map(([k, n]) => `${n >= 0 ? '+' : ''}${n} ${k[0].toUpperCase()}${k.slice(1)}`).join(', ')}.`);
};

/** "When your round ends, move your participant to an adjacent City location." (Hidden Corridors, Regroup) */
export const moveAtRoundEnd: Ability = {
  type: 'maneuver', label: 'when your round ends, move your participant to an adjacent City location',
  *effect(ctx) {
    const d = ctx.g.duel, c = ctx.performer;
    if (!d || !c) return;
    d.atRoundEnd.push(function* (g) {
      const to = yield* pickLocation(ctx, adjacentCity(g.whereIs(c)).filter((l) => l !== g.whereIs(c)), `${ctx.self.def.name}: move ${c.def.name} where?`);
      if (to) yield* move(g, c, to, ctx);
    });
  },
};

// Uppman's Jacket (attachment, Attire, +1 Influence)
// Action: Discard a card • Draw a card.
register("Uppman's Jacket", {
  abilities: [{ type: 'action', label: 'discard a card to draw a card', costs: [discardCards(1)], *effect(ctx) { yield* draw(ctx.g, ctx.player, 1, ctx); } }],
});

// Pull (risk, Sorcery)
// Sorcerer City Action: Wound your performer unless they are a Strega • Move target character to your performer's location.
const woundUnlessStrega: Cost = {
  label: 'Wound your performer unless they are a Strega',
  can: (ctx) => !!ctx.performer,
  *pay(ctx) { if (!hasTrait(ctx.performer!, 'Strega')) yield* wound(ctx.g, ctx.performer!, 1, ctx, 'Pull'); return true; },
};
register('Pull', {
  abilities: [{
    type: 'action', city: true, trait: 'Sorcerer', label: "move a character to your performer's location", costs: [woundUnlessStrega],
    targets: { who: target('target a character', (ctx) => allCharacters(ctx.g).filter((c) => ctx.g.whereIs(c) !== ctx.g.whereIs(ctx.performer!))) },
    *effect(ctx) {
      const to = ctx.performer && ctx.g.whereIs(ctx.performer);
      if (to) yield* move(ctx.g, ctx.targets.who, to, ctx);
    },
  }],
});

// Bleed Out (risk, Villainous)
// While your Leader is a Villain, this card has -1 cost.
// Action: Target a wounded non-Leader character in a City location • Wound them.
register('Bleed Out', {
  costMod: (g, _self, player) => (leaderHas({ g }, player, 'Villain') ? -1 : 0),
  abilities: [{
    type: 'action', label: 'wound a wounded non-Leader character',
    targets: { who: target('target a wounded non-Leader character in a City location', (ctx) => allCharacters(ctx.g).filter((c) => c.wounds > 0 && !isLeader(c) && ctx.g.whereIs(c) !== 'home')) },
    *effect(ctx) { yield* wound(ctx.g, ctx.targets.who, 1, ctx, 'Bleed Out'); },
  }],
});

// Not Today (risk)
// Forced: When your round ends • Wound your participant and move them Home engaged.
register('Not Today', {
  abilities: [{
    type: 'forced', performer: 'none', label: 'wound your participant and move them Home engaged', on: { event: 'roundEnd', moment: 'after' },
    when: (ctx) => ctx.g.duel?.played?.uuid === ctx.self.uuid && ctx.ev?.card?.controller === ctx.self.controller,
    *effect(ctx) {
      const c = ctx.ev!.card!;
      yield* wound(ctx.g, c, 1, ctx, 'Not Today');
      if (ctx.g.whereIs(c) && (yield* move(ctx.g, c, 'home', ctx))) yield* engage(ctx.g, c, ctx);
    },
  }],
});

// Appealing to the People (risk)
// While your Leader is a Hero or a Diplomat, this card has -1 cost.
// City Action: En garde your performer at a location you control.
register('Appealing to the People', {
  costMod: (g, _self, player) => (leaderHas({ g }, player, 'Hero', 'Diplomat') ? -1 : 0),
  abilities: [{
    type: 'action', city: true, label: 'en garde your performer at a location you control',
    when: (ctx) => { const w = ctx.performer && ctx.g.whereIs(ctx.performer); return !!w && w !== 'home' && ctx.g.location(w)!.controller === ctx.player; },
    *effect(ctx) { if (ctx.performer) yield* enGarde(ctx.g, ctx.performer, ctx); },
  }],
});

// Until Morale Improves (scheme)
// Add a Renown to any location or move a Renown to an adjacent location.
// City Action: Wound your performer • En garde target character at this location.
// City Action: Wound your performer • Engage target character at this location.
const atPerformersLocation = (label: string) => target(label, (ctx) => charactersAt(ctx.g, ctx.performer && ctx.g.whereIs(ctx.performer)));
register('Until Morale Improves', {
  *scheme(ctx) {
    const g = ctx.g;
    const withRenown = g.locations.filter((l) => l.renown > 0).map((l) => l.id);
    const mode = withRenown.length ? yield* pickOption(ctx, 'Until Morale Improves', [{ id: 'add', label: 'Add a Renown to any location' }, { id: 'move', label: 'Move a Renown to an adjacent location' }]) : 'add';
    if (mode === 'add') {
      const w = yield* pickLocation(ctx, cityLocations(g), 'Add a Renown where?');
      if (w && w !== 'home') yield* addRenown(g, w, 1, ctx);
      return;
    }
    const from = (yield* pickLocation(ctx, withRenown, 'Move a Renown from where?')) as LocationId;
    const to = (yield* pickLocation(ctx, adjacentCity(from), 'Move it to which adjacent location?')) as LocationId;
    if (from && to) yield* moveRenown(g, from, to, 1, ctx);
  },
  abilities: [
    { type: 'action', city: true, label: 'wound your performer: en garde a character here', costs: [woundPerformer], targets: { who: atPerformersLocation('target a character at this location') }, *effect(ctx) { yield* enGarde(ctx.g, ctx.targets.who, ctx); } },
    { type: 'action', city: true, label: 'wound your performer: engage a character here', costs: [woundPerformer], targets: { who: atPerformersLocation('target a character at this location') }, *effect(ctx) { yield* engage(ctx.g, ctx.targets.who, ctx); } },
  ],
});

// Hidden Corridors (risk, Flourish)
// City Action: Move your performing character to a location that is not adjacent to this one.
// Maneuver: When your round ends, move your participant to an adjacent City location.
const notAdjacent = (w: string | null): LocationId[] => (w === 'docks' ? ['bazaar'] : w === 'bazaar' ? ['docks'] : []);
register('Hidden Corridors', {
  abilities: [
    {
      type: 'action', city: true, label: 'move your performer to a non-adjacent location',
      when: (ctx) => notAdjacent(ctx.performer && ctx.g.whereIs(ctx.performer)).length > 0,
      *effect(ctx) { const to = notAdjacent(ctx.g.whereIs(ctx.performer!))[0]; if (to) yield* move(ctx.g, ctx.performer!, to, ctx); },
    },
    moveAtRoundEnd,
  ],
});

// Opulence (risk, Wealth)
// Action: Discard your hand • Draw a card.
register('Opulence', {
  abilities: [{
    type: 'action', label: 'discard your hand, draw a card',
    costs: [{
      label: 'Discard your hand', can: () => true,
      *pay(ctx) {
        const hand = ctx.g.player(ctx.player)!.zones.hand.filter((c) => c !== ctx.self);
        if (hand.length) yield* discardFromHand(ctx.g, ctx.player, hand.length, ctx, { random: true });
        return true;
      },
    }],
    *effect(ctx) { yield* draw(ctx.g, ctx.player, 1, ctx); },
  }],
});

// Quick Reflexes (risk, Flourish)
// Reaction: When an opponent's ability wounds your character • Ignore that wound. (The wound is not taken.)
// Maneuver: If your participant has 3 [Fin] or more • +1 [Riposte].
register('Quick Reflexes', {
  abilities: [
    {
      type: 'reaction', zone: 'hand', performer: 'none', label: 'ignore the wound', on: { event: 'wound', moment: 'before' },
      when: (ctx) => !!ctx.ev?.source && ctx.ev.source.player !== ctx.player && ctx.ev.card?.controller === ctx.player,
      *effect(ctx) { ctx.ev!.cancelled = true; ctx.g.addLog(`${ctx.ev!.card!.def.name} ignores the wound.`); },
    },
    { type: 'maneuver', label: '+1 Riposte (Finesse 3 or more)', when: (ctx) => !!ctx.performer && stat(ctx.performer, 'finesse') >= 3, *effect(ctx) { boostPlayed(ctx, { riposte: 1 }); } },
  ],
});

// Come Hither (risk)
// Action: Target a character • Move them to an adjacent City location.
register('Come Hither', {
  abilities: [{
    type: 'action', label: 'move a character to an adjacent City location',
    targets: { who: target('target a character', (ctx) => allCharacters(ctx.g)) },
    *effect(ctx) {
      const c = ctx.targets.who as CardInstance;
      const to = yield* pickLocation(ctx, adjacentCity(ctx.g.whereIs(c)).filter((l) => l !== ctx.g.whereIs(c)), `Come Hither: move ${c.def.name} where?`);
      if (to) yield* move(ctx.g, c, to, ctx);
    },
  }],
});

// Relentless (risk, Hubris)
// Reaction: When your challenge is refused, wound your challenger • Wound the refusing character.
// Reaction: When the duel would end, wound your participant • Wound your opposing adversary.
const myParticipant = (ctx: Ctx) => { const d = ctx.g.duel; return d ? [d.challenger, d.target].find((c) => c.controller === ctx.player) ?? null : null; };
register('Relentless', {
  abilities: [
    {
      type: 'reaction', zone: 'hand', performer: 'none', label: 'wound your challenger to wound the refusing character', on: { event: 'refuse', moment: 'after' },
      when: (ctx) => (ctx.ev?.data?.challenger as CardInstance | undefined)?.controller === ctx.player,
      costs: [{ label: 'Wound your challenger', can: () => true, *pay(ctx) { yield* wound(ctx.g, ctx.ev!.data!.challenger as CardInstance, 1, ctx, 'Relentless'); return true; } }],
      *effect(ctx) { yield* wound(ctx.g, ctx.ev!.card!, 1, ctx, 'Relentless'); },
    },
    {
      type: 'reaction', zone: 'hand', performer: 'none', label: 'wound your participant to wound your adversary', on: { event: 'duelEnd', moment: 'before' },
      when: (ctx) => {
        const mine = myParticipant(ctx), d = ctx.g.duel;
        return !!mine && !!d && !!ctx.g.whereIs(mine) && ctx.g.whereIs(adversaryOf(d, mine)) === ctx.g.whereIs(mine);
      },
      costs: [{ label: 'Wound your participant', can: () => true, *pay(ctx) { yield* wound(ctx.g, myParticipant(ctx)!, 1, ctx, 'Relentless'); return true; } }],
      *effect(ctx) {
        const d = (ctx.ev!.data as { duel: NonNullable<Ctx['g']['duel']> }).duel;
        const mine = [d.challenger, d.target].find((c) => c.controller === ctx.player);
        if (mine) yield* wound(ctx.g, adversaryOf(d, mine), 1, ctx, 'Relentless');
      },
    },
  ],
});

// Marooned (scheme)
// Add a Renown to [The Docks] and [The Grand Bazaar].
// City Action: Target a Mercenary opposing your performer • You may discard any number of cards. Engage or wound that character for each card discarded this way.
register('Marooned', {
  *scheme(ctx) { yield* addRenown(ctx.g, 'docks', 1, ctx); yield* addRenown(ctx.g, 'bazaar', 1, ctx); },
  abilities: [{
    type: 'action', city: true, label: 'discard cards to engage or wound a Mercenary',
    targets: { merc: opposingCharacter((_ctx, c) => isMercenary(c), 'target a Mercenary opposing your performer') },
    *effect(ctx) {
      const g = ctx.g, me = g.player(ctx.player)!;
      const merc = ctx.targets.merc as CardInstance;
      const ids = yield* pickCards(g, ctx.player, 'Marooned: discard any number of cards', me.zones.hand.map((c) => c.uuid), { min: 0, max: me.zones.hand.length, optional: true, okLabel: 'Discard' });
      const cards = me.zones.hand.filter((c) => ids.includes(c.uuid));
      for (const c of cards) g.discard(c);
      if (cards.length) g.addLog(`${me.name} discards ${cards.length} card${cards.length > 1 ? 's' : ''}.`);
      for (let i = 0; i < cards.length && g.whereIs(merc); i++) {
        const mode = merc.engaged ? 'wound' : yield* pickOption(ctx, `Marooned (${i + 1}/${cards.length}): ${merc.def.name}`, [{ id: 'wound', label: 'Wound' }, { id: 'engage', label: 'Engage' }]);
        if (mode === 'engage') yield* engage(g, merc, ctx); else yield* wound(g, merc, 1, ctx, 'Marooned');
      }
    },
  }],
});

// Matchlock Musket (attachment, Weapon, Ranged)
// City Action: Discard a card • Target character at an adjacent City location may engage. If they do not, wound them.
// (They cannot engage if they are already engaged.)
register('Matchlock Musket', {
  abilities: [{
    type: 'action', city: true, label: 'shoot a character at an adjacent location', costs: [discardCards(1)],
    targets: {
      who: target('target a character at an adjacent City location', (ctx) => {
        const w = ctx.performer && ctx.g.whereIs(ctx.performer);
        return adjacentCity(w).filter((l) => l !== w).flatMap((l) => charactersAt(ctx.g, l));
      }),
    },
    *effect(ctx) {
      const c = ctx.targets.who as CardInstance;
      let dodged = false;
      if (!c.engaged) {
        const pick = yield* pickOption(ctx, `Matchlock Musket: ${c.def.name} may engage to avoid the wound`, [{ id: 'engage', label: 'Engage' }, { id: 'wound', label: 'Take the wound' }], c.controller!);
        if (pick === 'engage') dodged = yield* engage(ctx.g, c, ctx);
      }
      if (!dodged) yield* wound(ctx.g, c, 1, ctx, 'Matchlock Musket');
    },
  }],
});

// Midnight Shipment (scheme)
// Add a Renown to [The Docks] and [The Grand Bazaar]. Then, add a City Card to [The Docks].
// City Action: If [The Docks] has no City Cards or only events • Move your performer from [The Docks] to any City location.
register('Midnight Shipment', {
  *scheme(ctx) {
    yield* addRenown(ctx.g, 'docks', 1, ctx); yield* addRenown(ctx.g, 'bazaar', 1, ctx);
    yield* addCityCard(ctx.g, 'docks', ctx);
  },
  abilities: [{
    type: 'action', city: true, label: 'move your performer from The Docks to any City location',
    when: (ctx) => ctx.performer !== null && ctx.g.whereIs(ctx.performer) === 'docks'
      && ctx.g.location('docks')!.cards.filter((c) => c.owner === null && c.controller === null).every((c) => c.def.type === 'event'),
    *effect(ctx) {
      const to = yield* pickLocation(ctx, ['forums', 'bazaar'], 'Midnight Shipment: move where?');
      if (to) yield* move(ctx.g, ctx.performer!, to, ctx);
    },
  }],
});

// Breastplate (attachment, Armor)
// Forced: During a duel, the first time the equipped character would suffer any amount of wounds • Reduce the number by one.
// Forced: When the equipped character is wounded • Destroy this card. (0 wounds is not wounded.)
register('Breastplate', {
  abilities: [
    {
      type: 'forced', performer: 'none', limit: 'duel', label: 'reduce the wounds by one', on: { event: 'wound', moment: 'before' },
      // "During a duel" starts once the challenge is accepted: not on a refusal (ruling).
      when: (ctx) => !!ctx.g.duel && ctx.g.duel.round > 0 && ctx.ev?.card === hostOf(ctx.g, ctx.self) && (ctx.ev.amount ?? 0) > 0,
      *effect(ctx) { ctx.ev!.amount = (ctx.ev!.amount ?? 0) - 1; ctx.g.addLog('Breastplate reduces the wounds by one.'); },
    },
    {
      type: 'forced', performer: 'none', label: 'destroy Breastplate', on: { event: 'wound', moment: 'after' },
      when: (ctx) => ctx.ev?.card === hostOf(ctx.g, ctx.self) && (ctx.ev.amount ?? 0) > 0,
      *effect(ctx) { yield* destroy(ctx.g, ctx.self, ctx); },
    },
  ],
});

