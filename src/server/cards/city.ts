// ─────────────────────────────────────────────────────────────
// The City Deck (as of the 2026 City Update): 30 cards, in every game.
//
// Each script quotes the card's text above it. Read them side by side:
// the shape of a script follows the shape of the text.
// ─────────────────────────────────────────────────────────────
import { register } from '../engine/registry.ts';
import {
  addCityCard, addRenown, claim, destroy, discardFromPlay, draw, gainRenown, heal,
  makeUncontrolled, move, muster, pressure, search, sink, wound,
} from '../engine/effects.ts';
import { hostOf, useAbility, abilitiesOf, canUse, newCtx } from '../engine/abilities.ts';
import { hasTrait, addLasting } from '../engine/modifiers.ts';
import { pickCards } from '../engine/proc.ts';
import { challenge, nextRoundMod, adversaryOf } from '../rules/duel.ts';
import { order } from '../rules/flow.ts';
import { isCharacter, isMercenary, stat, type CardInstance } from '../rules/stats.ts';
import { ALL_CARDS } from '../cards.ts';
import {
  adjacentCity, charactersAt, cityLocations, discardCards, doAsCost, either, engagePerformer, engageSelf,
  locName, mineAt, opposing, opposingCharacter, pickLocation, pickOne, pickOption, sinkSelf, target, whereOf,
  woundPerformer,
} from './dsl.ts';
import type { Ctx, Mod } from '../engine/types.ts';

// Penya (attachment)
// Action: Engage this card • Move the equipped character to an adjacent City location.
// City Action: Sink this card • Play target risk from an opponent's discard pile, paying all costs. After it resolves, sink it.
register('Penya', {
  abilities: [
    {
      type: 'action', label: 'move the equipped character to an adjacent City location', costs: [engageSelf],
      when: (ctx) => adjacentCity(whereOf(ctx)).length > 0,
      *effect(ctx) {
        const to = yield* pickLocation(ctx, adjacentCity(whereOf(ctx)), 'Penya: move where?');
        if (to && ctx.performer) yield* move(ctx.g, ctx.performer, to, ctx);
      },
    },
    {
      type: 'action', city: true, label: "play a risk from an opponent's discard pile", costs: [sinkSelf],
      targets: {
        risk: target("target a risk in an opponent's discard pile", (ctx) => playableRisks(ctx)),
      },
      *effect(ctx) {
        const r = ctx.targets.risk as CardInstance;
        const ab = abilitiesOf(r).find((a) => a.type === 'action')!;
        yield* useAbility(ctx.g, r, ab, ctx.player, undefined, { playFrom: true, afterwards: 'sink' });
      },
    },
  ],
});

/** Risks in opponents' discard piles whose Action is automated and could be played now. */
function playableRisks(ctx: Ctx): CardInstance[] {
  const g = ctx.g;
  return g.players.filter((p) => p.id !== ctx.player).flatMap((p) => p.zones.discard).filter((r) => {
    if (r.def.type !== 'risk') return false;
    const ab = abilitiesOf(r).find((a) => a.type === 'action');
    return !!ab && canUse(g, newCtx(g, r, ab, ctx.player), { playFrom: true });
  });
}

// Jack Trades (mercenary)
// While you control a Diplomat, Duelist, Pirate, or Zealot at Jack's location, he gains that trait.
register('Jack Trades', {
  constant: (g, self) => {
    if (!self.controller) return [];
    const others = mineAt(g, self.controller, g.whereIs(self)).filter((c) => c !== self);
    return ['Diplomat', 'Duelist', 'Pirate', 'Zealot']
      .filter((t) => others.some((c) => hasTrait(c, t)))
      .map((trait): Mod => ({ kind: 'trait', trait, applies: (c) => c === self }));
  },
});

// Chance Meeting (event)
// City Action: Target a player • In order of Initiative, each player that controls fewer characters than
// the targeted player may Muster a character from their approach deck at this location. Discard this card.
register('Chance Meeting', {
  abilities: [{
    type: 'action', city: true, label: 'players with fewer characters may muster here',
    *effect(ctx) {
      const g = ctx.g;
      const pid = yield* pickOption(ctx, 'Chance Meeting: target a player', g.players.map((p) => ({ id: p.id, label: p.name })));
      const here = whereOf(ctx);
      const n = g.charactersOf(pid).length;
      for (const id of order(g)) {
        if (g.charactersOf(id).length >= n || !here || here === 'home') continue;
        const options = g.player(id)!.zones.approachDeck.filter((c) => c.def.type === 'character');
        const c = yield* pickOne({ ...ctx, player: id }, options, `Chance Meeting: you may muster a character at ${locName(g, here)}`, { optional: true, reveal: true });
        if (c) yield* muster(g, c, id, here, ctx);
      }
      yield* discardFromPlay(g, ctx.self, ctx);
    },
  }],
});

