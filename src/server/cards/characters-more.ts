// ─────────────────────────────────────────────────────────────
// The rest of the cast: the characters still unscripted in December 2026 (most-played first),
// then the old City Mercenaries and City events (replaced in the current City Deck by the
// City Updates, but still in the card pool).
// Each script quotes the card's text above it (SailsDB wording).
//
// Several characters share their name with a Leader (Kaspar, Odette, Cesca…): the Leader cards have
// their own scripts in leaders.ts; these are the approach-deck versions, with different text.
// ─────────────────────────────────────────────────────────────
import { register } from '../engine/registry.ts';
import {
  addRenown, claim, destroy, discardFromHand, draw, enGarde, engage, equip, heal, move, moveRenown, muster, pressure,
  putIntoPlay, sink, wound,
} from '../engine/effects.ts';
import { hasTrait } from '../engine/modifiers.ts';
import { abilitiesOf, canAfford, costOf, payWealth } from '../engine/abilities.ts';
import { confirm, pickCards, type Proc } from '../engine/proc.ts';
import { adversaryOf, challenge, swapParticipant, type Duel } from '../rules/duel.ts';
import { crewCap } from '../rules/flow.ts';
import { isCharacter, isMercenary, num, stat, type CardInstance } from '../rules/stats.ts';
import {
  addThreat, adjacentCity, charactersAt, cityLocations, copyEffects, discardCards, enemiesOf,
  engagePerformer, engageSelf, equippedWith, isA, later, lookSinkReorder, mineAt, opposing, opposingCharacter, performCopy,
  pickLocation, pickOne, pickOption, target,
} from './dsl.ts';
import { boostPlayed } from './neutral.ts';
import { ALL_CARDS } from '../cards.ts';
import type { Ability, Cost, Ctx, Where } from '../engine/types.ts';
import type { Game } from '../Game.ts';
import type { LocationId } from '../../shared/types.ts';

// ── Helpers ──────────────────────────────────────────────────

const here = (g: Game, c: CardInstance) => g.whereIs(c);
const isCity = (w: Where | null | undefined): w is LocationId => !!w && w !== 'home';
const technique = (label: string, effect: Ability['effect'], extra: Partial<Ability> = {}): Ability => ({ type: 'technique', label, effect, ...extra });
const adversary = (ctx: Ctx) => (ctx.g.duel && ctx.performer ? adversaryOf(ctx.g.duel, ctx.performer) : null);
const inDuel = (g: Game, c: CardInstance) => !!g.duel && (g.duel.challenger === c || g.duel.target === c);
/** The combat card this round (Elena: "If Elena's combat card is a Sorcery"). */
const playedCard = (g: Game) => (g.duel?.played ? g.find(g.duel.played.uuid)?.card ?? null : null);
const woundSelf: Cost = { label: 'Wound this character', can: () => true, *pay(ctx) { yield* wound(ctx.g, ctx.self, 1, ctx, ctx.self.def.name); return true; } };
const gainLethal = (ctx: Ctx) => { if (ctx.g.duel?.played) { ctx.g.duel.played.lethal = true; ctx.g.addLog(`${ctx.self.def.name} gains Lethal.`); } };
const isThug = (c: CardInstance) => hasTrait(c, 'Thug');
/** Characters at locations adjacent to `w` (a character at Home is adjacent to every City location). */
const adjacentChars = (g: Game, w: Where | null) => !isCity(w) ? [] : g.players.flatMap((p) => g.charactersOf(p.id)).filter((c) => {
  const x = g.whereIs(c);
  return x === 'home' || (isCity(x) && x !== w && adjacentCity(w).includes(x));
});
/** "Move an adjacent Renown to this location." */
function* pullAdjacentRenown(ctx: Ctx, to: LocationId, optional = false): Proc<boolean> {
  const from = adjacentCity(to).filter((l) => l !== to && ctx.g.location(l)!.renown > 0);
  if (!from.length) return false;
  if (optional && !(yield* confirm(ctx.g, ctx.player, `${ctx.self.def.name}: move an adjacent Renown to ${ctx.g.location(to)!.name}?`))) return false;
  const f = yield* pickLocation(ctx, from, `${ctx.self.def.name}: take a Renown from where?`);
  return isCity(f) && (yield* moveRenown(ctx.g, f, to, 1, ctx));
}
/** Notes whether `c` is wounded during duel round `round` (for "if they were not wounded during it"). */
function watchWounds(g: Game, d: Duel, c: CardInstance, round: number, player: string, label: string) {
  const seen = { hurt: false };
  later(g, { label, player, until: 'duel', once: false, on: { event: 'wound', moment: 'after' }, when: (ev) => ev.card === c && g.duel === d && d.round === round, *effect() { seen.hurt = true; } });
  return seen;
}
/** Put a card from a player's discard pile, The Locker or hand into play at a place (a "Thug into play"). */
const idOf = (name: string) => [...ALL_CARDS.values()].find((d) => d.name === name)?.id;

// ─────────────────────────────────────────────────────────────
// 16 · Kaspar Dietrich (character)
// Opponents' abilities cannot wound or move wounds to Kaspar. (Threat is still converted to wounds.)
// Technique: If Kaspar is equipped with an Eisenfaust attachment or there is an Eisenfaust card in his dueling line • Wound the adversary.
register('Kaspar Dietrich', {
  constant: (_g, self) => [{ kind: 'ignoreWound', applies: (c, src) => c === self && !!src && src.player !== self.controller }],
  abilities: [technique('wound the adversary (Eisenfaust)', function* (ctx) { const a = adversary(ctx); if (a) yield* wound(ctx.g, a, 1, ctx, 'Kaspar Dietrich'); }, {
    when: (ctx) => equippedWith(ctx.self, 'Eisenfaust') || ctx.g.player(ctx.player)!.zones.duelingLine.some((c) => hasTrait(c, 'Eisenfaust')),
  })],
});

// 14 · Vittoria Anselmo
// Reaction: When an opponent targets Vittoria, you may put a Thug from your hand into play at this location ignoring all costs • Then, the
// opponent targets your Thug at this location instead. If your Thug was targeted this way, you may move Vittoria Home.
// (Ruling: an intervening Vittoria counts as targeted.)
register('Vittoria Anselmo', {
  abilities: [{
    type: 'reaction', label: 'bring a Thug from your hand to take the target instead', on: { event: 'target', moment: 'after' },
    when: (ctx) => {
      const src = ctx.ev?.source;
      return ctx.ev?.card === ctx.self && !!src && src.player !== ctx.player && !src.cancelled && isCity(here(ctx.g, ctx.self))
        && ctx.g.player(ctx.player)!.zones.hand.some((c) => isThug(c) && isCharacter(c));
    },
    *effect(ctx) {
      const g = ctx.g, w = here(g, ctx.self), src = ctx.ev!.source!;
      const thug = yield* pickOne(ctx, g.player(ctx.player)!.zones.hand.filter((c) => isThug(c) && isCharacter(c)), 'Vittoria Anselmo: put which Thug into play?', { reveal: true });
      if (!thug || !isCity(w)) return;
      yield* putIntoPlay(g, thug, ctx.player, w, ctx);
      let swapped = false;
      for (const [k, v] of Object.entries(src.targets)) if (v === ctx.self) { src.targets[k] = thug; swapped = true; }
      if (swapped) g.addLog(`${thug.def.name} is targeted instead of Vittoria.`);
      if (swapped && (yield* confirm(g, ctx.player, 'Vittoria Anselmo: move Vittoria Home?'))) yield* move(g, ctx.self, 'home', ctx);
    },
  }],
});

// 12 · Odette Dubois d'Arrent (character)
// City Reaction: After another character at this location is destroyed • Odette heals a wound. Then, you may move an adjacent Renown to this location.
// City Reaction: After a challenge is issued at this location • Move your adjacent Duelist to this location. (Before choosing to intervene.)
register("Odette Dubois d'Arrent", {
  abilities: [
    {
      type: 'reaction', city: true, label: 'heal a wound, then pull an adjacent Renown here', on: { event: 'destroy', moment: 'after' },
      when: (ctx) => ctx.ev?.card !== ctx.self && !!ctx.ev?.was && ctx.ev.was.where === here(ctx.g, ctx.self),
      *effect(ctx) {
        yield* heal(ctx.g, ctx.self, 1, ctx);
        const w = here(ctx.g, ctx.self);
        if (isCity(w)) yield* pullAdjacentRenown(ctx, w, true);
      },
    },
    {
      type: 'reaction', city: true, label: 'move your adjacent Duelist here', on: { event: 'challenge', moment: 'after' },
      when: (ctx) => ctx.g.whereIs(ctx.ev?.card ?? ctx.self) === here(ctx.g, ctx.self)
        && adjacentChars(ctx.g, here(ctx.g, ctx.self)).some((c) => c.controller === ctx.player && hasTrait(c, 'Duelist')),
      *effect(ctx) {
        const w = here(ctx.g, ctx.self);
        const d = yield* pickOne(ctx, adjacentChars(ctx.g, w).filter((c) => c.controller === ctx.player && hasTrait(c, 'Duelist')), "Odette: move which Duelist here?");
        if (d && isCity(w)) yield* move(ctx.g, d, w, ctx);
      },
    },
  ],
});

// 8 · Daniella Dietrich (character)
// City Action: Your Mercenary at this location issues a [Com] challenge to target opposing character.
// Technique: When your round ends, move Daniella to an adjacent City location. Usable once per Day.
register('Daniella Dietrich', {
  abilities: [
    {
      type: 'action', city: true, label: 'your Mercenary here issues a Combat challenge',
      when: (ctx) => mineAt(ctx.g, ctx.player, here(ctx.g, ctx.self)).some((c) => isMercenary(c)),
      targets: { foe: opposingCharacter() },
      *effect(ctx) {
        const merc = yield* pickOne(ctx, mineAt(ctx.g, ctx.player, here(ctx.g, ctx.self)).filter((c) => isMercenary(c)), 'Daniella: which Mercenary challenges?');
        if (merc) yield* challenge(ctx.g, merc, ctx.targets.foe, 'combat', ctx);
      },
    },
    technique('when your round ends, move Daniella to an adjacent City location', function* (ctx) {
      ctx.g.duel?.atRoundEnd.push(function* (g) {
        const w = g.whereIs(ctx.self);
        const to = yield* pickLocation(ctx, adjacentCity(w).filter((l) => l !== w), 'Daniella: move where?');
        if (to) yield* move(g, ctx.self, to, ctx);
      });
    }, { limit: 'day' }),
  ],
});

// 7 · Elena Agnelli
// Elena has +1[Fin] for each Sorcery in her dueling line.
// Technique: If Elena's combat card is a Sorcery • +1[Parry] and wound the adversary.
register('Elena Agnelli', {
  constant: (g, self) => {
    const n = inDuel(g, self) ? g.player(self.controller)?.zones.duelingLine.filter((c) => hasTrait(c, 'Sorcery')).length ?? 0 : 0;
    return n ? [{ kind: 'stat', stat: 'finesse', n, applies: (c) => c === self }] : [];
  },
  abilities: [technique('+1 Parry and wound the adversary (Sorcery)', function* (ctx) {
    boostPlayed(ctx, { parry: 1 });
    const a = adversary(ctx);
    if (a) yield* wound(ctx.g, a, 1, ctx, 'Elena Agnelli');
  }, { when: (ctx) => { const c = playedCard(ctx.g); return !!c && hasTrait(c, 'Sorcery'); } })],
});

