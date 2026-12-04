// ─────────────────────────────────────────────────────────────
// Approach and deck characters, most-played first (SailsDB public decks).
// Each script quotes the card's text above it. Parts not automated yet
// are listed in `manual`, and shown on the card's badge.
// ─────────────────────────────────────────────────────────────
import { register } from '../engine/registry.ts';
import {
  destroy, discardFromHand, draw, enGarde, engage, equip, heal, move, moveRenown, recruit, sink, wound,
} from '../engine/effects.ts';
import { hasTrait, hasTraitFor, traitsOf } from '../engine/modifiers.ts';
import { abilitiesOf, canAfford, canUse, newCtx, payWealth, useAbility } from '../engine/abilities.ts';
import { confirm, pickCards } from '../engine/proc.ts';
import { adversaryOf, challenge, nextRoundMod } from '../rules/duel.ts';
import { crewCap } from '../rules/flow.ts';
import { isCharacter, isLeader, isMercenary, num, stat, type CardInstance } from '../rules/stats.ts';
import {
  adjacentCity, available, charactersAt, cityLocations, discardCards, engageSelf, later, lookSinkReorder, mineAt, opposing,
  opposingCharacter, pickLocation, pickOne, pickOption, target,
} from './dsl.ts';
import { boostPlayed } from './neutral.ts';
import type { Ability, Cost, Ctx } from '../engine/types.ts';
import type { LocationId } from '../../shared/types.ts';

const here = (ctx: Ctx, c: CardInstance = ctx.self) => ctx.g.whereIs(c);
const isCity = (w: string | null | undefined): w is LocationId => !!w && w !== 'home';
const adversary = (ctx: Ctx) => (ctx.g.duel ? adversaryOf(ctx.g.duel, ctx.self) : null);
const allChars = (ctx: Ctx) => ctx.g.players.flatMap((p) => ctx.g.charactersOf(p.id));
const isSorceryAbility = (src: Ctx | null | undefined) => !!src && (src.ability.trait === 'Sorcerer' || hasTrait(src.self, 'Sorcery'));
const technique = (label: string, effect: Ability['effect'], extra: Partial<Ability> = {}): Ability => ({ type: 'technique', label, effect, ...extra });

/** "Destroy <this character> •" (Red Hand Thugs). Remembers where they were, for "that location". */
const destroySelf: Cost = {
  label: 'Destroy this character',
  can: () => true,
  *pay(ctx) { ctx.data.where = ctx.g.whereIs(ctx.self); yield* destroy(ctx.g, ctx.self, ctx); return true; },
};
/** "Wound <this character> •". */
const woundSelf: Cost = { label: 'Wound this character', can: () => true, *pay(ctx) { yield* wound(ctx.g, ctx.self, 1, ctx, ctx.self.def.name); return true; } };
/** "-N [Thrust] •" / "-N [Riposte] •": a Technique paid with the combat card's values. */
const spendValue = (k: 'riposte' | 'thrust', n: number): Cost => ({
  label: `−${n} ${k[0].toUpperCase()}${k.slice(1)}`,
  can: (ctx) => (ctx.g.duel?.played?.[k] ?? 0) >= n,
  *pay(ctx) { ctx.g.duel!.played![k] -= n; return true; },
});
const atSelf = (label: string, filter: (ctx: Ctx, c: CardInstance) => boolean = () => true) =>
  target(label, (ctx) => charactersAt(ctx.g, here(ctx)).filter((c) => c !== ctx.self && filter(ctx, c)));

// ── Red Hand Thugs (Brutes) ──────────────────────────────────

// Alcee: City Action: Destroy Alcee • Engage target character at that location.
register('Alcee', { abilities: [{ type: 'action', city: true, label: 'destroy Alcee: engage a character there', costs: [destroySelf], targets: { who: atSelf('target a character at his location', (_c, x) => !x.engaged) }, *effect(ctx) { yield* engage(ctx.g, ctx.targets.who, ctx); } }] });
// Angelo: City Action: Destroy Angelo • Draw a card.
register('Angelo', { abilities: [{ type: 'action', city: true, label: 'destroy Angelo: draw a card', costs: [destroySelf], *effect(ctx) { yield* draw(ctx.g, ctx.player, 1, ctx); } }] });
// Dante: City Action: Destroy Dante • Move target character to that location.
register('Dante', {
  abilities: [{
    type: 'action', city: true, label: 'destroy Dante: move a character to his location', costs: [destroySelf],
    targets: { who: target('target a character elsewhere', (ctx) => allChars(ctx).filter((c) => c !== ctx.self && ctx.g.whereIs(c) !== here(ctx))) },
    *effect(ctx) { if (isCity(ctx.data.where)) yield* move(ctx.g, ctx.targets.who, ctx.data.where, ctx); },
  }],
});
// Buratino: City Action: Destroy Buratino • Wound target character at that location.
register('Buratino', { abilities: [{ type: 'action', city: true, label: 'destroy Buratino: wound a character there', costs: [destroySelf], targets: { who: atSelf('target a character at his location') }, *effect(ctx) { yield* wound(ctx.g, ctx.targets.who, 1, ctx, 'Buratino'); } }] });

// Sibella Scarpa: Sorcerer City Action: Wound Sibella • Wound target opposing character.
register('Sibella Scarpa', { abilities: [{ type: 'action', city: true, trait: 'Sorcerer', label: 'wound Sibella: wound an opposing character', costs: [woundSelf], targets: { foe: opposingCharacter() }, *effect(ctx) { yield* wound(ctx.g, ctx.targets.foe, 1, ctx, 'Sibella Scarpa'); } }] });