// Astrid de Martinez (mercenary, Negotiable)
// En Garde — Astrid gains +1 [Inf] during pressures initiated by an opponent.
// Action: Engage Astrid • An adjacent location becomes uncontrolled. Move Astrid there.
register('Astrid de Martinez', {
  constant: (_g, self) => [{ kind: 'pressureBonus', n: 1, applies: (c, by) => c === self && !self.engaged && by !== self.controller }],
  abilities: [{
    type: 'action', label: 'an adjacent location becomes uncontrolled; move Astrid there', costs: [engageSelf],
    when: (ctx) => adjacentCity(whereOf(ctx)).length > 0,
    *effect(ctx) {
      const to = yield* pickLocation(ctx, adjacentCity(whereOf(ctx)), 'Astrid: which adjacent location?');
      if (!to || to === 'home') return;
      yield* makeUncontrolled(ctx.g, to, ctx);
      yield* move(ctx.g, ctx.self, to, ctx);
    },
  }],
});

// Devil Jonah's Bones (attachment)
// Forced: When a character equips this card • Wound them.
// When the equipped character gambles during a duel, reveal an additional card. You may reveal cards from the
// bottom of the deck instead of the top. If you do, cards sink to the top of the deck instead of the bottom.
register("Devil Jonah's Bones", {
  constant: (g, self) => [
    { kind: 'gambleExtra', n: 1, applies: (c) => c === hostOf(g, self) },
    { kind: 'gambleFromBottom', applies: (c) => c === hostOf(g, self) }, // rules/duel.ts gamble() asks
  ],
  abilities: [{
    type: 'forced', label: 'wound the character who equips it', performer: 'none',
    on: { event: 'equip', moment: 'after' }, when: (ctx) => ctx.ev?.card === ctx.self,
    *effect(ctx) { const h = hostOf(ctx.g, ctx.self); if (h) yield* wound(ctx.g, h, 1, ctx, ctx.self.def.name); },
  }],
});

// Eko Sorridi (mercenary, Negotiable)
// City Reaction: Before an opposing character moves from this location • Wound them. (Even during Dusk.)
register('Eko Sorridi', {
  abilities: [{
    type: 'reaction', city: true, label: 'wound the character leaving', on: { event: 'move', moment: 'before' },
    when: (ctx) => {
      const ev = ctx.ev!, c = ev.card!;
      return ev.from === ctx.g.whereIs(ctx.self) && c.controller !== null && c.controller !== ctx.self.controller && isCharacter(c);
    },
    *effect(ctx) { yield* wound(ctx.g, ctx.ev!.card!, 1, ctx, 'Eko Sorridi'); },
  }],
});

// Festival of Fools (event)
// Forced: When this card is revealed • Each player draws a card.
// Forced: At the end of High Drama • Each player with a character at this location that does not control this location draws a card.
register('Festival of Fools', {
  abilities: [
    {
      type: 'forced', performer: 'none', label: 'each player draws a card', on: { event: 'reveal', moment: 'after' },
      when: (ctx) => ctx.ev?.card === ctx.self,
      *effect(ctx) { for (const id of order(ctx.g)) yield* draw(ctx.g, id, 1, ctx); },
    },
    {
      type: 'forced', performer: 'none', label: 'players here without control draw a card', on: { event: 'phaseEnd', moment: 'after' },
      when: (ctx) => ctx.ev?.phase === 'highDrama' && !!whereOf(ctx) && whereOf(ctx) !== 'home',
      *effect(ctx) {
        const w = whereOf(ctx)!;
        const loc = ctx.g.location(w)!;
        for (const id of order(ctx.g)) if (mineAt(ctx.g, id, w).length && loc.controller !== id) yield* draw(ctx.g, id, 1, ctx);
      },
    },
  ],
});

// Inauguration Day (event)
// Forced: When a pressure occurs at this location • Count only the performer and en garde characters.
register('Inauguration Day', {
  constant: (g, self) => {
    const w = g.whereIs(self);
    return w && w !== 'home' ? [{ kind: 'pressureCount', location: w, counts: (c, performer) => c === performer || !c.engaged }] : [];
  },
});