// 7 · Patricia Moustakas
// While Patricia is at [The Docks], if she is en garde, she cannot be issued challenges.
// City Action: If Patricia is at [The Docks] • Claim it.
// City Action: If Patricia is at [The Docks], engage her • If you are the first player, draw a card. Otherwise, each opponent discards a card.
const atDocks = (ctx: Ctx) => here(ctx.g, ctx.self) === 'docks';
register('Patricia Moustakas', {
  constant: (g, self) => [{ kind: 'cannot', what: 'beChallenged', applies: (c) => c === self && g.whereIs(self) === 'docks' && !self.engaged }],
  abilities: [
    { type: 'action', city: true, label: 'claim The Docks', when: (ctx) => atDocks(ctx) && ctx.g.location('docks')!.controller !== ctx.player, *effect(ctx) { yield* claim(ctx.g, 'docks', ctx.player, ctx); } },
    {
      type: 'action', city: true, label: 'engage her: draw (first player) or opponents discard', when: atDocks, costs: [engageSelf],
      *effect(ctx) {
        if (ctx.g.firstPlayer === ctx.player && !ctx.data.notFirst) { yield* draw(ctx.g, ctx.player, 1, ctx); return; }
        for (const p of ctx.g.players) if (p.id !== ctx.player) yield* discardFromHand(ctx.g, p.id, 1, ctx);
      },
    },
  ],
});

// 7 · Torvo Espada
// City Action: Target an opposing character with 2[Com] or more • They may issue a [Com] challenge to Torvo. If they do not, draw a card.
// If they do, other characters cannot intervene.
// Technique: +1[Parry]. If there is an Aldana card in Torvo's dueling line, +1[Riposte] instead.
register('Torvo Espada', {
  abilities: [
    {
      type: 'action', city: true, label: 'dare an opposing character to challenge Torvo (or draw)',
      targets: { foe: opposingCharacter((_ctx, c) => stat(c, 'combat') >= 2, 'target an opposing character with 2 Combat or more') },
      *effect(ctx) {
        const foe = ctx.targets.foe as CardInstance;
        const go = (yield* pickOption(ctx, `Torvo Espada: does ${foe.def.name} challenge Torvo?`, [{ id: 'yes', label: 'Challenge him' }, { id: 'no', label: 'No (Torvo draws a card)' }], foe.controller!)) === 'yes';
        if (go) yield* challenge(ctx.g, foe, ctx.self, 'combat', ctx, { noIntervene: true }); else yield* draw(ctx.g, ctx.player, 1, ctx);
      },
    },
    technique('+1 Parry (+1 Riposte instead with an Aldana card)', function* (ctx) {
      boostPlayed(ctx, ctx.g.player(ctx.player)!.zones.duelingLine.some((c) => hasTrait(c, 'Aldana')) ? { riposte: 1 } : { parry: 1 });
    }),
  ],
});

// 6 · Bastien Girard
// Your characters here gain "Technique: Swap with a Musketeer."
// Technique: When your round ends, if Bastien was not wounded during it, wound the adversary.
// (Ruling: the gambling limit counts gambles so far in the duel, even after a swap.)
const swapWithMusketeer: Ability = {
  type: 'technique', label: 'swap with a Musketeer',
  when: (ctx) => !!ctx.performer && mineAt(ctx.g, ctx.player, here(ctx.g, ctx.performer)).some((c) => c !== ctx.performer && hasTrait(c, 'Musketeer')),
  *effect(ctx) {
    const d = ctx.g.duel, me = ctx.performer;
    if (!d || !me) return;
    const m = yield* pickOne(ctx, mineAt(ctx.g, ctx.player, here(ctx.g, me)).filter((c) => c !== me && hasTrait(c, 'Musketeer')), 'Swap in which Musketeer?');
    if (m) swapParticipant(ctx.g, d, me, m);
  },
};
register('Bastien Girard', {
  constant: (g, self) => [{ kind: 'grant', from: 'Bastien Girard', ability: swapWithMusketeer, applies: (c) => c.controller === self.controller && isCity(g.whereIs(self)) && g.whereIs(c) === g.whereIs(self) }],
  abilities: [technique('if he is not wounded this round, wound the adversary when it ends', function* (ctx) {
    const g = ctx.g, d = g.duel, a = adversary(ctx);
    if (!d || !a) return;
    const seen = watchWounds(g, d, ctx.self, d.round, ctx.player, 'Bastien was wounded');
    d.atRoundEnd.push(function* () { if (!seen.hurt && g.whereIs(a)) yield* wound(g, a, 1, ctx, 'Bastien Girard'); });
  })],
});

// 6 · Katain DeWinter
// Reaction: When Katain performs an ability on a Ranged card, discard a card • Copy the effects.
// Technique: Engage Katain's equipped Ranged Weapon • +1[Parry].
const ranged = (c: CardInstance) => hasTrait(c, 'Ranged');
register('Katain DeWinter', {
  abilities: [
    {
      type: 'reaction', label: 'discard a card: copy the effects', on: { event: 'abilityResolved', moment: 'after' },
      when: (ctx) => { const src = ctx.ev?.source; return !!src && src.performer === ctx.self && ranged(src.self) && !src.cancelled && src.self !== ctx.self; },
      costs: [discardCards(1)],
      *effect(ctx) { yield* copyEffects({ ...ctx, performer: ctx.self }, ctx.ev!.source!.ability); },
    },
    technique('engage your Ranged Weapon: +1 Parry', function* (ctx) { boostPlayed(ctx, { parry: 1 }); }, {
      costs: [{
        label: "Engage Katain's equipped Ranged Weapon", can: (ctx) => ctx.self.attachments.some((a) => !a.engaged && ranged(a) && hasTrait(a, 'Weapon')),
        *pay(ctx) { const a = yield* pickOne(ctx, ctx.self.attachments.filter((x) => !x.engaged && ranged(x) && hasTrait(x, 'Weapon')), 'Engage which Ranged Weapon?'); return !!a && (yield* engage(ctx.g, a, ctx)); },
      }],
    }),
  ],
});

// 6 · Lorenzo de Zepeda
// Reaction: When you announce an ability • Resolve it as if you are not the first player.
// Technique: Reveal and replace the top card of the adversary's deck. When their next round begins, they may play it as their combat card
// by discarding a card. If they do not, wound them.
register('Lorenzo de Zepeda', {
  abilities: [
    {
      // Effects that ask "if you are the first player" check ctx.data.notFirst (e.g. Patricia Moustakas).
      type: 'reaction', label: 'resolve it as if you are not the first player', on: { event: 'ability', moment: 'after' },
      when: (ctx) => { const src = ctx.ev?.source; return !!src && src.player === ctx.player && ctx.g.firstPlayer === ctx.player && !src.data.notFirst && src.self !== ctx.self; },
      *effect(ctx) { ctx.ev!.source!.data.notFirst = true; ctx.g.addLog('It resolves as if they were not the first player.'); },
    },
    technique("reveal the adversary's top card: they play it next round, or are wounded", function* (ctx) {
      const g = ctx.g, d = g.duel, a = adversary(ctx);
      const p = a?.controller ? g.player(a.controller) : null;
      if (!d || !a || !p) return;
      if (!p.zones.factionDeck.length) g.reshuffleDiscard(p);
      const top = p.zones.factionDeck[0];
      if (!top) return;
      g.addLog(`Lorenzo reveals ${top.def.name} on top of ${p.name}'s deck.`);
      const theirs = d.round + 1;
      later(g, {
        label: `Lorenzo de Zepeda: ${a.def.name} plays ${top.def.name} or is wounded`, player: ctx.player, until: 'duel', on: { event: 'roundStart', moment: 'after' },
        when: (ev) => ev.amount === theirs && ev.card === a && g.duel === d,
        *effect() {
          const can = p.zones.factionDeck[0] === top && p.zones.hand.length > 0;
          const play = can && (yield* pickOption({ ...ctx, player: p.id }, `Lorenzo de Zepeda: discard a card to play ${top.def.name}, or ${a.def.name} is wounded`,
            [{ id: 'play', label: `Discard a card, play ${top.def.name}` }, { id: 'wound', label: 'Take a wound' }], p.id)) === 'play';
          if (play) { yield* discardFromHand(g, p.id, 1, ctx); d.forcedCard = { card: top, lethal: false }; }
          else yield* wound(g, a, 1, ctx, 'Lorenzo de Zepeda');
        },
      });
    }),
  ],
});

// 6 · Miyato and Ota
// Technique: After Miyato and Ota perform a Maneuver • Copy the effects. Send that combat card to The Locker. Usable once per day.
// Technique: Choose a Flourish in your discard pile and place it on top of your deck.
register('Miyato and Ota', {
  abilities: [
    technique('copy the Maneuver they just used; that card goes to The Locker', function* (ctx) {
      const m = ctx.g.duel?.lastManeuver;
      if (!m) return;
      ctx.g.addLog(`Miyato and Ota copy ${m.card.def.name}: ${m.ability.label}.`);
      yield* copyEffects({ ...ctx, performer: ctx.self }, m.ability);
      if (ctx.g.find(m.card.uuid)) { ctx.g.toLocker(m.card); ctx.g.addLog(`${m.card.def.name} goes to The Locker.`); }
    }, { limit: 'day', when: (ctx) => ctx.g.duel?.lastManeuver?.by === ctx.self.uuid }),
    technique('put a Flourish from your discard pile on top of your deck', function* (ctx) {
      const p = ctx.g.player(ctx.player)!;
      const c = yield* pickOne(ctx, p.zones.discard.filter((x) => hasTrait(x, 'Flourish')), 'Miyato and Ota: which Flourish?', { reveal: true });
      if (c) { ctx.g.detach(c); p.zones.factionDeck.unshift(c); ctx.g.addLog(`${c.def.name} goes on top of ${p.name}'s deck.`); }
    }, { when: (ctx) => ctx.g.player(ctx.player)!.zones.discard.some((x) => hasTrait(x, 'Flourish')) }),
  ],
});

// 6 · Uwe Zimmerman
// While using your abilities, Uwe may be considered a Mercenary. (For costs and effects.)
// While the adversary is a Sorcerer, Uwe's combat cards gain +1 [Thrust].
register('Uwe Zimmerman', {
  constant: (_g, self) => [
    { kind: 'traitFor', trait: 'Mercenary', applies: (c, user) => c === self && user === self.controller },
    { kind: 'combat', thrust: 1, applies: (part, _card, d) => part === self && hasTrait(d.challenger === self ? d.target : d.challenger, 'Sorcerer') },
  ],
});

