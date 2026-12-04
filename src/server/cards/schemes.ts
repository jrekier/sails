// ─────────────────────────────────────────────────────────────
// Schemes: every player reveals one every Day.
//
// A scheme has two parts:
//   - above the bar: resolved once, during Planning → `scheme(ctx)`
//   - below the bar: abilities and rules that last for the Day → `abilities`, `constant`
// Each script quotes the card's text above it. A few SailsDB texts are
// shorthand notes rather than printed wording; those parts stay manual
// until checked against the printed cards (marked `manual`).
// ─────────────────────────────────────────────────────────────
import { register } from '../engine/registry.ts';
import {
  addCityCard, addRenown, claim, collectRenown, destroy, discardFromHand, draw, enGarde, engage, equip, gainRenown,
  heal, makeUncontrolled, move, moveRenown, muster, pressure, search, sendToLocker, sink, wound, recruit,
} from '../engine/effects.ts';
import { addLasting, hasTrait } from '../engine/modifiers.ts';
import { costOf, payWealth } from '../engine/abilities.ts';
import { confirm, pickCards } from '../engine/proc.ts';
import { adversaryOf, challenge } from '../rules/duel.ts';
import { crewCap, order } from '../rules/flow.ts';
import { isCharacter, isLeader, isMercenary, stat, type CardInstance } from '../rules/stats.ts';
import {
  addAnywhere, addDifferent, addTo, adjacentCity, available, charactersAt, cityLocations, engagePerformer, lookSinkReorder,
  mineAt, moveAdjacentRenown, opposing, opposingCharacter, pickLocation, pickOne, pickOption, strictlyFewest, target, woundPerformer,
} from './dsl.ts';
import type { Ability, Cost, Ctx } from '../engine/types.ts';
import { boostPlayed } from './neutral.ts';
import type { LocationId } from '../../shared/types.ts';

const loc = (ctx: Ctx, c: CardInstance | null = ctx.performer) => (c ? ctx.g.whereIs(c) : null);
const isCity = (w: string | null | undefined): w is LocationId => !!w && w !== 'home';
const opponents = (ctx: Ctx) => ctx.g.players.filter((p) => p.id !== ctx.player).map((p) => p.id);
const note = (ctx: Ctx) => ctx.g.note(ctx.self);

// Shifting Tides (Neutral)
// When this scheme is revealed, discard all City Cards from each City location. ("When reveal" is before any other scheme.)
// Add a City Card to each City location. Then, discard all Renown from all locations and add a Renown to a location.
// Then, each opponent adds a Renown to a different location. (During normal initiative order.)
register('Shifting Tides', {
  abilities: [{
    type: 'forced', performer: 'none', zone: 'any', label: 'discard all City Cards and deal new ones', on: { event: 'reveal', moment: 'after' },
    when: (ctx) => ctx.ev?.card === ctx.self,
    *effect(ctx) {
      const g = ctx.g;
      for (const l of g.locations) for (const c of [...l.cards]) if (c.owner === null && c.controller === null) { g.detach(c); g.cityDiscard.push(c); }
      g.addLog('Shifting Tides: all City Cards are discarded.');
      for (const l of g.locations) yield* addCityCard(g, l.id, ctx);
    },
  }],
  *scheme(ctx) {
    for (const l of ctx.g.locations) l.renown = 0;
    ctx.g.addLog('Shifting Tides: all Renown is discarded from the locations.');
    const mine = yield* addAnywhere(ctx);
    for (const id of opponents(ctx)) yield* addAnywhere(ctx, 'add a Renown to a different location', { exclude: mine ? [mine] : [], chooser: id });
  },
});

// Let's Haggle (Neutral)
// Add a Renown to [The Grand Bazaar] and [The Forums]. Reveal cards from the City Deck until you find an attachment. Add it to
// [The Grand Bazaar]. Sink the rest.
// City Action: Your performer equips target attachment from [The Grand Bazaar]. If they are at [The Grand Bazaar], it has -1 cost.
register("Let's Haggle", {
  *scheme(ctx) {
    const g = ctx.g;
    yield* addTo(ctx, 'bazaar', 'forums');
    const shown: CardInstance[] = [];
    let found: CardInstance | null = null;
    while (g.cityDeck.length && !found) { const c = g.cityDeck.shift()!; if (c.def.type === 'attachment') found = c; else shown.push(c); }
    g.addLog(`Let's Haggle reveals ${[...shown, ...(found ? [found] : [])].map((c) => c.def.name).join(', ') || 'nothing'}.`);
    for (const c of shown) g.cityDeck.push(c);
    if (found) { g.location('bazaar')!.cards.push(found); g.addLog(`${found.def.name} is added to The Grand Bazaar.`); }
  },
  abilities: [{
    type: 'action', city: true, label: 'your performer equips an attachment from The Grand Bazaar',
    targets: { att: target('target an attachment at The Grand Bazaar', (ctx) => available(ctx.g, (c) => c.def.type === 'attachment' && ctx.g.whereIs(c) === 'bazaar')) },
    when: (ctx) => !!ctx.performer,
    *effect(ctx) {
      const a = ctx.targets.att as CardInstance;
      const cost = Math.max(0, costOf(ctx.g, a, ctx.player) - (loc(ctx) === 'bazaar' ? 1 : 0));
      if (yield* payWealth(ctx.g, ctx.player, cost, a.def.name, { card: a })) yield* equip(ctx.g, ctx.performer!, a, ctx.player, ctx);
    },
  }],
});

// Castillian Caper (Castille). SailsDB text is shorthand: "Add Renown to 2 different with none. Scoundrel Action: …"
register('Castillian Caper', {
  manual: 'the Scoundrel Action (card text to verify)',
  *scheme(ctx) { yield* addDifferent(ctx, 2, (l) => ctx.g.location(l)!.renown === 0); },
});

// The Cat's Embargo (Castille). SailsDB text is shorthand: "Add Renown to 2 different. Forced: …"
register("The Cat's Embargo", {
  manual: 'the Forced and Reaction below the bar (card text to verify)',
  *scheme(ctx) { yield* addDifferent(ctx, 2); },
});

// Armed and Marshaled (Eisen)
// Add a Renown to [The Docks] and [The Grand Bazaar]. Put target attachment from your discard pile into your hand.
// City Action: Engage your performer's attachment and target an opposing character with equal or fewer attachments • Engage them or move them Home.
const engageAttachment: Cost = {
  label: "Engage your performer's attachment",
  can: (ctx) => !!ctx.performer?.attachments.some((a) => !a.engaged),
  *pay(ctx) {
    const a = yield* pickOne(ctx, ctx.performer!.attachments.filter((x) => !x.engaged), 'Engage which attachment?');
    return !!a && (yield* engage(ctx.g, a, ctx));
  },
};
register('Armed and Marshaled', {
  *scheme(ctx) {
    yield* addTo(ctx, 'docks', 'bazaar');
    const me = ctx.g.player(ctx.player)!;
    const a = yield* pickOne(ctx, me.zones.discard.filter((c) => c.def.type === 'attachment'), 'Armed and Marshaled: put an attachment from your discard pile into your hand', { reveal: true });
    if (a) { ctx.g.relocate(a, me.zones.hand); ctx.g.addLog(`${me.name} takes ${a.def.name} back into their hand.`); }
  },
  abilities: [{
    type: 'action', city: true, label: 'engage or send Home a character with no more attachments', costs: [engageAttachment],
    targets: { foe: opposingCharacter((ctx, c) => c.attachments.length <= (ctx.performer?.attachments.length ?? 0)) },
    *effect(ctx) {
      const c = ctx.targets.foe as CardInstance;
      const mode = yield* pickOption(ctx, `Armed and Marshaled: ${c.def.name}`, [{ id: 'engage', label: 'Engage them' }, { id: 'home', label: 'Move them Home' }]);
      if (mode === 'engage') yield* engage(ctx.g, c, ctx); else yield* move(ctx.g, c, 'home', ctx);
    },
  }],
});

// Plans within Plans (Vodacce)
// Add a Renown to two different locations. Search your deck for a Red Hand Thug. Reveal it and put it into your hand.
// Reaction: After you claim a location that has an opposing character • En garde target character you control at that location.
register('Plans within Plans', {
  *scheme(ctx) {
    yield* addDifferent(ctx, 2);
    const t = yield* search(ctx.g, ctx.player, (c) => hasTrait(c, 'Thug') && hasTrait(c, 'Red Hand'), 'Plans within Plans: find a Red Hand Thug', ctx);
    if (t) { ctx.g.relocate(t, ctx.g.player(ctx.player)!.zones.hand); ctx.g.addLog(`${ctx.g.player(ctx.player)!.name} reveals ${t.def.name} and puts it into their hand.`); }
  },
  abilities: [{
    type: 'reaction', performer: 'none', label: 'en garde one of your characters there', on: { event: 'claim', moment: 'after' },
    when: (ctx) => ctx.ev?.player === ctx.player && charactersAt(ctx.g, ctx.ev.location!).some((c) => c.controller !== ctx.player),
    *effect(ctx) {
      const c = yield* pickOne(ctx, mineAt(ctx.g, ctx.player, ctx.ev!.location!).filter((x) => x.engaged), 'Plans within Plans: en garde which character?');
      if (c) yield* enGarde(ctx.g, c, ctx);
    },
  }],
});