// Knives Out (event)
// Characters at this location cannot refuse challenges.
// City Action: Engage your performer or discard a card • Move this card to another City location. Unlimited.
register('Knives Out', {
  constant: (g, self) => {
    const w = g.whereIs(self);
    return [{ kind: 'cannot', what: 'refuse', applies: (c) => !!w && w !== 'home' && g.whereIs(c) === w }];
  },
  abilities: [{
    type: 'action', city: true, limit: 'unlimited', label: 'move Knives Out to another City location',
    costs: [either(engagePerformer, discardCards(1))],
    *effect(ctx) {
      const from = whereOf(ctx);
      const to = yield* pickLocation(ctx, cityLocations(ctx.g).filter((l) => l !== from), 'Knives Out: move it where?');
      if (!to || to === 'home') return;
      ctx.g.relocate(ctx.self, ctx.g.location(to)!.cards);
      ctx.g.addLog(`Knives Out moves to ${locName(ctx.g, to)}.`);
    },
  }],
});

// Julius Caligari (mercenary, Negotiable)
// Reaction: After Julius is recruited or moves to a City location • Name a Trait and target an opposing character.
// Then, reveal two cards at random from the hand of that character's controller. If any of the revealed cards has
// the named Trait, wound that character.
let riskTraits: string[] | null = null;
const nameableTraits = () => (riskTraits ??= [...new Set([...ALL_CARDS.values()]
  .filter((d) => d.type === 'risk' || d.type === 'attachment').flatMap((d) => d.traits ?? []))].sort());
register('Julius Caligari', {
  abilities: [{
    type: 'reaction', label: 'name a Trait and reveal two cards from their hand',
    on: [{ event: 'recruit', moment: 'after' }, { event: 'move', moment: 'after' }],
    when: (ctx) => ctx.ev?.card === ctx.self && (ctx.ev.type === 'recruit' || (!!ctx.ev.to && ctx.ev.to !== 'home')),
    targets: { victim: opposingCharacter() },
    *effect(ctx) {
      const g = ctx.g;
      const victim = ctx.targets.victim as CardInstance;
      const trait = yield* pickOption(ctx, 'Julius Caligari: name a Trait', nameableTraits().map((t) => ({ id: t, label: t })));
      g.addLog(`Julius names ${trait}.`);
      const owner = g.player(victim.controller)!;
      const shown = [...owner.zones.hand].sort(() => Math.random() - 0.5).slice(0, 2);
      g.addLog(`${owner.name} reveals ${shown.length ? shown.map((c) => c.def.name).join(' and ') : 'nothing (empty hand)'}.`);
      if (shown.some((c) => (c.def.traits ?? []).includes(trait))) yield* wound(g, victim, 1, ctx, 'Julius Caligari');
    },
  }],
});

// Let Bygones Be Bygones (event)
// Forced: At the beginning of Dusk • Each player must choose one of their characters here. Those characters each
// heal a wound and do not move Home during Dusk.
register('Let Bygones Be Bygones', {
  abilities: [{
    type: 'forced', performer: 'none', label: 'each player keeps a character here tonight', on: { event: 'phaseStart', moment: 'after' },
    when: (ctx) => ctx.ev?.phase === 'dusk' && !!whereOf(ctx) && whereOf(ctx) !== 'home',
    *effect(ctx) {
      const g = ctx.g, w = whereOf(ctx)!;
      for (const id of order(g)) {
        const c = yield* pickOne({ ...ctx, player: id }, mineAt(g, id, w), 'Let Bygones Be Bygones: choose one of your characters here');
        if (!c) continue;
        yield* heal(g, c, 1, ctx);
        addLasting(g, { kind: 'cannot', what: 'moveHomeAtDusk', applies: (x) => x === c }, 'day', ctx.self.def.name);
        g.addLog(`${c.def.name} will not move Home tonight.`);
      }
    },
  }],
});

// Equal Claim (event)
// Forced: At the end of High Drama • If each player has an equal number of characters at this location, it becomes uncontrolled.
register('Equal Claim', {
  abilities: [{
    type: 'forced', performer: 'none', label: 'equal numbers here: the location becomes uncontrolled', on: { event: 'phaseEnd', moment: 'after' },
    when: (ctx) => {
      const w = whereOf(ctx);
      if (ctx.ev?.phase !== 'highDrama' || !w || w === 'home') return false;
      const counts = ctx.g.players.map((p) => mineAt(ctx.g, p.id, w).length);
      return counts.every((n) => n === counts[0]) && !!ctx.g.location(w)!.controller;
    },
    *effect(ctx) { yield* makeUncontrolled(ctx.g, whereOf(ctx) as never, ctx); },
  }],
});