// Philip Hase
// City Reaction: After Philip equips an attachment • Move him to an adjacent location.
// Technique: If the adversary is engaged and you control a Mercenary at this location • Wound the adversary.
register('Philip Hase', {
  abilities: [
    {
      type: 'reaction', city: true, label: 'move him to an adjacent location', on: { event: 'equip', moment: 'after' },
      when: (ctx) => (ctx.ev?.data as { host?: CardInstance } | undefined)?.host === ctx.self,
      *effect(ctx) { const to = yield* pickLocation(ctx, [...adjacentCity(here(ctx)).filter((l) => l !== here(ctx)), 'home'], 'Philip Hase: move where?'); if (to) yield* move(ctx.g, ctx.self, to, ctx); },
    },
    technique('wound the engaged adversary', function* (ctx) { yield* wound(ctx.g, adversary(ctx)!, 1, ctx, 'Philip Hase'); }, {
      when: (ctx) => !!adversary(ctx)?.engaged && mineAt(ctx.g, ctx.player, here(ctx)).some((c) => isMercenary(c)),
    }),
  ],
});

// "Prima" Rosa
// When Rosa's combat card is a Revelry, gain Lethal.
// City Action: Move target adjacent City Card to Rosa's Location.
// Reaction: After a character moves to Rosa's location • Their controller discards a card.
register('"Prima" Rosa', {
  constant: (_g, self) => [{ kind: 'combat', lethal: true, applies: (p, card) => p === self && hasTrait(card, 'Revelry') }],
  abilities: [
    {
      type: 'action', city: true, label: 'bring an adjacent City Card to her location',
      targets: { card: target('target an adjacent City Card', (ctx) => available(ctx.g, (c) => adjacentCity(here(ctx)).filter((l) => l !== here(ctx)).includes(ctx.g.whereIs(c) as LocationId))) },
      *effect(ctx) { const w = here(ctx); if (isCity(w)) { ctx.g.relocate(ctx.targets.card, ctx.g.location(w)!.cards); ctx.g.addLog(`${ctx.targets.card.def.name} comes to ${ctx.g.location(w)!.name}.`); } },
    },
    {
      type: 'reaction', label: 'their controller discards a card', on: { event: 'move', moment: 'after' },
      when: (ctx) => ctx.ev?.card !== ctx.self && isCity(here(ctx)) && ctx.ev?.to === here(ctx) && !!ctx.ev.card?.controller && ctx.g.player(ctx.ev.card.controller)!.zones.hand.length > 0,
      *effect(ctx) { yield* discardFromHand(ctx.g, ctx.ev!.card!.controller!, 1, ctx); },
    },
  ],
});

// Rosine Friese
// While Rosine is opposing a Sorcerer, she gains +1 [Inf].
// Action: Target an opposing non-Leader character with equal or lower [Inf] • Engage them. If they are a Sorcerer, move them Home.
register('Rosine Friese', {
  constant: (g, self) => [{ kind: 'stat', stat: 'influence', n: 1, applies: (c) => c === self && opposing(g, self).some((o) => hasTrait(o, 'Sorcerer')) }],
  abilities: [{
    type: 'action', label: 'engage an opposing non-Leader (Sorcerers go Home)',
    targets: { foe: opposingCharacter((ctx, c) => !isLeader(c) && stat(c, 'influence') <= stat(ctx.self, 'influence')) },
    *effect(ctx) {
      yield* engage(ctx.g, ctx.targets.foe, ctx);
      if (hasTraitFor(ctx.targets.foe, 'Sorcerer', ctx.player) && ctx.g.whereIs(ctx.targets.foe)) yield* move(ctx.g, ctx.targets.foe, 'home', ctx);
    },
  }],
});

// Léontine Giroux: Sorcerer City Action: Wound Léontine • Move target character you control from her location to another.
register('Léontine Giroux', {
  abilities: [{
    type: 'action', city: true, trait: 'Sorcerer', label: 'move one of your characters from her location', costs: [woundSelf],
    targets: { who: target('target a character you control at her location', (ctx) => mineAt(ctx.g, ctx.player, here(ctx)).filter((c) => c !== ctx.self)) },
    *effect(ctx) {
      const to = yield* pickLocation(ctx, [...cityLocations(ctx.g).filter((l) => l !== here(ctx, ctx.targets.who)), 'home'], 'Léontine Giroux: move them where?');
      if (to) yield* move(ctx.g, ctx.targets.who, to, ctx);
    },
  }],
});

// Andriana Dondolo
// Sorcerer Reaction: When target opposing non-Sorcerer intervenes or refuses a challenge • Wound them.
// Sorcerer City Action: Discard a Sorcery and engage Andriana • Move target enemy non-Leader at a City location to Andriana's location.
// Then, she issues them a [Com] challenge.
register('Andriana Dondolo', {
  abilities: [
    {
      type: 'reaction', trait: 'Sorcerer', label: 'wound them', on: [{ event: 'intervene', moment: 'after' }, { event: 'refuse', moment: 'after' }],
      when: (ctx) => { const c = ctx.ev!.card!; return opposing(ctx.g, ctx.self).includes(c) && !hasTraitFor(c, 'Sorcerer', ctx.player); },
      *effect(ctx) { yield* wound(ctx.g, ctx.ev!.card!, 1, ctx, 'Andriana Dondolo'); },
    },
    {
      type: 'action', city: true, trait: 'Sorcerer', label: 'pull an enemy here and challenge them',
      costs: [
        { label: 'Discard a Sorcery', can: (ctx) => ctx.g.player(ctx.player)!.zones.hand.some((c) => hasTrait(c, 'Sorcery')), *pay(ctx) { return (yield* discardFromHand(ctx.g, ctx.player, 1, ctx, { filter: (c) => hasTrait(c, 'Sorcery') })).length === 1; } },
        engageSelf,
      ],
      targets: { foe: target('target an enemy non-Leader at a City location', (ctx) => allChars(ctx).filter((c) => c.controller !== ctx.player && !isLeader(c) && isCity(ctx.g.whereIs(c)) && ctx.g.whereIs(c) !== here(ctx))) },
      *effect(ctx) {
        const w = here(ctx);
        if (isCity(w) && (yield* move(ctx.g, ctx.targets.foe, w, ctx))) yield* challenge(ctx.g, ctx.self, ctx.targets.foe, 'combat', ctx);
      },
    },
  ],
});

