// ─────────────────────────────────────────────────────────────
// Leaders: in play in every game, from the first turn to the last.
// Registered with kind 'leader', because each Leader shares its name
// with a character card that has different text.
// Each script quotes the card's text above it.
// ─────────────────────────────────────────────────────────────
import { register } from '../engine/registry.ts';
import { collectRenown, draw, enGarde, engage, move, moveRenown, recruit, search, sink, wound } from '../engine/effects.ts';
import { hasTrait, addLasting } from '../engine/modifiers.ts';
import { payWealth, costOf } from '../engine/abilities.ts';
import { confirm } from '../engine/proc.ts';
import { challenge, adversaryOf, swapParticipant } from '../rules/duel.ts';
import { crewCap } from '../rules/flow.ts';
import { isCharacter, isLeader, isMercenary, hasKeyword, type CardInstance } from '../rules/stats.ts';
import {
  adjacentCity, charactersAt, cityLocations, engageSelf, mineAt, opposing, opposingCharacter, pickLocation, pickOne, pickOption, target,
} from './dsl.ts';
import { boostPlayed } from './neutral.ts';
import type { Ctx } from '../engine/types.ts';
import type { LocationId } from '../../shared/types.ts';

const here = (ctx: Ctx) => ctx.g.whereIs(ctx.self);
const isCity = (w: string | null | undefined): w is LocationId => !!w && w !== 'home';

// Angeline Dèmone
// After Angeline moves to a City location, wound an engaged character opposing her.
// Technique: +1 [rip]
// Gambling Technique: Move both participants to any City location. (The duel continues)
register('Angeline Dèmone', {
  abilities: [
    {
      type: 'forced', label: 'wound an engaged character opposing her', on: { event: 'move', moment: 'after' },
      when: (ctx) => ctx.ev?.card === ctx.self && isCity(ctx.ev.to) && opposing(ctx.g, ctx.self).some((c) => c.engaged),
      *effect(ctx) {
        const c = yield* pickOne(ctx, opposing(ctx.g, ctx.self).filter((x) => x.engaged), 'Angeline Dèmone: wound an engaged character opposing her');
        if (c) yield* wound(ctx.g, c, 1, ctx, 'Angeline Dèmone');
      },
    },
    { type: 'technique', label: '+1 Riposte', *effect(ctx) { boostPlayed(ctx, { riposte: 1 }); } },
    {
      type: 'technique', gambling: true, label: 'move both participants to any City location',
      *effect(ctx) {
        const d = ctx.g.duel; if (!d) return;
        const to = yield* pickLocation(ctx, cityLocations(ctx.g).filter((l) => l !== here(ctx)), 'Angeline Dèmone: move both participants where?');
        if (!to) return;
        for (const c of [d.challenger, d.target]) yield* move(ctx.g, c, to, ctx);
      },
    },
  ],
}, 'leader');

// Cesca del Rosso
// At the end of Dawn, draw five cards.
// City Reaction: After Cesca performs a Sorcerer ability • Wound an opposing character.
// City Action: Target an opposing non-Leader • Move a wound from your Strega at this location to that character.
const woundedStrega = (ctx: Ctx) => mineAt(ctx.g, ctx.player, here(ctx)).filter((c) => hasTrait(c, 'Strega') && c.wounds > 0);
register('Cesca del Rosso', {
  abilities: [
    {
      type: 'forced', performer: 'none', label: 'draw five cards', on: { event: 'phaseEnd', moment: 'after' },
      when: (ctx) => ctx.ev?.phase === 'dawn',
      *effect(ctx) { yield* draw(ctx.g, ctx.player, 5, ctx); },
    },
    {
      type: 'reaction', city: true, label: 'wound an opposing character', on: { event: 'abilityResolved', moment: 'after' },
      when: (ctx) => ctx.ev?.source?.performer === ctx.self && ctx.ev.source.ability.trait === 'Sorcerer',
      targets: { foe: opposingCharacter() },
      *effect(ctx) { yield* wound(ctx.g, ctx.targets.foe, 1, ctx, 'Cesca del Rosso'); },
    },
    {
      type: 'action', city: true, label: 'move a wound from your Strega to an opposing non-Leader',
      when: (ctx) => woundedStrega(ctx).length > 0,
      targets: { foe: opposingCharacter((_ctx, c) => !isLeader(c), 'target an opposing non-Leader') },
      *effect(ctx) {
        const s = yield* pickOne(ctx, woundedStrega(ctx), 'Cesca del Rosso: move a wound from which Strega?');
        if (!s) return;
        s.wounds--; ctx.g.addLog(`A wound moves from ${s.def.name}…`);
        yield* wound(ctx.g, ctx.targets.foe, 1, ctx, 'Cesca del Rosso');
      },
    },
  ],
}, 'leader');