// 5 · Grand Merchant Anghos
// City Reaction: When discarding cards to pay costs • One of your attachments discarded this way gains Wealth.
// Technique: If Anghos has more [Inf] than the adversary • +1[Parry].
register('Grand Merchant Anghos', {
  abilities: [
    {
      type: 'reaction', city: true, label: 'one attachment you discard counts as Wealth', on: { event: 'payCost', moment: 'before' },
      when: (ctx) => ctx.ev?.player === ctx.player && !(ctx.ev.data as { wealth?: unknown })?.wealth && ctx.g.player(ctx.player)!.zones.hand.some((c) => c.def.type === 'attachment' && c !== ctx.ev?.card),
      *effect(ctx) { (ctx.ev!.data as { wealth?: unknown }).wealth = { test: (c: CardInstance) => c.def.type === 'attachment', max: 1 }; ctx.g.addLog('One attachment discarded to pay counts as Wealth.'); },
    },
    technique('+1 Parry (more Influence)', function* (ctx) { boostPlayed(ctx, { parry: 1 }); }, { when: (ctx) => { const a = adversary(ctx); return !!a && stat(ctx.self, 'influence') > stat(a, 'influence'); } }),
  ],
});

// 5 · Guillén de Murrieta
// While an opponent has more Renown than you, Guillén gains +1 [Com].
// City Action: Discard a card • Move an adjacent Renown to this location.
register('Guillén de Murrieta', {
  constant: (g, self) => [{ kind: 'stat', stat: 'combat', n: 1, applies: (c) => c === self && g.players.some((p) => p.id !== self.controller && p.renown > (g.player(self.controller)?.renown ?? 0)) }],
  abilities: [{
    type: 'action', city: true, label: 'discard a card: move an adjacent Renown here', costs: [discardCards(1)],
    when: (ctx) => { const w = here(ctx.g, ctx.self); return isCity(w) && adjacentCity(w).some((l) => l !== w && ctx.g.location(l)!.renown > 0); },
    *effect(ctx) { const w = here(ctx.g, ctx.self); if (isCity(w)) yield* pullAdjacentRenown(ctx, w); },
  }],
});

// 5 · Lucas Martinez - Doomed
// Forced: After Lucas Martinez "Doomed" is mustered, send Lucas Martinez "Damned" to The Locker from out of play.
// Forced: After this card is sent to The Locker • Muster Lucas Martinez "Damned" at that location from The Locker.
const DAMNED = 'Lucas Martinez - Damned';
register('Lucas Martinez - Doomed', {
  abilities: [
    {
      type: 'forced', performer: 'none', label: 'Lucas Martinez "Damned" waits in The Locker', on: { event: 'muster', moment: 'after' }, when: (ctx) => ctx.ev?.card === ctx.self,
      *effect(ctx) {
        const id = idOf(DAMNED), p = ctx.g.player(ctx.self.owner);
        if (!id || !p || p.zones.locker.some((c) => c.def.name === DAMNED)) return;
        p.zones.locker.push(ctx.g.make(id, p.id));
        ctx.g.addLog('Lucas Martinez "Damned" is put into The Locker.');
      },
    },
    {
      type: 'forced', performer: 'none', zone: 'any', label: 'Lucas Martinez "Damned" rises where he fell', on: { event: 'toLocker', moment: 'after' }, when: (ctx) => ctx.ev?.card === ctx.self,
      *effect(ctx) {
        const p = ctx.g.player(ctx.self.owner), w = ctx.ev!.was?.where;
        const damned = p?.zones.locker.find((c) => c.def.name === DAMNED);
        if (p && damned && w) yield* muster(ctx.g, damned, p.id, w, ctx);
      },
    },
  ],
});

// 0 · Lucas Martinez - Damned
// Lucas Martinez "Damned" cannot be in an Approach deck and can only be mustered from The Locker instead.
// Reaction: After Lucas musters, put your risk from The Locker into your hand.
// Forced: At the beginning of Dawn, destroy Lucas.
register(DAMNED, {
  abilities: [
    {
      type: 'reaction', label: 'put a risk from The Locker into your hand', on: { event: 'muster', moment: 'after' },
      when: (ctx) => ctx.ev?.card === ctx.self && ctx.g.player(ctx.player)!.zones.locker.some((c) => c.def.type === 'risk'),
      *effect(ctx) {
        const p = ctx.g.player(ctx.player)!;
        const r = yield* pickOne(ctx, p.zones.locker.filter((c) => c.def.type === 'risk'), 'Lucas "Damned": take which risk?', { reveal: true });
        if (r) { ctx.g.relocate(r, p.zones.hand); ctx.g.addLog(`${p.name} takes ${r.def.name} from The Locker.`); }
      },
    },
    { type: 'forced', performer: 'none', label: 'destroy Lucas at the beginning of Dawn', on: { event: 'phaseStart', moment: 'after' }, when: (ctx) => ctx.ev?.phase === 'dawn', *effect(ctx) { yield* destroy(ctx.g, ctx.self, ctx); } },
  ],
});

// 5 · Mōri Daichi
// Daichi cannot refuse challenges issued by characters with greater [Com]. When Daichi issues a challenge, characters with greater [Com] cannot refuse.
// Gambling Technique: If Daichi's combat card is a Flourish or Sorcery • +1[Riposte]
register('Mōri Daichi', {
  constant: (_g, self) => [{ kind: 'noRefuse', applies: (t, ch) => (t === self && stat(ch, 'combat') > stat(self, 'combat')) || (ch === self && stat(t, 'combat') > stat(self, 'combat')) }],
  abilities: [technique('+1 Riposte (Flourish or Sorcery)', function* (ctx) { boostPlayed(ctx, { riposte: 1 }); }, {
    gambling: true, when: (ctx) => { const c = playedCard(ctx.g); return !!c && isA(c, 'Flourish', 'Sorcery'); },
  })],
});

// 5 · Soline el Gato (character)
// City Reaction: After a character moves to this location • Move Soline to any City location.
// City Action: Engage Soline • Pressure this location with [Fin]. You succeed even if tied. If successful, claim it or engage an opposing character.
register('Soline el Gato', {
  abilities: [
    {
      type: 'reaction', city: true, label: 'move Soline to any City location', on: { event: 'move', moment: 'after' },
      when: (ctx) => ctx.ev?.card !== ctx.self && ctx.ev?.to === here(ctx.g, ctx.self),
      *effect(ctx) { const w = here(ctx.g, ctx.self); const to = yield* pickLocation(ctx, cityLocations(ctx.g).filter((l) => l !== w), 'Soline: move where?'); if (to) yield* move(ctx.g, ctx.self, to, ctx); },
    },
    {
      type: 'action', city: true, label: 'pressure with Finesse (ties win): claim, or engage an opposing character', costs: [engageSelf],
      *effect(ctx) {
        const w = here(ctx.g, ctx.self);
        if (!isCity(w) || !(yield* pressure(ctx.g, w, ctx.player, 'finesse', ctx.self, ctx, { tieWins: true }))) return;
        const foes = opposing(ctx.g, ctx.self).filter((c) => !c.engaged);
        const pick = foes.length ? yield* pickOption(ctx, 'Soline: claim the location, or engage an opposing character?', [{ id: 'claim', label: 'Claim it' }, { id: 'engage', label: 'Engage an opposing character' }]) : 'claim';
        if (pick === 'claim') { yield* claim(ctx.g, w, ctx.player, ctx); return; }
        const c = yield* pickOne(ctx, foes, 'Soline: engage which character?');
        if (c) yield* engage(ctx.g, c, ctx);
      },
    },
  ],
});

// 5 · Valeri Mikhailov
// Action: Engage Valeri and target an enemy character at an adjacent City location • Move Valeri there and issue them a [combat] challenge.
// Other characters cannot intervene.
// Technique: +1 [Thrust]. If Valeri has fewer wounds than the adversary, +1 [Riposte] instead.
register('Valeri Mikhailov', {
  abilities: [
    {
      type: 'action', label: 'move to an adjacent enemy and challenge them (no intervening)', costs: [engageSelf],
      targets: { foe: target('target an enemy character at an adjacent City location', (ctx) => adjacentChars(ctx.g, here(ctx.g, ctx.self)).concat(here(ctx.g, ctx.self) === 'home' ? enemiesOf(ctx.g, ctx.player) : [])
        .filter((c) => c.controller !== ctx.player && isCity(ctx.g.whereIs(c)) && ctx.g.whereIs(c) !== here(ctx.g, ctx.self))) },
      *effect(ctx) {
        const foe = ctx.targets.foe as CardInstance, w = ctx.g.whereIs(foe);
        if (!isCity(w) || !(yield* move(ctx.g, ctx.self, w, ctx))) return;
        yield* challenge(ctx.g, ctx.self, foe, 'combat', ctx, { noIntervene: true });
      },
    },
    technique('+1 Thrust (+1 Riposte instead with fewer wounds)', function* (ctx) {
      const a = adversary(ctx);
      boostPlayed(ctx, a && ctx.self.wounds < a.wounds ? { riposte: 1 } : { thrust: 1 });
    }),
  ],
});

// 4 · "Padre" Anibal
// During pressures, while Aníbal is at a location with one or fewer Renown, he gains +2 [Inf].
// City Action: If Aníbal's location has no Renown • En garde him.
register('"Padre" Anibal', {
  constant: (g, self) => [{ kind: 'pressureBonus', n: 2, applies: (c) => c === self && isCity(g.whereIs(self)) && g.location(g.whereIs(self) as LocationId)!.renown <= 1 }],
  abilities: [{
    type: 'action', city: true, label: 'en garde him (no Renown here)',
    when: (ctx) => ctx.self.engaged && isCity(here(ctx.g, ctx.self)) && ctx.g.location(here(ctx.g, ctx.self) as LocationId)!.renown === 0,
    *effect(ctx) { yield* enGarde(ctx.g, ctx.self, ctx); },
  }],
});

// 4 · Cesca del Rosso (character)
// Sorcerer City Action: Reveal the top card of your deck. If it is a Sorcery, put it into your hand. If not, you may sink it.
// Reaction: After Cesca performed a Sorcerer Ability, or one targeted a character at this location • Wound her. Cesca performs a copy of it,
// paying all costs. (Can choose new targets.)
register('Cesca del Rosso', {
  abilities: [
    {
      type: 'action', city: true, trait: 'Sorcerer', label: 'reveal your top card: a Sorcery goes to your hand',
      *effect(ctx) {
        const p = ctx.g.player(ctx.player)!;
        if (!p.zones.factionDeck.length) ctx.g.reshuffleDiscard(p);
        const top = p.zones.factionDeck[0];
        if (!top) return;
        ctx.g.addLog(`Cesca reveals ${top.def.name}.`);
        if (hasTrait(top, 'Sorcery')) { ctx.g.relocate(top, p.zones.hand); ctx.g.addLog(`${top.def.name} goes into ${p.name}'s hand.`); }
        else if (yield* confirm(ctx.g, ctx.player, `Cesca: sink ${top.def.name}?`)) sink(ctx.g, top);
      },
    },
    {
      type: 'reaction', label: 'wound her: she performs a copy of that Sorcerer ability', on: { event: 'abilityResolved', moment: 'after' },
      when: (ctx) => {
        const src = ctx.ev?.source, w = here(ctx.g, ctx.self);
        if (!src || src.ability.trait !== 'Sorcerer' || src.cancelled || src.self === ctx.self || !ctx.g.whereIs(ctx.self)) return false;
        return src.performer === ctx.self || Object.values(src.targets).some((t) => t && typeof t === 'object' && 'uuid' in t && isCity(w) && ctx.g.whereIs(t as CardInstance) === w);
      },
      *effect(ctx) {
        const src = ctx.ev!.source!;
        yield* wound(ctx.g, ctx.self, 1, ctx, 'Cesca del Rosso');
        if (!ctx.g.whereIs(ctx.self)) return;
        ctx.g.addLog(`Cesca performs a copy of ${src.self.def.name}.`);
        if (!(yield* performCopy(ctx, src.ability, ctx.self))) ctx.g.addLog('The copy cannot be performed.');
      },
    },
  ],
});