// Maya de La Rioja
// Action: Move Maya to an adjacent City location. If you are not the first player, she may move to any location instead.
// Technique: -1 [Riposte] • The adversary discards a card.
register('Maya de La Rioja', {
  abilities: [
    {
      type: 'action', label: 'move Maya',
      *effect(ctx) {
        const options = ctx.g.firstPlayer === ctx.player ? adjacentCity(here(ctx)).filter((l) => l !== here(ctx)) : [...cityLocations(ctx.g), 'home' as const].filter((l) => l !== here(ctx));
        const to = yield* pickLocation(ctx, options, 'Maya de La Rioja: move where?');
        if (to) yield* move(ctx.g, ctx.self, to, ctx);
      },
    },
    technique('−1 Riposte: the adversary discards a card', function* (ctx) { const a = adversary(ctx); if (a?.controller) yield* discardFromHand(ctx.g, a.controller, 1, ctx); }, { costs: [spendValue('riposte', 1)] }),
  ],
});

// Makepeace Botwighte
// When a character opposing Makepeace equips a card, it gains +1 cost.
// City Action: Target an opposing engaged character with equal or less [Inf] • Move them Home.
register('Makepeace Botwighte', {
  // The cost change knows who is being equipped (engine/abilities.ts costOf's `host`).
  constant: (g, self) => [{ kind: 'cost', n: 1, applies: (card, player, host) => card.def.type === 'attachment' && !!host && player !== self.controller
    && host.controller !== self.controller && isCity(g.whereIs(self)) && g.whereIs(host) === g.whereIs(self) }],
  abilities: [{
    type: 'action', city: true, label: 'send an engaged character Home',
    targets: { foe: opposingCharacter((ctx, c) => c.engaged && stat(c, 'influence') <= stat(ctx.self, 'influence')) },
    *effect(ctx) { yield* move(ctx.g, ctx.targets.foe, 'home', ctx); },
  }],
});

// Maxime de Lafayette
// Maxime ignores wounds from Sorceries and Sorcerer abilities he performs. (Wound costs are considered paid.)
// Sorcerer Action: Discard a card • Put target non-Unique attachment from your discard pile into your hand.
register('Maxime de Lafayette', {
  constant: (_g, self) => [{ kind: 'ignoreWound', applies: (c, src) => c === self && !!src && src.performer === self && isSorceryAbility(src) }],
  abilities: [{
    type: 'action', trait: 'Sorcerer', label: 'take back a non-Unique attachment', costs: [discardCards(1)],
    targets: { att: target('target a non-Unique attachment in your discard pile', (ctx) => ctx.g.player(ctx.player)!.zones.discard.filter((c) => c.def.type === 'attachment' && !hasTrait(c, 'Unique'))) },
    *effect(ctx) { ctx.g.relocate(ctx.targets.att, ctx.g.player(ctx.player)!.zones.hand); ctx.g.addLog(`${ctx.targets.att.def.name} returns to ${ctx.g.player(ctx.player)!.name}'s hand.`); },
  }],
});

// Ved'ma
// Sorcerer Action: Engage Ved'ma • Play target Sorcery in your discard pile as if it was in your hand. After it resolves, send it to The Locker.
// Reaction: After you play a Sorcery from your hand that engaged Ved'ma • En garde her.
register("Ved'ma", {
  abilities: [{
    // ctx.data.fromHand and ctx.data.engaged are recorded by the ability pipeline and engage().
    type: 'reaction', label: 'en garde her (a Sorcery from your hand engaged her)', on: { event: 'abilityResolved', moment: 'after' },
    when: (ctx) => {
      const src = ctx.ev?.source;
      return !!src && src.player === ctx.player && !!src.data.fromHand && hasTrait(src.self, 'Sorcery') && (src.data.engaged ?? []).includes(ctx.self) && ctx.self.engaged;
    },
    *effect(ctx) { yield* enGarde(ctx.g, ctx.self, ctx); },
  }, {
    type: 'action', trait: 'Sorcerer', label: 'play a Sorcery from your discard pile', costs: [engageSelf],
    targets: {
      sorcery: target('target a Sorcery in your discard pile', (ctx) => ctx.g.player(ctx.player)!.zones.discard.filter((r) => {
        const ab = hasTrait(r, 'Sorcery') && abilitiesOf(r).find((a) => a.type === 'action');
        return !!ab && canUse(ctx.g, newCtx(ctx.g, r, ab, ctx.player), { playFrom: true });
      })),
    },
    *effect(ctx) {
      const r = ctx.targets.sorcery as CardInstance;
      yield* useAbility(ctx.g, r, abilitiesOf(r).find((a) => a.type === 'action')!, ctx.player, undefined, { playFrom: true, afterwards: 'locker' });
    },
  }],
});

// "Madre" Dolores: City Action: Target a character at this location, or two characters instead by discarding a card • Heal a wound from each targeted character.
register('"Madre" Dolores', {
  abilities: [{
    type: 'action', city: true, label: 'heal a wound (two characters by discarding a card)',
    when: (ctx) => charactersAt(ctx.g, here(ctx)).some((c) => c.wounds > 0),
    *effect(ctx) {
      const g = ctx.g, hurt = charactersAt(g, here(ctx)).filter((c) => c.wounds > 0);
      const two = hurt.length > 1 && g.player(ctx.player)!.zones.hand.length > 0 && (yield* confirm(g, ctx.player, '"Madre" Dolores: discard a card to heal two characters?'));
      if (two) yield* discardFromHand(g, ctx.player, 1, ctx);
      const ids = yield* pickCards(g, ctx.player, `"Madre" Dolores: heal ${two ? 'two characters' : 'a character'}`, hurt.map((c) => c.uuid), { min: two ? 2 : 1, max: two ? 2 : 1 });
      for (const c of hurt.filter((x) => ids.includes(x.uuid))) yield* heal(g, c, 1, ctx);
    },
  }],
});