// Crabs in a Bucket (event)
// Forced: When this card is revealed • Each player with fewer Renown than the player with the most Renown draws a card.
// City Action: If you have fewer Renown than target player, engage your performer • Claim this location.
register('Crabs in a Bucket', {
  abilities: [
    {
      type: 'forced', performer: 'none', label: 'players behind on Renown draw a card', on: { event: 'reveal', moment: 'after' },
      when: (ctx) => ctx.ev?.card === ctx.self,
      *effect(ctx) {
        const most = Math.max(...ctx.g.players.map((p) => p.renown));
        for (const id of order(ctx.g)) if (ctx.g.player(id)!.renown < most) yield* draw(ctx.g, id, 1, ctx);
      },
    },
    {
      type: 'action', city: true, label: 'claim this location (you have fewer Renown)', costs: [engagePerformer],
      when: (ctx) => ctx.g.players.some((p) => p.id !== ctx.player && p.renown > ctx.g.player(ctx.player)!.renown),
      *effect(ctx) { const w = whereOf(ctx); if (w && w !== 'home') yield* claim(ctx.g, w, ctx.player, ctx); },
    },
  ],
});

// Millstone Rhud (mercenary, Negotiable)
// Forced: After you recruit Millstone • Wound him and target opposing character.
// Technique: +1 [thr]   Technique: +1 [thr]
const thrustTechnique = (n: number) => ({
  type: 'technique' as const, label: `+${n} Thrust`,
  *effect(ctx: Ctx) { if (ctx.g.duel?.played) { ctx.g.duel.played.thrust += n; ctx.g.addLog(`${ctx.self.def.name}: +${n} Thrust.`); } },
});
register('Millstone Rhud', {
  abilities: [
    {
      type: 'forced', label: 'wound him and an opposing character', on: { event: 'recruit', moment: 'after' },
      when: (ctx) => ctx.ev?.card === ctx.self,
      // optional: with no opposing character, Millstone still wounds himself
      targets: { victim: { ...opposingCharacter(undefined, 'target an opposing character to wound'), optional: true } },
      *effect(ctx) {
        yield* wound(ctx.g, ctx.self, 1, ctx, 'Millstone Rhud');
        if (ctx.targets.victim) yield* wound(ctx.g, ctx.targets.victim, 1, ctx, 'Millstone Rhud');
      },
    },
    thrustTechnique(1),
    thrustTechnique(1),
  ],
});

// Syrneth Puzzle Box (attachment)
// Equipped character gains Sorcerer.
// City Action: Engage this card • Look at the top three cards of your deck. Sink any and replace the rest in any
// order. Then, you may discard a card to draw a card.
register('Syrneth Puzzle Box', {
  constant: (g, self) => [{ kind: 'trait', trait: 'Sorcerer', applies: (c) => c === hostOf(g, self) }],
  abilities: [{
    type: 'action', city: true, label: 'look at your top three cards, sink any, then you may cycle a card', costs: [engageSelf],
    *effect(ctx) {
      const g = ctx.g, me = g.player(ctx.player)!;
      const top = me.zones.factionDeck.slice(0, 3);
      if (top.length) {
        const sunk = yield* pickCards(g, ctx.player, 'Syrneth Puzzle Box: choose cards to sink (the rest go back on top)', top.map((c) => c.uuid),
          { min: 0, max: top.length, optional: false, reveal: top.map((c) => g.cardView(c)), okLabel: 'Sink these' });
        const keep = top.filter((c) => !sunk.includes(c.uuid));
        for (const c of top.filter((c) => sunk.includes(c.uuid))) sink(g, c);
        // Replace the rest in any order: pick the new top card first.
        const ordered: CardInstance[] = [];
        let rest = [...keep];
        while (rest.length > 1) {
          const ids = yield* pickCards(g, ctx.player, `Syrneth Puzzle Box: which card goes ${ordered.length ? 'next' : 'on top'}?`, rest.map((c) => c.uuid), { reveal: rest.map((c) => g.cardView(c)) });
          const c = rest.find((x) => x.uuid === ids[0]) ?? rest[0];
          ordered.push(c); rest = rest.filter((x) => x !== c);
        }
        ordered.push(...rest);
        for (const c of [...ordered].reverse()) { g.detach(c); me.zones.factionDeck.unshift(c); }
        g.addLog(`${me.name} looks at the top of their deck${sunk.length ? ` and sinks ${sunk.length} card${sunk.length > 1 ? 's' : ''}` : ''}.`);
      }
      if (me.zones.hand.length) {
        const d = yield* pickCards(g, ctx.player, 'Syrneth Puzzle Box: you may discard a card to draw a card', me.zones.hand.map((c) => c.uuid), { optional: true, okLabel: 'Discard' });
        if (d.length) {
          const c = me.zones.hand.find((x) => x.uuid === d[0])!;
          g.discard(c); g.addLog(`${me.name} discards ${c.def.name}.`);
          yield* draw(g, ctx.player, 1, ctx);
        }
      }
    },
  }],
});

