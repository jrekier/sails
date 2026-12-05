// ─────────────────────────────────────────────────────────────
// City Under Siege (Blood & Salt): Captain Reis, her Scythe and the
// 30 Siege cards (three crews of ten: Corsairs, No Quarter, Powder Keg).
//
// The rules they rely on (Raids, flagging, which Raider performs, which
// character is targeted, Brute Squad) are in ../siege.ts. Here, each
// card's printed text is quoted above its script, as everywhere else.
//
// Siege scripts are registered by card id (registerSiege), because two
// cards share a name with other cards: the two sides of Captain Reis,
// and Julius Caligari the Raider vs Julius Caligari the City Mercenary.
//
// A Siege card's "Raid:" ability is `raid` (CardScript.raid). It only
// resolves when the card is turned over to Raid, never while in play.
// Everything else on the card (constant text, Forced abilities) works
// while the card is in play, like any other card.
// ─────────────────────────────────────────────────────────────
import { registerSiege } from '../engine/registry.ts';
import { addRenown, ADJACENT, collectRenown, discardFromHand, engage, heal, makeUncontrolled, move, pressure, wound } from '../engine/effects.ts';
import { cannot } from '../engine/modifiers.ts';
import { challenge, adversaryOf, type ChallengeOpts } from '../rules/duel.ts';
import { isCharacter, isDash, stat, type CardInstance } from '../rules/stats.ts';
import { pickOption, whereOf } from './dsl.ts';
import {
  addSiegeCard, defender, dramaLocation, flagLocation, nonRaider, opposingOf,
  performingRaider, raiderLeader, raiderTarget, raidersInPlay,
} from '../siege.ts';
import type { Game } from '../Game.ts';
import type { Ability, Ctx, Mod } from '../engine/types.ts';
import type { LocationId, StatName } from '../../shared/types.ts';

// ── Small helpers ────────────────────────────────────────────

/** The City location a card is at (its host's, for an attachment), or null. */
const cityOf = (ctx: Ctx, c: CardInstance | null = ctx.self): LocationId | null => {
  const w = whereOf(ctx, c);
  return w && w !== 'home' ? w : null;
};
const at = (g: Game, c: CardInstance): LocationId | null => { const w = g.whereIs(c); return w && w !== 'home' ? w : null; };

/** Characters you'd target "opposing an en garde Raider": opposing any of them. */
const opposingEnGardeRaiders = (g: Game) => [...new Set(raidersInPlay(g).filter((r) => !r.engaged).flatMap((r) => opposingOf(g, r)))];

/** "Engage an opposed Raider • They issue a [stat] challenge to target opposing character" (Cutthroats, Reavers, Alec, Joern). */
function opposedRaiderChallenges(s: StatName, opts: ChallengeOpts = {}) {
  return {
    label: `an opposed Raider issues a${opts.unrefusable ? 'n unrefusable' : ''} ${s} challenge`,
    *effect(ctx: Ctx) {
      const g = ctx.g;
      const targetsOf = (r: CardInstance) => opposingOf(g, r).filter((t) => !cannot(g, 'beChallenged', t) && !(s === 'combat' && cannot(g, 'beChallengedCombat', t)));
      const able = (r: CardInstance) => !isDash(r, s) && !cannot(g, 'issueChallenge', r) && !(s === 'combat' && cannot(g, 'issueCombatChallenge', r)) && targetsOf(r).length > 0;
      const r = yield* performingRaider(g, 'issues the challenge', able);
      if (!r) { g.addLog('No en garde Raider opposes your characters: the Raid does nothing.'); return; }
      const t = yield* raiderTarget(g, targetsOf(r), `with ${r.def.name}'s challenge`);
      yield* engage(g, r, ctx);
      if (t && at(g, r) && at(g, r) === at(g, t)) yield* challenge(g, r, t, s, ctx, opts);
    },
  };
}