// Daniella Dietrich
// While using your abilities, characters opposing Daniella may be considered Sorcerers.
// Reaction: While paying for a Faith or Sorcery card • It has -1 cost.
// Technique: Wound Daniella • Swap her with your Hunter or Zealot at this location.
const swapCandidates = (ctx: Ctx) => mineAt(ctx.g, ctx.player, here(ctx)).filter((c) => c !== ctx.self && (hasTrait(c, 'Hunter') || hasTrait(c, 'Zealot')));
register('Daniella Dietrich', {
  constant: (g, self) => [{ kind: 'traitFor', trait: 'Sorcerer', applies: (c, user) => user === self.controller && opposing(g, self).includes(c) }],
  abilities: [
    {
      type: 'reaction', performer: 'none', label: '−1 cost', on: { event: 'payCost', moment: 'before' },
      when: (ctx) => ctx.ev?.player === ctx.player && !!ctx.ev.card && ['Faith', 'Sorcery'].some((t) => hasTrait(ctx.ev!.card!, t)) && (ctx.ev.amount ?? 0) > 0,
      *effect(ctx) { ctx.ev!.amount = (ctx.ev!.amount ?? 0) - 1; },
    },
    {
      type: 'technique', label: 'wound Daniella: swap her with your Hunter or Zealot here',
      costs: [{ label: 'Wound Daniella', can: () => true, *pay(ctx) { yield* wound(ctx.g, ctx.self, 1, ctx, 'Daniella Dietrich'); return true; } }],
      when: (ctx) => swapCandidates(ctx).length > 0,
      *effect(ctx) {
        const c = yield* pickOne(ctx, swapCandidates(ctx), 'Daniella Dietrich: swap with whom?');
        if (c && ctx.g.duel) swapParticipant(ctx.g, ctx.g.duel, ctx.self, c);
      },
    },
  ],
}, 'leader');

// Don Constanzo Scarpa
// During setup, reveal a Red Hand Thug from your deck and put it into your hand.
// During pressures, if you control a Thug at that location, add +1.
// Reaction: Before the end of the Day • Target character at Constanzo's location loses Brute. (After moving Home during Dusk.)
register('Don Constanzo Scarpa', {
  constant: (g, self) => [{
    kind: 'pressureBonus', n: 1,
    // +1 once per pressure: counted on the first Thug you control there.
    applies: (c) => c.controller === self.controller && c === mineAt(g, self.controller!, g.whereIs(c)).find((x) => hasTrait(x, 'Thug')),
  }],
  abilities: [
    {
      type: 'forced', performer: 'none', label: 'reveal a Red Hand Thug from your deck', on: { event: 'setup', moment: 'after' },
      when: (ctx) => ctx.ev?.player === ctx.player,
      *effect(ctx) {
        const g = ctx.g;
        const t = yield* search(g, ctx.player, (c) => hasTrait(c, 'Thug') && hasTrait(c, 'Red Hand'), 'Don Constanzo Scarpa: reveal a Red Hand Thug', ctx);
        if (t) { g.relocate(t, g.player(ctx.player)!.zones.hand); g.addLog(`${g.player(ctx.player)!.name} reveals ${t.def.name} and puts it into their hand.`); }
      },
    },
    {
      type: 'reaction', label: 'a character here loses Brute (stays tonight)', on: { event: 'endOfDay', moment: 'after' },
      targets: { who: target('target a character at his location', (ctx) => (here(ctx) === 'home' ? ctx.g.player(ctx.player)!.zones.home : charactersAt(ctx.g, here(ctx))).filter((c) => isCharacter(c) && hasKeyword(c.def, 'Brute'))) },
      *effect(ctx) {
        const c = ctx.targets.who as CardInstance;
        addLasting(ctx.g, { kind: 'cannot', what: 'discardAtDusk', applies: (x) => x === c }, 'day', ctx.self.def.name);
        ctx.g.addLog(`${c.def.name} loses Brute: they are not discarded tonight.`);
      },
    },
  ],
}, 'leader');