// Contempt and Hatred (Neutral)
// Add a Renown to [The Forums]. Then, you may add another Renown to any location. If you do, discard all City Cards there.
// All Mercenaries have -1 [Inf].
// City Action: Engage your performer • Pressure with [Inf]. You succeed even if tied. If successful, claim the location.
register('Contempt and Hatred', {
  *scheme(ctx) {
    yield* addTo(ctx, 'forums');
    if (!(yield* confirm(ctx.g, ctx.player, 'Contempt and Hatred: add another Renown to any location?', 'If you do, all City Cards there are discarded.'))) return;
    const w = yield* addAnywhere(ctx);
    if (w) for (const c of [...ctx.g.location(w)!.cards]) if (c.owner === null && c.controller === null) { ctx.g.detach(c); ctx.g.cityDiscard.push(c); }
    if (w) ctx.g.addLog(`All City Cards at ${ctx.g.location(w)!.name} are discarded.`);
  },
  constant: () => [{ kind: 'stat', stat: 'influence', n: -1, applies: (c) => isMercenary(c) }],
  abilities: [{
    type: 'action', city: true, label: 'pressure with Influence (ties win); claim', costs: [engagePerformer],
    *effect(ctx) {
      const w = loc(ctx);
      if (isCity(w) && (yield* pressure(ctx.g, w, ctx.player, 'influence', ctx.performer, ctx, { tieWins: true }))) yield* claim(ctx.g, w, ctx.player, ctx);
    },
  }],
});

// Let the Sword Decide (Neutral)
// Add a Renown to [The Docks] and [The Forums].
// Reaction: After you equip a Weapon • Draw a card.
// Reaction: When the adversary announces a Maneuver or Technique • Cancel its effects.
register('Let the Sword Decide', {
  *scheme(ctx) { yield* addTo(ctx, 'docks', 'forums'); },
  abilities: [
    {
      type: 'reaction', performer: 'none', label: 'draw a card', on: { event: 'equip', moment: 'after' },
      when: (ctx) => ctx.ev?.player === ctx.player && hasTrait(ctx.ev.card!, 'Weapon'),
      *effect(ctx) { yield* draw(ctx.g, ctx.player, 1, ctx); },
    },
    {
      type: 'reaction', performer: 'none', label: 'cancel its effects', on: { event: 'ability', moment: 'after' },
      when: (ctx) => {
        const src = ctx.ev?.source, d = ctx.g.duel;
        return !!src && !!d && ['technique', 'maneuver'].includes(src.ability.type) && src.player !== ctx.player
          && [d.challenger, d.target].some((c) => c.controller === ctx.player) && !src.cancelled;
      },
      *effect(ctx) { ctx.ev!.source!.cancelled = true; },
    },
  ],
});

// Réputation Méritée (Montaigne)
// Add a Renown to a location with no Renown.
// Leader City Action: Engage your performer • Pressure with [Inf] counting only non-Mercenary characters. You succeed even if tied.
// If successful, discard a City Card and muster at that location. (Muster is a character from Approach Deck.)
register('Réputation Méritée', {
  *scheme(ctx) { yield* addAnywhere(ctx, 'add a Renown to a location with no Renown', { only: (l) => ctx.g.location(l)!.renown === 0 }); },
  abilities: [{
    type: 'action', city: true, leader: true, label: 'pressure (non-Mercenaries, ties win); muster here', costs: [engagePerformer],
    *effect(ctx) {
      const g = ctx.g, w = loc(ctx);
      if (!isCity(w) || !(yield* pressure(g, w, ctx.player, 'influence', ctx.performer, ctx, { tieWins: true, counts: (c) => !isMercenary(c) }))) return;
      const city = yield* pickOne(ctx, available(g, (c) => g.whereIs(c) === w), 'Réputation Méritée: discard a City Card here');
      if (city) { g.detach(city); g.cityDiscard.push(city); g.addLog(`${city.def.name} is discarded.`); }
      const c = yield* pickOne(ctx, g.player(ctx.player)!.zones.approachDeck.filter((x) => x.def.type === 'character'), 'Réputation Méritée: muster a character here', { reveal: true });
      if (c) { yield* muster(g, c, ctx.player, w, ctx); yield* crewCap(g, ctx.player); }
    },
  }],
});

// Shifting Blame (Castille). SailsDB text is shorthand: "Add Renown to docks. Reaction: …"
register('Shifting Blame', {
  manual: 'the two Reactions below the bar (card text to verify)',
  *scheme(ctx) { yield* addTo(ctx, 'docks'); },
});

// The Song of Eisen (Eisen)
// Add a Renown to [The Forums]. Put target Mercenary from the City Deck discard pile on top of the City Deck.
// Your Leader gains +1[inf] while parleying with a Mercenary.
// Reaction: At the end of High Drama, if there are no available Mercenaries and attachments • Gain a Renown.
register('The Song of Eisen', {
  *scheme(ctx) {
    yield* addTo(ctx, 'forums');
    const g = ctx.g;
    const m = yield* pickOne(ctx, g.cityDiscard.filter((c) => isCharacter(c) && isMercenary(c)), 'The Song of Eisen: put a Mercenary from the City discard pile on top of the City Deck', { reveal: true });
    if (m) { g.cityDiscard.splice(g.cityDiscard.indexOf(m), 1); g.cityDeck.unshift(m); g.addLog(`${m.def.name} is put on top of the City Deck.`); }
  },
  constant: (g, self) => [{ kind: 'parley', n: 1, applies: (c, forCard) => c === g.leaderOf(self.controller!) && !!forCard && isMercenary(forCard) }],
  abilities: [{
    type: 'reaction', performer: 'none', label: 'gain a Renown', on: { event: 'phaseEnd', moment: 'after' },
    when: (ctx) => ctx.ev?.phase === 'highDrama' && available(ctx.g, (c) => isMercenary(c) || c.def.type === 'attachment').length === 0,
    *effect(ctx) { yield* gainRenown(ctx.g, ctx.player, 1, ctx); },
  }],
});

// Crash the Party (Vodacce)
// Add a Renown to [Docks] and [Bazaar].
// City Reaction: When an opponent initiates a pressure • Move your adjacent en garde performer to the pressured location.
// If the opponent's pressure succeeds, draw a card.
register('Crash the Party', {
  *scheme(ctx) { yield* addTo(ctx, 'docks', 'bazaar'); },
  abilities: [{
    type: 'reaction', label: 'crash the pressure', on: { event: 'pressure', moment: 'before' },
    when: (ctx) => {
      const ev = ctx.ev!, p = ctx.performer;
      return ev.player !== ctx.player && !!p && !p.engaged && isCity(ctx.g.whereIs(p)) && ctx.g.whereIs(p) !== ev.location
        && adjacentCity(ctx.g.whereIs(p)).includes(ev.location!);
    },
    *effect(ctx) {
      yield* move(ctx.g, ctx.performer!, ctx.ev!.location!, ctx);
      (ctx.ev!.data as { then: ((ok: boolean) => Generator<any, void, any>)[] }).then.push(function* (ok) { if (ok) yield* draw(ctx.g, ctx.player, 1, ctx); });
    },
  }],
});

// Parley Gone Wrong (Neutral)
// Add a Renown to [The Forums]. Then, each opponent may move a Renown from any location to [The Forums].
// Players can intervene in challenges at [The Forums] only if they added or moved a Renown there this Day.
// (Ruling: only Renown added or moved by schemes or card effects counts.)
register('Parley Gone Wrong', {
  *scheme(ctx) {
    yield* addTo(ctx, 'forums');
    for (const id of opponents(ctx)) {
      const froms = ctx.g.locations.filter((l) => l.id !== 'forums' && l.renown > 0).map((l) => l.id);
      if (!froms.length) continue;
      const pick = yield* pickOption({ ...ctx, player: id }, 'Parley Gone Wrong: you may move a Renown to The Forums', [{ id: 'no', label: "Don't" }, ...froms.map((l) => ({ id: l, label: `From ${ctx.g.location(l)!.name}` }))], id);
      if (pick !== 'no') yield* moveRenown(ctx.g, pick as LocationId, 'forums', 1, { ...ctx, player: id });
    }
  },
  constant: (g) => [{
    kind: 'cannot', what: 'intervene',
    applies: (c) => g.whereIs(c) === 'forums' && !g.dayLog.some((e) => e.location === 'forums' && e.player === c.controller),
  }],
});

// The Boar's Guile (Ussura)
// You may add a Renown to any location. If you do not, move a Renown to an adjacent location. Choose an enemy character.
// When the chosen character is your adversary, your combat cards gain +1 [Thrust].
// Reaction At the beginning of Dusk, if the chosen character is at Home • Gain a Renown.
register("The Boar's Guile", {
  *scheme(ctx) {
    const g = ctx.g;
    const mode = yield* pickOption(ctx, "The Boar's Guile", [{ id: 'add', label: 'Add a Renown to any location' }, { id: 'move', label: 'Move a Renown to an adjacent location' }]);
    if (mode === 'add') yield* addAnywhere(ctx); else yield* moveAdjacentRenown(ctx);
    const enemies = g.players.filter((p) => p.id !== ctx.player).flatMap((p) => g.charactersOf(p.id));
    const c = yield* pickOne(ctx, enemies, "The Boar's Guile: choose an enemy character");
    if (c) { note(ctx).chosen = c.uuid; g.addLog(`${g.player(ctx.player)!.name} marks ${c.def.name} as their quarry.`); }
  },
  constant: (g, self) => [{ kind: 'combat', thrust: 1, applies: (p, _card, d) => p.controller === self.controller && adversaryOf(d as never, p).uuid === g.note(self).chosen }],
  abilities: [{
    type: 'reaction', performer: 'none', label: 'gain a Renown', on: { event: 'phaseStart', moment: 'after' },
    when: (ctx) => {
      const chosen = ctx.g.find(String(note(ctx).chosen ?? ''))?.card;
      return ctx.ev?.phase === 'dusk' && !!chosen && ctx.g.whereIs(chosen) === 'home';
    },
    *effect(ctx) { yield* gainRenown(ctx.g, ctx.player, 1, ctx); },
  }],
});