/**
 * "Move an en garde Raider to <somewhere>. (The Raider should move to a new location if able.)"
 * `dests(r)` = where that Raider could go (excluding where it already is). The Raider is the highest
 * Bearing one that CAN move; then, among its destinations, `pick` chooses (Appeal to Drama by default).
 */
function* moveARaider(ctx: Ctx, why: string, dests: (r: CardInstance) => LocationId[], pick?: (r: CardInstance, options: LocationId[]) => Generator<any, LocationId | null, any>) {
  const g = ctx.g;
  const options = (r: CardInstance) => dests(r).filter((l) => l !== at(g, r));
  const r = yield* performingRaider(g, `moves ${why}`, (x) => options(x).length > 0);
  if (!r) { g.addLog('No en garde Raider can move there: the Raid does nothing.'); return null; }
  const to = pick ? yield* pick(r, options(r)) : yield* dramaLocation(g, options(r), `where does ${r.def.name} move?`);
  if (!to) return null;
  yield* move(g, r, to, ctx, { log: `⚔ ${r.def.name} moves to ${g.location(to)!.name} ${why}.` });
  return r;
}

/** Wound every character of yours (non-Raider) at a location. Returns how many were wounded. */
function* woundNonRaidersAt(ctx: Ctx, loc: LocationId, why: string): Generator<any, number, any> {
  const g = ctx.g;
  let n = 0;
  for (const c of g.location(loc)!.cards.filter((x) => isCharacter(x) && x.controller && nonRaider(g, x))) {
    if ((yield* wound(g, c, 1, ctx, why)) > 0) n++;
    if (g.winner) return n;
  }
  return n;
}

/** "Brute Squad" is only a keyword: its rules live in siege.ts (who intervenes) and effects.ts (discard pile). */

// ═════════════════════════════════════════════════════════════
//  Captain Reis and her Scythe
// ═════════════════════════════════════════════════════════════

/** "Forced: After Reis issues or accepts a challenge • Add a Siege card to her location." */
const reisAfterChallenge: Ability = {
  type: 'forced', performer: 'none', label: 'add a Siege card to her location',
  on: [{ event: 'challenge', moment: 'after' }, { event: 'accept', moment: 'after' }],
  when: (ctx) => (ctx.ev?.type === 'challenge' ? ctx.ev.data?.challenger === ctx.self : ctx.ev?.card === ctx.self),
  *effect(ctx) { const w = cityOf(ctx); if (w) yield* addSiegeCard(ctx.g, w, ctx); },
};

/** "Flag a location and move Reis there." Then the Renown, which differs between the two sides. */
function* reisLands(ctx: Ctx): Generator<any, LocationId | null, any> {
  const g = ctx.g;
  const flag = flagLocation(g);
  if (flag) yield* move(g, ctx.self, flag, ctx, { log: `⚔ Captain Reis moves to ${g.location(flag)!.name}.` });
  return cityOf(ctx);
}
const noRenown = (g: Game) => g.locations.filter((l) => l.renown === 0).map((l) => l.id);

/** "Reis's combat cards gain +1 [Riposte]." */
const reisRiposte = (self: CardInstance): Mod => ({ kind: 'combat', applies: (p) => p === self, riposte: 1 });

// Captain Reis, Scarlet Reaper (difficulty 1–3)
// Reis's combat cards gain +1 [Riposte].
// Forced: After Reis issues or accepts a challenge • Add a Siege card to her location.
// Forced: At the end of Planning • Flag a location and move Reis there. Then, add a Renown to Reis's location and a location with no Renown.
registerSiege('siege-reis-sr', {
  constant: (_g, self) => [reisRiposte(self)],
  abilities: [reisAfterChallenge, {
    type: 'forced', performer: 'none', label: 'flag a location, move there and add Renown', on: { event: 'phaseEnd', moment: 'after' },
    when: (ctx) => ctx.ev?.phase === 'planning',
    *effect(ctx) {
      const g = ctx.g;
      const here = yield* reisLands(ctx);
      if (here) yield* addRenown(g, here, 1, ctx);
      const empty = yield* dramaLocation(g, noRenown(g), 'which location with no Renown gets a Renown?');
      if (empty) yield* addRenown(g, empty, 1, ctx);
    },
  }],
});