// 4 · Turais Dall
// Berserker Reaction: When Turais issues a challenge, wound him • En garde him.
// Berserker Technique: Wound Turais • Remove all threat from him.
register('Turais Dall', {
  abilities: [
    {
      type: 'reaction', trait: 'Berserker', label: 'wound him: en garde him', on: { event: 'challenge', moment: 'after' },
      when: (ctx) => ctx.ev?.data?.challenger === ctx.self && ctx.self.engaged, costs: [woundSelf],
      *effect(ctx) { if (ctx.g.whereIs(ctx.self)) yield* enGarde(ctx.g, ctx.self, ctx); },
    },
    technique('wound him: remove all his threat', function* (ctx) { const d = ctx.g.duel; if (d && ctx.g.whereIs(ctx.self)) { d.pools[ctx.self.uuid] = 0; ctx.g.addLog('Turais shrugs off all his threat.'); } }, { trait: 'Berserker', costs: [woundSelf] }),
  ],
});

// 4 · Yevgeni (character)
// At the beginning of Dusk, you may look at the top three cards of the City Deck. If you do, sink one and replace the others in any order.
// Gambling Technique: Look at your adversary's hand.
function* reorderCityDeck(ctx: Ctx, n: number, sinkOne: boolean) {
  const g = ctx.g, top = g.cityDeck.slice(0, n);
  if (!top.length) return;
  let rest = top;
  if (sinkOne) {
    const s = yield* pickOne(ctx, top, `${ctx.self.def.name}: sink which City card?`, { reveal: true });
    if (s) { g.cityDeck.splice(g.cityDeck.indexOf(s), 1); g.cityDeck.push(s); rest = top.filter((c) => c !== s); }
  }
  const ordered: CardInstance[] = [];
  while (rest.length > 1) {
    const c = yield* pickOne(ctx, rest, `${ctx.self.def.name}: which City card goes ${ordered.length ? 'next' : 'on top'}?`, { reveal: true });
    if (!c) break;
    ordered.push(c); rest = rest.filter((x) => x !== c);
  }
  ordered.push(...rest);
  for (const c of ordered) g.cityDeck.splice(g.cityDeck.indexOf(c), 1);
  g.cityDeck.unshift(...ordered);
  g.addLog(`${g.player(ctx.player)!.name} looks at the top of the City Deck.`);
}
register('Yevgeni', {
  abilities: [
    {
      type: 'reaction', label: 'look at the top three City cards, sink one', on: { event: 'phaseStart', moment: 'after' }, when: (ctx) => ctx.ev?.phase === 'dusk' && ctx.g.cityDeck.length > 0,
      *effect(ctx) { yield* reorderCityDeck(ctx, 3, true); },
    },
    technique("look at the adversary's hand", function* (ctx) {
      const a = adversary(ctx), p = a?.controller ? ctx.g.player(a.controller) : null;
      if (!p) return;
      yield* pickCards(ctx.g, ctx.player, `${p.name}'s hand`, p.zones.hand.map((c) => c.uuid), { min: 0, max: 0, optional: true, reveal: p.zones.hand.map((c) => ctx.g.cardView(c)), okLabel: 'OK' });
      ctx.g.addLog(`${ctx.g.player(ctx.player)!.name} looks at ${p.name}'s hand.`);
    }, { gambling: true }),
  ],
});

// 3 · Aldo Bussotti
// Aldo gains +1 [Inf] for each Renown at this location.
// City Action: Move a Renown from a location you control to this one.
register('Aldo Bussotti', {
  constant: (g, self) => { const w = g.whereIs(self); const n = isCity(w) ? g.location(w)!.renown : 0; return n ? [{ kind: 'stat', stat: 'influence', n, applies: (c) => c === self }] : []; },
  abilities: [{
    type: 'action', city: true, label: 'move a Renown here from a location you control',
    when: (ctx) => ctx.g.locations.some((l) => l.controller === ctx.player && l.renown > 0 && l.id !== here(ctx.g, ctx.self)),
    *effect(ctx) {
      const w = here(ctx.g, ctx.self);
      const from = yield* pickLocation(ctx, ctx.g.locations.filter((l) => l.controller === ctx.player && l.renown > 0 && l.id !== w).map((l) => l.id), 'Aldo: take a Renown from where?');
      if (isCity(from) && isCity(w)) yield* moveRenown(ctx.g, from, w, 1, ctx);
    },
  }],
});

// 3 · Axelle Hubert
// While you control a Duelist at this location, Axelle gains +1[fin] and +1 [inf].
// Reaction: During a duel, after an opposing adversary announces their combat card • Your participant gains a threat. If Axelle is en garde, the
// adversary also gains a threat.
const duelistWith = (g: Game, self: CardInstance) => isCity(g.whereIs(self)) && mineAt(g, self.controller!, g.whereIs(self)).some((c) => c !== self && hasTrait(c, 'Duelist'));
register('Axelle Hubert', {
  constant: (g, self) => [
    { kind: 'stat', stat: 'finesse', n: 1, applies: (c) => c === self && duelistWith(g, self) },
    { kind: 'stat', stat: 'influence', n: 1, applies: (c) => c === self && duelistWith(g, self) },
  ],
  abilities: [{
    type: 'reaction', label: 'your participant gains a threat (and the adversary, if Axelle is en garde)', on: { event: 'combatCard', moment: 'after' },
    when: (ctx) => { const d = ctx.g.duel, who = ctx.ev?.data?.participant as CardInstance | undefined; return !!d && !!who && who.controller !== ctx.player && [d.challenger, d.target].some((c) => c.controller === ctx.player) && !ctx.ev?.data?.additional; },
    *effect(ctx) {
      const d = ctx.g.duel!, mine = [d.challenger, d.target].find((c) => c.controller === ctx.player)!;
      addThreat(ctx.g, d, mine, 1);
      if (!ctx.self.engaged) addThreat(ctx.g, d, adversaryOf(d, mine), 1);
    },
  }],
});

// 3 · Hans Offenheim
// En Garde — When an opposing character recruits a Mercenary, they gain +1 cost.
// City Action: Move target Mercenary at this location Home. (The Mercenary must be in play and not available.)
register('Hans Offenheim', {
  constant: (g, self) => [{ kind: 'cost', n: 1, applies: (card, player) => !self.engaged && player !== self.controller && isMercenary(card) && card.controller === null
    && isCity(g.whereIs(self)) && g.whereIs(card) === g.whereIs(self) }],
  abilities: [{
    type: 'action', city: true, label: 'move a Mercenary here Home',
    targets: { merc: target('target a Mercenary in play at this location', (ctx) => charactersAt(ctx.g, here(ctx.g, ctx.self)).filter((c) => isMercenary(c) && c.controller !== null)) },
    *effect(ctx) { yield* move(ctx.g, ctx.targets.merc, 'home', ctx); },
  }],
});

// 3 · Iago Carlos de Soldano
// While Iago is participating in a duel, he gains Pirate and Scoundrel.
// Technique: +1[thr] or +1[par]. At the start of the adversary's next round, you may add a threat to Iago.
register('Iago Carlos de Soldano', {
  constant: (g, self) => (inDuel(g, self) ? ['Pirate', 'Scoundrel'].map((t) => ({ kind: 'trait' as const, trait: t, applies: (c: CardInstance) => c === self })) : []),
  abilities: [technique('+1 Thrust or +1 Parry', function* (ctx) {
    const pick = yield* pickOption(ctx, 'Iago: choose', [{ id: 'thrust', label: '+1 Thrust' }, { id: 'parry', label: '+1 Parry' }]);
    boostPlayed(ctx, { [pick]: 1 });
    const g = ctx.g, d = g.duel;
    if (!d) return;
    const theirs = d.round + 1;
    later(g, {
      label: 'Iago may take a threat', player: ctx.player, until: 'duel', on: { event: 'roundStart', moment: 'after' }, when: (ev) => ev.amount === theirs && g.duel === d,
      *effect() { if (g.whereIs(ctx.self) && (yield* confirm(g, ctx.player, 'Iago: add a threat to Iago?'))) addThreat(g, d, ctx.self, 1); },
    });
  })],
});

// 3 · Ivy
// When your participant at this location gambles, they reveal an additional card.
// Sorcerer City Reaction: After your participant reveals their gambled cards • Put a revealed Sorcery into your hand. (Before choosing one.)
register('Ivy', {
  constant: (g, self) => [{ kind: 'gambleExtra', n: 1, applies: (c) => c.controller === self.controller && isCity(g.whereIs(self)) && g.whereIs(c) === g.whereIs(self) }],
  abilities: [{
    type: 'reaction', city: true, trait: 'Sorcerer', label: 'put a revealed Sorcery into your hand', on: { event: 'gamble', moment: 'before' },
    when: (ctx) => {
      const who = ctx.ev?.card, shown = ctx.ev?.data?.revealed as CardInstance[] | undefined;
      return !!who && who.controller === ctx.player && ctx.g.whereIs(who) === here(ctx.g, ctx.self) && !!shown?.some((c) => hasTrait(c, 'Sorcery'));
    },
    *effect(ctx) {
      const shown = ctx.ev!.data!.revealed as CardInstance[];
      const c = yield* pickOne(ctx, shown.filter((x) => hasTrait(x, 'Sorcery')), 'Ivy: put which Sorcery into your hand?', { reveal: true });
      if (!c) return;
      shown.splice(shown.indexOf(c), 1);
      ctx.g.relocate(c, ctx.g.player(ctx.player)!.zones.hand);
      ctx.g.addLog(`Ivy takes ${c.def.name} into ${ctx.g.player(ctx.player)!.name}'s hand.`);
    },
  }],
});

// 3 · Rena Klingenhalter
// Rena may intervene by engaging her equipped Weapon instead of herself. She may do this even while engaged.
// While Rena has a Weapon equipped, she gains +1 [Com].
const readyWeapon = (c: CardInstance) => c.attachments.find((a) => !a.faceDown && !a.engaged && hasTrait(a, 'Weapon')) ?? null;
register('Rena Klingenhalter', {
  constant: (_g, self) => [
    { kind: 'intervene', whileEngaged: true, applies: (c) => c === self && !!readyWeapon(self), engageInstead: (c) => readyWeapon(c) },
    { kind: 'stat', stat: 'combat', n: 1, applies: (c) => c === self && equippedWith(self, 'Weapon') },
  ],
});