// Gustavo (mercenary, Negotiable)
// City Action: Reveal cards from your deck equal to Gustavo's [Inf]. Put a revealed risk into your hand. Sink the rest.
register('Gustavo', {
  abilities: [{
    type: 'action', city: true, label: "reveal cards equal to his Influence; take a risk",
    when: (ctx) => stat(ctx.self, 'influence') > 0,
    *effect(ctx) {
      const g = ctx.g, me = g.player(ctx.player)!;
      const shown = me.zones.factionDeck.slice(0, stat(ctx.self, 'influence'));
      g.addLog(`${me.name} reveals ${shown.map((c) => c.def.name).join(', ') || 'nothing'}.`);
      const risks = shown.filter((c) => c.def.type === 'risk');
      const take = yield* pickOne(ctx, risks, 'Gustavo: put a revealed risk into your hand', { reveal: true });
      for (const c of shown) if (c !== take) sink(g, c);
      if (take) { g.relocate(take, me.zones.hand); g.addLog(`${me.name} takes ${take.def.name} into their hand; the rest sink.`); }
    },
  }],
});

// Burnished Cuirass (attachment, Armor, +1 Resolve)
// Technique: During the adversary's next round, their combat card has -1 [Thrust].
register('Burnished Cuirass', {
  abilities: [{
    type: 'technique', label: "adversary's next combat card has −1 Thrust",
    *effect(ctx) {
      const d = ctx.g.duel; if (!d || !ctx.performer) return;
      nextRoundMod(d, adversaryOf(d, ctx.performer), { thrust: -1 });
    },
  }],
});

// Kalla and Adelheide (mercenary, Negotiable)
// Reaction: After you recruit Kalla and Adelheide • Choose one: Either search your deck for an attachment, reveal it,
// and add it to your hand, or move them to any location and destroy target attachment equipped to an opposing
// character. (Shuffle your deck after searching.)
register('Kalla and Adelheide', {
  abilities: [{
    type: 'reaction', label: 'search for an attachment, or move and destroy an attachment', on: { event: 'recruit', moment: 'after' },
    when: (ctx) => ctx.ev?.card === ctx.self,
    *effect(ctx) {
      const g = ctx.g;
      const mode = yield* pickOption(ctx, 'Kalla and Adelheide: choose one', [
        { id: 'search', label: 'Search your deck for an attachment' },
        { id: 'move', label: 'Move them and destroy an attachment' },
      ]);
      if (mode === 'search') {
        const found = yield* search(g, ctx.player, (c) => c.def.type === 'attachment', 'Kalla and Adelheide: choose an attachment', ctx);
        if (found) { g.relocate(found, g.player(ctx.player)!.zones.hand); g.addLog(`${g.player(ctx.player)!.name} reveals ${found.def.name} and adds it to their hand.`); }
        return;
      }
      const to = yield* pickLocation(ctx, cityLocations(g).filter((l) => l !== g.whereIs(ctx.self)), 'Kalla and Adelheide: move to which location?');
      if (to) yield* move(g, ctx.self, to, ctx);
      const options = opposing(g, ctx.self).flatMap((c) => c.attachments);
      const victim = yield* pickOne(ctx, options, 'Kalla and Adelheide: target an attachment equipped to an opposing character');
      if (victim) yield* destroy(g, victim, ctx);
    },
  }],
});