// Elina Georginova
// City Action: Move Elina to an adjacent City location. If she is opposed at the new location, en garde her.
// City Reaction: After Elina performs a Sorcerer ability • Move a Renown to this location.
register('Elina Georginova', {
  abilities: [
    {
      type: 'action', city: true, label: 'move Elina (en garde if opposed there)',
      *effect(ctx) {
        const to = yield* pickLocation(ctx, adjacentCity(here(ctx)).filter((l) => l !== here(ctx)), 'Elina Georginova: move where?');
        if (to && (yield* move(ctx.g, ctx.self, to, ctx)) && opposing(ctx.g, ctx.self).length) yield* enGarde(ctx.g, ctx.self, ctx);
      },
    },
    {
      type: 'reaction', city: true, label: 'move a Renown to her location', on: { event: 'abilityResolved', moment: 'after' },
      when: (ctx) => ctx.ev?.source?.performer === ctx.self && ctx.ev.source.ability.trait === 'Sorcerer' && ctx.g.locations.some((l) => l.id !== here(ctx) && l.renown > 0),
      *effect(ctx) {
        const from = yield* pickLocation(ctx, ctx.g.locations.filter((l) => l.id !== here(ctx) && l.renown > 0).map((l) => l.id), 'Elina Georginova: move a Renown from where?');
        if (isCity(from) && isCity(here(ctx))) yield* moveRenown(ctx.g, from, here(ctx) as LocationId, 1, ctx);
      },
    },
  ],
});

// Henri Michelet
// Your other Musketeers at Henri's location cannot be moved by an opponent's abilities.
// Reaction: When Henri issues a challenge, engage his equipped Weapon • Target character cannot intervene.
register('Henri Michelet', {
  constant: (g, self) => [{ kind: 'protect', what: 'move', applies: (c, src) => c !== self && c.controller === self.controller && hasTrait(c, 'Musketeer') && g.whereIs(c) === g.whereIs(self) && !!src && src.player !== self.controller }],
  abilities: [{
    type: 'reaction', label: 'a character cannot intervene', on: { event: 'challenge', moment: 'after' },
    when: (ctx) => ctx.ev?.data?.challenger === ctx.self,
    costs: [{ label: 'Engage his equipped Weapon', can: (ctx) => ctx.self.attachments.some((a) => hasTrait(a, 'Weapon') && !a.engaged), *pay(ctx) { const w = yield* pickOne(ctx, ctx.self.attachments.filter((a) => hasTrait(a, 'Weapon') && !a.engaged), 'Engage which Weapon?'); return !!w && (yield* engage(ctx.g, w, ctx)); } }],
    targets: { who: target('target a character who cannot intervene', (ctx) => opposing(ctx.g, ctx.self).filter((c) => c !== ctx.g.duel?.target)) },
    *effect(ctx) { ctx.g.duel?.noIntervene.push(ctx.targets.who.uuid); ctx.g.addLog(`${ctx.targets.who.def.name} cannot intervene.`); },
  }],
});

// Jean Urbain
// Your other Musketeers at Jean's location gain "Technique: +1 [Riposte]."
// Technique: +1 [Thrust]. If you control another Musketeer at this location, you may +1 [Riposte] instead.
const jeansGift: Ability = technique('+1 Riposte (Jean Urbain)', function* (ctx) { boostPlayed(ctx, { riposte: 1 }); });
register('Jean Urbain', {
  constant: (g, self) => [{ kind: 'grant', from: self.uuid, ability: jeansGift, applies: (c) => c !== self && c.controller === self.controller && hasTrait(c, 'Musketeer') && g.whereIs(c) === g.whereIs(self) }],
  abilities: [technique('+1 Thrust (or +1 Riposte with another Musketeer here)', function* (ctx) {
    const other = mineAt(ctx.g, ctx.player, here(ctx)).some((c) => c !== ctx.self && hasTrait(c, 'Musketeer'));
    const pick = other ? yield* pickOption(ctx, 'Jean Urbain', [{ id: 'thrust', label: '+1 Thrust' }, { id: 'riposte', label: '+1 Riposte' }]) : 'thrust';
    boostPlayed(ctx, { [pick]: 1 });
  })],
});

// Cirilo Naucriparos
// Your Mercenaries gain Brute.
// City Action: Engage Cirilo • Recruit target available Mercenary at this location. They lose Negotiable and have 1 cost instead of their printed value.
register('Cirilo Naucriparos', {
  constant: (_g, self) => [{ kind: 'keyword', keyword: 'Brute', applies: (c) => c.controller === self.controller && isMercenary(c) }],
  abilities: [{
    type: 'action', city: true, label: 'recruit a Mercenary here for 1', costs: [engageSelf],
    when: (ctx) => canAfford(ctx.g, ctx.player, 1),
    targets: { merc: target('target an available Mercenary here', (ctx) => available(ctx.g, (c) => isCharacter(c) && isMercenary(c) && ctx.g.whereIs(c) === here(ctx))) },
    *effect(ctx) {
      if (!(yield* payWealth(ctx.g, ctx.player, 1, ctx.targets.merc.def.name, { card: ctx.targets.merc, cancellable: false }))) return;
      yield* recruit(ctx.g, ctx.targets.merc, ctx.player, ctx);
      yield* crewCap(ctx.g, ctx.player);
    },
  }],
});