// The Great Game (Vodacce)
// Add a Renown to [The Docks] and [The Grand Bazaar].
// Reaction: After a character is destroyed • Draw a card.
// City Action: Destroy your performing character • Wound target character at that location.
register('The Great Game', {
  *scheme(ctx) { yield* addTo(ctx, 'docks', 'bazaar'); },
  abilities: [
    { type: 'reaction', performer: 'none', label: 'draw a card', on: { event: 'destroy', moment: 'after' }, when: (ctx) => !!ctx.ev?.card && isCharacter(ctx.ev.card), *effect(ctx) { yield* draw(ctx.g, ctx.player, 1, ctx); } },
    {
      type: 'action', city: true, label: 'destroy your performer: wound a character there',
      targets: { who: target('target a character at that location', (ctx) => charactersAt(ctx.g, loc(ctx)).filter((c) => c !== ctx.performer)) },
      costs: [{ label: 'Destroy your performing character', can: (ctx) => !!ctx.performer, *pay(ctx) { yield* destroy(ctx.g, ctx.performer!, ctx); return true; } }],
      *effect(ctx) { yield* wound(ctx.g, ctx.targets.who, 1, ctx, 'The Great Game'); },
    },
  ],
});

// Épée Sanglante (Montaigne)
// Add a Renown to any location.
// While your Musketeers are at a location with two or more Renown, they gain +1[Inf].
// Musketeer City Action: Your performer issues a [Com] challenge to target opposing character. It cannot be refused.
// The first participant to wound their adversary steals a Renown from them.
register('Épée Sanglante', {
  *scheme(ctx) { yield* addAnywhere(ctx); },
  constant: (g, self) => [{
    kind: 'stat', stat: 'influence', n: 1,
    applies: (c) => c.controller === self.controller && hasTrait(c, 'Musketeer') && isCity(g.whereIs(c)) && g.location(g.whereIs(c) as LocationId)!.renown >= 2,
  }],
  abilities: [
    {
      type: 'action', city: true, trait: 'Musketeer', label: 'an unrefusable Combat challenge; first blood steals a Renown',
      targets: { foe: opposingCharacter() },
      *effect(ctx) {
        note(ctx).duel = true; note(ctx).stolen = false;
        yield* challenge(ctx.g, ctx.performer!, ctx.targets.foe, 'combat', ctx, { unrefusable: true });
        note(ctx).duel = false;
      },
    },
    {
      type: 'forced', performer: 'none', label: 'first blood: steal a Renown', on: { event: 'wound', moment: 'after' },
      when: (ctx) => {
        const d = ctx.g.duel;
        return !!d && note(ctx).duel === true && !note(ctx).stolen && d.source?.self === ctx.self && [d.challenger, d.target].includes(ctx.ev!.card!) && (ctx.ev!.amount ?? 0) > 0;
      },
      *effect(ctx) {
        const d = ctx.g.duel!, victim = ctx.ev!.card!, thief = adversaryOf(d, victim);
        note(ctx).stolen = true;
        const from = ctx.g.player(victim.controller)!, to = ctx.g.player(thief.controller)!;
        if (from.renown > 0) { from.renown--; to.renown++; ctx.g.addLog(`First blood: ${to.name} steals a Renown from ${from.name}.`); }
      },
    },
  ],
});

// Winter's Winds (Ussura)
// Add a Renown to any location. Then, you may add a Renown to a different location.
// After any character enters play during High Drama, engage them. (Characters enter play when they are recruited, played from hand, or mustered.)
register("Winter's Winds", {
  *scheme(ctx) {
    const w = yield* addAnywhere(ctx);
    if (yield* confirm(ctx.g, ctx.player, "Winter's Winds: add a Renown to a different location?")) yield* addAnywhere(ctx, 'add a Renown to a different location', { exclude: w ? [w] : [] });
  },
  abilities: [{
    type: 'forced', performer: 'none', label: 'engage the character who entered play', on: [{ event: 'recruit', moment: 'after' }, { event: 'muster', moment: 'after' }, { event: 'enterPlay', moment: 'after' }],
    when: (ctx) => ctx.g.phase === 'highDrama' && !!ctx.ev?.card && isCharacter(ctx.ev.card) && !ctx.ev.card.engaged,
    *effect(ctx) { yield* engage(ctx.g, ctx.ev!.card!, ctx); },
  }],
});

// Leshiye of the Wood (Ussura)
// Choose one of the outermost locations. Add a Renown to two other locations. Place this card on the chosen location. Discard all
// City Cards and Renown there. All characters there go Home and Renown cannot be added or moved to or from the location.
// It cannot be controlled. At the end of the Day, send this card to The Locker.
register('Leshiye of the Wood', {
  *scheme(ctx) {
    const g = ctx.g;
    const w = (yield* pickLocation(ctx, ['docks', 'bazaar'], 'Leshiye of the Wood: choose an outermost location')) as LocationId;
    yield* addDifferent(ctx, 2, (l) => l !== w);
    note(ctx).location = w;
    const l = g.location(w)!;
    for (const c of [...l.cards]) if (c.owner === null && c.controller === null) { g.detach(c); g.cityDiscard.push(c); }
    l.renown = 0; l.controller = null;
    for (const c of charactersAt(g, w)) yield* move(g, c, 'home', ctx);
    g.addLog(`The Leshiye takes ${l.name}: its City Cards and Renown are gone, everyone there goes Home.`);
  },
  constant: (g, self) => {
    const w = g.note(self).location as LocationId | undefined;
    return w ? [{ kind: 'location', location: w, noControl: true, noRenown: true }] : [];
  },
});

// Proper Study (Castille)
// Add a Renown to [docks] and [bazaar].
// Forced: At the end of Planning • Draw two cards, or three cards instead if you control an Academic. Then, discard an equal number of cards.
// City Reaction: After you claim a location • Move a Renown from that location to a different location.
register('Proper Study', {
  *scheme(ctx) { yield* addTo(ctx, 'docks', 'bazaar'); },
  abilities: [
    {
      type: 'forced', performer: 'none', label: 'draw two (three with an Academic), then discard as many', on: { event: 'phaseEnd', moment: 'after' },
      when: (ctx) => ctx.ev?.phase === 'planning',
      *effect(ctx) {
        const n = ctx.g.charactersOf(ctx.player).some((c) => hasTrait(c, 'Academic')) ? 3 : 2;
        const got = yield* draw(ctx.g, ctx.player, n, ctx);
        yield* discardFromHand(ctx.g, ctx.player, got, ctx);
      },
    },
    {
      type: 'reaction', city: true, label: 'move a Renown from the claimed location', on: { event: 'claim', moment: 'after' },
      when: (ctx) => ctx.ev?.player === ctx.player && ctx.g.location(ctx.ev.location!)!.renown > 0,
      *effect(ctx) {
        const from = ctx.ev!.location!;
        const to = yield* pickLocation(ctx, cityLocations(ctx.g).filter((l) => l !== from), 'Proper Study: move the Renown where?');
        if (isCity(to)) yield* moveRenown(ctx.g, from, to, 1, ctx);
      },
    },
  ],
});

// Decipher the Strands (Vodacce)
// Add a Renown to any location. Then, add a Renown to a location with no Renown. Look at the top three cards of an opponent's deck
// and an additional card for each Strega you control. Sink one or more of those cards and replace the rest in any order.
register('Decipher the Strands', {
  *scheme(ctx) {
    yield* addAnywhere(ctx);
    yield* addAnywhere(ctx, 'add a Renown to a location with no Renown', { only: (l) => ctx.g.location(l)!.renown === 0 });
    const opp = yield* pickOption(ctx, "Decipher the Strands: look at whose deck?", opponents(ctx).map((id) => ({ id, label: ctx.g.player(id)!.name })));
    const n = 3 + ctx.g.charactersOf(ctx.player).filter((c) => hasTrait(c, 'Strega')).length;
    yield* lookSinkReorder(ctx, opp, n, { minSink: 1 });
  },
});

// No Mercy (Vodacce)
// Add a Renown to [Bazaar] and [Forums]. Put a Gang, Crime, or Villainous card from your discard into your hand.
// Reaction: After your Red Hand's challenge is refused • Claim that location.
register('No Mercy', {
  *scheme(ctx) {
    yield* addTo(ctx, 'bazaar', 'forums');
    const me = ctx.g.player(ctx.player)!;
    const c = yield* pickOne(ctx, me.zones.discard.filter((x) => ['Gang', 'Crime', 'Villainous'].some((t) => hasTrait(x, t))), 'No Mercy: put a Gang, Crime or Villainous card into your hand', { reveal: true });
    if (c) { ctx.g.relocate(c, me.zones.hand); ctx.g.addLog(`${me.name} takes ${c.def.name} back into their hand.`); }
  },
  abilities: [{
    type: 'reaction', performer: 'none', label: 'claim that location', on: { event: 'refuse', moment: 'after' },
    when: (ctx) => { const ch = ctx.ev?.data?.challenger as CardInstance | undefined; return !!ch && ch.controller === ctx.player && hasTrait(ch, 'Red Hand') && isCity(ctx.g.whereIs(ch)); },
    *effect(ctx) { yield* claim(ctx.g, ctx.g.whereIs(ctx.ev!.data!.challenger as CardInstance) as LocationId, ctx.player, ctx); },
  }],
});