// Captain Reis, Penultimate Horror (difficulty 4–6)
// Reis's combat cards gain +1 [Riposte] and her challenges are unrefusable.
// Forced: After Reis issues or accepts a challenge • Add a Siege card to her location.
// Forced: At the end of Planning • Flag a location and move Reis there. Add a Renown to Reis's location. Then, add a Renown and a Siege card to a location with no Renown.
registerSiege('siege-reis-ph', {
  constant: (_g, self) => [reisRiposte(self), { kind: 'noRefuse', applies: (_t, challenger) => challenger === self }],
  abilities: [reisAfterChallenge, {
    type: 'forced', performer: 'none', label: 'flag a location, move there, add Renown and a Siege card', on: { event: 'phaseEnd', moment: 'after' },
    when: (ctx) => ctx.ev?.phase === 'planning',
    *effect(ctx) {
      const g = ctx.g;
      const here = yield* reisLands(ctx);
      if (here) yield* addRenown(g, here, 1, ctx);
      const empty = yield* dramaLocation(g, noRenown(g), 'which location with no Renown gets a Renown and a Siege card?');
      if (empty) { yield* addRenown(g, empty, 1, ctx); yield* addSiegeCard(g, empty, ctx); }
    },
  }],
});

/** "This card cannot be moved, destroyed, or sent to The Locker." */
const unbreakable = (self: CardInstance): Mod[] => [
  { kind: 'cannot', what: 'destroy', applies: (c) => c === self },
  { kind: 'cannot', what: 'move', applies: (c) => c === self },
];

// Reis's Scythe, Waning (+2 Resolve, +1 [Inf])
// This card cannot be moved, destroyed, or sent to The Locker.
// Forced: During a duel, after Reis's adversary is destroyed • Add a Siege card to this location.
registerSiege('siege-scythe-waning', {
  constant: (_g, self) => unbreakable(self),
  abilities: [{
    type: 'forced', performer: 'none', label: 'add a Siege card here', on: { event: 'destroy', moment: 'after' },
    when: (ctx) => {
      const d = ctx.g.duel, reis = ctx.g.find(ctx.self.uuid)?.host;
      return !!d && !!reis && (d.challenger === reis || d.target === reis) && ctx.ev?.card === adversaryOf(d, reis);
    },
    *effect(ctx) { const w = cityOf(ctx); if (w) yield* addSiegeCard(ctx.g, w, ctx); },
  }],
});

// Reis's Scythe, Waxing (+4 Resolve, +1 [Com], +1 [Fin], +1 [Inf])
// This card cannot be moved, destroyed, or sent to The Locker.
// Forced: When a non-Raider at this location is destroyed • Add a Siege card here.
registerSiege('siege-scythe-waxing', {
  constant: (_g, self) => unbreakable(self),
  abilities: [{
    type: 'forced', performer: 'none', label: 'add a Siege card here', on: { event: 'destroy', moment: 'after' },
    when: (ctx) => {
      const was = ctx.ev?.was;
      return !!was && !!cityOf(ctx) && was.where === cityOf(ctx) && !!ctx.ev?.card && isCharacter(ctx.ev.card) && was.controller !== ctx.g.siege?.raiders;
    },
    *effect(ctx) { const w = cityOf(ctx); if (w) yield* addSiegeCard(ctx.g, w, ctx); },
  }],
});

// ═════════════════════════════════════════════════════════════
//  Corsairs
// ═════════════════════════════════════════════════════════════