// Edeline Trinken
// Edeline gains +1 [Inf] for each character at this location.
// Reaction: After a duel, target an engaged participant at an adjacent location • Move them to this location.
register('Edeline Trinken', {
  constant: (g, self) => [{ kind: 'stat', stat: 'influence', n: charactersAt(g, g.whereIs(self)).length, applies: (c) => c === self }],
  abilities: [{
    type: 'reaction', label: 'bring an engaged duelist here', on: { event: 'duelEnd', moment: 'after' },
    targets: {
      who: target('target an engaged participant at an adjacent location', (ctx) => {
        const d = ctx.ev?.data as { challenger: CardInstance; target: CardInstance } | undefined;
        const adj = adjacentCity(here(ctx)).filter((l) => l !== here(ctx));
        return d ? [d.challenger, d.target].filter((c) => c.engaged && adj.includes(ctx.g.whereIs(c) as LocationId)) : [];
      }),
    },
    *effect(ctx) { if (isCity(here(ctx))) yield* move(ctx.g, ctx.targets.who, here(ctx) as LocationId, ctx); },
  }],
});

// Íñigo Rocoso
// While Íñigo is equipped with a Weapon, he gains +1[Fin].
// Technique: -2[Thrust] • The adversary discards a card. Then, if they have more cards in hand than you, en garde Íñigo. At the end of the round, move Íñigo Home.
register('Íñigo Rocoso', {
  constant: (_g, self) => [{ kind: 'stat', stat: 'finesse', n: 1, applies: (c) => c === self && self.attachments.some((a) => traitsOf(a).includes('Weapon')) }],
  abilities: [technique('−2 Thrust: the adversary discards; then he slips Home', function* (ctx) {
    const g = ctx.g, a = adversary(ctx);
    if (a?.controller) yield* discardFromHand(g, a.controller, 1, ctx);
    if (a?.controller && g.player(a.controller)!.zones.hand.length > g.player(ctx.player)!.zones.hand.length) yield* enGarde(g, ctx.self, ctx);
    g.duel?.atRoundEnd.push(function* () { yield* move(g, ctx.self, 'home', ctx); });
  }, { costs: [spendValue('thrust', 2)] })],
});

// Mourad
// Sorcerer abilities cannot target Mourad.
// Reaction: When your Strega at this location is challenged • Mourad may intervene even while engaged.
// Technique: If Mourad's combat card is a Sorcery and you control a Strega at his location • Draw a card.
register('Mourad', {
  constant: (g, self) => [
    { kind: 'untargetable', applies: (c, by) => c === self && isSorceryAbility(by) },
    { kind: 'intervene', whileEngaged: true, applies: (c, d) => c === self && d.target.controller === self.controller && hasTrait(d.target, 'Strega') && g.whereIs(d.target) === g.whereIs(self) },
  ],
  abilities: [technique('draw a card (Sorcery, with a Strega here)', function* (ctx) { yield* draw(ctx.g, ctx.player, 1, ctx); }, {
    when: (ctx) => { const p = ctx.g.duel?.played; const card = p && ctx.g.find(p.uuid)?.card; return !!card && hasTrait(card, 'Sorcery') && mineAt(ctx.g, ctx.player, here(ctx)).some((c) => hasTrait(c, 'Strega')); },
  })],
});

// Otto Streit: City Action: Reveal the top three cards of your deck. Put a revealed attachment into your hand. Sink the rest.
register('Otto Streit', {
  abilities: [{
    type: 'action', city: true, label: 'reveal three cards; take an attachment',
    *effect(ctx) {
      const g = ctx.g, me = g.player(ctx.player)!, top = me.zones.factionDeck.slice(0, 3);
      g.addLog(`${me.name} reveals ${top.map((c) => c.def.name).join(', ') || 'nothing'}.`);
      const a = yield* pickOne(ctx, top.filter((c) => c.def.type === 'attachment'), 'Otto Streit: put a revealed attachment into your hand', { reveal: true });
      for (const c of top) if (c !== a) sink(g, c);
      if (a) { g.relocate(a, me.zones.hand); g.addLog(`${me.name} takes ${a.def.name}; the rest sink.`); }
    },
  }],
});

// Sanjay (character)
// City Action: Target an opposing character • If their controller has fewer cards in hand than you, engage them.
// Reaction: After an opponent discards a card due to your effect • Draw a card.
register('Sanjay', {
  abilities: [
    {
      type: 'action', city: true, label: 'engage an opposing character (they have fewer cards)',
      targets: { foe: opposingCharacter((ctx, c) => !c.engaged && ctx.g.player(c.controller)!.zones.hand.length < ctx.g.player(ctx.player)!.zones.hand.length) },
      *effect(ctx) { yield* engage(ctx.g, ctx.targets.foe, ctx); },
    },
    {
      type: 'reaction', label: 'draw a card', on: { event: 'discardFromHand', moment: 'after' },
      when: (ctx) => ctx.ev?.player !== ctx.player && ctx.ev?.source?.player === ctx.player,
      *effect(ctx) { yield* draw(ctx.g, ctx.player, 1, ctx); },
    },
  ],
});

// Torsten Vakt
// While Torsten has two or more wounds, his combat cards gain +1[thrust].
// Reaction: When a Sorcery or a Sorcerer ability targets Torsten • Cancel the effects.
register('Torsten Vakt', {
  constant: (_g, self) => [{ kind: 'combat', thrust: 1, applies: (p) => p === self && self.wounds >= 2 }],
  abilities: [{
    type: 'reaction', label: 'cancel the effects', on: { event: 'target', moment: 'after' },
    when: (ctx) => ctx.ev?.card === ctx.self && isSorceryAbility(ctx.ev.source) && !ctx.ev.source!.cancelled,
    *effect(ctx) { ctx.ev!.source!.cancelled = true; },
  }],
});