// 3 · Solomonia Saboruvya
// While [Forums] is uncontrolled, Solomonia cannot be challenged.
// While Solomonia is at [Forums], add +1 to your total during [Inf] pressures at adjacent locations.
register('Solomonia Saboruvya', {
  constant: (g, self) => [
    { kind: 'cannot', what: 'beChallenged', applies: (c) => c === self && !g.location('forums')!.controller },
    { kind: 'pressureTotal', applies: (loc, s, player) => (s === 'influence' && player === self.controller && g.whereIs(self) === 'forums' && loc !== 'forums' ? 1 : 0) },
  ],
});

// 3 · Térence Rois
// Térence cannot issue [Com] challenges.
// While Térence is participating in a duel at [bazaar], set his [Com] as equal to his [Inf].
// City Reaction: After a character equips an attachment at [Bazaar] • Draw a card.
register('Térence Rois', {
  constant: (g, self) => [
    { kind: 'cannot', what: 'issueCombatChallenge', applies: (c) => c === self },
    { kind: 'setStat', stat: 'combat', value: (c) => stat(c, 'influence'), applies: (c) => c === self && inDuel(g, self) && g.whereIs(self) === 'bazaar' },
  ],
  abilities: [{
    type: 'reaction', city: true, label: 'draw a card', on: { event: 'equip', moment: 'after' },
    when: (ctx) => here(ctx.g, ctx.self) === 'bazaar' && ctx.g.whereIs((ctx.ev?.data?.host as CardInstance | undefined) ?? ctx.self) === 'bazaar' && !!ctx.ev?.data?.host,
    *effect(ctx) { yield* draw(ctx.g, ctx.player, 1, ctx); },
  }],
});

// 3 · Tomoe Sango
// During a duel, Sango's adversary has -1 [fin].
// En Garde Reaction: At the end of High Drama, if Sango's location is uncontrolled • Claim her location.
register('Tomoe Sango', {
  constant: (g, self) => (inDuel(g, self) ? [{ kind: 'stat', stat: 'finesse', n: -1, applies: (c) => c === adversaryOf(g.duel!, self) }] : []),
  abilities: [{
    type: 'reaction', enGarde: true, label: 'claim her uncontrolled location', on: { event: 'phaseEnd', moment: 'before' },
    when: (ctx) => ctx.ev?.phase === 'highDrama' && isCity(here(ctx.g, ctx.self)) && !ctx.g.location(here(ctx.g, ctx.self) as LocationId)!.controller,
    *effect(ctx) { const w = here(ctx.g, ctx.self); if (isCity(w)) yield* claim(ctx.g, w, ctx.player, ctx); },
  }],
});

// 2 · Aimée Barrere
// After an opponent's effect engages your other Musketeer at this location, they may en garde.
// En Garde Technique: +1[thr]
// Technique: Copy the effects of a Technique on your other Musketeer at this location. (Not one of their attachments.)
const otherMusketeers = (ctx: Ctx) => mineAt(ctx.g, ctx.player, here(ctx.g, ctx.self)).filter((c) => c !== ctx.self && hasTrait(c, 'Musketeer'));
register('Aimée Barrere', {
  abilities: [
    {
      type: 'forced', label: 'your Musketeer may en garde', on: { event: 'engage', moment: 'after' },
      when: (ctx) => { const c = ctx.ev?.card; return !!c && c !== ctx.self && !!ctx.ev?.source && ctx.ev.source.player !== ctx.player && c.controller === ctx.player && hasTrait(c, 'Musketeer') && isCity(here(ctx.g, ctx.self)) && ctx.g.whereIs(c) === here(ctx.g, ctx.self); },
      *effect(ctx) { const c = ctx.ev!.card!; if (c.engaged && (yield* confirm(ctx.g, ctx.player, `Aimée Barrere: ${c.def.name} en gardes?`))) yield* enGarde(ctx.g, c, ctx); },
    },
    technique('+1 Thrust', function* (ctx) { boostPlayed(ctx, { thrust: 1 }); }, { enGarde: true }),
    technique('copy a Technique of your other Musketeer here', function* (ctx) {
      const options = otherMusketeers(ctx).flatMap((c) => abilitiesOf(c).filter((a) => a.type === 'technique' && !a.label.startsWith('copy')).map((ability) => ({ c, ability })));
      const pick = yield* pickOption(ctx, 'Aimée: copy which Technique?', options.map((o, i) => ({ id: String(i), label: `${o.c.def.name}: ${o.ability.label}` })));
      const o = options[Number(pick)];
      if (o) yield* copyEffects(ctx, o.ability);
    }, { when: (ctx) => otherMusketeers(ctx).some((c) => abilitiesOf(c).some((a) => a.type === 'technique' && !a.label.startsWith('copy'))) }),
  ],
});

// 2 · Don Constanzo Scarpa (character)
// City Action: Your Thug at this location issues a [Com] challenge to target opposing character.
// City Reaction: After your Thug is destroyed • Put a different Thug into play at your Home from your hand or discard pile, at -1 cost.
register('Don Constanzo Scarpa', {
  abilities: [
    {
      type: 'action', city: true, label: 'your Thug here issues a Combat challenge', when: (ctx) => mineAt(ctx.g, ctx.player, here(ctx.g, ctx.self)).some(isThug),
      targets: { foe: opposingCharacter() },
      *effect(ctx) {
        const t = yield* pickOne(ctx, mineAt(ctx.g, ctx.player, here(ctx.g, ctx.self)).filter(isThug), 'Don Constanzo: which Thug challenges?');
        if (t) yield* challenge(ctx.g, t, ctx.targets.foe, 'combat', ctx);
      },
    },
    {
      type: 'reaction', city: true, label: 'put a different Thug into play at Home (−1 cost)', on: { event: 'destroy', moment: 'after' },
      when: (ctx) => { const c = ctx.ev?.card; return !!c && isThug(c) && ctx.ev?.was?.controller === ctx.player; },
      *effect(ctx) {
        const g = ctx.g, p = g.player(ctx.player)!, dead = ctx.ev!.card!;
        const options = [...p.zones.hand, ...p.zones.discard].filter((c) => isThug(c) && isCharacter(c) && c.def.name !== dead.def.name);
        const t = yield* pickOne(ctx, options, 'Don Constanzo: which Thug?', { optional: true, reveal: true });
        if (!t) return;
        const cost = Math.max(0, costOf(g, t, ctx.player) - 1);
        if (!canAfford(g, ctx.player, cost, { exclude: t }) || !(yield* payWealth(g, ctx.player, cost, t.def.name, { exclude: t, card: t, cancellable: false }))) return;
        yield* putIntoPlay(g, t, ctx.player, 'home', ctx);
        yield* crewCap(g, ctx.player);
      },
    },
  ],
});

// 2 · Jak-Sen
// When Jak-Sen's combat card is a Sorcery, gain Lethal.
// City Reaction: When your character at Jak-Sen's location would be moved or engaged by an opponent's effect • Cancel that move or engage.
register('Jak-Sen', {
  constant: (_g, self) => [{ kind: 'combat', lethal: true, applies: (part, card) => part === self && hasTrait(card, 'Sorcery') }],
  abilities: [{
    type: 'reaction', city: true, label: 'cancel that move or engage', on: [{ event: 'move', moment: 'before' }, { event: 'engage', moment: 'before' }],
    when: (ctx) => { const c = ctx.ev?.card; return !!c && isCharacter(c) && c.controller === ctx.player && !!ctx.ev?.source && ctx.ev.source.player !== ctx.player && !ctx.ev.cancelled && ctx.g.whereIs(c) === here(ctx.g, ctx.self); },
    *effect(ctx) { ctx.ev!.cancelled = true; ctx.g.addLog('Jak-Sen cancels it.'); },
  }],
});

// 2 · Monet Dantès
// En Garde Reaction: After Monet moves to a City location • Reveal the top four cards of your deck. You may equip a revealed attachment to a
// character you control at this location, paying all costs. Discard any then sink the rest.
register('Monet Dantès', {
  abilities: [{
    type: 'reaction', enGarde: true, label: 'reveal four cards; equip an attachment from them', on: { event: 'move', moment: 'after' },
    when: (ctx) => ctx.ev?.card === ctx.self && isCity(here(ctx.g, ctx.self)),
    *effect(ctx) {
      const g = ctx.g, p = g.player(ctx.player)!, w = here(g, ctx.self);
      if (p.zones.factionDeck.length < 4) g.reshuffleDiscard(p);
      let top = p.zones.factionDeck.slice(0, 4);
      g.addLog(`Monet reveals ${top.map((c) => c.def.name).join(', ')}.`);
      const att = yield* pickOne(ctx, top.filter((c) => c.def.type === 'attachment'), 'Monet: equip which attachment? (optional)', { optional: true, reveal: true });
      if (att) {
        const host = yield* pickOne(ctx, mineAt(g, ctx.player, w), `Monet: equip ${att.def.name} to whom?`);
        const cost = host ? costOf(g, att, ctx.player, host) : 0;
        if (host && canAfford(g, ctx.player, cost, { exclude: att }) && (yield* payWealth(g, ctx.player, cost, att.def.name, { exclude: att, card: att, cancellable: false }))) {
          if (yield* equip(g, host, att, ctx.player, ctx)) top = top.filter((c) => c !== att);
        }
      }
      top = top.filter((c) => p.zones.factionDeck.includes(c));
      const ids = yield* pickCards(g, ctx.player, 'Monet: discard any of these (the rest sink)', top.map((c) => c.uuid), { min: 0, max: top.length, optional: true, reveal: top.map((c) => g.cardView(c)), okLabel: 'Discard' });
      for (const c of top) { if (ids.includes(c.uuid)) { g.detach(c); p.zones.discard.push(c); } else sink(g, c); }
    },
  }],
});

// 2 · Tomas E Spielen
// City Reaction: When a non-Artifact attachment equipped to your character at this location would be put into a discard pile • Equip it to your
// character at this location instead, paying all costs. (We catch it when it is destroyed or discarded from play by an effect.)
// Technique: Destroy an attachment equipped to Tomas • +2 thrust.
register('Tomas E Spielen', {
  abilities: [
    {
      type: 'reaction', city: true, label: 'equip it to your character here instead', on: { event: 'discardFromPlay', moment: 'before' },
      when: (ctx) => {
        const a = ctx.ev?.card, g = ctx.g;
        if (!a || a.def.type !== 'attachment' || hasTrait(a, 'Artifact') || ctx.ev?.cancelled) return false;
        const host = g.find(a.uuid)?.host;
        return !!host && host.controller === ctx.player && g.whereIs(host) === here(g, ctx.self) && isCity(here(g, ctx.self));
      },
      *effect(ctx) {
        const g = ctx.g, a = ctx.ev!.card!, old = g.find(a.uuid)?.host;
        const hosts = mineAt(g, ctx.player, here(g, ctx.self)).filter((c) => c !== old);
        const host = yield* pickOne(ctx, hosts.length ? hosts : mineAt(g, ctx.player, here(g, ctx.self)), `Tomas: equip ${a.def.name} to whom?`);
        const cost = host ? costOf(g, a, ctx.player, host) : 0;
        if (!host || !canAfford(g, ctx.player, cost) || !(yield* payWealth(g, ctx.player, cost, a.def.name, { card: a, cancellable: false }))) return;
        ctx.ev!.cancelled = true;
        yield* equip(g, host, a, ctx.player, ctx);
      },
    },
    technique('destroy one of his attachments: +2 Thrust', function* (ctx) { boostPlayed(ctx, { thrust: 2 }); }, {
      costs: [{
        label: 'Destroy an attachment equipped to Tomas', can: (ctx) => ctx.self.attachments.some((a) => !a.faceDown),
        *pay(ctx) { const a = yield* pickOne(ctx, ctx.self.attachments.filter((x) => !x.faceDown), 'Tomas: destroy which attachment?'); return !!a && (yield* destroy(ctx.g, a, ctx)); },
      }],
    }),
  ],
});