// Ekaterina Ilyanava
// After Ekaterina's location is claimed, she may move to a different City location.
// When an opponent collects Renown from this location, they collect one fewer. (Remaining Renown stays).
// Technique: +1 [Parry]. You may engage an Artifact equipped to Ekaterina for +2[Parry] instead.
register('Ekaterina Ilyanava', {
  constant: (g, self) => [{ kind: 'collect', n: -1, applies: (loc, player) => g.whereIs(self) === loc && player !== self.controller }],
  abilities: [
    {
      type: 'forced', label: 'she may move to a different City location', on: { event: 'claim', moment: 'after' },
      when: (ctx) => isCity(here(ctx)) && ctx.ev?.location === here(ctx),
      *effect(ctx) {
        const options = cityLocations(ctx.g).filter((l) => l !== here(ctx));
        const pick = yield* pickOption(ctx, 'Ekaterina Ilyanava: move to a different City location?', [{ id: 'stay', label: 'Stay' }, ...options.map((l) => ({ id: l, label: ctx.g.location(l)!.name }))]);
        if (pick !== 'stay') yield* move(ctx.g, ctx.self, pick as LocationId, ctx);
      },
    },
    {
      type: 'technique', label: '+1 Parry (or engage an Artifact for +2)',
      *effect(ctx) {
        const art = ctx.self.attachments.filter((a) => hasTrait(a, 'Artifact') && !a.engaged);
        if (art.length && (yield* confirm(ctx.g, ctx.player, 'Ekaterina: engage an Artifact for +2 Parry instead?'))) {
          const a = yield* pickOne(ctx, art, 'Engage which Artifact?');
          if (a && (yield* engage(ctx.g, a, ctx))) { boostPlayed(ctx, { parry: 2 }); return; }
        }
        boostPlayed(ctx, { parry: 1 });
      },
    },
  ],
}, 'leader');

// Kaspar Dietrich
// When Kaspar parleys, he gains +2 [Inf].
// City Action: Engage Kaspar • Reveal cards from the City Deck until you find a Mercenary. Kaspar may recruit it and
// can parley even while engaged. Sink the rest.
register('Kaspar Dietrich', {
  constant: (_g, self) => [{ kind: 'parley', n: 2, applies: (c) => c === self }],
  abilities: [{
    type: 'action', city: true, label: 'reveal City cards until a Mercenary; he may recruit it', costs: [engageSelf],
    *effect(ctx) {
      const g = ctx.g, w = here(ctx);
      if (!isCity(w)) return;
      const shown: CardInstance[] = [];
      let merc: CardInstance | null = null;
      while (g.cityDeck.length && !merc) {
        const c = g.cityDeck.shift()!;
        if (isCharacter(c) && isMercenary(c)) merc = c; else shown.push(c);
      }
      g.addLog(`Kaspar reveals ${[...shown, ...(merc ? [merc] : [])].map((c) => c.def.name).join(', ') || 'nothing'} from the City Deck.`);
      for (const c of shown) g.cityDeck.push(c);
      if (!merc) return;
      g.location(w)!.cards.push(merc); // it is available here while Kaspar decides
      const cost = costOf(g, merc, ctx.player);
      const want = yield* confirm(g, ctx.player, `Kaspar Dietrich: recruit ${merc.def.name} (cost ${cost})?`, 'Kaspar may parley even while engaged.');
      const paid = want && (yield* payWealth(g, ctx.player, cost, merc.def.name, {
        negotiableAt: hasKeyword(merc.def, 'Negotiable') ? w : null, card: merc, parleyEngaged: [ctx.self],
      }));
      if (paid) { yield* recruit(g, merc, ctx.player, ctx); yield* crewCap(g, ctx.player); }
      else { sink(g, merc); g.addLog(`${merc.def.name} sinks to the bottom of the City Deck.`); }
    },
  }],
}, 'leader');

// Odette Dubois d'Arrent
// When Odette is challenged, if you have an en garde Musketeer at this location, they may intervene without engaging.
// City Action: Move your adjacent Duelist to this location.
// Reaction: When a challenge is accepted at this location • Move an adjacent Renown to this location.
const adjacentDuelists = (ctx: Ctx) => {
  const w = here(ctx);
  return isCity(w) ? ctx.g.charactersOf(ctx.player).filter((c) => c !== ctx.self && hasTrait(c, 'Duelist') && [...adjacentCity(w), 'home'].includes(ctx.g.whereIs(c) as string)) : [];
};
register("Odette Dubois d'Arrent", {
  constant: (_g, self) => [{ kind: 'intervene', free: true, applies: (c, d) => d.target === self && hasTrait(c, 'Musketeer') && !c.engaged }],
  abilities: [
    {
      type: 'action', city: true, label: 'move your adjacent Duelist here', when: (ctx) => adjacentDuelists(ctx).length > 0,
      *effect(ctx) {
        const c = yield* pickOne(ctx, adjacentDuelists(ctx), "Odette: move which Duelist?");
        if (c) yield* move(ctx.g, c, here(ctx)!, ctx);
      },
    },
    {
      type: 'reaction', label: 'move an adjacent Renown here', on: { event: 'accept', moment: 'after' },
      when: (ctx) => isCity(here(ctx)) && ctx.g.whereIs(ctx.ev!.card!) === here(ctx) && adjacentCity(here(ctx)).some((l) => l !== here(ctx) && ctx.g.location(l)!.renown > 0),
      *effect(ctx) {
        const w = here(ctx) as LocationId;
        const from = yield* pickLocation(ctx, adjacentCity(w).filter((l) => l !== w && ctx.g.location(l)!.renown > 0), 'Odette: move a Renown from where?');
        if (isCity(from)) yield* moveRenown(ctx.g, from, w, 1, ctx);
      },
    },
  ],
}, 'leader');