// Ekaterina Ilyanava (character)
// City Action: Move a Renown from this location to another one • Move Ekaterina to another different City location.
// Reaction: After an opponent claims this location • Remove a Renown from it.
register('Ekaterina Ilyanava', {
  abilities: [
    {
      type: 'action', city: true, label: 'move a Renown away, then move Ekaterina elsewhere',
      costs: [{
        label: 'Move a Renown from this location to another one',
        can: (ctx) => isCity(here(ctx)) && ctx.g.location(here(ctx) as LocationId)!.renown > 0,
        *pay(ctx) {
          const w = here(ctx) as LocationId;
          const to = yield* pickLocation(ctx, cityLocations(ctx.g).filter((l) => l !== w), 'Ekaterina: move the Renown where?');
          ctx.data.renownTo = to;
          return isCity(to) && (yield* moveRenown(ctx.g, w, to, 1, ctx));
        },
      }],
      *effect(ctx) {
        const to = yield* pickLocation(ctx, cityLocations(ctx.g).filter((l) => l !== here(ctx) && l !== ctx.data.renownTo), 'Ekaterina: move her to a different City location');
        if (to) yield* move(ctx.g, ctx.self, to, ctx);
      },
    },
    {
      type: 'reaction', label: 'remove a Renown from it', on: { event: 'claim', moment: 'after' },
      when: (ctx) => ctx.ev?.player !== ctx.player && ctx.ev?.location === here(ctx) && ctx.g.location(ctx.ev.location!)!.renown > 0,
      *effect(ctx) { const l = ctx.g.location(ctx.ev!.location!)!; l.renown--; ctx.g.addLog(`A Renown is removed from ${l.name}.`); },
    },
  ],
});

// Elisabetta Bonora
// Sorcerer City Action: Look at the top three cards of target player's deck, put one or more of them into the discard pile, then replace the rest in any order.
// Sorcerer Technique: -1[Thrust].
register('Elisabetta Bonora', {
  // SailsDB's Technique is shorthand ("-1[Thrust]"); read as: the adversary's next combat card has −1 Thrust.
  manual: 'SailsDB only has shorthand text for her Technique: check it against the printed wording',
  abilities: [technique("the adversary's next combat card has −1 Thrust", function* (ctx) {
    const d = ctx.g.duel, a = adversary(ctx);
    if (d && a) { nextRoundMod(d, a, { thrust: -1 }); ctx.g.addLog(`${a.def.name}'s next combat card has −1 Thrust.`); }
  }, { trait: 'Sorcerer' }), {
    type: 'action', city: true, trait: 'Sorcerer', label: "look at a player's top three cards; discard some",
    *effect(ctx) {
      const pid = yield* pickOption(ctx, "Elisabetta Bonora: whose deck?", ctx.g.players.map((p) => ({ id: p.id, label: p.name })));
      yield* lookSinkReorder(ctx, pid, 3, { minSink: 1, discardInstead: true });
    },
  }],
});

// Pavel Ivanov
// While Pavel is at a location you control, he gains +1[Inf].
// Reaction: After an opponent claims a location • Draw a card.
// Technique: +1 [Parry].
register('Pavel Ivanov', {
  constant: (g, self) => [{ kind: 'stat', stat: 'influence', n: 1, applies: (c) => { const w = g.whereIs(self); return c === self && isCity(w) && g.location(w)!.controller === self.controller; } }],
  abilities: [
    { type: 'reaction', label: 'draw a card', on: { event: 'claim', moment: 'after' }, when: (ctx) => ctx.ev?.player !== ctx.player, *effect(ctx) { yield* draw(ctx.g, ctx.player, 1, ctx); } },
    technique('+1 Parry', function* (ctx) { boostPlayed(ctx, { parry: 1 }); }),
  ],
});

// Servo Scarpa
// Servo may issue challenges to characters opposing your Red Hands at locations adjacent to him. When he does, move him there.
// Technique: +1 [Thrust] for each of your other Red Hands at this location.
register('Servo Scarpa', {
  constant: (g, self) => [{
    kind: 'challengeReach', applies: (c) => c === self,
    targets: () => {
      const w = g.whereIs(self);
      if (!isCity(w)) return [];
      return adjacentCity(w).filter((l) => l !== w).flatMap((l) => charactersAt(g, l).filter((x) => x.controller !== self.controller
        && charactersAt(g, l).some((r) => r.controller === self.controller && hasTrait(r, 'Red Hand'))));
    },
  }],
  abilities: [technique('+1 Thrust per other Red Hand here', function* (ctx) {
    boostPlayed(ctx, { thrust: mineAt(ctx.g, ctx.player, here(ctx)).filter((c) => c !== ctx.self && hasTrait(c, 'Red Hand')).length });
  })],
});

// Terrell Brandt
// When Terrell's duel ends, attachments in his dueling line go into your hand instead of the discard pile. (They do not if Terrell was destroyed.)
// Technique: +1 [Thrust].
register('Terrell Brandt', {
  abilities: [
    {
      type: 'forced', performer: 'none', label: 'attachments in his dueling line return to your hand', on: { event: 'duelEnd', moment: 'before' },
      when: (ctx) => { const d = ctx.g.duel; return !!d && [d.challenger, d.target].includes(ctx.self) && !!ctx.g.whereIs(ctx.self); },
      *effect(ctx) {
        const p = ctx.g.player(ctx.self.controller)!;
        for (const c of p.zones.duelingLine.filter((x) => x.def.type === 'attachment')) { ctx.g.relocate(c, p.zones.hand); c.engaged = false; ctx.g.addLog(`${c.def.name} returns to ${p.name}'s hand.`); }
      },
    },
    technique('+1 Thrust', function* (ctx) { boostPlayed(ctx, { thrust: 1 }); }),
  ],
});