// 2 · Urraca de Murrieta
// Reaction: After you add a Renown to a location, discard a card • Add another Renown to that location. (Moving Renown is not adding Renown.)
register('Urraca de Murrieta', {
  abilities: [{
    type: 'reaction', label: 'discard a card: add another Renown there', on: { event: 'renownAdded', moment: 'after' },
    when: (ctx) => ctx.ev?.source?.player === ctx.player && !!ctx.ev.location, costs: [discardCards(1)],
    *effect(ctx) { yield* addRenown(ctx.g, ctx.ev!.location!, 1, ctx); },
  }],
});

// 1 · Aja
// City Action: Engage Aja • Issue a [Com] challenge to target opposing character. Only characters with 3[Fin] or more may intervene or refuse the challenge.
// Gambling Technique: If the adversary is wounded • Gain Lethal.
register('Aja', {
  abilities: [
    {
      type: 'action', city: true, label: 'issue a Combat challenge (only 3+ Finesse may refuse or intervene)', costs: [engageSelf], targets: { foe: opposingCharacter() },
      *effect(ctx) { const f3 = (c: CardInstance) => stat(c, 'finesse') >= 3; yield* challenge(ctx.g, ctx.self, ctx.targets.foe, 'combat', ctx, { canRefuse: f3, canIntervene: f3 }); },
    },
    technique('gain Lethal (the adversary is wounded)', function* (ctx) { gainLethal(ctx); }, { gambling: true, when: (ctx) => (adversary(ctx)?.wounds ?? 0) > 0 }),
  ],
});

// 1 · Benci Bommarito
// While Benci is opposed by two or more wounded characters, he gains +1[com].
// Technique: Look at the top two cards of your deck. You may sink one or both and return the others in the same order.
register('Benci Bommarito', {
  constant: (g, self) => [{ kind: 'stat', stat: 'combat', n: 1, applies: (c) => c === self && opposing(g, self).filter((x) => x.wounds > 0).length >= 2 }],
  abilities: [technique('look at your top two cards; sink any', function* (ctx) {
    const g = ctx.g, p = g.player(ctx.player)!, top = p.zones.factionDeck.slice(0, 2);
    const ids = yield* pickCards(g, ctx.player, 'Benci: sink which? (the others stay in order)', top.map((c) => c.uuid), { min: 0, max: top.length, optional: true, reveal: top.map((c) => g.cardView(c)), okLabel: 'Sink' });
    for (const c of top.filter((x) => ids.includes(x.uuid))) sink(g, c);
  })],
});

// 1 · Joern Keitelsson
// Forced: After Joern musters • Wound him.
// During Dusk, Joern has -3 Resolve. (Characters are destroyed when their wounds equal their Resolve.)
// When Joern's challenge is refused, he heals a wound.
register('Joern Keitelsson', {
  constant: (g, self) => (g.phase === 'dusk' ? [{ kind: 'stat', stat: 'resolve', n: -3, applies: (c) => c === self }] : []),
  abilities: [
    { type: 'forced', label: 'wound him', on: { event: 'muster', moment: 'after' }, when: (ctx) => ctx.ev?.card === ctx.self, *effect(ctx) { yield* wound(ctx.g, ctx.self, 1, ctx, 'Joern Keitelsson'); } },
    {
      type: 'forced', label: 'at Dusk his Resolve drops by 3', on: { event: 'phaseStart', moment: 'after' },
      when: (ctx) => ctx.ev?.phase === 'dusk' && ctx.self.wounds >= stat(ctx.self, 'resolve'),
      *effect(ctx) { ctx.g.addLog('Joern cannot hold on through the night.'); yield* destroy(ctx.g, ctx.self, ctx); },
    },
    { type: 'forced', label: 'he heals a wound', on: { event: 'refuse', moment: 'after' }, when: (ctx) => ctx.ev?.data?.challenger === ctx.self && ctx.self.wounds > 0, *effect(ctx) { yield* heal(ctx.g, ctx.self, 1, ctx); } },
  ],
});

// 1 · Nazem ibn Umur
// Nazem gains +1 [Inf] for each engaged enemy character at his location.
// When Nazem issues a challenge to an enemy character, if they refuse, engage them.
register('Nazem ibn Umur', {
  constant: (g, self) => { const n = opposing(g, self).filter((c) => c.engaged).length; return n ? [{ kind: 'stat', stat: 'influence', n, applies: (c) => c === self }] : []; },
  abilities: [{
    type: 'forced', label: 'engage the refusing character', on: { event: 'refuse', moment: 'after' },
    when: (ctx) => ctx.ev?.data?.challenger === ctx.self && !!ctx.ev.card && ctx.ev.card.controller !== ctx.player && !ctx.ev.card.engaged,
    *effect(ctx) { yield* engage(ctx.g, ctx.ev!.card!, ctx); },
  }],
});

// 1 · Sarafina
// When this gambles, reveal an additional card.
// Technique: Look at the top card of the adversary's deck, or two cards instead if you control a Strega at this location. Sink any number of them.
register('Sarafina', {
  constant: (_g, self) => [{ kind: 'gambleExtra', n: 1, applies: (c) => c === self }],
  abilities: [technique("look at the adversary's top card(s); sink any", function* (ctx) {
    const a = adversary(ctx), owner = a?.owner ?? a?.controller;
    if (!owner) return;
    const n = mineAt(ctx.g, ctx.player, here(ctx.g, ctx.self)).some((c) => hasTrait(c, 'Strega')) ? 2 : 1;
    yield* lookSinkReorder(ctx, owner, n);
  })],
});

// 1 · Yepikhodov Yepikvidich
// City Action: Move Yepikhodov to your Leader's location. Then, en garde your attachment there.
// Your other characters at this location gain: "Technique: Engage Yepikhodov's attachment • Copy the effects of a Technique on that attachment."
const yepiAttachment = (y: CardInstance) => y.attachments.find((a) => !a.faceDown && !a.engaged && abilitiesOf(a).some((ab) => ab.type === 'technique')) ?? null;
register('Yepikhodov Yepikvidich', {
  constant: (g, self) => [{
    kind: 'grant', from: 'Yepikhodov Yepikvidich', applies: (c) => c !== self && c.controller === self.controller && isCity(g.whereIs(self)) && g.whereIs(c) === g.whereIs(self),
    ability: {
      type: 'technique', label: "engage Yepikhodov's attachment: copy its Technique",
      when: () => !!yepiAttachment(self),
      costs: [{ label: "Engage Yepikhodov's attachment", can: () => !!yepiAttachment(self), *pay(ctx) { const a = yepiAttachment(self); ctx.data.att = a; return !!a && (yield* engage(ctx.g, a, ctx)); } }],
      *effect(ctx) {
        const a = ctx.data.att as CardInstance | undefined;
        const tech = a && abilitiesOf(a).find((ab) => ab.type === 'technique');
        if (tech) { ctx.g.addLog(`${ctx.performer?.def.name} copies ${a!.def.name}: ${tech.label}.`); yield* copyEffects(ctx, tech); }
      },
    },
  }],
  abilities: [{
    type: 'action', city: true, label: "move to your Leader's location, en garde your attachment there",
    when: (ctx) => { const l = ctx.g.leaderOf(ctx.player); return !!l && ctx.g.whereIs(l) !== here(ctx.g, ctx.self); },
    *effect(ctx) {
      const l = ctx.g.leaderOf(ctx.player), w = l && ctx.g.whereIs(l);
      if (!w || !(yield* move(ctx.g, ctx.self, w, ctx))) return;
      const atts = (w === 'home' ? ctx.g.player(ctx.player)!.zones.home : ctx.g.location(w)!.cards).filter((c) => c.controller === ctx.player).flatMap((c) => c.attachments.filter((a) => a.engaged && !a.faceDown));
      const a = yield* pickOne(ctx, atts, 'Yepikhodov: en garde which attachment?');
      if (a) yield* enGarde(ctx.g, a, ctx);
    },
  }],
});

// 0 · Andare de Castillo
// En Garde Reaction: When a duel occurs at this location, at the beginning of the first round • Remove one threat from your participant.
// Technique: +1[riposte]. If Andare is engaged, gain Lethal.
register('Andare de Castillo', {
  abilities: [
    {
      type: 'reaction', enGarde: true, label: 'remove one threat from your participant', on: { event: 'roundStart', moment: 'after' },
      when: (ctx) => {
        const d = ctx.g.duel;
        if (!d || ctx.ev?.amount !== 1) return false;
        const mine = [d.challenger, d.target].find((c) => c.controller === ctx.player);
        return !!mine && (d.pools[mine.uuid] ?? 0) > 0 && ctx.g.whereIs(d.target) === here(ctx.g, ctx.self);
      },
      *effect(ctx) { const d = ctx.g.duel!, mine = [d.challenger, d.target].find((c) => c.controller === ctx.player)!; d.pools[mine.uuid]--; ctx.g.addLog(`One threat is removed from ${mine.def.name}.`); },
    },
    technique('+1 Riposte (Lethal if Andare is engaged)', function* (ctx) { boostPlayed(ctx, { riposte: 1 }); if (ctx.self.engaged) gainLethal(ctx); }),
  ],
});

// 0 · Angeline Dèmone (character)
// While you control another Sorcerer at Angeline's location, she has +1 [Inf].
// Action: Discard a card • Move Angeline to an adjacent City location. Then, If the discarded card was a Sorcery, wound an opposing character.
register('Angeline Dèmone', {
  constant: (g, self) => [{ kind: 'stat', stat: 'influence', n: 1, applies: (c) => c === self && isCity(g.whereIs(self)) && mineAt(g, self.controller!, g.whereIs(self)).some((x) => x !== self && hasTrait(x, 'Sorcerer')) }],
  abilities: [{
    type: 'action', label: 'discard a card: move to an adjacent City location (a Sorcery: wound an opposing character)',
    costs: [{
      label: 'Discard a card', can: (ctx) => ctx.g.player(ctx.player)!.zones.hand.length > 0,
      *pay(ctx) { const d = yield* discardFromHand(ctx.g, ctx.player, 1, ctx); ctx.data.sorcery = d.some((c) => hasTrait(c, 'Sorcery')); return d.length === 1; },
    }],
    *effect(ctx) {
      const w = here(ctx.g, ctx.self);
      const to = yield* pickLocation(ctx, adjacentCity(w).filter((l) => l !== w), 'Angeline: move where?');
      if (to) yield* move(ctx.g, ctx.self, to, ctx);
      if (!ctx.data.sorcery) return;
      const foe = yield* pickOne(ctx, opposing(ctx.g, ctx.self), 'Angeline: wound which opposing character?');
      if (foe) yield* wound(ctx.g, foe, 1, ctx, 'Angeline Dèmone');
    },
  }],
});

