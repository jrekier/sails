// ─────────────────────────────────────────────────────────────
// Faction cards, most-played first (SailsDB public decks, Nov 2026).
// Each script quotes the card's text above it.
// ─────────────────────────────────────────────────────────────
import { register } from '../engine/registry.ts';
import { claim, draw, enGarde, move, wound } from '../engine/effects.ts';
import { traitsOf } from '../engine/modifiers.ts';
import { confirm } from '../engine/proc.ts';
import { challenge } from '../rules/duel.ts';
import type { CardInstance } from '../rules/stats.ts';
import { adjacentCity, cityLocations, engagePerformer, mineAt, opposingCharacter, pickLocation, pickOne, pickOption } from './dsl.ts';
import { boostPlayed, moveAtRoundEnd } from './neutral.ts';

// ── Castille ──

// Adaptable (risk, Flourish, Unique)
// Pirate City Action: If you are the first player • Claim your performer's location.
// City Action: If you are not the first player • En garde your performer.
// Maneuver: +2 [Riposte]. Then choose and gain: +2 [Parry] or +2 [Thrust].
register('Adaptable', {
  abilities: [
    {
      type: 'action', city: true, trait: 'Pirate', label: "claim your performer's location (first player)",
      when: (ctx) => ctx.g.firstPlayer === ctx.player,
      *effect(ctx) { const w = ctx.g.whereIs(ctx.performer!); if (w && w !== 'home') yield* claim(ctx.g, w, ctx.player, ctx); },
    },
    {
      type: 'action', city: true, label: 'en garde your performer (not first player)',
      when: (ctx) => ctx.g.firstPlayer !== ctx.player,
      *effect(ctx) { yield* enGarde(ctx.g, ctx.performer!, ctx); },
    },
    {
      type: 'maneuver', label: '+2 Riposte, then +2 Parry or +2 Thrust',
      *effect(ctx) {
        boostPlayed(ctx, { riposte: 2 });
        const pick = yield* pickOption(ctx, 'Adaptable: choose and gain', [{ id: 'parry', label: '+2 Parry' }, { id: 'thrust', label: '+2 Thrust' }]);
        boostPlayed(ctx, { [pick]: 2 });
      },
    },
  ],
});

// Night of Drinking (risk, Revelry)
// Reaction: non-Sorcery risk announced. Cancel it.   (SailsDB shorthand; printed: "When a non-Sorcery risk is announced • Cancel it.")
register('Night of Drinking', {
  abilities: [{
    type: 'reaction', zone: 'hand', performer: 'none', label: 'cancel that risk', on: { event: 'ability', moment: 'after' },
    when: (ctx) => {
      const src = ctx.ev?.source;
      return !!src && src.self !== ctx.self && src.self.def.type === 'risk' && !(src.self.def.traits ?? []).includes('Sorcery') && !src.cancelled;
    },
    *effect(ctx) { ctx.ev!.source!.cancelled = true; },
  }],
});

// ── Eisen ──

// Well Equipped (risk, Flourish)
// Action: En garde your equipped performer.
// Maneuver: +1 [Riposte]. If your participant is equipped with a Weapon, draw a card.
register('Well Equipped', {
  abilities: [
    {
      type: 'action', label: 'en garde your equipped performer',
      when: (ctx) => !!ctx.performer && ctx.performer.attachments.length > 0 && ctx.performer.engaged,
      *effect(ctx) { yield* enGarde(ctx.g, ctx.performer!, ctx); },
    },
    {
      type: 'maneuver', label: '+1 Riposte (draw a card if they have a Weapon)',
      *effect(ctx) {
        boostPlayed(ctx, { riposte: 1 });
        if (ctx.performer?.attachments.some((a) => traitsOf(a).includes('Weapon'))) yield* draw(ctx.g, ctx.player, 1, ctx);
      },
    },
  ],
});

// Regroup (risk, Flourish)
// City Action: Move your performer to an adjacent City location.
// Maneuver: When your round ends, move your participant to an adjacent City location.
register('Regroup', {
  abilities: [
    {
      type: 'action', city: true, label: 'move your performer to an adjacent City location',
      *effect(ctx) {
        const w = ctx.g.whereIs(ctx.performer!);
        const to = yield* pickLocation(ctx, adjacentCity(w).filter((l) => l !== w), 'Regroup: move where?');
        if (to) yield* move(ctx.g, ctx.performer!, to, ctx);
      },
    },
    moveAtRoundEnd,
  ],
});

// ── Ussura ──

// Stubborn (risk, Hubris)
// Reaction: Before your character moves • Cancel their movement. (Even during Dusk.)
register('Stubborn', {
  abilities: [{
    type: 'reaction', zone: 'hand', performer: 'none', label: 'cancel their movement', on: { event: 'move', moment: 'before' },
    when: (ctx) => ctx.ev?.card?.controller === ctx.player,
    *effect(ctx) { ctx.ev!.cancelled = true; ctx.g.addLog(`${ctx.ev!.card!.def.name} stubbornly stays put.`); },
  }],
});

// Censure (risk, Challenge)
// City Action: Engage your performer • Issue an [Inf] challenge to target opposing character. If the challenge is refused, claim your performer's location.
register('Censure', {
  abilities: [{
    type: 'action', city: true, label: 'issue an Influence challenge (claim if refused)', costs: [engagePerformer],
    targets: { foe: opposingCharacter() },
    *effect(ctx) {
      const result = yield* challenge(ctx.g, ctx.performer!, ctx.targets.foe, 'influence', ctx);
      const w = ctx.g.whereIs(ctx.performer!);
      if (result === 'refused' && w && w !== 'home') yield* claim(ctx.g, w, ctx.player, ctx);
    },
  }],
});

// ── Montaigne ──

// Blood Mark (risk, Sorcery)
// Sorcerer Action: Move your performer to any City location. Then, you may wound them. If you do, move another of
// your characters from the first location to this one.
register('Blood Mark', {
  abilities: [{
    type: 'action', trait: 'Sorcerer', label: 'move your performer to any City location',
    *effect(ctx) {
      const g = ctx.g, p = ctx.performer!;
      const from = g.whereIs(p);
      const to = yield* pickLocation(ctx, cityLocations(g).filter((l) => l !== from), 'Blood Mark: move where?');
      if (!to || !(yield* move(g, p, to, ctx))) return;
      const others = (from === 'home' ? g.charactersOf(ctx.player).filter((c) => g.whereIs(c) === 'home') : mineAt(g, ctx.player, from)).filter((c) => c !== p);
      if (!others.length || !g.whereIs(p)) return;
      if (!(yield* confirm(g, ctx.player, `Blood Mark: wound ${p.def.name} to bring another character along?`))) return;
      if (!(yield* wound(g, p, 1, ctx, 'Blood Mark'))) return;
      const c: CardInstance | null = yield* pickOne(ctx, others.filter((x) => g.whereIs(x) === from), 'Blood Mark: which character follows?');
      if (c) yield* move(g, c, to, ctx);
    },
  }],
});