// Premonition (Vodacce)
// Add a Renown to two different locations.
// Strega Reaction: When your character at your performer's location is targeted by an opponent with more cards in hand than you •
// They must sink two cards from their hand.
register('Premonition', {
  *scheme(ctx) { yield* addDifferent(ctx, 2); },
  abilities: [{
    type: 'reaction', trait: 'Strega', label: 'they sink two cards from their hand', on: { event: 'target', moment: 'after' },
    when: (ctx) => {
      const ev = ctx.ev!, src = ev.source;
      return !!src && src.player !== ctx.player && ev.card?.controller === ctx.player && !!ctx.performer
        && ctx.g.whereIs(ev.card) === ctx.g.whereIs(ctx.performer)
        && ctx.g.player(src.player)!.zones.hand.length > ctx.g.player(ctx.player)!.zones.hand.length;
    },
    *effect(ctx) {
      const opp = ctx.ev!.source!.player, hand = ctx.g.player(opp)!.zones.hand;
      const ids = yield* pickCards(ctx.g, opp, 'Premonition: sink two cards from your hand', hand.map((c) => c.uuid), { min: Math.min(2, hand.length), max: Math.min(2, hand.length) });
      for (const c of hand.filter((x) => ids.includes(x.uuid))) sink(ctx.g, c);
      ctx.g.addLog(`${ctx.g.player(opp)!.name} sinks ${ids.length} card${ids.length === 1 ? '' : 's'}.`);
    },
  }],
});

// Filling the Ranks (Neutral)
// Add a Renown to any location. Then, if you have the fewest Renown, add a Renown to a different location. (Fewest cannot tie.)
// Leader Reaction: At the beginning of High Drama, if you have the fewest characters • Recruit an available Mercenary to your Home.
// They lose Negotiable and their cost is reduced by your performer's [Com], [Fin], or [Inf].
register('Filling the Ranks', {
  *scheme(ctx) {
    const w = yield* addAnywhere(ctx);
    if (strictlyFewest(ctx.g, (id) => ctx.g.player(id)!.renown) === ctx.player) yield* addAnywhere(ctx, 'add a Renown to a different location', { exclude: w ? [w] : [] });
  },
  abilities: [{
    type: 'reaction', leader: true, label: 'recruit an available Mercenary to your Home', on: { event: 'phaseStart', moment: 'after' },
    when: (ctx) => ctx.ev?.phase === 'highDrama' && strictlyFewest(ctx.g, (id) => ctx.g.charactersOf(id).length) === ctx.player && available(ctx.g, isMercenary).length > 0,
    *effect(ctx) {
      const g = ctx.g, p = ctx.performer!;
      const m = yield* pickOne(ctx, available(g, (c) => isCharacter(c) && isMercenary(c)), 'Filling the Ranks: recruit which Mercenary?');
      if (!m) return;
      const s = yield* pickOption(ctx, `Reduce the cost by ${p.def.name}'s…`, (['combat', 'finesse', 'influence'] as const).map((k) => ({ id: k, label: `${k[0].toUpperCase()}${k.slice(1)} (${stat(p, k)})` })));
      const cost = Math.max(0, costOf(g, m, ctx.player) - stat(p, s as 'combat'));
      if (!(yield* payWealth(g, ctx.player, cost, m.def.name, { card: m }))) return;
      yield* recruit(g, m, ctx.player, ctx);
      g.relocate(m, g.player(ctx.player)!.zones.home);
      g.addLog(`${m.def.name} joins ${g.player(ctx.player)!.name} at Home.`);
      yield* crewCap(g, ctx.player);
    },
  }],
});

// Smuggling Run (Neutral)
// Add a Renown to [Bazaar] and [Docks].
// When an opponent equips a card to a character opposing your Scoundrel, it gains +1 cost.
// Scoundrel City Action: Move a Renown or an available attachment from your performer's location to a different City location.
register('Smuggling Run', {
  *scheme(ctx) { yield* addTo(ctx, 'bazaar', 'docks'); },
  // "A character opposing your Scoundrel" = an opponent's character at a City location where you have a Scoundrel.
  // Like Makepeace, the cost Mod knows who is being equipped (`host`).
  constant: (g, self) => [{ kind: 'cost', n: 1, applies: (card, player, host) => card.def.type === 'attachment' && !!host
    && player !== self.controller && host.controller !== self.controller && isCity(g.whereIs(host))
    && charactersAt(g, g.whereIs(host)).some((s) => s.controller === self.controller && hasTrait(s, 'Scoundrel')) }],
  abilities: [{
    type: 'action', city: true, trait: 'Scoundrel', label: 'move a Renown or an available attachment elsewhere',
    when: (ctx) => { const w = loc(ctx); return isCity(w) && (ctx.g.location(w)!.renown > 0 || available(ctx.g, (c) => c.def.type === 'attachment' && ctx.g.whereIs(c) === w).length > 0); },
    *effect(ctx) {
      const g = ctx.g, w = loc(ctx) as LocationId;
      const atts = available(g, (c) => c.def.type === 'attachment' && g.whereIs(c) === w);
      const mode = yield* pickOption(ctx, 'Smuggling Run: move what?', [
        ...(g.location(w)!.renown > 0 ? [{ id: 'renown', label: 'A Renown' }] : []), ...atts.map((a) => ({ id: a.uuid, label: a.def.name })),
      ]);
      const to = yield* pickLocation(ctx, cityLocations(g).filter((l) => l !== w), 'Smuggling Run: to which location?');
      if (!isCity(to)) return;
      if (mode === 'renown') yield* moveRenown(g, w, to, 1, ctx);
      else { const a = atts.find((x) => x.uuid === mode); if (a) { g.relocate(a, g.location(to)!.cards); g.addLog(`${a.def.name} is smuggled to ${g.location(to)!.name}.`); } }
    },
  }],
});

// Under Cover of Night (Neutral)
// Add a Renown to [Docks].
// City Reaction: At the beginning of Dusk • Your performer does not move Home during Dusk. Then, send up to one card from each discard pile to The Locker.
register('Under Cover of Night', {
  *scheme(ctx) { yield* addTo(ctx, 'docks'); },
  abilities: [{
    type: 'reaction', city: true, label: 'your performer stays out tonight', on: { event: 'phaseStart', moment: 'after' },
    when: (ctx) => ctx.ev?.phase === 'dusk',
    *effect(ctx) {
      const g = ctx.g, c = ctx.performer!;
      addLasting(g, { kind: 'cannot', what: 'moveHomeAtDusk', applies: (x) => x === c }, 'day', ctx.self.def.name);
      g.addLog(`${c.def.name} will not move Home tonight.`);
      for (const p of g.players) {
        const x = yield* pickOne(ctx, p.zones.discard, `Under Cover of Night: send a card from ${p.name}'s discard pile to The Locker?`, { optional: true, reveal: true });
        if (x) { g.toLocker(x); g.addLog(`${x.def.name} goes to The Locker.`); }
      }
    },
  }],
});

// Path to Poluchatel (Ussura)
// Choose one of the outermost locations. Add a Renown to two other locations. Place this card on the chosen location.
// Sorcerer City Action: If your performer is at the chosen location • Pressure it with [Inf]. If successful, search your deck for a
// Dar Matushki or Poluchatel card, reveal it, and put it into your hand. (Shuffle your deck.)
register('Path to Poluchatel', {
  *scheme(ctx) {
    const w = (yield* pickLocation(ctx, ['docks', 'bazaar'], 'Path to Poluchatel: choose an outermost location')) as LocationId;
    note(ctx).location = w;
    yield* addDifferent(ctx, 2, (l) => l !== w);
    ctx.g.addLog(`The path leads to ${ctx.g.location(w)!.name}.`);
  },
  abilities: [{
    type: 'action', city: true, trait: 'Sorcerer', label: 'pressure the chosen location; search for Dar Matushki or Poluchatel',
    when: (ctx) => !!ctx.performer && loc(ctx) === note(ctx).location,
    *effect(ctx) {
      const w = loc(ctx) as LocationId;
      if (!(yield* pressure(ctx.g, w, ctx.player, 'influence', ctx.performer, ctx))) return;
      const c = yield* search(ctx.g, ctx.player, (x) => hasTrait(x, 'Dar Matushki') || hasTrait(x, 'Poluchatel'), 'Path to Poluchatel: find a Dar Matushki or Poluchatel card', ctx);
      if (c) { ctx.g.relocate(c, ctx.g.player(ctx.player)!.zones.hand); ctx.g.addLog(`${ctx.g.player(ctx.player)!.name} reveals ${c.def.name} and puts it into their hand.`); }
    },
  }],
});

// Teeth of the Drachen (Eisen)
// Add a Renown to two locations with no Renown. Characters at uncontrolled locations cannot intervene.
register('Teeth of the Drachen', {
  *scheme(ctx) { yield* addDifferent(ctx, 2, (l) => ctx.g.location(l)!.renown === 0); },
  constant: (g) => [{ kind: 'cannot', what: 'intervene', applies: (c) => { const w = g.whereIs(c); return isCity(w) && !g.location(w)!.controller; } }],
});