// Wilhelm Dünst
// Wilhelm may only issue [Com] challenges to Villains, Sorcerers, and Monsters.
// City Action: Discard a Relic or Faith card and target an opposing character • Wilhelm issues a [Com] challenge to them as if they were a Sorcerer.
register('Wilhelm Dünst', {
  // The Challenge action only; his own Action below challenges anyone "as if they were a Sorcerer".
  constant: (_g, self) => [{ kind: 'challengeLimit', applies: (c) => c === self, allowed: (t) => ['Villain', 'Sorcerer', 'Monster'].some((x) => hasTrait(t, x)) }],
  abilities: [{
    type: 'action', city: true, label: 'challenge an opposing character as if they were a Sorcerer',
    costs: [{ label: 'Discard a Relic or Faith card', can: (ctx) => ctx.g.player(ctx.player)!.zones.hand.some((c) => hasTrait(c, 'Relic') || hasTrait(c, 'Faith')), *pay(ctx) { return (yield* discardFromHand(ctx.g, ctx.player, 1, ctx, { filter: (c) => hasTrait(c, 'Relic') || hasTrait(c, 'Faith') })).length === 1; } }],
    targets: { foe: opposingCharacter() },
    *effect(ctx) { yield* challenge(ctx.g, ctx.self, ctx.targets.foe, 'combat', ctx); },
  }],
});

// Damya Kahina
// City Action: Draw a card. Then, discard a card.
// City Action: Your equipped character moves to this location. Then, destroy their attachment to draw cards equal to its printed cost, plus one.
register('Damya Kahina', {
  abilities: [
    { type: 'action', city: true, label: 'draw a card, then discard a card', *effect(ctx) { yield* draw(ctx.g, ctx.player, 1, ctx); yield* discardFromHand(ctx.g, ctx.player, 1, ctx); } },
    {
      type: 'action', city: true, label: 'bring an equipped character; cash in their attachment',
      targets: { who: target('target your equipped character', (ctx) => ctx.g.charactersOf(ctx.player).filter((c) => c !== ctx.self && c.attachments.length > 0)) },
      *effect(ctx) {
        const g = ctx.g, c = ctx.targets.who as CardInstance, w = here(ctx);
        if (isCity(w) && g.whereIs(c) !== w) yield* move(g, c, w, ctx);
        const a = yield* pickOne(ctx, c.attachments, 'Damya Kahina: destroy which attachment?');
        if (a && (yield* destroy(g, a, ctx))) yield* draw(g, ctx.player, Math.max(0, num(a.def.cost)) + 1, ctx);
      },
    },
  ],
});

// Horatio Lockwood
// City Reaction: After an opposing character moved to an adjacent location • Move Horatio to their new location.
// Technique: If the adversary is the only enemy character at this location • +2 [Thrust].
register('Horatio Lockwood', {
  abilities: [
    {
      type: 'reaction', city: true, label: 'follow them', on: { event: 'move', moment: 'after' },
      when: (ctx) => {
        const ev = ctx.ev!;
        return ev.was?.where === here(ctx) && !!ev.was.controller && ev.was.controller !== ctx.player && isCity(ev.to) && adjacentCity(here(ctx)).includes(ev.to);
      },
      *effect(ctx) { yield* move(ctx.g, ctx.self, ctx.ev!.to as LocationId, ctx); },
    },
    technique('+2 Thrust (the only enemy here)', function* (ctx) { boostPlayed(ctx, { thrust: 2 }); }, {
      when: (ctx) => { const a = adversary(ctx); return !!a && charactersAt(ctx.g, here(ctx)).filter((c) => c.controller !== ctx.player).every((c) => c === a); },
    }),
  ],
});

// Lord Stranahan III
// When a challenge is issued to your Diplomat at this location, wound the challenging character.
// Your Musketeers at Stranahan's location gain "Technique: Gain Lethal."
const lethalGift: Ability = technique('gain Lethal (Lord Stranahan III)', function* (ctx) { if (ctx.g.duel?.played) { ctx.g.duel.played.lethal = true; ctx.g.addLog(`${ctx.self.def.name} gains Lethal.`); } });
register('Lord Stranahan III', {
  constant: (g, self) => [{ kind: 'grant', from: self.uuid, ability: lethalGift, applies: (c) => c.controller === self.controller && hasTrait(c, 'Musketeer') && g.whereIs(c) === g.whereIs(self) }],
  abilities: [{
    type: 'forced', label: 'wound the challenging character', on: { event: 'challenge', moment: 'after' },
    when: (ctx) => { const t = ctx.ev!.card!; return t.controller === ctx.player && hasTrait(t, 'Diplomat') && ctx.g.whereIs(t) === here(ctx); },
    *effect(ctx) { yield* wound(ctx.g, ctx.ev!.data!.challenger as CardInstance, 1, ctx, 'Lord Stranahan III'); },
  }],
});

// Ren
// While Ren's adversary controls equal or more characters than you, her adversary's combat cards have -1[Parry].
register('Ren', {
  constant: (g, self) => [{ kind: 'combat', parry: -1, applies: (p, _card, d) => adversaryOf(d as never, p) === self && g.charactersOf(p.controller!).length >= g.charactersOf(self.controller!).length }],
});

// Vissenta Scarpa
// Reaction: After your Red Hand is destroyed at this location • Draw a card.
// Technique: If Vissenta has equal or more wounds than the adversary • +1 [Parry] or +1 [Thrust].
register('Vissenta Scarpa', {
  abilities: [
    {
      type: 'reaction', label: 'draw a card', on: { event: 'destroy', moment: 'after' },
      when: (ctx) => ctx.ev?.was?.controller === ctx.player && ctx.ev.was.traits.includes('Red Hand') && ctx.ev.was.where === here(ctx) && ctx.ev.card !== ctx.self,
      *effect(ctx) { yield* draw(ctx.g, ctx.player, 1, ctx); },
    },
    technique('+1 Parry or +1 Thrust (as wounded as the adversary)', function* (ctx) {
      const pick = yield* pickOption(ctx, 'Vissenta Scarpa', [{ id: 'parry', label: '+1 Parry' }, { id: 'thrust', label: '+1 Thrust' }]);
      boostPlayed(ctx, { [pick]: 1 });
    }, { when: (ctx) => !!adversary(ctx) && ctx.self.wounds >= adversary(ctx)!.wounds }),
  ],
});