// Blood in the Water (event)
// Forced: When this card is revealed • Add a Renown to this location.
// Forced: After a character at this location becomes engaged • Wound them.
register('Blood in the Water', {
  abilities: [
    {
      type: 'forced', performer: 'none', label: 'add a Renown here', on: { event: 'reveal', moment: 'after' },
      when: (ctx) => ctx.ev?.card === ctx.self,
      *effect(ctx) { const w = whereOf(ctx); if (w && w !== 'home') yield* addRenown(ctx.g, w, 1, ctx); },
    },
    {
      type: 'forced', performer: 'none', label: 'wound the character who became engaged', on: { event: 'engage', moment: 'after' },
      when: (ctx) => { const w = whereOf(ctx); return !!w && w !== 'home' && isCharacter(ctx.ev!.card!) && ctx.g.whereIs(ctx.ev!.card!) === w; },
      *effect(ctx) { yield* wound(ctx.g, ctx.ev!.card!, 1, ctx, 'Blood in the Water'); },
    },
  ],
});

// Early Morning Arrangements (event)
// Reaction: At the end of Planning, if this card is in your Home • Move your character to an adjacent City location and discard this card.
// City Action: Pressure this location with [Fin] • If successful, add a city card to this location and put this card in your Home.
register('Early Morning Arrangements', {
  abilities: [
    {
      type: 'reaction', zone: 'home', label: 'move your character into the City', on: { event: 'phaseEnd', moment: 'after' },
      when: (ctx) => ctx.ev?.phase === 'planning' && ctx.self.controller === ctx.player,
      *effect(ctx) {
        const g = ctx.g;
        const c = ctx.performer;
        if (c) {
          const to = yield* pickLocation(ctx, adjacentCity(g.whereIs(c)), `Early Morning Arrangements: move ${c.def.name} where?`);
          if (to) yield* move(g, c, to, ctx);
        }
        g.discard(ctx.self);
        g.addLog('Early Morning Arrangements is discarded.');
      },
    },
    {
      type: 'action', city: true, label: 'pressure with Finesse; if successful, take this card Home',
      costs: [doAsCost('Pressure this location with Finesse', function* (ctx) {
        const w = whereOf(ctx);
        ctx.data.success = !!w && w !== 'home' && (yield* pressure(ctx.g, w, ctx.player, 'finesse', ctx.performer, ctx));
      })],
      *effect(ctx) {
        if (!ctx.data.success) return;
        const g = ctx.g, w = whereOf(ctx) as Exclude<ReturnType<typeof whereOf>, null | 'home'>;
        yield* addCityCard(g, w, ctx);
        g.relocate(ctx.self, g.player(ctx.player)!.zones.home);
        ctx.self.controller = ctx.player;
        g.addLog(`${g.player(ctx.player)!.name} puts Early Morning Arrangements in their Home.`);
      },
    },
  ],
});

// Silver Spine (attachment, +1 Resolve)
// Forced: Each Day, the first time an opponent's Risk targets the equipped character • Cancel the effects.
register('Silver Spine', {
  abilities: [{
    type: 'forced', performer: 'none', limit: 'day', label: "cancel the opponent's Risk", on: { event: 'target', moment: 'after' },
    when: (ctx) => {
      const src = ctx.ev?.source;
      return !!src && ctx.ev!.card === hostOf(ctx.g, ctx.self) && src.self.def.type === 'risk' && src.player !== ctx.self.controller;
    },
    *effect(ctx) { ctx.ev!.source!.cancelled = true; },
  }],
});

// Guild Triskelion (attachment, +1 Finesse)
// The equipped character gains Duelist.
// City Action: Engage the equipped performer • Issue a [Fin] challenge to target opposing character. Only Leaders
// can refuse the challenge. (Intervening accepts the challenge.)
register('Guild Triskelion', {
  constant: (g, self) => [{ kind: 'trait', trait: 'Duelist', applies: (c) => c === hostOf(g, self) }],
  abilities: [{
    type: 'action', city: true, label: 'issue a Finesse challenge (only Leaders can refuse)', costs: [engagePerformer],
    targets: { foe: opposingCharacter() },
    *effect(ctx) {
      if (ctx.performer) yield* challenge(ctx.g, ctx.performer, ctx.targets.foe, 'finesse', ctx, { onlyLeadersRefuse: true });
    },
  }],
});