// Sanjay
// Sanjay's gambled combat cards have +1[rip].
// Reaction: When Sanjay's challenge is refused • Collect a Renown from his location.
// City Action: Target an opposing character • If their controller has fewer cards in hand than you, Sanjay issues an [Inf] challenge to that character.
const handSize = (ctx: Ctx, player: string | null) => (player ? ctx.g.player(player)!.zones.hand.length : 0);
register('Sanjay', {
  constant: (_g, self) => [{ kind: 'combat', riposte: 1, applies: (p, card, d) => p === self && d.gambled.includes(card.uuid) }],
  abilities: [
    {
      type: 'reaction', label: 'collect a Renown from his location', on: { event: 'refuse', moment: 'after' },
      when: (ctx) => ctx.ev?.data?.challenger === ctx.self && isCity(here(ctx)) && ctx.g.location(here(ctx) as LocationId)!.renown > 0,
      *effect(ctx) { yield* collectRenown(ctx.g, ctx.player, here(ctx) as LocationId, 1, ctx); },
    },
    {
      type: 'action', city: true, label: 'issue an Influence challenge (they have fewer cards)',
      targets: { foe: opposingCharacter((ctx, c) => handSize(ctx, c.controller) < handSize(ctx, ctx.player)) },
      *effect(ctx) {
        // Checked again on resolution: playing this card does not change hand sizes, but other effects might have.
        if (handSize(ctx, ctx.targets.foe.controller) < handSize(ctx, ctx.player)) yield* challenge(ctx.g, ctx.self, ctx.targets.foe, 'influence', ctx);
        else ctx.g.addLog('Their controller no longer has fewer cards: no challenge.');
      },
    },
  ],
}, 'leader');

// Soline el Gato
// Your adversaries at Soline's location have -1 [Fin].
// City Reaction: After an Action resolves • Move Soline to an adjacent City location.
register('Soline el Gato', {
  constant: (g, self) => [{
    kind: 'stat', stat: 'finesse', n: -1,
    applies: (c) => {
      const d = g.duel;
      if (!d || (c !== d.challenger && c !== d.target)) return false;
      return adversaryOf(d, c).controller === self.controller && g.whereIs(c) === g.whereIs(self) && isCity(g.whereIs(self));
    },
  }],
  abilities: [{
    type: 'reaction', city: true, label: 'move Soline to an adjacent City location', on: { event: 'actionResolved', moment: 'after' },
    *effect(ctx) {
      const to = yield* pickLocation(ctx, adjacentCity(here(ctx)).filter((l) => l !== here(ctx)), 'Soline el Gato: move where?');
      if (to) yield* move(ctx.g, ctx.self, to, ctx);
    },
  }],
}, 'leader');

// Yevgeni
// When Yevgeni plays a combat card, it gains +1[Thrust].
// Reaction: After Yevgeni's challenge is refused • En garde him.
// Reaction: While paying for a non-character card • It has -1 cost.
register('Yevgeni', {
  constant: (_g, self) => [{ kind: 'combat', thrust: 1, applies: (p) => p === self }],
  abilities: [
    {
      type: 'reaction', label: 'en garde him', on: { event: 'refuse', moment: 'after' },
      when: (ctx) => ctx.ev?.data?.challenger === ctx.self && ctx.self.engaged,
      *effect(ctx) { yield* enGarde(ctx.g, ctx.self, ctx); },
    },
    {
      type: 'reaction', performer: 'none', label: '−1 cost', on: { event: 'payCost', moment: 'before' },
      when: (ctx) => ctx.ev?.player === ctx.player && !!ctx.ev.card && !isCharacter(ctx.ev.card) && (ctx.ev.amount ?? 0) > 0,
      *effect(ctx) { ctx.ev!.amount = (ctx.ev!.amount ?? 0) - 1; },
    },
  ],
}, 'leader');