// Cutthroats (×3) · Raider - Mercenary - Pirate · Bearing 6
// Brute Squad (This character intervenes when a Raider Leader is challenged at this location and goes to the discard pile when destroyed.)
// Raid: Engage an opposed Raider • They issue a [Fin] challenge to target opposing character.
registerSiege('siege-cutthroats', { raid: opposedRaiderChallenges('finesse') });

// Marauders (×3) · Raider - Mercenary - Pirate · Bearing 2
// Brute Squad (…)
// Raid: Move an en garde Raider to an adjacent location with target character. (The Raider should move to a new location if able.)
registerSiege('siege-marauders', {
  raid: {
    label: 'a Raider moves to an adjacent location with one of your characters',
    *effect(ctx) {
      const g = ctx.g;
      const yours = (l: LocationId) => g.location(l)!.cards.filter((c) => isCharacter(c) && c.controller && nonRaider(g, c));
      yield* moveARaider(ctx, 'toward your characters', (r) => (at(g, r) ? ADJACENT[at(g, r)!] : []).filter((l) => yours(l).length > 0),
        function* (r, options) {
          // "with target character": the character is targeted (most wounds, then lowest Resolve), and the Raider goes there.
          const t = yield* raiderTarget(g, options.flatMap(yours), `for ${r.def.name} to move to`);
          return t ? at(g, t) : null;
        });
    },
  },
});

// Mary Galloway, Cannibal Corsair · Villain - Raider - Highland Marches · Bearing 1
// En Garde Forced: After a non-Raider with lower [Com] than Mary moves to this location • Wound them.
// Raid: Target a character opposing an en garde Raider • They must engage or suffer a wound.
registerSiege('siege-mary-galloway', {
  abilities: [{
    type: 'forced', enGarde: true, label: 'wound them', on: { event: 'move', moment: 'after' },
    when: (ctx) => {
      const c = ctx.ev?.card, here = cityOf(ctx);
      return !!c && !!here && ctx.ev!.to === here && nonRaider(ctx.g, c) && stat(c, 'combat') < stat(ctx.self, 'combat');
    },
    *effect(ctx) { yield* wound(ctx.g, ctx.ev!.card!, 1, ctx, 'Mary Galloway'); },
  }],
  raid: {
    label: 'a character opposing a Raider must engage or suffer a wound',
    *effect(ctx) {
      const g = ctx.g;
      const t = yield* raiderTarget(g, opposingEnGardeRaiders(g), 'with Mary Galloway\'s Raid');
      if (!t) { g.addLog('None of your characters opposes an en garde Raider: the Raid does nothing.'); return; }
      const engaged = !t.engaged && (yield* pickOption(ctx, `Mary Galloway's Raid: ${t.def.name} must engage or suffer a wound`,
        [{ id: 'engage', label: `Engage ${t.def.name}` }, { id: 'wound', label: 'Suffer a wound' }], t.controller!)) === 'engage';
      if (engaged) yield* engage(g, t, ctx);
      else yield* wound(g, t, 1, ctx, 'Mary Galloway\'s Raid');
    },
  },
});

// Dread (×3, event) · Demoralize - Duress - Omen
// Non-Raiders at this location have -1 [Inf].
// Raid: Engage a Raider • Pressure their location with [Com]. If successful, the location becomes uncontrolled.
//   If it was already uncontrolled, they collect a Renown from it instead.
registerSiege('siege-dread', {
  constant: (g, self) => [{ kind: 'stat', stat: 'influence', n: -1, applies: (c) => nonRaider(g, c) && !!at(g, self) && at(g, c) === at(g, self) }],
  raid: {
    label: 'a Raider pressures their location with [Com]',
    *effect(ctx) {
      const g = ctx.g;
      const r = yield* performingRaider(g, 'pressures its location');
      if (!r) { g.addLog('No en garde Raider: the Raid does nothing.'); return; }
      yield* engage(g, r, ctx);
      const loc = at(g, r);
      if (!loc) return;
      const wasFree = !g.location(loc)!.controller;
      if (!(yield* pressure(g, loc, g.siege!.raiders, 'combat', r, ctx))) return;
      if (wasFree) yield* collectRenown(g, g.siege!.raiders, loc, 1, ctx);
      else yield* makeUncontrolled(g, loc, ctx);
    },
  },
});