// Takama Siad (mercenary, Negotiable)
// Reaction: After a duel, if your character that participated is at Takama's location • Heal a wound from them.
register('Takama Siad', {
  abilities: [{
    type: 'reaction', label: 'heal a wound from your duelist', on: { event: 'duelEnd', moment: 'after' },
    when: (ctx) => duelistsHere(ctx).length > 0,
    *effect(ctx) {
      const c = yield* pickOne(ctx, duelistsHere(ctx), 'Takama Siad: heal which character?');
      if (c) yield* heal(ctx.g, c, 1, ctx);
    },
  }],
});
function duelistsHere(ctx: Ctx): CardInstance[] {
  const d = ctx.ev?.data as { challenger: CardInstance; target: CardInstance } | undefined;
  if (!d) return [];
  const w = ctx.g.whereIs(ctx.self);
  return [d.challenger, d.target].filter((c) => c.controller === ctx.player && c.wounds > 0 && ctx.g.whereIs(c) === w);
}

// Crystal Eye (attachment, +1 Influence)
// Forced: After you equip this card • Look at an opponent's Approach Deck and choose a card in it.
// Reaction: After an opponent plays the chosen card during any Day • Gain a Renown.
register('Crystal Eye', {
  abilities: [
    {
      type: 'forced', performer: 'none', label: "look at an opponent's Approach Deck and choose a card", on: { event: 'equip', moment: 'after' },
      when: (ctx) => ctx.ev?.card === ctx.self,
      *effect(ctx) {
        const g = ctx.g;
        const opp = g.opponentOf(ctx.player);
        const c = yield* pickOne(ctx, opp.zones.approachDeck, `Crystal Eye: choose a card in ${opp.name}'s Approach Deck`, { reveal: true });
        if (c) { g.note(ctx.self).chosen = c.uuid; g.addLog(`${g.player(ctx.player)!.name} looks at ${opp.name}'s Approach Deck and secretly chooses a card.`); }
      },
    },
    {
      type: 'reaction', performer: 'none', label: 'gain a Renown', on: { event: 'reveal', moment: 'after' },
      when: (ctx) => !!ctx.ev?.card && ctx.g.note(ctx.self).chosen === ctx.ev.card.uuid && ctx.ev.player !== ctx.player,
      *effect(ctx) { yield* gainRenown(ctx.g, ctx.player, 1, ctx); },
    },
  ],
});

// Ravenna Destine (mercenary, Negotiable)
// Sorcerer City Action: Wound Ravenna • Draw a card.
register('Ravenna Destine', {
  abilities: [{
    type: 'action', city: true, trait: 'Sorcerer', label: 'wound Ravenna to draw a card', costs: [woundPerformer],
    *effect(ctx) { yield* draw(ctx.g, ctx.player, 1, ctx); },
  }],
});

// Object of Wonder (attachment, +1 Finesse +1 Influence)
// Forced: When equipping this card • It always equips to your Leader. (Regardless of who equipped it.)
// Reaction: When your non-Mercenary character is sent to The Locker • Put them into your Approach Deck and send this card to The Locker instead.
register('Object of Wonder', {
  abilities: [
    {
      type: 'forced', performer: 'none', zone: 'any', label: 'it equips to your Leader', on: { event: 'equip', moment: 'before' },
      when: (ctx) => ctx.ev?.card === ctx.self && !!ctx.ev.player && !!ctx.g.leaderOf(ctx.ev.player) && (ctx.ev.data as { host: CardInstance }).host !== ctx.g.leaderOf(ctx.ev.player),
      *effect(ctx) {
        const leader = ctx.g.leaderOf(ctx.ev!.player!)!;
        (ctx.ev!.data as { host: CardInstance }).host = leader;
        ctx.g.addLog(`Object of Wonder always equips to the Leader: it goes to ${leader.def.name}.`);
      },
    },
    {
      type: 'reaction', performer: 'none', label: 'save them: back to your Approach Deck', on: { event: 'toLocker', moment: 'before' },
      when: (ctx) => {
        const c = ctx.ev!.card!;
        return isCharacter(c) && c.controller === ctx.self.controller && !isMercenary(c) && c.owner === ctx.player;
      },
      *effect(ctx) {
        const g = ctx.g, c = ctx.ev!.card!;
        ctx.ev!.cancelled = true;
        g.toLocker(ctx.self); // the attachment goes first, so it isn't discarded with its host
        g.addLog('Object of Wonder goes to The Locker instead.');
        g.detach(c); g.resetCard(c);
        g.player(c.owner)!.zones.approachDeck.push(c);
        g.addLog(`${c.def.name} returns to ${g.player(c.owner)!.name}'s Approach Deck.`);
      },
    },
  ],
});