// When Least Expected (Castille)
// Add a Renown to [docks] and [forums].
// City Action: Engage your performer • They issue a [Fin] challenge to target opposing character. If your performer is a Duelist,
// it can only be refused by discarding a card.
register('When Least Expected', {
  *scheme(ctx) { yield* addTo(ctx, 'docks', 'forums'); },
  abilities: [{
    type: 'action', city: true, label: 'issue a Finesse challenge', costs: [engagePerformer], targets: { foe: opposingCharacter() },
    *effect(ctx) { yield* challenge(ctx.g, ctx.performer!, ctx.targets.foe, 'finesse', ctx, { refuseByDiscard: hasTrait(ctx.performer!, 'Duelist') }); },
  }],
});

// Deal with the Devil (Neutral)
// Add a Renown to [forums] and [docks].
// Villain City Action: Wound your performer • Muster one of your non-Undead, non-Mercenary characters from The Locker at this location.
// They gain Monster and Undead. At the end of Dusk, send them to The Locker.
register('Deal with the Devil', {
  *scheme(ctx) { yield* addTo(ctx, 'forums', 'docks'); },
  abilities: [
    {
      type: 'action', city: true, trait: 'Villain', label: 'muster a character from The Locker here', costs: [woundPerformer],
      when: (ctx) => ctx.g.player(ctx.player)!.zones.locker.some((c) => isCharacter(c) && !isLeader(c) && !hasTrait(c, 'Undead') && !isMercenary(c)),
      *effect(ctx) {
        const g = ctx.g, w = loc(ctx);
        const options = g.player(ctx.player)!.zones.locker.filter((c) => isCharacter(c) && !isLeader(c) && !hasTrait(c, 'Undead') && !isMercenary(c));
        const c = yield* pickOne(ctx, options, 'Deal with the Devil: muster whom from The Locker?', { reveal: true });
        if (!c || !isCity(w)) return;
        c.wounds = 0;
        yield* muster(g, c, ctx.player, w, ctx);
        for (const t of ['Monster', 'Undead']) addLasting(g, { kind: 'trait', trait: t, applies: (x) => x === c }, 'day', ctx.self.def.name);
        ((note(ctx).raised as string[] | undefined) ?? (note(ctx).raised = [])) && (note(ctx).raised as string[]).push(c.uuid);
        yield* crewCap(g, ctx.player);
      },
    },
    {
      type: 'forced', performer: 'none', zone: 'any', label: 'the raised go back to The Locker', on: { event: 'endOfDay', moment: 'after' },
      when: (ctx) => ((note(ctx).raised as string[] | undefined) ?? []).length > 0,
      *effect(ctx) {
        for (const id of (note(ctx).raised as string[]) ?? []) { const c = ctx.g.find(id)?.card; if (c && ctx.g.whereIs(c)) yield* sendToLocker(ctx.g, c, ctx); }
        note(ctx).raised = [];
      },
    },
  ],
});

// Hour of Blood (Montaigne)
// Add a Renown to [Forums] and [Docks].
// Sorcerer City Action: Wound your performer • Choose one: Either move your character at any location to your performer's location,
// or move your character at your performer's location to any location.
register('Hour of Blood', {
  *scheme(ctx) { yield* addTo(ctx, 'forums', 'docks'); },
  abilities: [{
    type: 'action', city: true, trait: 'Sorcerer', label: 'move one of your characters to or from here', costs: [woundPerformer],
    *effect(ctx) {
      const g = ctx.g, w = loc(ctx);
      if (!isCity(w)) return;
      const mode = yield* pickOption(ctx, 'Hour of Blood: choose one', [{ id: 'in', label: 'Bring a character here' }, { id: 'out', label: 'Send a character from here' }]);
      if (mode === 'in') {
        const c = yield* pickOne(ctx, g.charactersOf(ctx.player).filter((x) => g.whereIs(x) !== w), 'Hour of Blood: bring whom?');
        if (c) yield* move(g, c, w, ctx);
      } else {
        const c = yield* pickOne(ctx, mineAt(g, ctx.player, w).filter((x) => x !== ctx.performer), 'Hour of Blood: send whom?');
        const to = c && (yield* pickLocation(ctx, cityLocations(g).filter((l) => l !== w), 'Hour of Blood: send them where?'));
        if (c && to) yield* move(g, c, to, ctx);
      }
    },
  }],
});

// Kaspar's Occupation (Eisen)
// Add or move a Renown to [Forums].
// Leader City Action: Pressure your Leader's location with [Com]. You succeed even if tied. If successful, look at the top four cards
// of the City Deck. Discard any number of them and replace the rest in any order.
register("Kaspar's Occupation", {
  *scheme(ctx) {
    const froms = ctx.g.locations.filter((l) => l.id !== 'forums' && l.renown > 0).map((l) => l.id);
    const mode = froms.length ? yield* pickOption(ctx, "Kaspar's Occupation", [{ id: 'add', label: 'Add a Renown to The Forums' }, ...froms.map((l) => ({ id: l, label: `Move a Renown from ${ctx.g.location(l)!.name}` }))]) : 'add';
    if (mode === 'add') yield* addTo(ctx, 'forums'); else yield* moveRenown(ctx.g, mode as LocationId, 'forums', 1, ctx);
  },
  abilities: [{
    type: 'action', city: true, leader: true, label: 'pressure with Combat (ties win); arrange the City Deck',
    *effect(ctx) {
      const g = ctx.g, w = loc(ctx);
      if (!isCity(w) || !(yield* pressure(g, w, ctx.player, 'combat', ctx.performer, ctx, { tieWins: true }))) return;
      const top = g.cityDeck.slice(0, 4);
      const gone = yield* pickCards(g, ctx.player, "Kaspar's Occupation: discard any of the top four City cards", top.map((c) => c.uuid), { min: 0, max: top.length, reveal: top.map((c) => g.cardView(c)), okLabel: 'Discard these' });
      for (const c of top.filter((x) => gone.includes(x.uuid))) { g.cityDeck.splice(g.cityDeck.indexOf(c), 1); g.cityDiscard.push(c); }
      let rest = top.filter((c) => !gone.includes(c.uuid));
      const ordered: CardInstance[] = [];
      while (rest.length > 1) {
        const ids = yield* pickCards(g, ctx.player, `Which City card goes ${ordered.length ? 'next' : 'on top'}?`, rest.map((c) => c.uuid), { reveal: rest.map((c) => g.cardView(c)) });
        const c = rest.find((x) => x.uuid === ids[0]) ?? rest[0]; ordered.push(c); rest = rest.filter((x) => x !== c);
      }
      ordered.push(...rest);
      for (const c of ordered) g.cityDeck.splice(g.cityDeck.indexOf(c), 1);
      g.cityDeck.unshift(...ordered);
      g.addLog(`${g.player(ctx.player)!.name} arranges the top of the City Deck (${gone.length} discarded).`);
    },
  }],
});

// Rumours of the Crimson Roger (Castille). SailsDB text is shorthand: "Add 2 Renown to docks. Pirate Action: …"
register('Rumours of the Crimson Roger', {
  manual: 'the two Pirate Actions (card text to verify)',
  *scheme(ctx) { yield* addRenown(ctx.g, 'docks', 2, ctx); },
});

// Sworn Swords (Montaigne)
// Add a Renown to two different locations.
// Diplomat City Action: Engage your performer • Your Duelist at this location issues a [Com] challenge to target opposing character.
// Only Duelists may intervene. If the challenge is accepted, add a threat to your participant.
const duelistHere = (ctx: Ctx) => mineAt(ctx.g, ctx.player, loc(ctx)).filter((c) => hasTrait(c, 'Duelist') && c !== ctx.performer);
register('Sworn Swords', {
  *scheme(ctx) { yield* addDifferent(ctx, 2); },
  abilities: [{
    type: 'action', city: true, trait: 'Diplomat', label: 'your Duelist here issues a Combat challenge', costs: [engagePerformer],
    when: (ctx) => duelistHere(ctx).length > 0 || (!!ctx.performer && hasTrait(ctx.performer, 'Duelist')),
    targets: { foe: opposingCharacter() },
    *effect(ctx) {
      const options = mineAt(ctx.g, ctx.player, loc(ctx)).filter((c) => hasTrait(c, 'Duelist'));
      const d = yield* pickOne(ctx, options, 'Sworn Swords: which Duelist issues the challenge?');
      if (!d) return;
      yield* challenge(ctx.g, d, ctx.targets.foe, 'combat', ctx, {
        canIntervene: (c) => hasTrait(c, 'Duelist'),
        *onAccept(duel) { duel.pools[d.uuid] = (duel.pools[d.uuid] ?? 0) + 1; ctx.g.addLog(`${d.def.name} takes a threat (Sworn Swords).`); },
      });
    },
  }],
});

// Tea and Cakes (Montaigne)
// Add a Renown to any location. Target opponent adds a Renown to any location.
// Diplomat City Action: Target an opposing character with equal or lower [Inf] • Move them, your performer and a Renown from this
// location to the same adjacent location.
register('Tea and Cakes', {
  *scheme(ctx) {
    yield* addAnywhere(ctx);
    for (const id of opponents(ctx).slice(0, 1)) yield* addAnywhere(ctx, 'add a Renown to any location', { chooser: id });
  },
  abilities: [{
    type: 'action', city: true, trait: 'Diplomat', label: 'take them for tea at an adjacent location',
    targets: { foe: opposingCharacter((ctx, c) => stat(c, 'influence') <= stat(ctx.performer!, 'influence')) },
    *effect(ctx) {
      const g = ctx.g, w = loc(ctx);
      if (!isCity(w)) return;
      const to = yield* pickLocation(ctx, adjacentCity(w).filter((l) => l !== w), 'Tea and Cakes: to which adjacent location?');
      if (!isCity(to)) return;
      yield* move(g, ctx.targets.foe, to, ctx);
      yield* move(g, ctx.performer!, to, ctx);
      yield* moveRenown(g, w, to, 1, ctx);
    },
  }],
});