// ═════════════════════════════════════════════════════════════
//  No Quarter (Captain Reis's own crew)
// ═════════════════════════════════════════════════════════════

// Joern Keitelsson, Ruthless Savage · Raider - Pirate - Berserker - Vesten · Bearing 6
// Forced: When Joern gambles • Wound him and his adversary.
// Raid: Engage an opposed Raider • They issue an unrefusable [Com] challenge to target opposing character.
registerSiege('siege-joern', {
  abilities: [{
    type: 'forced', label: 'wound him and his adversary', on: { event: 'gamble', moment: 'after' },
    when: (ctx) => ctx.ev?.card === ctx.self && !!ctx.g.duel,
    *effect(ctx) {
      const g = ctx.g, adv = g.duel ? adversaryOf(g.duel, ctx.self) : null;
      yield* wound(g, ctx.self, 1, ctx, 'Joern Keitelsson');
      if (adv) yield* wound(g, adv, 1, ctx, 'Joern Keitelsson');
    },
  }],
  raid: opposedRaiderChallenges('combat', { unrefusable: true }),
});

// Julius Caligari, Shameless Gold Hound · Raider - Villain - Vodacce · Bearing 1
// En Garde Forced: When Julius is issued a challenge • The challenger's controller discards a card.
// Raid: Move an en garde Raider to the location with the most Renown.
registerSiege('siege-julius', {
  abilities: [{
    type: 'forced', enGarde: true, label: "the challenger's controller discards a card", on: { event: 'challenge', moment: 'after' },
    when: (ctx) => ctx.ev?.card === ctx.self && !!(ctx.ev.data?.challenger as CardInstance | undefined)?.controller,
    *effect(ctx) { yield* discardFromHand(ctx.g, (ctx.ev!.data!.challenger as CardInstance).controller!, 1, ctx); },
  }],
  raid: {
    label: 'a Raider moves to the location with the most Renown',
    *effect(ctx) {
      const g = ctx.g;
      const most = Math.max(...g.locations.map((l) => l.renown));
      yield* moveARaider(ctx, 'toward the most Renown', () => g.locations.filter((l) => l.renown === most).map((l) => l.id));
    },
  },
});

// Elena Agnelli, Sated Soul · Raider - Sorcerer - Strega - Pirate - Vodacce · Bearing 2
// En Garde Forced: During a duel, after Elena plays her first combat card • Remove one of her threat.
// Raid: Move an en garde Raider to the location with a Raider Leader. (The Raider should move to a new location if able.)
registerSiege('siege-elena', {
  abilities: [{
    type: 'forced', enGarde: true, label: 'remove one of her threat', on: { event: 'combatCard', moment: 'after' },
    when: (ctx) => {
      const d = ctx.g.duel;
      return !!d && ctx.ev?.data?.participant === ctx.self && !ctx.ev.data?.additional
        && !d.history.some((h) => h.by === ctx.self.uuid && h.card) && (d.pools[ctx.self.uuid] ?? 0) > 0;
    },
    *effect(ctx) {
      const d = ctx.g.duel!;
      d.pools[ctx.self.uuid] = Math.max(0, (d.pools[ctx.self.uuid] ?? 0) - 1);
      ctx.g.addLog(`Elena Agnelli removes one of her threat (${d.pools[ctx.self.uuid]}).`);
    },
  }],
  raid: {
    label: 'a Raider moves to Captain Reis',
    *effect(ctx) {
      const g = ctx.g, reis = raiderLeader(g), w = reis ? at(g, reis) : null;
      if (!w) { g.addLog('There is no Raider Leader in the City: the Raid does nothing.'); return; }
      yield* moveARaider(ctx, 'to join Captain Reis', (r) => (r === reis ? [] : [w]));
    },
  },
});