// Ratón
// City Action: Target an adjacent enemy character equipped with attachment • Move Ratón to their location.
// Technique: At the end of the adversary's next round, if they were not wounded during it, take control of target attachment on them and equip it to Ratón.
register('Ratón', {
  abilities: [{
    type: 'action', city: true, label: 'move to an adjacent enemy with an attachment',
    targets: { foe: target('target an adjacent enemy character with an attachment', (ctx) => adjacentCity(here(ctx)).filter((l) => l !== here(ctx)).flatMap((l) => charactersAt(ctx.g, l)).filter((c) => c.controller !== ctx.player && c.attachments.length > 0)) },
    *effect(ctx) { const w = ctx.g.whereIs(ctx.targets.foe); if (isCity(w)) yield* move(ctx.g, ctx.self, w, ctx); },
  }, technique("steal an attachment if the adversary isn't wounded in their next round", function* (ctx) {
    const g = ctx.g, d = g.duel, adv = adversary(ctx);
    if (!d || !adv) return;
    const att = yield* pickOne(ctx, adv.attachments.filter((a) => !a.faceDown), 'Ratón: target which attachment on the adversary?');
    if (!att) return;
    // Their next round is the next one (rounds alternate). Two delayed effects: one notes a wound, one acts at its end.
    const theirs = d.round + 1;
    let hurt = false;
    later(g, { label: 'Ratón: the adversary was wounded', player: ctx.player, until: 'duel', once: false, on: { event: 'wound', moment: 'after' },
      when: (ev) => ev.card === adv && g.duel === d && d.round === theirs, *effect() { hurt = true; } });
    later(g, {
      label: 'Ratón takes the attachment', player: ctx.player, until: 'duel', on: { event: 'roundEnd', moment: 'after' },
      when: (ev) => ev.amount === theirs && g.duel === d && !hurt && adv.attachments.includes(att) && !!g.whereIs(ctx.self),
      *effect() { att.controller = ctx.player; yield* equip(g, ctx.self, att, ctx.player, ctx); },
    });
    g.addLog(`Ratón eyes ${att.def.name}.`);
  }, { when: (ctx) => (adversary(ctx)?.attachments.length ?? 0) > 0 })],
});

// Schwester Ise
// During Dusk, you may choose not to move Ise Home. Ise has +1 [Com] while wounded.
// Reaction: After an enemy character moves to this location • Move another character you control to this location.
register('Schwester Ise', {
  constant: (_g, self) => [{ kind: 'stat', stat: 'combat', n: 1, applies: (c) => c === self && self.wounds > 0 }],
  abilities: [
    {
      type: 'forced', label: 'she may stay out tonight', on: { event: 'phaseStart', moment: 'after' },
      when: (ctx) => ctx.ev?.phase === 'dusk' && isCity(here(ctx)),
      *effect(ctx) {
        if (yield* confirm(ctx.g, ctx.player, 'Schwester Ise: keep her out tonight (she does not move Home)?')) {
          ctx.g.lasting.push({ mod: { kind: 'cannot', what: 'moveHomeAtDusk', applies: (x) => x === ctx.self }, until: 'day', source: ctx.self.def.name });
        }
      },
    },
    {
      type: 'reaction', label: 'move another of your characters here', on: { event: 'move', moment: 'after' },
      when: (ctx) => isCity(here(ctx)) && ctx.ev?.to === here(ctx) && !!ctx.ev.card?.controller && ctx.ev.card.controller !== ctx.player && ctx.g.charactersOf(ctx.player).some((c) => c !== ctx.self && ctx.g.whereIs(c) !== here(ctx)),
      *effect(ctx) {
        const c = yield* pickOne(ctx, ctx.g.charactersOf(ctx.player).filter((x) => x !== ctx.self && ctx.g.whereIs(x) !== here(ctx)), 'Schwester Ise: move which of your characters here?');
        if (c) yield* move(ctx.g, c, here(ctx) as LocationId, ctx);
      },
    },
  ],
});

// Sir Jack Harding
// City Action: Move target opposing non-Leader to an adjacent City location with less Renown.
// Technique: If the adversary is a Thug or Mercenary • +1[Thrust].
register('Sir Jack Harding', {
  abilities: [
    {
      type: 'action', city: true, label: 'move an opposing non-Leader to an adjacent location with less Renown',
      when: (ctx) => isCity(here(ctx)) && adjacentCity(here(ctx)).some((l) => l !== here(ctx) && ctx.g.location(l)!.renown < ctx.g.location(here(ctx) as LocationId)!.renown),
      targets: { foe: opposingCharacter((_ctx, c) => !isLeader(c), 'target an opposing non-Leader') },
      *effect(ctx) {
        const w = here(ctx) as LocationId;
        const to = yield* pickLocation(ctx, adjacentCity(w).filter((l) => l !== w && ctx.g.location(l)!.renown < ctx.g.location(w)!.renown), 'Sir Jack Harding: move them where?');
        if (to) yield* move(ctx.g, ctx.targets.foe, to, ctx);
      },
    },
    technique('+1 Thrust (against a Thug or Mercenary)', function* (ctx) { boostPlayed(ctx, { thrust: 1 }); }, { when: (ctx) => !!adversary(ctx) && (hasTrait(adversary(ctx)!, 'Thug') || isMercenary(adversary(ctx)!)) }),
  ],
});