// Motion to Delay (Neutral)
// Choose a location with one or less renown. Add a Renown to a different location.
// The chosen location cannot be controlled. Forced: At the end of High Drama • If an opponent controls more locations than you, draw a card.
const controls = (ctx: Ctx, id: string) => ctx.g.locations.filter((l) => l.controller === id).length;
register('Motion to Delay', {
  *scheme(ctx) {
    const w = (yield* pickLocation(ctx, cityLocations(ctx.g).filter((l) => ctx.g.location(l)!.renown <= 1), 'Motion to Delay: choose a location with one or less Renown')) as LocationId | null;
    if (w) { note(ctx).location = w; ctx.g.location(w)!.controller = null; ctx.g.addLog(`${ctx.g.location(w)!.name} cannot be controlled today.`); }
    yield* addAnywhere(ctx, 'add a Renown to a different location', { exclude: w ? [w] : [] });
  },
  constant: (g, self) => { const w = g.note(self).location as LocationId | undefined; return w ? [{ kind: 'location', location: w, noControl: true }] : []; },
  abilities: [{
    type: 'forced', performer: 'none', label: 'draw a card', on: { event: 'phaseEnd', moment: 'after' },
    when: (ctx) => ctx.ev?.phase === 'highDrama' && opponents(ctx).some((id) => controls(ctx, id) > controls(ctx, ctx.player)),
    *effect(ctx) { yield* draw(ctx.g, ctx.player, 1, ctx); },
  }],
});

// Through Thick and Thin (Eisen)
// Add a Renown to two different locations.
// Action: Target an uncontrolled City location • Move your Kaspar Dietrich and your Daniella Dietrich there and they each heal a wound.
// Then you may discard an available City Card from that location.
const dietrichs = (ctx: Ctx) => ctx.g.charactersOf(ctx.player).filter((c) => ['Kaspar Dietrich', 'Daniella Dietrich'].includes(c.def.name));
register('Through Thick and Thin', {
  *scheme(ctx) { yield* addDifferent(ctx, 2); },
  abilities: [{
    type: 'action', label: 'move your Dietrichs to an uncontrolled location; they heal',
    when: (ctx) => dietrichs(ctx).length > 0 && ctx.g.locations.some((l) => !l.controller),
    *effect(ctx) {
      const g = ctx.g;
      const to = yield* pickLocation(ctx, g.locations.filter((l) => !l.controller).map((l) => l.id), 'Through Thick and Thin: target an uncontrolled City location');
      if (!isCity(to)) return;
      for (const c of dietrichs(ctx)) { yield* move(g, c, to, ctx); yield* heal(g, c, 1, ctx); }
      const x = yield* pickOne(ctx, available(g, (c) => g.whereIs(c) === to), 'Through Thick and Thin: you may discard an available City Card there', { optional: true });
      if (x) { g.detach(x); g.cityDiscard.push(x); g.addLog(`${x.def.name} is discarded.`); }
    },
  }],
});

// Curry Favor (Ussura)
// Add a Renown to two different locations.
// City Action: Spend a Renown • Claim your performer's location. Each opponent draws a card.
register('Curry Favor', {
  *scheme(ctx) { yield* addDifferent(ctx, 2); },
  abilities: [{
    type: 'action', city: true, label: "spend a Renown: claim your performer's location",
    costs: [{ label: 'Spend a Renown', can: (ctx) => ctx.g.player(ctx.player)!.renown > 0, *pay(ctx) { ctx.g.player(ctx.player)!.renown--; ctx.g.addLog(`${ctx.g.player(ctx.player)!.name} spends a Renown.`); return true; } }],
    *effect(ctx) {
      const w = loc(ctx);
      if (isCity(w)) yield* claim(ctx.g, w, ctx.player, ctx);
      for (const id of opponents(ctx)) yield* draw(ctx.g, id, 1, ctx);
    },
  }],
});

// No Rest for the Wicked (Montaigne)
// Add a City Card to [baz]. Then add a Renown to a different location.
// Merchant Reaction: At the end of Planning • Look at the top three cards of your deck, and an additional card for each Merchant you
// control. Draw two of them and sink the rest.
register('No Rest for the Wicked', {
  *scheme(ctx) { yield* addCityCard(ctx.g, 'bazaar', ctx); yield* addAnywhere(ctx, 'add a Renown to a different location', { exclude: ['bazaar'] }); },
  abilities: [{
    type: 'reaction', trait: 'Merchant', label: 'look at your top cards, draw two, sink the rest', on: { event: 'phaseEnd', moment: 'after' },
    when: (ctx) => ctx.ev?.phase === 'planning',
    *effect(ctx) {
      const g = ctx.g, me = g.player(ctx.player)!;
      const n = 3 + g.charactersOf(ctx.player).filter((c) => hasTrait(c, 'Merchant')).length;
      const top = me.zones.factionDeck.slice(0, n);
      const k = Math.min(2, top.length);
      const ids = yield* pickCards(g, ctx.player, 'No Rest for the Wicked: draw two of these', top.map((c) => c.uuid), { min: k, max: k, reveal: top.map((c) => g.cardView(c)), okLabel: 'Draw these' });
      for (const c of top) { if (ids.includes(c.uuid)) g.relocate(c, me.zones.hand); else sink(g, c); }
      g.addLog(`${me.name} draws ${k} and sinks ${top.length - k}.`);
    },
  }],
});

// Suffer Not the Wicked (Eisen)
// Add a Renown to [Bazaar] and [Forums].
// Reaction: When a challenge issued by your Zealot or Hunter is refused • Wound the refusing character.
// Your wounded characters gain: "Technique: If your adversary is a Sorcerer • +1[Thrust]"
// The granted Technique. "If your adversary is a Sorcerer" is a condition, so it's only offered then.
const sufferNotTechnique: Ability = {
  type: 'technique', label: '+1 Thrust against a Sorcerer (Suffer Not the Wicked)',
  when: (ctx) => { const d = ctx.g.duel, me = ctx.performer ?? ctx.self; return !!d && hasTrait(adversaryOf(d, me), 'Sorcerer'); },
  *effect(ctx) { boostPlayed(ctx, { thrust: 1 }); },
};
register('Suffer Not the Wicked', {
  *scheme(ctx) { yield* addTo(ctx, 'bazaar', 'forums'); },
  // Granted like Jean Urbain's Technique: every wounded character of yours has it while the scheme is in play.
  constant: (g, self) => [{ kind: 'grant', from: 'Suffer Not the Wicked', ability: sufferNotTechnique, applies: (c) => c.controller === self.controller && c.wounds > 0 }],
  abilities: [{
    type: 'reaction', performer: 'none', label: 'wound the refusing character', on: { event: 'refuse', moment: 'after' },
    when: (ctx) => { const ch = ctx.ev?.data?.challenger as CardInstance | undefined; return !!ch && ch.controller === ctx.player && (hasTrait(ch, 'Zealot') || hasTrait(ch, 'Hunter')); },
    *effect(ctx) { yield* wound(ctx.g, ctx.ev!.card!, 1, ctx, 'Suffer Not the Wicked'); },
  }],
});

// Adrift in the Wind (Ussura)
// Add a Renown to two different locations.
// While your Leader is at an uncontrolled location, they gain +1 [fin].
// Leader Reaction: When your performer issues a challenge • Their location becomes uncontrolled.
register('Adrift in the Wind', {
  *scheme(ctx) { yield* addDifferent(ctx, 2); },
  constant: (g, self) => [{ kind: 'stat', stat: 'finesse', n: 1, applies: (c) => c === g.leaderOf(self.controller!) && isCity(g.whereIs(c)) && !g.location(g.whereIs(c) as LocationId)!.controller }],
  abilities: [{
    type: 'reaction', leader: true, label: 'the location becomes uncontrolled', on: { event: 'challenge', moment: 'after' },
    when: (ctx) => (ctx.ev?.data?.challenger as CardInstance | undefined) === ctx.performer && isCity(loc(ctx)) && !!ctx.g.location(loc(ctx) as LocationId)!.controller,
    *effect(ctx) { yield* makeUncontrolled(ctx.g, loc(ctx) as LocationId, ctx); },
  }],
});

// Burn like Mice (Neutral)
// Add a Renown to [forums] and [bazaar].
// Hero City Action: Target an en garde non-Leader character at a player's Home • Move them to your performer's location.
// Forced: At the end of High Drama, wound each character at each player's Home in an order of your choice.
register('Burn like Mice', {
  *scheme(ctx) { yield* addTo(ctx, 'forums', 'bazaar'); },
  abilities: [
    {
      type: 'action', city: true, trait: 'Hero', label: "bring an en garde character from a Home to your performer",
      targets: { who: target("target an en garde non-Leader character at a player's Home", (ctx) => ctx.g.players.flatMap((p) => ctx.g.charactersOf(p.id)).filter((c) => ctx.g.whereIs(c) === 'home' && !c.engaged && !isLeader(c))) },
      *effect(ctx) { const w = loc(ctx); if (isCity(w)) yield* move(ctx.g, ctx.targets.who, w, ctx); },
    },
    {
      type: 'forced', performer: 'none', label: 'wound each character at each Home', on: { event: 'phaseEnd', moment: 'after' },
      when: (ctx) => ctx.ev?.phase === 'highDrama',
      *effect(ctx) {
        for (const p of ctx.g.players) for (const c of ctx.g.charactersOf(p.id).filter((x) => ctx.g.whereIs(x) === 'home')) yield* wound(ctx.g, c, 1, ctx, 'Burn like Mice');
      },
    },
  ],
});