// Riant Gaucher, Dispassionate Demon · Raider - Pirate - Successor · Bearing 5
// En Garde Forced: During High Drama, when a non-Raider moves away from this location • Wound them.
// Raid: Flag a location and move an en garde Raider there. Then, wound all opposing non-Raiders there.
registerSiege('siege-riant', {
  abilities: [{
    type: 'forced', enGarde: true, label: 'wound them', on: { event: 'move', moment: 'after' },
    when: (ctx) => ctx.g.phase === 'highDrama' && !!ctx.ev?.card && !!cityOf(ctx) && ctx.ev.from === cityOf(ctx) && nonRaider(ctx.g, ctx.ev.card),
    *effect(ctx) { yield* wound(ctx.g, ctx.ev!.card!, 1, ctx, 'Riant Gaucher'); },
  }],
  raid: {
    label: 'flag a location; a Raider moves there and wounds everyone opposing it',
    *effect(ctx) {
      const g = ctx.g;
      const flag = flagLocation(g);
      if (!flag) return;
      const r = yield* moveARaider(ctx, 'to the flagged location', () => [flag]);
      if (r && at(g, r) === flag) yield* woundNonRaidersAt(ctx, flag, `${r.def.name} (Riant Gaucher's Raid)`);
    },
  },
});

// Alec Mercer, Vicious Rover · Raider - Thug - Pirate · Bearing 7
// En Garde Forced: After a player claims this location • Raid. (After the action that claimed the location resolves.)
// Raid: Engage an opposed Raider • They issue a [Com] challenge to target opposing character.
registerSiege('siege-alec', {
  abilities: [{
    type: 'forced', enGarde: true, label: 'Raid after this action', on: { event: 'claim', moment: 'after' },
    when: (ctx) => !!ctx.g.siege && ctx.ev?.location === cityOf(ctx) && ctx.ev?.player !== ctx.g.siege.raiders,
    *effect(ctx) { ctx.g.siege!.pendingRaids++; ctx.g.addLog('⚔ Alec Mercer: the Raiders will Raid once more after this action.'); },
  }],
  raid: opposedRaiderChallenges('combat'),
});

// Jemy, Hulking Topsman · Raider - Pirate - Mute · Bearing 4
// Jemy cannot issue challenges.
// Forced: When a Raider at this location is challenged • Jemy intervenes, if able. (Characters must engage to intervene.)
//   (siege.ts raiderIntervener: duel.ts asks it when a Raider is challenged.)
// Raid: Add a Siege card to the Raider Leader's location.
registerSiege('siege-jemy', {
  constant: (_g, self) => [{ kind: 'cannot', what: 'issueChallenge', applies: (c) => c === self }],
  raid: {
    label: "add a Siege card to Captain Reis's location",
    *effect(ctx) {
      const g = ctx.g, reis = raiderLeader(g), w = reis ? at(g, reis) : null;
      if (w) yield* addSiegeCard(g, w, ctx);
    },
  },
});

// "Butcher" Pinchot, Brazen Brute · Raider - Thug - Pirate · Bearing 3
// While Pinchot's adversary is engaged, his combat cards gain Lethal.
// Raid: The Raider Leader issues a [Com] challenge to target opposing character. (Even if the Raider Leader is engaged.)
registerSiege('siege-pinchot', {
  constant: (_g, self) => [{ kind: 'combat', applies: (p, _card, d) => p === self && (d.challenger === self ? d.target : d.challenger).engaged, lethal: true }],
  raid: {
    label: 'Captain Reis issues a [Com] challenge',
    *effect(ctx) {
      const g = ctx.g, reis = raiderLeader(g);
      const targets = reis ? opposingOf(g, reis).filter((t) => !cannot(g, 'beChallenged', t) && !cannot(g, 'beChallengedCombat', t)) : [];
      if (!reis || !targets.length || cannot(g, 'issueChallenge', reis)) { g.addLog('None of your characters opposes Captain Reis: the Raid does nothing.'); return; }
      const t = yield* raiderTarget(g, targets, "with Captain Reis's challenge");
      if (t) yield* challenge(g, reis, t, 'combat', ctx);
    },
  },
});