// Leja Juska (mercenary, Negotiable)
// City Reaction: When a duel occurs at Leja's location, at the beginning of the first round • Add or remove a threat from one of the participants.
register('Leja Juska', {
  abilities: [{
    type: 'reaction', city: true, label: 'add or remove a threat from a participant', on: { event: 'roundStart', moment: 'after' },
    when: (ctx) => ctx.ev?.amount === 1 && !!ctx.g.duel && ctx.g.whereIs(ctx.g.duel.target) === ctx.g.whereIs(ctx.self),
    *effect(ctx) {
      const d = ctx.g.duel!;
      const who = yield* pickOne(ctx, [d.challenger, d.target], 'Leja Juska: choose a participant');
      if (!who) return;
      const mode = yield* pickOption(ctx, `Leja Juska: ${who.def.name} has ${d.pools[who.uuid] ?? 0} threat`, [
        { id: 'add', label: 'Add a threat' }, ...((d.pools[who.uuid] ?? 0) > 0 ? [{ id: 'remove', label: 'Remove a threat' }] : []),
      ]);
      d.pools[who.uuid] = Math.max(0, (d.pools[who.uuid] ?? 0) + (mode === 'add' ? 1 : -1));
      ctx.g.addLog(`Leja Juska ${mode === 'add' ? 'adds a threat to' : 'removes a threat from'} ${who.def.name} (${d.pools[who.uuid]}).`);
    },
  }],
});

// Syrneth Hand (attachment, +1 Combat)
// This card cannot be destroyed or moved from the equipped character.
// Technique: Wound the equipped performer • During the adversary's next round, their combat card has -2 [Parry].
register('Syrneth Hand', {
  constant: (_g, self) => [
    { kind: 'cannot', what: 'destroy', applies: (c) => c === self },
    { kind: 'cannot', what: 'leaveEquipped', applies: (c) => c === self },
  ],
  abilities: [{
    type: 'technique', label: "wound your performer: adversary's next combat card has −2 Parry", costs: [woundPerformer],
    *effect(ctx) {
      const d = ctx.g.duel; if (!d || !ctx.performer) return;
      nextRoundMod(d, adversaryOf(d, ctx.performer), { parry: -2 });
    },
  }],
});

// Tijani (mercenary, Negotiable)
// En Garde City Action: Target an engaged character at an adjacent City location • If they have lower [fin] than Tijani, wound them.
// Gambling Technique: If the adversary has lower [fin] than Tijani • Wound them.
register('Tijani', {
  abilities: [
    {
      type: 'action', city: true, enGarde: true, label: 'wound an engaged character at an adjacent location',
      targets: {
        victim: target('target an engaged character at an adjacent City location', (ctx) => {
          const w = ctx.g.whereIs(ctx.self);
          return adjacentCity(w).filter((l) => l !== w).flatMap((l) => charactersAt(ctx.g, l)).filter((c) => c.engaged);
        }),
      },
      *effect(ctx) {
        const v = ctx.targets.victim as CardInstance;
        if (stat(v, 'finesse') < stat(ctx.self, 'finesse')) yield* wound(ctx.g, v, 1, ctx, 'Tijani');
        else ctx.g.addLog(`${v.def.name} does not have lower Finesse than Tijani: no wound.`);
      },
    },
    {
      type: 'technique', gambling: true, label: 'wound the adversary (lower Finesse)',
      when: (ctx) => !!ctx.g.duel && stat(adversaryOf(ctx.g.duel, ctx.self), 'finesse') < stat(ctx.self, 'finesse'),
      *effect(ctx) { yield* wound(ctx.g, adversaryOf(ctx.g.duel!, ctx.self), 1, ctx, 'Tijani'); },
    },
  ],
});

// Captain's Coat (attachment, Attire)
// City Action: Engage this card • Pressure the performer's location with [Inf]. If successful, claim this location.
register("Captain's Coat", {
  abilities: [{
    type: 'action', city: true, label: 'pressure with Influence; if successful, claim', costs: [engageSelf],
    *effect(ctx) {
      const w = whereOf(ctx);
      if (!w || w === 'home') return;
      if (yield* pressure(ctx.g, w, ctx.player, 'influence', ctx.performer, ctx)) yield* claim(ctx.g, w, ctx.player, ctx);
    },
  }],
});