// Diplomatic Envoy (Montaigne)
// Add a Renown to [forum]. Then, move your Diplomat there.
// En garde Diplomats at [forum] cannot be issued [com] challenges.
register('Diplomatic Envoy', {
  *scheme(ctx) {
    yield* addTo(ctx, 'forums');
    const c = yield* pickOne(ctx, ctx.g.charactersOf(ctx.player).filter((x) => hasTrait(x, 'Diplomat') && ctx.g.whereIs(x) !== 'forums'), 'Diplomatic Envoy: move your Diplomat to The Forums');
    if (c) yield* move(ctx.g, c, 'forums', ctx);
  },
  constant: (g) => [{ kind: 'cannot', what: 'beChallengedCombat', applies: (c) => hasTrait(c, 'Diplomat') && !c.engaged && g.whereIs(c) === 'forums' }],
});

// Explosive Ultimatum (Castille)
// Add a Renown to any location. If you have the fewest Renown, you move a Renown to an adjacent location instead.
// City Action: If an opponent controls this location • They may chose to lose control of it. If they do not, wound all opposing characters there.
register('Explosive Ultimatum', {
  *scheme(ctx) {
    if (strictlyFewest(ctx.g, (id) => ctx.g.player(id)!.renown) === ctx.player && (yield* moveAdjacentRenown(ctx))) return;
    yield* addAnywhere(ctx);
  },
  abilities: [{
    type: 'action', city: true, label: 'an ultimatum: give up the location, or be wounded',
    when: (ctx) => { const w = loc(ctx); return isCity(w) && !!ctx.g.location(w)!.controller && ctx.g.location(w)!.controller !== ctx.player; },
    *effect(ctx) {
      const g = ctx.g, w = loc(ctx) as LocationId, opp = g.location(w)!.controller!;
      const pick = yield* pickOption(ctx, `Explosive Ultimatum at ${g.location(w)!.name}`, [{ id: 'lose', label: 'Lose control of it' }, { id: 'wound', label: 'Keep it: your characters there are wounded' }], opp);
      if (pick === 'lose') yield* makeUncontrolled(g, w, ctx);
      else for (const c of opposing(g, ctx.performer)) yield* wound(g, c, 1, ctx, 'Explosive Ultimatum');
    },
  }],
});

// Noble Sacrifice (Eisen)
// Add a Renown to two different locations.
// Reaction: After your character at a City location is destroyed • Wound each opposing character at that location. Each of your
// characters at that location heals a wound. If the destroyed character was a Zealot, draw a card.
register('Noble Sacrifice', {
  *scheme(ctx) { yield* addDifferent(ctx, 2); },
  abilities: [{
    type: 'reaction', performer: 'none', label: 'avenge them', on: { event: 'destroy', moment: 'after' },
    when: (ctx) => ctx.ev?.was?.controller === ctx.player && isCity(ctx.ev.was.where) && isCharacter(ctx.ev.card!),
    *effect(ctx) {
      const g = ctx.g, w = ctx.ev!.was!.where as LocationId;
      for (const c of charactersAt(g, w).filter((x) => x.controller !== ctx.player)) yield* wound(g, c, 1, ctx, 'Noble Sacrifice');
      for (const c of mineAt(g, ctx.player, w)) yield* heal(g, c, 1, ctx);
      if (ctx.ev!.was!.traits.includes('Zealot')) yield* draw(g, ctx.player, 1, ctx);
    },
  }],
});

// Stand Your Ground (Ussura)
// Add a Renown to [dock] or [baz].
// En Garde Duelist Action: Your performer issues an unrefusable [com] challenge to target opposing character. When accepted, your
// participant gains a threat. If your adversary is destroyed during the duel, gain a Renown. (Intervening accepts the challenge)
register('Stand Your Ground', {
  *scheme(ctx) { yield* addAnywhere(ctx, 'add a Renown to The Docks or The Grand Bazaar', { only: (l) => l === 'docks' || l === 'bazaar' }); },
  abilities: [{
    type: 'action', enGarde: true, trait: 'Duelist', label: 'an unrefusable Combat challenge',
    targets: { foe: opposingCharacter() },
    *effect(ctx) {
      const me = ctx.performer!;
      let adversary: CardInstance | null = null;
      yield* challenge(ctx.g, me, ctx.targets.foe, 'combat', ctx, {
        unrefusable: true,
        *onAccept(d) { adversary = adversaryOf(d, me); d.pools[me.uuid] = (d.pools[me.uuid] ?? 0) + 1; ctx.g.addLog(`${me.def.name} takes a threat (Stand Your Ground).`); },
      });
      if (adversary && !ctx.g.whereIs(adversary)) yield* gainRenown(ctx.g, ctx.player, 1, ctx);
    },
  }],
});

// A Shared Interest (Neutral)
// Choose an opponent to add a Renown to any location. Then, add a Renown to a different location.
// Forced: At the end of Planning, claim a City location. Then, the chosen player claims a different City location.
register('A Shared Interest', {
  *scheme(ctx) {
    const opp = opponents(ctx)[0];
    note(ctx).partner = opp;
    const w = yield* addAnywhere(ctx, 'add a Renown to any location', { chooser: opp });
    yield* addAnywhere(ctx, 'add a Renown to a different location', { exclude: w ? [w] : [] });
  },
  abilities: [{
    type: 'forced', performer: 'none', label: 'each of you claims a City location', on: { event: 'phaseEnd', moment: 'after' },
    when: (ctx) => ctx.ev?.phase === 'planning',
    *effect(ctx) {
      const g = ctx.g;
      const mine = yield* pickLocation(ctx, cityLocations(g), 'A Shared Interest: claim which City location?');
      if (isCity(mine)) yield* claim(g, mine, ctx.player, ctx);
      const opp = String(note(ctx).partner ?? opponents(ctx)[0]);
      const theirs = yield* pickLocation({ ...ctx, player: opp }, cityLocations(g).filter((l) => l !== mine), 'A Shared Interest: claim a different City location');
      if (isCity(theirs)) yield* claim(g, theirs, opp, ctx);
    },
  }],
});

// Blood Money (Vodacce)
// Add a Renown to [docks] and [bazaar]. Then, move your Duelist to a City location.
// Duelist City Action: Move your performer to a location with a wounded enemy.
// Duelist Reaction: When an opposing character is destroyed • Draw a card.
register('Blood Money', {
  *scheme(ctx) {
    yield* addTo(ctx, 'docks', 'bazaar');
    const c = yield* pickOne(ctx, ctx.g.charactersOf(ctx.player).filter((x) => hasTrait(x, 'Duelist')), 'Blood Money: move your Duelist to a City location');
    const to = c && (yield* pickLocation(ctx, cityLocations(ctx.g).filter((l) => l !== ctx.g.whereIs(c)), 'Blood Money: where?'));
    if (c && to) yield* move(ctx.g, c, to, ctx);
  },
  abilities: [
    {
      type: 'action', city: true, trait: 'Duelist', label: 'move to a location with a wounded enemy',
      when: (ctx) => cityLocations(ctx.g).some((l) => l !== loc(ctx) && charactersAt(ctx.g, l).some((c) => c.controller !== ctx.player && c.wounds > 0)),
      *effect(ctx) {
        const to = yield* pickLocation(ctx, cityLocations(ctx.g).filter((l) => l !== loc(ctx) && charactersAt(ctx.g, l).some((c) => c.controller !== ctx.player && c.wounds > 0)), 'Blood Money: hunt where?');
        if (to) yield* move(ctx.g, ctx.performer!, to, ctx);
      },
    },
    {
      type: 'reaction', trait: 'Duelist', label: 'draw a card', on: { event: 'destroy', moment: 'after' },
      when: (ctx) => !!ctx.performer && !!ctx.ev?.was && ctx.ev.was.controller !== ctx.player && ctx.ev.was.controller !== null && isCity(ctx.ev.was.where) && ctx.ev.was.where === loc(ctx),
      *effect(ctx) { yield* draw(ctx.g, ctx.player, 1, ctx); },
    },
  ],
});

// Denounced, Disgraced (Vodacce)
// Add a Renown to [docks].
// Red Hand City Action: Destroy another character you control at your performer's location • Claim this location. Each player discards a card.
register('Denounced, Disgraced', {
  *scheme(ctx) { yield* addTo(ctx, 'docks'); },
  abilities: [{
    type: 'action', city: true, trait: 'Red Hand', label: 'sacrifice a character: claim this location',
    costs: [{
      label: 'Destroy another character you control here',
      can: (ctx) => mineAt(ctx.g, ctx.player, loc(ctx)).some((c) => c !== ctx.performer),
      *pay(ctx) { const c = yield* pickOne(ctx, mineAt(ctx.g, ctx.player, loc(ctx)).filter((x) => x !== ctx.performer), 'Destroy which of your characters?'); if (c) yield* destroy(ctx.g, c, ctx); return !!c; },
    }],
    *effect(ctx) {
      const w = loc(ctx);
      if (isCity(w)) yield* claim(ctx.g, w, ctx.player, ctx);
      for (const id of order(ctx.g)) yield* discardFromHand(ctx.g, id, 1, ctx);
    },
  }],
});