// 0 · Danilo Danini
// Your Thugs at Home and Danilo's location gain +1[fin] and +1 Resolve.
// City Action: Engage Danilo • He issues an [inf] challenge to target opposing character. If another character intervenes, wound them or draw a card.
register('Danilo Danini', {
  constant: (g, self) => {
    const mine = (c: CardInstance) => c.controller === self.controller && isThug(c) && (g.whereIs(c) === 'home' || g.whereIs(c) === g.whereIs(self));
    return [{ kind: 'stat', stat: 'finesse', n: 1, applies: mine }, { kind: 'stat', stat: 'resolve', n: 1, applies: mine }];
  },
  abilities: [{
    type: 'action', city: true, label: 'issue an Influence challenge (wound an intervener or draw)', costs: [engageSelf], targets: { foe: opposingCharacter() },
    *effect(ctx) {
      yield* challenge(ctx.g, ctx.self, ctx.targets.foe, 'influence', ctx, {
        *onIntervene(c) {
          const pick = yield* pickOption(ctx, `Danilo: ${c.def.name} intervened`, [{ id: 'wound', label: `Wound ${c.def.name}` }, { id: 'draw', label: 'Draw a card' }]);
          if (pick === 'wound') yield* wound(ctx.g, c, 1, ctx, 'Danilo Danini'); else yield* draw(ctx.g, ctx.player, 1, ctx);
        },
      });
    },
  }],
});

// 0 · Desideria Colomberia
// En Garde City Reaction: After your Thug at this location is destroyed during a duel or by an opponent's effect, wound Desideria • Put the Thug in your hand.
// City Reaction: After Desideria performs a Sorcerer ability, wound her • Draw a card.
register('Desideria Colomberia', {
  abilities: [
    {
      type: 'reaction', city: true, enGarde: true, label: 'wound her: the Thug returns to your hand', on: { event: 'destroy', moment: 'after' },
      when: (ctx) => {
        const c = ctx.ev?.card, was = ctx.ev?.was;
        return !!c && isThug(c) && was?.controller === ctx.player && was.where === here(ctx.g, ctx.self) && (!!ctx.g.duel || (!!ctx.ev?.source && ctx.ev.source.player !== ctx.player));
      },
      costs: [woundSelf],
      *effect(ctx) { const c = ctx.ev!.card!; const p = ctx.g.player(c.owner); if (p) { ctx.g.relocate(c, p.zones.hand); ctx.g.addLog(`${c.def.name} returns to ${p.name}'s hand.`); } },
    },
    {
      type: 'reaction', city: true, label: 'wound her: draw a card', on: { event: 'abilityResolved', moment: 'after' },
      when: (ctx) => ctx.ev?.source?.performer === ctx.self && ctx.ev.source.ability.trait === 'Sorcerer', costs: [woundSelf],
      *effect(ctx) { yield* draw(ctx.g, ctx.player, 1, ctx); },
    },
  ],
});

// 0 · Kaj Kousei
// Reaction: After Kaj musters • Search the City Deck for an Artifact and equip it to your character at Home, paying all costs. (Shuffle the City Deck.)
// En Garde Action: If you control an Artifact at this location • Move target opposing engaged character to a City location you do not control.
register('Kaj Kousei', {
  abilities: [
    {
      type: 'reaction', label: 'search the City Deck for an Artifact and equip it', on: { event: 'muster', moment: 'after' }, when: (ctx) => ctx.ev?.card === ctx.self,
      *effect(ctx) {
        const g = ctx.g;
        const art = yield* pickOne(ctx, g.cityDeck.filter((c) => c.def.type === 'attachment' && hasTrait(c, 'Artifact')), 'Kaj Kousei: take which Artifact?', { optional: true, reveal: true });
        g.cityDeck.sort(() => Math.random() - 0.5);
        if (!art) return;
        const host = yield* pickOne(ctx, g.charactersOf(ctx.player).filter((c) => g.whereIs(c) === 'home'), `Kaj Kousei: equip ${art.def.name} to whom?`);
        const cost = host ? costOf(g, art, ctx.player, host) : 0;
        if (!host || !canAfford(g, ctx.player, cost) || !(yield* payWealth(g, ctx.player, cost, art.def.name, { card: art, cancellable: false }))) return;
        yield* equip(g, host, art, ctx.player, ctx);
      },
    },
    {
      type: 'action', enGarde: true, label: "move an opposing engaged character to a location you don't control",
      when: (ctx) => mineAt(ctx.g, ctx.player, here(ctx.g, ctx.self)).some((c) => c.attachments.some((a) => hasTrait(a, 'Artifact'))),
      targets: { foe: opposingCharacter((_ctx, c) => c.engaged, 'target an opposing engaged character') },
      *effect(ctx) {
        const foe = ctx.targets.foe as CardInstance;
        const to = yield* pickLocation(ctx, cityLocations(ctx.g).filter((l) => ctx.g.location(l)!.controller !== ctx.player && l !== ctx.g.whereIs(foe)), `Kaj Kousei: move ${foe.def.name} where?`);
        if (to) yield* move(ctx.g, foe, to, ctx);
      },
    },
  ],
});

// 0 · Raven
// While Raven has a Ranged card in her dueling line, the adversary cannot perform Maneuvers.
// City Action: Engage Raven • She issues a [fin] challenge to target opposing character. Other characters cannot Intervene.
register('Raven', {
  constant: (g, self) => [{ kind: 'cannot', what: 'performManeuver', applies: (c) => inDuel(g, self) && c === adversaryOf(g.duel!, self) && !!g.player(self.controller)?.zones.duelingLine.some(ranged) }],
  abilities: [{
    type: 'action', city: true, label: 'issue a Finesse challenge (no intervening)', costs: [engageSelf], targets: { foe: opposingCharacter() },
    *effect(ctx) { yield* challenge(ctx.g, ctx.self, ctx.targets.foe, 'finesse', ctx, { noIntervene: true }); },
  }],
});

// ─────────────────────────────────────────────────────────────
// Old City Deck Mercenaries (not in the current City Deck, but in the card pool).

// Giacinto: City Action: Engage Giacinto • Engage target opposing character. Move them and Giacinto to the same adjacent City location.
register('Giacinto', {
  abilities: [{
    type: 'action', city: true, label: 'engage an opposing character; both move to an adjacent location', costs: [engageSelf], targets: { foe: opposingCharacter() },
    *effect(ctx) {
      const foe = ctx.targets.foe as CardInstance, w = here(ctx.g, ctx.self);
      yield* engage(ctx.g, foe, ctx);
      const to = yield* pickLocation(ctx, adjacentCity(w).filter((l) => l !== w), 'Giacinto: move both where?');
      if (!to) return;
      yield* move(ctx.g, foe, to, ctx);
      yield* move(ctx.g, ctx.self, to, ctx);
    },
  }],
});

// Adelheide Schmidt: City Action: Discard an attachment • Wound target opposing character.
register('Adelheide Schmidt', {
  abilities: [{
    type: 'action', city: true, label: 'discard an attachment: wound an opposing character',
    costs: [{ label: 'Discard an attachment', can: (ctx) => ctx.g.player(ctx.player)!.zones.hand.some((c) => c.def.type === 'attachment'), *pay(ctx) { return (yield* discardFromHand(ctx.g, ctx.player, 1, ctx, { filter: (c) => c.def.type === 'attachment' })).length === 1; } }],
    targets: { foe: opposingCharacter() },
    *effect(ctx) { yield* wound(ctx.g, ctx.targets.foe, 1, ctx, 'Adelheide Schmidt'); },
  }],
});

// Angeline Demone (Mercenary)
// When Angeline would engage from moving, you may discard a card instead of engaging her.
// Technique: If Angeline has equal or greater [Com] and [Inf] than the adversary • +1 [Riposte]
register('Angeline Demone', {
  abilities: [
    {
      type: 'reaction', label: 'discard a card instead of engaging her', limit: 'unlimited', on: { event: 'engage', moment: 'before' },
      when: (ctx) => ctx.ev?.card === ctx.self && ctx.ev?.data?.reason === 'move' && !ctx.ev.cancelled, costs: [discardCards(1)],
      *effect(ctx) { ctx.ev!.cancelled = true; ctx.g.addLog('Angeline stays en garde.'); },
    },
    technique('+1 Riposte (equal or more Combat and Influence)', function* (ctx) { boostPlayed(ctx, { riposte: 1 }); }, {
      when: (ctx) => { const a = adversary(ctx); return !!a && stat(ctx.self, 'combat') >= stat(a, 'combat') && stat(ctx.self, 'influence') >= stat(a, 'influence'); },
    }),
  ],
}, 'mercenary');

// Carmella Vanessa Salvaggi: Once per Day, Carmella may issue a challenge or intervene in one even while engaged.
register('Carmella Vanessa Salvaggi', {
  constant: (_g, self) => [{ kind: 'whileEngaged', applies: (c) => c === self, oncePerDay: `carmella:${self.uuid}` }],
});

// Claude de la Roche
// During pressures, Claude gains +1[Inf].
// City Reaction: When Claude's location is pressured • Count only the performer and en garde characters.
register('Claude de la Roche', {
  constant: (_g, self) => [{ kind: 'pressureBonus', n: 1, applies: (c) => c === self }],
  abilities: [{
    type: 'reaction', city: true, label: 'count only the performer and en garde characters', on: { event: 'pressure', moment: 'before' },
    when: (ctx) => ctx.ev?.location === here(ctx.g, ctx.self) && !(ctx.ev.data as { counts?: unknown })?.counts,
    *effect(ctx) {
      const data = ctx.ev!.data as { counts?: (c: CardInstance) => boolean; performer: CardInstance | null };
      data.counts = (c) => c === data.performer || !c.engaged;
      ctx.g.addLog('Only the performer and en garde characters count.');
    },
  }],
});

// Jesse Nkansa
// When Jesse issues a challenge, Villains and Scoundrels cannot refuse.
// Explorer City Action: Move Jesse to a location you do not control.
register('Jesse Nkansa', {
  constant: (_g, self) => [{ kind: 'noRefuse', applies: (t, ch) => ch === self && isA(t, 'Villain', 'Scoundrel') }],
  abilities: [{
    type: 'action', city: true, trait: 'Explorer', label: "move to a location you don't control",
    *effect(ctx) {
      const to = yield* pickLocation(ctx, cityLocations(ctx.g).filter((l) => l !== here(ctx.g, ctx.self) && ctx.g.location(l)!.controller !== ctx.player), 'Jesse: move where?');
      if (to) yield* move(ctx.g, ctx.self, to, ctx);
    },
  }],
});