// Blood Moon (×3, event) · Sorcery - Omen
// Portent (When this card is revealed, add a Siege card to this location.)
// Non-Raiders at this location have -1 [Fin].
// Raid: Each other player discards a card. Each Raider Leader heals a wound and their location becomes uncontrolled.
registerSiege('siege-blood-moon', {
  constant: (g, self) => [{ kind: 'stat', stat: 'finesse', n: -1, applies: (c) => nonRaider(g, c) && !!at(g, self) && at(g, c) === at(g, self) }],
  abilities: [{
    type: 'forced', performer: 'none', label: 'Portent: add a Siege card here', on: { event: 'reveal', moment: 'after' },
    when: (ctx) => ctx.ev?.card === ctx.self && !!cityOf(ctx),
    *effect(ctx) { yield* addSiegeCard(ctx.g, cityOf(ctx)!, ctx); },
  }],
  raid: {
    label: 'you discard a card; Captain Reis heals and her location becomes uncontrolled',
    *effect(ctx) {
      const g = ctx.g;
      yield* discardFromHand(g, defender(g).id, 1, ctx);
      const reis = raiderLeader(g);
      if (!reis) return;
      yield* heal(g, reis, 1, ctx);
      const w = at(g, reis);
      if (w) yield* makeUncontrolled(g, w, ctx);
    },
  },
});

// ═════════════════════════════════════════════════════════════
//  Powder Keg
// ═════════════════════════════════════════════════════════════

// Kolbjorn Wyrm, Prophet of the Wyrm · Villain - Raider - Thug - Cursed - Vesten · Bearing 7
// Forced: After a non-Raider at this location is destroyed • Kolbjorn collects one Renown there.
// Raid: Flag a location. It becomes uncontrolled.
registerSiege('siege-kolbjorn', {
  abilities: [{
    type: 'forced', label: 'collect one Renown here', on: { event: 'destroy', moment: 'after' },
    when: (ctx) => {
      const was = ctx.ev?.was, here = cityOf(ctx);
      return !!was && !!here && was.where === here && !!ctx.ev?.card && isCharacter(ctx.ev.card) && was.controller !== ctx.g.siege?.raiders && ctx.g.location(here)!.renown > 0;
    },
    *effect(ctx) { yield* collectRenown(ctx.g, ctx.g.siege!.raiders, cityOf(ctx)!, 1, ctx); },
  }],
  raid: {
    label: 'flag a location: it becomes uncontrolled',
    *effect(ctx) { const flag = flagLocation(ctx.g); if (flag) yield* makeUncontrolled(ctx.g, flag, ctx); },
  },
});

// Deargh Kilgore, Champion of the Old Gods · Villain - Mercenary - Highland Marches · Bearing 5
// During a duel, Deargh's adversary has -1 [Fin].
// Raid: Move an en garde Raider to a location with more Renown than their current location. (The Raider should move to a new location if able.)
registerSiege('siege-deargh', {
  constant: (g, self) => [{
    kind: 'stat', stat: 'finesse', n: -1,
    applies: (c) => !!g.duel && (g.duel.challenger === self || g.duel.target === self) && adversaryOf(g.duel, self) === c,
  }],
  raid: {
    label: 'a Raider moves to a location with more Renown',
    *effect(ctx) {
      const g = ctx.g;
      const renownAt = (l: LocationId | null) => (l ? g.location(l)!.renown : 0);
      yield* moveARaider(ctx, 'toward more Renown', (r) => g.locations.filter((l) => l.renown > renownAt(at(g, r))).map((l) => l.id),
        // Several such locations: the one with the most Renown, then Appeal to Drama.
        function* (r, options) {
          const most = Math.max(...options.map(renownAt));
          return yield* dramaLocation(g, options.filter((l) => renownAt(l) === most), `where does ${r.def.name} move?`);
        });
    },
  },
});