// Forged for Battle (Eisen)
// Add a Renown to [dock] and another location.
// When your character issues a challenge or intervenes, you may engage a Weapon or Armor equipped to them. If you do, they gain +1[fin]
// for the duration of the action.
// Below the bar, not marked Reaction: it's an optional trigger ("you may") that the card itself
// allows any number of times a Day, so `limit: 'unlimited'`, and once per challenge or intervention:
// the event remembers it was used (data.forged), so the same window can't use it twice.
const forgedFor = (ctx: Ctx): CardInstance | null => {
  const ev = ctx.ev!;
  const c = (ev.type === 'challenge' ? ev.data?.challenger : ev.card) as CardInstance | undefined;
  return c && c.controller === ctx.player && !ev.data?.forged ? c : null;
};
const forgedGear = (c: CardInstance) =>
  c.attachments.filter((a) => !a.engaged && (hasTrait(a, 'Weapon') || hasTrait(a, 'Armor')));
function* forge(ctx: Ctx) {
  const c = forgedFor(ctx)!;
  const gear = yield* pickOne(ctx, forgedGear(c), `Forged for Battle: engage which Weapon or Armor on ${c.def.name}?`);
  if (!gear || !(yield* engage(ctx.g, gear, ctx))) return;
  ctx.ev!.data = { ...ctx.ev!.data, forged: true };
  ctx.g.lasting.push({ until: 'action', source: 'Forged for Battle', mod: { kind: 'stat', stat: 'finesse', n: 1, applies: (x) => x === c } });
  ctx.g.addLog(`${c.def.name} gains +1 Finesse until the action resolves.`);
}
const forgedAbility = (event: 'challenge' | 'intervene') => ({
  type: 'reaction' as const, performer: 'none' as const, limit: 'unlimited' as const,
  label: 'engage a Weapon or Armor: +1 Finesse for the action', on: { event, moment: 'after' as const },
  when: (ctx: Ctx) => { const c = forgedFor(ctx); return !!c && forgedGear(c).length > 0; },
  effect: forge,
});
register('Forged for Battle', {
  *scheme(ctx) { yield* addTo(ctx, 'docks'); yield* addAnywhere(ctx, 'add a Renown to another location', { exclude: ['docks'] }); },
  abilities: [forgedAbility('challenge'), forgedAbility('intervene')],
});

// Gutter Full of Roses (Neutral)
// Add a Renown to [Bazaar]. Then, move a Renown to [Bazaar].
// Forced: When a player's adversary is destroyed during a duel at [Bazaar] • That player collects a Renown from [Bazaar].
register('Gutter Full of Roses', {
  *scheme(ctx) {
    yield* addTo(ctx, 'bazaar');
    const from = yield* pickLocation(ctx, ctx.g.locations.filter((l) => l.id !== 'bazaar' && l.renown > 0).map((l) => l.id), 'Gutter Full of Roses: move a Renown to The Grand Bazaar from where?');
    if (isCity(from)) yield* moveRenown(ctx.g, from, 'bazaar', 1, ctx);
  },
  abilities: [{
    type: 'forced', performer: 'none', label: 'the victor collects a Renown from The Grand Bazaar', on: { event: 'destroy', moment: 'after' },
    when: (ctx) => { const d = ctx.g.duel; return !!d && ctx.ev?.was?.where === 'bazaar' && [d.challenger, d.target].includes(ctx.ev.card!); },
    *effect(ctx) {
      const d = ctx.g.duel!, winner = adversaryOf(d, ctx.ev!.card!).controller;
      if (winner) yield* collectRenown(ctx.g, winner, 'bazaar', 1, ctx);
    },
  }],
});

// Inspire Generosity (Neutral)
// Move a Renown from a location to another location. Then, add a Renown to each location that has none. Each player draws a card.
// Then, the player with the least Renown draws a card. Then, the player with the fewest characters draws a card. (Least and fewest cannot tie.)
register('Inspire Generosity', {
  *scheme(ctx) {
    const g = ctx.g;
    const from = yield* pickLocation(ctx, cityLocations(g).filter((l) => g.location(l)!.renown > 0), 'Inspire Generosity: move a Renown from where?');
    if (isCity(from)) {
      const to = yield* pickLocation(ctx, cityLocations(g).filter((l) => l !== from), 'Inspire Generosity: to where?');
      if (isCity(to)) yield* moveRenown(g, from, to, 1, ctx);
    }
    for (const l of g.locations.filter((x) => x.renown === 0)) yield* addRenown(g, l.id, 1, ctx);
    for (const id of order(g)) yield* draw(g, id, 1, ctx);
    const poorest = strictlyFewest(g, (id) => g.player(id)!.renown);
    if (poorest) yield* draw(g, poorest, 1, ctx);
    const smallest = strictlyFewest(g, (id) => g.charactersOf(id).length);
    if (smallest) yield* draw(g, smallest, 1, ctx);
  },
});

// No Steel, No Surrender (Ussura)
// Add a Renown to [dock] and [forum].
// City Action: Wound your unequipped performer • Pressure their location with Resolve. If successful, wound target opposing character and move them Home.
register('No Steel, No Surrender', {
  *scheme(ctx) { yield* addTo(ctx, 'docks', 'forums'); },
  abilities: [{
    type: 'action', city: true, label: 'pressure with Resolve; wound and send Home an opposing character',
    when: (ctx) => !!ctx.performer && ctx.performer.attachments.length === 0,
    costs: [woundPerformer],
    targets: { foe: opposingCharacter() },
    *effect(ctx) {
      const w = loc(ctx);
      if (!isCity(w) || !(yield* pressure(ctx.g, w, ctx.player, 'resolve', ctx.performer, ctx))) return;
      yield* wound(ctx.g, ctx.targets.foe, 1, ctx, 'No Steel, No Surrender');
      if (ctx.g.whereIs(ctx.targets.foe)) yield* move(ctx.g, ctx.targets.foe, 'home', ctx);
    },
  }],
});

// Oath of Vengeance (Montaigne)
// Add two Renown to this card.
// Forced: After your Musketeer destroys their adversary • Collect a Renown from this card.
// Forced: At the beginning of Dusk • Move each Renown on this card to different locations.
const onCard = (ctx: Ctx) => Number(note(ctx).renown ?? 0);
register('Oath of Vengeance', {
  *scheme(ctx) { note(ctx).renown = 2; ctx.g.addLog('Two Renown are placed on Oath of Vengeance.'); },
  abilities: [
    {
      type: 'forced', performer: 'none', label: 'collect a Renown from this card', on: { event: 'destroy', moment: 'after' },
      when: (ctx) => {
        const d = ctx.g.duel;
        if (!d || onCard(ctx) === 0 || ![d.challenger, d.target].includes(ctx.ev!.card!)) return false;
        const victor = adversaryOf(d, ctx.ev!.card!);
        return victor.controller === ctx.player && hasTrait(victor, 'Musketeer');
      },
      *effect(ctx) { note(ctx).renown = onCard(ctx) - 1; yield* gainRenown(ctx.g, ctx.player, 1, ctx); },
    },
    {
      type: 'forced', performer: 'none', label: 'its Renown goes to different locations', on: { event: 'phaseStart', moment: 'after' },
      when: (ctx) => ctx.ev?.phase === 'dusk' && onCard(ctx) > 0,
      *effect(ctx) {
        const done: LocationId[] = [];
        for (let i = onCard(ctx); i > 0; i--) { const w = yield* addAnywhere(ctx, 'place a Renown from Oath of Vengeance', { exclude: done }); if (w) done.push(w); }
        note(ctx).renown = 0;
      },
    },
  ],
});

// Meeting of the Minds (Castille)
// Add a Renown to [Baz] and [For]. If you control an Academic, put your non-Revelry risk from your discard or The Locker into your hand.
// Reaction: When a pressure occurs at your performer's location • Add +1 to your total for each of your Academics there.
const academicsHere = (ctx: Ctx, w: string | null | undefined) => mineAt(ctx.g, ctx.player, (w ?? null) as LocationId | null).filter((c) => hasTrait(c, 'Academic')).length;
register('Meeting of the Minds', {
  *scheme(ctx) {
    yield* addTo(ctx, 'bazaar', 'forums');
    const g = ctx.g, me = g.player(ctx.player)!;
    if (!g.charactersOf(ctx.player).some((c) => hasTrait(c, 'Academic'))) return;
    const c = yield* pickOne(ctx, [...me.zones.discard, ...me.zones.locker].filter((x) => x.def.type === 'risk' && !hasTrait(x, 'Revelry')), 'Meeting of the Minds: take back a non-Revelry risk', { reveal: true });
    if (c) { g.relocate(c, me.zones.hand); g.addLog(`${me.name} takes ${c.def.name} back into their hand.`); }
  },
  abilities: [{
    type: 'reaction', performer: 'none', label: '+1 for each of your Academics there', on: { event: 'pressure', moment: 'before' },
    when: (ctx) => academicsHere(ctx, ctx.ev?.location) > 0,
    *effect(ctx) {
      const n = academicsHere(ctx, ctx.ev!.location);
      const bonus = (ctx.ev!.data as { bonus: Record<string, number> }).bonus;
      bonus[ctx.player] = (bonus[ctx.player] ?? 0) + n;
      ctx.g.addLog(`Meeting of the Minds: +${n} to ${ctx.g.player(ctx.player)!.name}'s total.`);
    },
  }],
});