// Kalla Forsberg
// When Kalla equips an attachment, it has -1 cost.
// Action: Move an equipped attachment between two of your characters at this location.
register('Kalla Forsberg', {
  constant: (_g, self) => [{ kind: 'cost', n: -1, applies: (card, _player, host) => host === self && card.def.type === 'attachment' }],
  abilities: [{
    type: 'action', label: 'move an attachment between two of your characters here',
    when: (ctx) => { const m = mineAt(ctx.g, ctx.player, here(ctx.g, ctx.self)); return m.length >= 2 && m.some((c) => c.attachments.some((a) => !a.faceDown)); },
    *effect(ctx) {
      const mine = mineAt(ctx.g, ctx.player, here(ctx.g, ctx.self));
      const a = yield* pickOne(ctx, mine.flatMap((c) => c.attachments.filter((x) => !x.faceDown)), 'Kalla: move which attachment?');
      if (!a) return;
      const from = ctx.g.find(a.uuid)?.host;
      const to = yield* pickOne(ctx, mine.filter((c) => c !== from), `Kalla: move ${a.def.name} to whom?`);
      if (to) yield* equip(ctx.g, to, a, ctx.player, ctx);
    },
  }],
});

// Kaptain Kristian
// Forced: After Kristian is recruited or sent to The Locker • All players draw a card.
// City Action: Target an adjacent enemy character • Move them to Kristian's location. Their controller draws a card.
register('Kaptain Kristian', {
  abilities: [
    {
      type: 'forced', performer: 'none', zone: 'any', label: 'all players draw a card', on: [{ event: 'recruit', moment: 'after' }, { event: 'toLocker', moment: 'after' }],
      when: (ctx) => ctx.ev?.card === ctx.self, *effect(ctx) { for (const p of ctx.g.players) yield* draw(ctx.g, p.id, 1, ctx); },
    },
    {
      type: 'action', city: true, label: "bring an adjacent enemy here (they draw a card)",
      targets: { foe: target('target an adjacent enemy character', (ctx) => adjacentChars(ctx.g, here(ctx.g, ctx.self)).filter((c) => c.controller !== ctx.player)) },
      *effect(ctx) {
        const foe = ctx.targets.foe as CardInstance, w = here(ctx.g, ctx.self);
        if (isCity(w)) yield* move(ctx.g, foe, w, ctx);
        if (foe.controller) yield* draw(ctx.g, foe.controller, 1, ctx);
      },
    },
  ],
});

// Maryam Benu Pleroma
// Forced: The first time a risk targets Maryam each Day • Cancel the effects. (Costs are still paid.) (Ruling: whoever controls the risk.)
// Technique: During the adversary's next round, they cannot use Maneuvers.
register('Maryam Benu Pleroma', {
  abilities: [
    {
      type: 'forced', performer: 'none', label: 'cancel the risk (first time today)', on: { event: 'target', moment: 'after' },
      when: (ctx) => ctx.ev?.card === ctx.self && ctx.ev?.source?.self.def.type === 'risk' && !ctx.ev.source.cancelled && ctx.g.note(ctx.self).day !== ctx.g.day,
      *effect(ctx) { ctx.g.note(ctx.self).day = ctx.g.day; ctx.ev!.source!.cancelled = true; },
    },
    technique('the adversary cannot use Maneuvers next round', function* (ctx) { const d = ctx.g.duel, a = adversary(ctx); if (d && a) { d.noManeuvers[a.uuid] = true; ctx.g.addLog(`${a.def.name} cannot use Maneuvers next round.`); } }),
  ],
});

// Sigurd Ulfsen and Vladislav Novikoff: SailsDB has each one's text on the other's card (see docs/rulings.md).
// We script each SailsDB entry with the text it carries, applied to itself.
// "Sigurd Ulfsen" entry: "Vladislav may intervene even while engaged. When Vladislav intervenes, do not play a combat card. Take the threat as
// wounds. The duel ends. (Restricted Hostilities still applies.)"
register('Sigurd Ulfsen', {
  constant: (_g, self) => [{ kind: 'intervene', whileEngaged: true, applies: (c) => c === self }],
  abilities: [{
    type: 'forced', performer: 'none', label: 'take the threat as wounds; the duel ends', on: { event: 'accept', moment: 'after' },
    when: (ctx) => { const d = ctx.g.duel; return !!d && d.intervened && d.target === ctx.self; },
    *effect(ctx) {
      const d = ctx.g.duel!, n = d.pools[ctx.self.uuid] ?? 0;
      const w = Math.min(n, d.lethal[d.challenger.uuid] ? n : stat(d.challenger, d.stat));
      d.pools[ctx.self.uuid] = 0; d.pools[d.challenger.uuid] = 0; d.over = true;
      yield* wound(ctx.g, ctx.self, w, null, `${d.challenger.def.name}'s threat`);
    },
  }],
});
// "Vladislav Novikoff" entry: "Sigurd's [Com] cannot be increased and he cannot issue challenges. While Sigurd is en garde, he must be the
// target of enemy challenges at this location."
register('Vladislav Novikoff', {
  constant: (_g, self) => [
    { kind: 'setStat', stat: 'combat', value: Math.max(0, num(self.def.combat)), applies: (c) => c === self },
    { kind: 'cannot', what: 'issueChallenge', applies: (c) => c === self },
    { kind: 'mustTarget', applies: (c) => c === self && !self.engaged },
  ],
});

// Wayland Greywall
// Wayland cannot equip Offhand attachments.
// Pirate Action: Engage Wayland • Issue a [Fin] challenge to target opposing character.
register('Wayland Greywall', {
  constant: (_g, self) => [{ kind: 'cannot', what: 'equipOffhand', applies: (c) => c === self }],
  abilities: [{
    type: 'action', trait: 'Pirate', label: 'issue a Finesse challenge', costs: [engageSelf], targets: { foe: opposingCharacter() },
    *effect(ctx) { yield* challenge(ctx.g, ctx.self, ctx.targets.foe, 'finesse', ctx); },
  }],
});

// ─────────────────────────────────────────────────────────────
// Old City Deck events.

/** The City location an event card lies at. */
const eventAt = (ctx: Ctx) => { const w = ctx.g.whereIs(ctx.self); return isCity(w) ? w : null; };
const discardEvent = (ctx: Ctx) => { if (ctx.g.find(ctx.self.uuid)) { ctx.g.discard(ctx.self); ctx.g.addLog(`${ctx.self.def.name} is discarded.`); } };

// Penya Shows the Way
// Reaction: At the beginning of Dusk, if you control this location • You may choose one of your characters here. If you do, the chosen character
// does not move Home during Dusk and you look at the top three cards of the City Deck. Replace them in any order.
register('Penya Shows the Way', {
  abilities: [{
    type: 'reaction', performer: 'none', label: 'one of your characters stays out tonight; reorder the City Deck', on: { event: 'phaseStart', moment: 'after' },
    when: (ctx) => { const w = eventAt(ctx); return ctx.ev?.phase === 'dusk' && !!w && ctx.g.location(w)!.controller === ctx.player && mineAt(ctx.g, ctx.player, w).length > 0; },
    *effect(ctx) {
      const c = yield* pickOne(ctx, mineAt(ctx.g, ctx.player, eventAt(ctx)), 'Penya Shows the Way: who stays out?', { optional: true });
      if (!c) return;
      ctx.g.lasting.push({ until: 'day', source: 'Penya Shows the Way', mod: { kind: 'cannot', what: 'moveHomeAtDusk', applies: (x) => x === c } });
      yield* reorderCityDeck(ctx, 3, false);
    },
  }],
});

// Point of Opportunity: City Action: Engage your performer • Move a Renown from this location to an adjacent one, or from an adjacent location to
// this one. Discard this card.
register('Point of Opportunity', {
  abilities: [{
    type: 'action', city: true, label: 'move a Renown between here and an adjacent location', costs: [engagePerformer],
    *effect(ctx) {
      const w = eventAt(ctx);
      if (w) {
        const out = ctx.g.location(w)!.renown > 0;
        const dir = out && adjacentCity(w).some((l) => l !== w && ctx.g.location(l)!.renown > 0)
          ? yield* pickOption(ctx, 'Point of Opportunity: which way?', [{ id: 'out', label: 'From here to an adjacent location' }, { id: 'in', label: 'From an adjacent location to here' }])
          : out ? 'out' : 'in';
        if (dir === 'in') yield* pullAdjacentRenown(ctx, w);
        else { const to = yield* pickLocation(ctx, adjacentCity(w).filter((l) => l !== w), 'Point of Opportunity: move it where?'); if (isCity(to)) yield* moveRenown(ctx.g, w, to, 1, ctx); }
      }
      discardEvent(ctx);
    },
  }],
});

// Risky Undertaking: City Action: Discard two cards • Add a Renown to this location. Discard this card.
register('Risky Undertaking', {
  abilities: [{
    type: 'action', city: true, label: 'discard two cards: add a Renown here', costs: [discardCards(2)],
    *effect(ctx) { const w = eventAt(ctx); if (w) yield* addRenown(ctx.g, w, 1, ctx); discardEvent(ctx); },
  }],
});

// Siren's Scream
// Forced: When this card is revealed • Each player spends a Renown to it.
// This card can only be discarded if it has no Renown. (Even during Dusk.)
// City Action: Engage your performer • Take a Renown from this card. (Each player may activate this ability once per Day.)
const sirenKey = (ctx: Ctx) => `siren:${ctx.self.uuid}:${ctx.player}`;
const sirenRenown = (g: Game, c: CardInstance) => (g.note(c).renown as number | undefined) ?? 0;
register("Siren's Scream", {
  staysAtDusk: (g, self) => sirenRenown(g, self) > 0,
  abilities: [
    {
      type: 'forced', performer: 'none', label: 'each player spends a Renown to it', on: { event: 'reveal', moment: 'after' }, when: (ctx) => ctx.ev?.card === ctx.self,
      *effect(ctx) {
        for (const p of ctx.g.players) if (p.renown > 0) { p.renown--; ctx.g.note(ctx.self).renown = sirenRenown(ctx.g, ctx.self) + 1; ctx.g.addLog(`${p.name} spends a Renown to Siren's Scream.`); }
      },
    },
    {
      type: 'action', city: true, limit: 'unlimited', label: 'take a Renown from this card (once per Day each)', costs: [engagePerformer],
      when: (ctx) => sirenRenown(ctx.g, ctx.self) > 0 && !ctx.g.usedDay.has(sirenKey(ctx)),
      *effect(ctx) {
        ctx.g.usedDay.add(sirenKey(ctx));
        ctx.g.note(ctx.self).renown = sirenRenown(ctx.g, ctx.self) - 1;
        const p = ctx.g.player(ctx.player)!; p.renown++;
        ctx.g.addLog(`${p.name} takes a Renown from Siren's Scream (${p.renown}).`);
      },
    },
  ],
});

// So It Begins
// During a duel, participants at this location have -1[Parry] on their combat cards.
// Pressures at this location also add [Com]. (Pressures using Combat do not add Combat again.)
register('So It Begins', {
  constant: (g, self) => {
    const w = g.whereIs(self);
    if (!isCity(w)) return [];
    return [
      { kind: 'combat', parry: -1, applies: (part) => g.whereIs(part) === w },
      { kind: 'pressureAlso', location: w, stat: 'combat' },
    ];
  },
});