// Reavers (×3) · Raider - Mercenary - Pirate · Bearing 4
// Brute Squad (…)
// Raid: Engage an opposed Raider • They issue a [Com] challenge to target opposing character.
registerSiege('siege-reavers', { raid: opposedRaiderChallenges('combat') });

// Bombardment (×3, event) · Relentless - Demoralize
// Forced: After a non-Raider at this location engages • Wound them.
// Raid: Flag a location and wound all non-Raiders there. If no characters were wounded, flag and repeat once.
registerSiege('siege-bombardment', {
  abilities: [{
    type: 'forced', performer: 'none', label: 'wound them', on: { event: 'engage', moment: 'after' },
    when: (ctx) => !!ctx.ev?.card && !!cityOf(ctx) && isCharacter(ctx.ev.card) && nonRaider(ctx.g, ctx.ev.card) && at(ctx.g, ctx.ev.card) === cityOf(ctx),
    *effect(ctx) { yield* wound(ctx.g, ctx.ev!.card!, 1, ctx, 'Bombardment'); },
  }],
  raid: {
    label: 'flag a location and wound everyone of yours there',
    *effect(ctx) {
      for (let i = 0; i < 2 && !ctx.g.winner; i++) {
        const flag = flagLocation(ctx.g);
        if (!flag) return;
        if ((yield* woundNonRaidersAt(ctx, flag, 'Bombardment')) > 0) return;
        if (i === 0) ctx.g.addLog('Nobody was wounded: the Bombardment flags again.');
      }
    },
  },
});

// Walk the Plank (×2, event) · Duress - Ultimatum
// Forced: After a non-Raider moves to this location • Wound them unless their controller discards a card.
// Raid: Target a character opposing an en garde Raider. Then flag a location and move the target there.
registerSiege('siege-walk-the-plank', {
  abilities: [{
    type: 'forced', performer: 'none', label: 'wound them unless their controller discards a card', on: { event: 'move', moment: 'after' },
    when: (ctx) => !!ctx.ev?.card && !!cityOf(ctx) && ctx.ev.to === cityOf(ctx) && nonRaider(ctx.g, ctx.ev.card) && !!ctx.ev.card.controller,
    *effect(ctx) {
      const g = ctx.g, c = ctx.ev!.card!, who = c.controller!;
      const canDiscard = g.player(who)!.zones.hand.length > 0;
      const pick = canDiscard ? yield* pickOption(ctx, `Walk the Plank: ${c.def.name} is wounded unless you discard a card`,
        [{ id: 'discard', label: 'Discard a card' }, { id: 'wound', label: `Wound ${c.def.name}` }], who) : 'wound';
      if (pick === 'discard' && (yield* discardFromHand(g, who, 1, ctx)).length) return;
      yield* wound(g, c, 1, ctx, 'Walk the Plank');
    },
  }],
  raid: {
    label: 'one of your characters is moved to a flagged location',
    *effect(ctx) {
      const g = ctx.g;
      const t = yield* raiderTarget(g, opposingEnGardeRaiders(g), 'to walk the plank');
      if (!t) { g.addLog('None of your characters opposes an en garde Raider: the Raid does nothing.'); return; }
      const flag = flagLocation(g);
      if (flag && flag !== at(g, t)) yield* move(g, t, flag, ctx, { log: `⚔ ${t.def.name} is forced to ${g.location(flag)!.name}.` });
    },
  },
});
