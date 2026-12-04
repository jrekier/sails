// ─────────────────────────────────────────────────────────────
// Risks, most-played first (deck counts out of 117 public SailsDB decks, Nov 2026).
// Each script quotes the card's text above it (SailsDB wording).
//
// How to read a Risk script:
//   • An Action is played from hand: the engine pays the card's wealth cost, keeps the card
//     aside ("limbo") while it resolves, then puts it in the discard pile. `ctx.data.afterwards =
//     'locker'` does "Send this card to The Locker".
//   • A Reaction is also played from hand (zone 'hand'), when its trigger happens.
//   • A Maneuver is used on the combat card just played in a duel, by your participant. Using it
//     costs the card's wealth cost ("To use a Maneuver, the player must pay any and all costs",
//     rulebook p. 20); the card's combat values themselves are always free.
//   • `costMod` on an ability is a cost change that depends on the performer or the target
//     ("If your performer is a Hero or Knight, this card has −1 cost").
//
// A few cards only have shorthand text on SailsDB (Drinking Games, Taunt, Carnaval…). They are
// scripted from that shorthand and marked `manual` so the card says "check the printed wording".
// ─────────────────────────────────────────────────────────────
import { register } from '../engine/registry.ts';
import {
  claim, destroy, discardFromHand, draw, enGarde, engage, equip, heal, makeUncontrolled, move, moveRenown,
  pressure, putIntoPlay, recruit, removeRenown, sendToLocker, sink, wound, addCityCard,
} from '../engine/effects.ts';
import { hasTrait } from '../engine/modifiers.ts';
import { abilitiesOf, canUse, hostOf, newCtx, payWealth, canAfford, costOf, useAbility } from '../engine/abilities.ts';
import { confirm, pickCards, type Proc } from '../engine/proc.ts';
import { crewCap } from '../rules/flow.ts';
import {
  additionalCombatCard, adversaryOf, challenge, gamble, nextRoundMod, setDuelStat, swapParticipant, type Duel,
} from '../rules/duel.ts';
import { baseStat, combatValues, isBrute, isCharacter, isLeader, isMercenary, stat, type CardInstance } from '../rules/stats.ts';
import {
  addThreat, adjacentCity, adversary, allCharacters, available, charactersAt, cheaperIfPerformer, cityLocations, controlledCount,
  copyEffects, discardCards, enemiesOf, engagePerformer, equippedWith, finalStrike, grantActions, isA, isUnique, later,
  lookSinkReorder, mayEngage, mineAt, opposing, opposingCharacter, pickLocation, pickOne, pickOption, spendRenown, target,
  woundPerformer,
} from './dsl.ts';
import { boostPlayed } from './neutral.ts';
import type { Ability, Cost, Ctx, Where } from '../engine/types.ts';
import type { LocationId, StatName } from '../../shared/types.ts';

const SHORTHAND = 'SailsDB only has shorthand text for this card: check it against the printed wording';

// ── Small helpers used by several Risks ──────────────────────

/** The performer's location, if it is a City location. */
const cityOf = (ctx: Ctx, c: CardInstance | null = ctx.performer): LocationId | null => {
  const w = c ? ctx.g.whereIs(c) : null;
  return w && w !== 'home' ? w : null;
};
/** The duel and both participants, inside a Maneuver/Technique. */
const duelParts = (ctx: Ctx) => {
  const d = ctx.g.duel, me = ctx.performer;
  const adv = d && me ? adversaryOf(d, me) : null;
  return { d, me, adv };
};
/** A stat comparison between your participant and the adversary. */
const more = (ctx: Ctx, s: StatName, orEqual = false) => {
  const { me, adv } = duelParts(ctx);
  return !!me && !!adv && (orEqual ? stat(me, s) >= stat(adv, s) : stat(me, s) > stat(adv, s));
};
/** "Pressure your performer's location with X. If successful, claim it." */
function* pressureAndClaim(ctx: Ctx, s: StatName, loc = cityOf(ctx), opts: Parameters<typeof pressure>[6] = {}): Proc<boolean> {
  if (!loc) return false;
  const ok = yield* pressure(ctx.g, loc, ctx.player, s, ctx.performer, ctx, opts);
  if (ok) yield* claim(ctx.g, loc, ctx.player, ctx);
  return ok;
}
/** "Move them Home" (keeps their engaged state). */
const sendHome = (ctx: Ctx, c: CardInstance) => move(ctx.g, c, 'home', ctx);
/** Pick one of three stats. */
function* pickStat(ctx: Ctx, title: string, stats: StatName[] = ['combat', 'finesse', 'influence']): Proc<StatName> {
  const label = (s: StatName) => s[0].toUpperCase() + s.slice(1);
  return (yield* pickOption(ctx, `${ctx.self.def.name}: ${title}`, stats.map((s) => ({ id: s, label: label(s) })))) as StatName;
}
/** "Wound the adversary." */
const woundAdversary = (ctx: Ctx) => { const a = adversary(ctx); return a ? wound(ctx.g, a, 1, ctx, ctx.self.def.name) : (function* () { return 0; })(); };
/** A Maneuver that just adds values: "+1 [Riposte]". */
const plus = (label: string, v: Parameters<typeof boostPlayed>[1], extra: Partial<Ability> = {}): Ability =>
  ({ type: 'maneuver', label, ...extra, *effect(ctx) { boostPlayed(ctx, v); } });
/** Count of OTHER cards in your dueling line (I'm Done with You, Valroux Exemplar). */
const otherLineCards = (ctx: Ctx) => ctx.g.player(ctx.player)!.zones.duelingLine.filter((c) => c !== ctx.self).length;
/** "The adversary discards a card." */
function* adversaryDiscards(ctx: Ctx) { const a = adversary(ctx); if (a?.controller) yield* discardFromHand(ctx.g, a.controller, 1, ctx); }
/** Thugs (a trait). */
const isThug = (c: CardInstance) => hasTrait(c, 'Thug');
/** Characters at locations adjacent to `w` (Home counts as adjacent to every City location). */
const adjacentTo = (g: Ctx['g'], w: Where | null) => {
  if (!w) return [];
  if (w === 'home') return [];
  return allCharacters(g).filter((c) => { const x = g.whereIs(c); return x === 'home' || (x !== w && adjacentCity(w).includes(x as LocationId)); });
};

// ─────────────────────────────────────────────────────────────
// 37 · Ambitious (Hubris, Unique)
// Leader City Action: Wound your performer • If you control fewer locations than an opponent, pressure your
// performer's location with your choice of [Com], [Fin], or [Inf]. If successful, claim this location. Send this card to The Locker.
const fewerLocations = (ctx: Ctx) => ctx.g.players.some((p) => p.id !== ctx.player && controlledCount(ctx.g, p.id) > controlledCount(ctx.g, ctx.player));
register('Ambitious', {
  abilities: [{
    type: 'action', city: true, leader: true, label: 'pressure with Combat, Finesse or Influence to claim (fewer locations)',
    costs: [woundPerformer], when: fewerLocations,
    *effect(ctx) {
      ctx.data.afterwards = 'locker';
      if (!fewerLocations(ctx) || !cityOf(ctx)) return;
      const s = yield* pickStat(ctx, 'pressure with which stat?');
      yield* pressureAndClaim(ctx, s);
    },
  }],
});

// 34 · I'm Done with You (Flourish, Demoralize)
// Maneuver: +1 [Parry] for each other card in your dueling line.
register("I'm Done with You", {
  abilities: [{ type: 'maneuver', label: '+1 Parry for each other card in your dueling line', *effect(ctx) { boostPlayed(ctx, { parry: otherLineCards(ctx) }); } }],
});

// 28 · Unsanctioned Duel (Challenge, Provocation)
// Duelist City Action: Engage your performer • Issue an unrefusable [Com] challenge to target opposing non-Leader.
// At the start of the first round of the following duel, add a threat to both participants. These effects cannot be cancelled.
register('Unsanctioned Duel', {
  abilities: [{
    type: 'action', city: true, trait: 'Duelist', uncancellable: true, label: 'issue an unrefusable Combat challenge (cannot be cancelled)',
    costs: [engagePerformer],
    targets: { foe: opposingCharacter((_ctx, c) => !isLeader(c), 'target an opposing non-Leader') },
    *effect(ctx) {
      const g = ctx.g;
      later(g, {
        label: 'Unsanctioned Duel: a threat is added to both participants', player: ctx.player, until: 'duel',
        on: { event: 'roundStart', moment: 'after' },
        when: (ev) => ev.amount === 1 && g.duel?.source === ctx,
        *effect() { const d = g.duel!; for (const c of [d.challenger, d.target]) addThreat(g, d, c, 1); },
      });
      yield* challenge(g, ctx.performer!, ctx.targets.foe, 'combat', ctx, { unrefusable: true, uncancellable: true });
    },
  }],
});

// 26 · Shoddy Craftsmanship (Sabotage)
// Action: Destroy target non-Unique attachment.
const attachmentsInPlay = (g: Ctx['g']) => allCharacters(g).flatMap((c) => c.attachments.filter((a) => !a.faceDown));
register('Shoddy Craftsmanship', {
  abilities: [{
    type: 'action', performer: 'none', label: 'destroy a non-Unique attachment',
    targets: { att: target('target a non-Unique attachment', (ctx) => attachmentsInPlay(ctx.g).filter((a) => !isUnique(a))) },
    *effect(ctx) { yield* destroy(ctx.g, ctx.targets.att, ctx); },
  }],
});

// 23 · Amour (Camaraderie, Romance)
// City Action: Your en garde performer and target opposing character both engage and go Home.
register('Amour', {
  abilities: [{
    type: 'action', city: true, enGarde: true, label: 'your performer and an opposing character both engage and go Home',
    targets: { foe: opposingCharacter() },
    *effect(ctx) {
      for (const c of [ctx.performer!, ctx.targets.foe as CardInstance]) {
        if (!ctx.g.whereIs(c)) continue;
        yield* engage(ctx.g, c, ctx);
        yield* sendHome(ctx, c);
      }
    },
  }],
});

// 23 · Bravos (Conscription, Gang)
// While paying for this card, Thugs cannot be spent.
// Leader Action: Put target Thug from your discard pile into play at your performer's location, ignoring all costs.
register('Bravos', {
  payRule: { spendable: (c) => !isThug(c) },
  abilities: [{
    type: 'action', leader: true, label: "put a Thug from your discard pile into play at your Leader's location",
    targets: { thug: target('target a Thug in your discard pile', (ctx) => ctx.g.player(ctx.player)!.zones.discard.filter((c) => isThug(c) && isCharacter(c))) },
    *effect(ctx) {
      const w = ctx.g.whereIs(ctx.performer!);
      if (!w) return;
      yield* putIntoPlay(ctx.g, ctx.targets.thug, ctx.player, w, ctx);
      yield* crewCap(ctx.g, ctx.player);
    },
  }],
});

// 23 · Sea Legs (Savvy)
// Reaction: After your character moves to a City location • Move them again to an adjacent City location.
register('Sea Legs', {
  abilities: [{
    type: 'reaction', zone: 'hand', performer: 'none', label: 'move them again to an adjacent City location', on: { event: 'move', moment: 'after' },
    when: (ctx) => ctx.ev?.card?.controller === ctx.player && !!ctx.ev.to && ctx.ev.to !== 'home' && ctx.g.whereIs(ctx.ev.card) === ctx.ev.to,
    *effect(ctx) {
      const c = ctx.ev!.card!, w = ctx.g.whereIs(c);
      const to = yield* pickLocation(ctx, adjacentCity(w).filter((l) => l !== w), `Sea Legs: move ${c.def.name} where?`);
      if (to) yield* move(ctx.g, c, to, ctx);
    },
  }],
});

// 23 · The Pressure is On (Demoralize, Duress)
// City Action: Target a character opposing your performer at a location you control • Engage them.
register('The Pressure is On', {
  abilities: [{
    type: 'action', city: true, label: 'engage a character opposing your performer (location you control)',
    when: (ctx) => { const w = cityOf(ctx); return !!w && ctx.g.location(w)!.controller === ctx.player; },
    targets: { foe: opposingCharacter((_ctx, c) => !c.engaged) },
    *effect(ctx) { yield* engage(ctx.g, ctx.targets.foe, ctx); },
  }],
});

// 23 · Veronica's Guile (Challenge, Flourish, Cunning, Ambrogia)
// City Action: Your performer issues an [Inf] challenge to target opposing character.
// Maneuver: If you have more [Inf] than the adversary • Move them Home.
register("Veronica's Guile", {
  abilities: [
    {
      type: 'action', city: true, label: 'issue an Influence challenge', targets: { foe: opposingCharacter() },
      *effect(ctx) { yield* challenge(ctx.g, ctx.performer!, ctx.targets.foe, 'influence', ctx); },
    },
    {
      type: 'maneuver', label: 'move the adversary Home (more Influence)', when: (ctx) => more(ctx, 'influence'),
      *effect(ctx) { const a = adversary(ctx); if (a) yield* sendHome(ctx, a); },
    },
  ],
});

// 21 · Pack Tactics (Camaraderie, Gang)
// Action: Pressure target City location with [Inf]. You may move any number of your performing adjacent Thugs to it.
// Add +1 to your total for each Thug moved this way. If successful, claim the location.
register('Pack Tactics', {
  abilities: [{
    type: 'action', performer: 'none', label: 'pressure a location with Influence, bringing your Thugs (+1 each)',
    *effect(ctx) {
      const g = ctx.g;
      const loc = (yield* pickLocation(ctx, cityLocations(g), 'Pack Tactics: pressure which location?')) as LocationId | null;
      if (!loc) return;
      const thugs = g.charactersOf(ctx.player).filter((c) => isThug(c) && g.whereIs(c) !== loc && (g.whereIs(c) === 'home' || adjacentCity(loc).includes(g.whereIs(c) as LocationId)));
      const ids = yield* pickCards(g, ctx.player, 'Pack Tactics: move any number of your adjacent Thugs there (+1 each)', thugs.map((c) => c.uuid), { min: 0, max: thugs.length, optional: true, okLabel: 'Move them' });
      let moved = 0;
      for (const c of thugs.filter((x) => ids.includes(x.uuid))) if (yield* move(g, c, loc, ctx)) moved++;
      yield* pressureAndClaim(ctx, 'influence', loc, { bonus: { [ctx.player]: moved } });
    },
  }],
});

// 21 · Stratege (Camaraderie, Logistics)
// Action: Move up to two performing characters you control from one location to an adjacent City location. (They move together.)
register('Stratege', {
  abilities: [{
    type: 'action', performer: 'none', label: 'move up to two of your characters together to an adjacent City location',
    when: (ctx) => ctx.g.charactersOf(ctx.player).length > 0,
    *effect(ctx) {
      const g = ctx.g;
      const froms = [...new Set(g.charactersOf(ctx.player).map((c) => g.whereIs(c)!).filter(Boolean))] as Where[];
      const from = yield* pickLocation(ctx, froms, 'Stratege: move characters from where?');
      if (!from) return;
      const here = g.charactersOf(ctx.player).filter((c) => g.whereIs(c) === from);
      const ids = yield* pickCards(g, ctx.player, 'Stratege: choose up to two characters', here.map((c) => c.uuid), { min: 1, max: Math.min(2, here.length) });
      const to = yield* pickLocation(ctx, adjacentCity(from).filter((l) => l !== from), 'Stratege: move them where?');
      if (!to) return;
      for (const c of here.filter((x) => ids.includes(x.uuid))) yield* move(g, c, to, ctx);
    },
  }],
});

// 20 · Drinking Games (Cheating, Revelry) — SailsDB shorthand.
// City Action: Pressure Resolve to engage a character there.
register('Drinking Games', {
  manual: SHORTHAND,
  abilities: [{
    type: 'action', city: true, label: 'pressure with Resolve to engage a character there',
    *effect(ctx) {
      const w = cityOf(ctx);
      if (!w || !(yield* pressure(ctx.g, w, ctx.player, 'resolve', ctx.performer, ctx))) return;
      const c = yield* pickOne(ctx, charactersAt(ctx.g, w).filter((x) => !x.engaged), 'Drinking Games: engage which character?');
      if (c) yield* engage(ctx.g, c, ctx);
    },
  }],
});

// 20 · Improvising (Ad Hoc, Savvy) — SailsDB shorthand.
// Action: Play a risk from opponent's discard, paying costs, then sink it and Locker this.
// (Not another Improvising: playing it would ask the same question again, forever.)
const playableFromOpponents = (ctx: Ctx) => ctx.g.players.filter((p) => p.id !== ctx.player).flatMap((p) => p.zones.discard).filter((r) => {
  if (r.def.type !== 'risk' || r.def.name === ctx.self.def.name) return false;
  const ab = abilitiesOf(r).find((a) => a.type === 'action');
  return !!ab && canUse(ctx.g, newCtx(ctx.g, r, ab, ctx.player), { playFrom: true });
});
register('Improvising', {
  manual: SHORTHAND,
  abilities: [{
    type: 'action', performer: 'none', label: "play a risk from an opponent's discard pile",
    targets: { risk: target("target a risk in an opponent's discard pile", playableFromOpponents) },
    *effect(ctx) {
      ctx.data.afterwards = 'locker';
      const r = ctx.targets.risk as CardInstance;
      const ab = abilitiesOf(r).find((a) => a.type === 'action');
      if (ab) yield* useAbility(ctx.g, r, ab, ctx.player, undefined, { playFrom: true, afterwards: 'sink' });
    },
  }],
});

// 19 · Heroic Intervention (Heroic, Duty)
// If your performer is a Hero or Knight, this card has -1 cost.
// Reaction: After a challenge is issued, engage your adjacent performer • Move them to that location and they intervene.
register('Heroic Intervention', {
  abilities: [{
    type: 'reaction', zone: 'hand', label: 'move your adjacent performer there to intervene', on: { event: 'challenge', moment: 'after' },
    costMod: cheaperIfPerformer('Hero', 'Knight'),
    when: (ctx) => {
      const tgt = ctx.ev?.card, p = ctx.performer, d = ctx.g.duel;
      if (!tgt || !p || !d || tgt.controller !== ctx.player || p === tgt || d.forcedIntervener) return false;
      const at = ctx.g.whereIs(tgt), from = ctx.g.whereIs(p);
      return !!at && at !== 'home' && from !== at && (from === 'home' || adjacentCity(at).includes(from as LocationId));
    },
    costs: [engagePerformer],
    *effect(ctx) {
      const d = ctx.g.duel, at = ctx.g.whereIs(ctx.ev!.card!);
      if (!d || !at) return;
      if (yield* move(ctx.g, ctx.performer!, at, ctx)) d.forcedIntervener = ctx.performer!;
    },
  }],
});

// 19 · Indomitable Will (Immovable, Provocation)
// City Action: If your performer's location is uncontrolled and they are your only character there • Claim it. You cannot
// lose control of it for as long as your performer is there. If your performer leaves this location, it becomes uncontrolled.
register('Indomitable Will', {
  abilities: [{
    type: 'action', city: true, label: "claim your performer's location and hold it while they stay",
    when: (ctx) => { const w = cityOf(ctx); return !!w && !ctx.g.location(w)!.controller && mineAt(ctx.g, ctx.player, w).length === 1; },
    *effect(ctx) {
      const g = ctx.g, me = ctx.performer!, w = cityOf(ctx);
      if (!w || !(yield* claim(g, w, ctx.player, ctx))) return;
      g.lasting.push({ until: 'day', source: 'Indomitable Will', mod: { kind: 'keepControl', location: w, player: ctx.player, active: () => g.whereIs(me) === w } });
      later(g, {
        label: `Indomitable Will: ${me.def.name} left, ${g.location(w)!.name} becomes uncontrolled`, player: ctx.player, until: 'day',
        on: { event: 'move', moment: 'after' }, when: (ev) => ev.card === me && ev.from === w && g.location(w)!.controller === ctx.player,
        *effect() { yield* makeUncontrolled(g, w, ctx); },
      });
    },
  }],
});

// 19 · Press the Advantage (Flourish, Relentless, Drexel)
// City Action: Target an opposing non-Leader character with lower [Com] than your performer • Engage them and move them Home.
// Maneuver: +1 [Thrust] and engage the adversary. If they are already engaged, +2 [Thrust] instead.
register('Press the Advantage', {
  abilities: [
    {
      type: 'action', city: true, label: 'engage an opposing non-Leader with lower Combat and move them Home',
      targets: { foe: opposingCharacter((ctx, c) => !isLeader(c) && stat(c, 'combat') < stat(ctx.performer!, 'combat'), 'target an opposing non-Leader with lower Combat') },
      *effect(ctx) { yield* engage(ctx.g, ctx.targets.foe, ctx); yield* sendHome(ctx, ctx.targets.foe); },
    },
    {
      type: 'maneuver', label: '+1 Thrust and engage the adversary (+2 if already engaged)',
      *effect(ctx) {
        const a = adversary(ctx);
        if (a?.engaged) { boostPlayed(ctx, { thrust: 2 }); return; }
        boostPlayed(ctx, { thrust: 1 });
        if (a) yield* engage(ctx.g, a, ctx);
      },
    },
  ],
});

// 19 · Strong Hands (Brawl, Kulachniy Boi)
// City Action: Pressure your performer's location with [Com]. If successful, claim it.
register('Strong Hands', {
  abilities: [{ type: 'action', city: true, label: 'pressure with Combat to claim', *effect(ctx) { yield* pressureAndClaim(ctx, 'combat'); } }],
});

// 19 · Taunt (Flourish, Demoralize, Torres) — SailsDB shorthand.
// City Action: Target enemy. Move them to performer's location.
// Maneuver: More finesse than adversary. Adversary discards 1.
register('Taunt', {
  manual: SHORTHAND,
  abilities: [
    {
      type: 'action', city: true, label: "move an enemy character to your performer's location",
      targets: { foe: target('target an enemy character', (ctx) => enemiesOf(ctx.g, ctx.player).filter((c) => ctx.g.whereIs(c) !== ctx.g.whereIs(ctx.performer!))) },
      *effect(ctx) { const w = cityOf(ctx); if (w) yield* move(ctx.g, ctx.targets.foe, w, ctx); },
    },
    { type: 'maneuver', label: 'the adversary discards a card (more Finesse)', when: (ctx) => more(ctx, 'finesse'), *effect(ctx) { yield* adversaryDiscards(ctx); } },
  ],
});

// 19 · You Cheated! (Flourish, Cheating, Savvy)
// Scoundrel Maneuver: This duel becomes a duel of [Fin] for the remainder of the duel.
register('You Cheated!', {
  abilities: [{ type: 'maneuver', trait: 'Scoundrel', label: 'the duel becomes a duel of Finesse', when: (ctx) => ctx.g.duel?.stat !== 'finesse', *effect(ctx) { setDuelStat(ctx.g, ctx.g.duel!, 'finesse'); } }],
});

// 18 · Broken-time (Flourish, Valroux)
// Duelist Maneuver: Reveal cards from your deck equal to your participant's [Fin]. Play one as an additional combat card
// and sink the rest. You may use a Maneuver on it, paying all costs.
register('Broken-time', {
  abilities: [{
    type: 'maneuver', trait: 'Duelist', label: 'reveal cards equal to Finesse, play one as an additional combat card',
    *effect(ctx) {
      const { d, me } = duelParts(ctx);
      const g = ctx.g, p = g.player(ctx.player)!;
      if (!d || !me) return;
      const n = stat(me, 'finesse');
      if (p.zones.factionDeck.length < n) g.reshuffleDiscard(p);
      const top = p.zones.factionDeck.slice(0, n);
      if (!top.length) return;
      g.addLog(`Broken-time reveals ${top.map((c) => c.def.name).join(', ')}.`);
      const combat = top.filter((c) => c.def.riposte !== undefined || c.def.thrust !== undefined || c.def.parry !== undefined);
      const pick = yield* pickOne(ctx, combat, 'Broken-time: play one as an additional combat card (the rest sink)', { reveal: true });
      for (const c of top) if (c !== pick) sink(g, c);
      if (pick) yield* additionalCombatCard(g, d, me, pick);
    },
  }],
});

// 18 · Life in the Canals (Flourish, Cunning, El Punal Occulto)
// Scoundrel Maneuver: The Adversary discards a card.
// Pirate Maneuver: Draw 1.
register('Life in the Canals', {
  abilities: [
    { type: 'maneuver', trait: 'Scoundrel', label: 'the adversary discards a card', *effect(ctx) { yield* adversaryDiscards(ctx); } },
    { type: 'maneuver', trait: 'Pirate', label: 'draw a card', *effect(ctx) { yield* draw(ctx.g, ctx.player, 1, ctx); } },
  ],
});

// 18 · Razrushitel (Brawl, Hunt)
// City Action: Target an adjacent enemy character • Move your performer to their location. You may engage your performer.
// If you do, move the enemy character Home. If not, wound them instead.
register('Razrushitel', {
  abilities: [{
    type: 'action', city: true, label: 'move to an adjacent enemy, then send them Home or wound them',
    targets: { foe: target('target an adjacent enemy character', (ctx) => adjacentTo(ctx.g, ctx.g.whereIs(ctx.performer!)).filter((c) => c.controller !== ctx.player && ctx.g.whereIs(c) !== 'home')) },
    *effect(ctx) {
      const g = ctx.g, me = ctx.performer!, foe = ctx.targets.foe as CardInstance;
      const w = g.whereIs(foe);
      if (!w || !(yield* move(g, me, w, ctx))) return;
      const engaged = !me.engaged && (yield* confirm(g, ctx.player, `Razrushitel: engage ${me.def.name} to send ${foe.def.name} Home?`, `If you don't, ${foe.def.name} is wounded instead.`, 'Engage', 'Wound them'))
        && (yield* engage(g, me, ctx));
      if (engaged) yield* sendHome(ctx, foe); else yield* wound(g, foe, 1, ctx, 'Razrushitel');
    },
  }],
});

// 18 · Triage (Heroic)
// While this card is targeting a Hero or a Scoundrel, it has -1 cost.
// Action: Target character heals a wound.
const heroOrScoundrel = (c: CardInstance) => isA(c, 'Hero', 'Scoundrel');
register('Triage', {
  abilities: [{
    type: 'action', performer: 'none', label: 'a character heals a wound',
    // Before a target is chosen we assume the cheapest legal one (so the card is offered whenever it could be paid).
    costMod: (ctx) => (ctx.targets.who ? (heroOrScoundrel(ctx.targets.who) ? -1 : 0) : (allCharacters(ctx.g).some((c) => c.wounds > 0 && heroOrScoundrel(c)) ? -1 : 0)),
    targets: { who: target('target a wounded character', (ctx) => allCharacters(ctx.g).filter((c) => c.wounds > 0)) },
    *effect(ctx) { yield* heal(ctx.g, ctx.targets.who, 1, ctx); },
  }],
});

// 17 · Carnaval (Revelry) — SailsDB shorthand.
// City Action: First player, engage en garde performer. Location becomes uncontrolled.
// Action: Not first player. Discard available city.
register('Carnaval', {
  manual: SHORTHAND,
  abilities: [
    {
      type: 'action', city: true, enGarde: true, label: "first player: engage your performer, their location becomes uncontrolled",
      when: (ctx) => ctx.g.firstPlayer === ctx.player && !!cityOf(ctx) && !!ctx.g.location(cityOf(ctx)!)!.controller,
      costs: [engagePerformer],
      *effect(ctx) { const w = cityOf(ctx); if (w) yield* makeUncontrolled(ctx.g, w, ctx); },
    },
    {
      type: 'action', performer: 'none', label: 'not first player: discard an available City card',
      when: (ctx) => ctx.g.firstPlayer !== ctx.player,
      targets: { card: target('target an available City card', (ctx) => available(ctx.g)) },
      *effect(ctx) { ctx.g.discard(ctx.targets.card); ctx.g.addLog(`${ctx.targets.card.def.name} is discarded.`); },
    },
  ],
});

// 17 · Last Word (Flourish, Ranged)
// City Action: If your performer is equipped with a Ranged Weapon • Move target opposing character to an adjacent City location.
// Maneuver: If your participant is equipped with a Ranged Weapon • Wound the adversary.
const rangedWeapon = (c: CardInstance | null) => equippedWith(c, 'Ranged', 'Weapon');
register('Last Word', {
  abilities: [
    {
      type: 'action', city: true, label: 'move an opposing character to an adjacent City location (Ranged Weapon)',
      when: (ctx) => rangedWeapon(ctx.performer), targets: { foe: opposingCharacter() },
      *effect(ctx) {
        const c = ctx.targets.foe as CardInstance, w = ctx.g.whereIs(c);
        const to = yield* pickLocation(ctx, adjacentCity(w).filter((l) => l !== w), `Last Word: move ${c.def.name} where?`);
        if (to) yield* move(ctx.g, c, to, ctx);
      },
    },
    { type: 'maneuver', label: 'wound the adversary (Ranged Weapon)', when: (ctx) => rangedWeapon(ctx.performer), *effect(ctx) { yield* woundAdversary(ctx); } },
  ],
});

// 17 · Mireli's Revision (Flourish, Mireli)
// Reaction: When the adversary announces their combat card • Discard it. They gamble and play one for free instead.
// (It does not count against their total played gambles.)
// Maneuver: Choose one: +2 [Parry], or wound the adversary and during their next round their combat card has -2 [Thrust].
/** "When the adversary announces their combat card": a combatCard event by the other participant. */
const adversaryAnnounces = (ctx: Ctx) => {
  const d = ctx.g.duel, ev = ctx.ev;
  const who = ev?.data?.participant as CardInstance | undefined;
  return !!d && !!who && who.controller !== ctx.player && [d.challenger, d.target].some((c) => c.controller === ctx.player) && !ev?.data?.additional;
};
register("Mireli's Revision", {
  abilities: [
    {
      type: 'reaction', zone: 'hand', performer: 'none', label: 'discard their combat card: they gamble one for free instead', on: { event: 'combatCard', moment: 'after' },
      when: (ctx) => adversaryAnnounces(ctx) && !!ctx.ev?.data?.card,
      *effect(ctx) {
        const g = ctx.g, d = g.duel!, data = ctx.ev!.data as { participant: CardInstance; card: CardInstance | null };
        if (data.card) { g.discard(data.card); g.addLog(`${data.card.def.name} is discarded.`); }
        data.card = yield* gamble(g, d, data.participant, { free: true });
      },
    },
    {
      type: 'maneuver', label: '+2 Parry, or wound the adversary (their next card −2 Thrust)',
      *effect(ctx) {
        const pick = yield* pickOption(ctx, "Mireli's Revision: choose one", [{ id: 'parry', label: '+2 Parry' }, { id: 'wound', label: 'Wound the adversary, −2 Thrust on their next card' }]);
        if (pick === 'parry') { boostPlayed(ctx, { parry: 2 }); return; }
        const { d, adv } = duelParts(ctx);
        if (!d || !adv) return;
        yield* wound(ctx.g, adv, 1, ctx, "Mireli's Revision");
        nextRoundMod(d, adv, { thrust: -2 });
      },
    },
  ],
});

// 17 · Raise the Stakes (Flourish, Aldana, Duress)
// Reaction: When the adversary announces their combat card • Add a threat to both participants.
// Maneuver: At the end of the round • Add a threat to both participants.
const threatToBoth = (g: Ctx['g']) => { const d = g.duel; if (d) for (const c of [d.challenger, d.target]) addThreat(g, d, c, 1); };
register('Raise the Stakes', {
  abilities: [
    {
      type: 'reaction', zone: 'hand', performer: 'none', label: 'add a threat to both participants', on: { event: 'combatCard', moment: 'after' },
      when: adversaryAnnounces, *effect(ctx) { threatToBoth(ctx.g); },
    },
    {
      type: 'maneuver', label: 'at the end of the round, add a threat to both participants',
      *effect(ctx) { ctx.g.duel?.atRoundEnd.push(function* (g) { threatToBoth(g); }); },
    },
  ],
});

// 16 · Defending Honor (Challenge, Provocation)
// Action: Target enemy character issues a [Com] challenge to one of your characters opposing them. (Their choice.)
register('Defending Honor', {
  abilities: [{
    type: 'action', performer: 'none', label: 'an enemy challenges one of your characters (their choice)',
    targets: { foe: target('target an enemy character opposed by one of yours', (ctx) => enemiesOf(ctx.g, ctx.player).filter((c) => opposing(ctx.g, c).some((x) => x.controller === ctx.player))) },
    *effect(ctx) {
      const foe = ctx.targets.foe as CardInstance;
      const mine = opposing(ctx.g, foe).filter((x) => x.controller === ctx.player);
      const who = yield* pickOne(ctx, mine, `Defending Honor: ${foe.def.name} challenges which character?`, { chooser: foe.controller! });
      if (who) yield* challenge(ctx.g, foe, who, 'combat', ctx);
    },
  }],
});

// 16 · Fight Through the Pain (Flourish, Relentless, Eisenfaust)
// Action: Target equipped character heals a wound.
// Maneuver: When your round ends, your participant heals a wound.
register('Fight Through the Pain', {
  abilities: [
    {
      type: 'action', performer: 'none', label: 'an equipped character heals a wound',
      targets: { who: target('target a wounded equipped character', (ctx) => allCharacters(ctx.g).filter((c) => c.wounds > 0 && c.attachments.some((a) => !a.faceDown))) },
      *effect(ctx) { yield* heal(ctx.g, ctx.targets.who, 1, ctx); },
    },
    {
      type: 'maneuver', label: 'when your round ends, your participant heals a wound',
      *effect(ctx) { const me = ctx.performer; if (me) ctx.g.duel?.atRoundEnd.push(function* (g) { yield* heal(g, me, 1, ctx); }); },
    },
  ],
});

// 16 · Legendary Reputation (Challenge, Glory, Honor)
// City Action: Your performer issues a [Com] challenge to target opposing character. Only Leaders can intervene.
register('Legendary Reputation', {
  abilities: [{
    type: 'action', city: true, label: 'issue a Combat challenge (only Leaders can intervene)', targets: { foe: opposingCharacter() },
    *effect(ctx) { yield* challenge(ctx.g, ctx.performer!, ctx.targets.foe, 'combat', ctx, { canIntervene: isLeader }); },
  }],
});

// 16 · Matushka's Command (Sorcery, Dar Matushki)
// Sorcerer Action: Move all engaged characters at your performer's location Home. Then, engage all of the remaining characters there.
register("Matushka's Command", {
  abilities: [{
    type: 'action', trait: 'Sorcerer', label: "send engaged characters here Home, engage the rest",
    when: (ctx) => !!cityOf(ctx),
    *effect(ctx) {
      const w = cityOf(ctx);
      if (!w) return;
      for (const c of charactersAt(ctx.g, w).filter((x) => x.engaged)) yield* sendHome(ctx, c);
      for (const c of charactersAt(ctx.g, w).filter((x) => !x.engaged)) yield* engage(ctx.g, c, ctx);
    },
  }],
});

// 16 · Porté Travel (Sorcery, Porté, Unique)
// Forced: When played during a duel and if you control a Sorcerer • Wound them. Move your participant to their location
// and discard all your threat. (Immediately after playing.)
// Sorcerer Action: Wound your performer • Move target character you control to your performer's location. Repeatable.
register('Porté Travel', {
  abilities: [
    {
      type: 'forced', performer: 'none', label: 'wound your Sorcerer, your participant joins them and discards their threat', on: { event: 'combatCard', moment: 'after' },
      when: (ctx) => ctx.ev?.card === ctx.self && ctx.g.charactersOf(ctx.player).some((c) => hasTrait(c, 'Sorcerer')),
      *effect(ctx) {
        const g = ctx.g, d = g.duel, me = ctx.ev!.data!.participant as CardInstance;
        const sorc = yield* pickOne(ctx, g.charactersOf(ctx.player).filter((c) => hasTrait(c, 'Sorcerer')), 'Porté Travel: which Sorcerer?');
        if (!sorc || !d) return;
        yield* wound(g, sorc, 1, ctx, 'Porté Travel');
        const w = g.whereIs(sorc);
        if (w && w !== g.whereIs(me)) yield* move(g, me, w, ctx);
        d.pools[me.uuid] = 0;
        g.addLog(`${me.def.name} discards all their threat.`);
      },
    },
    {
      type: 'action', trait: 'Sorcerer', repeatable: true, label: "move a character you control to your performer's location (Repeatable)",
      costs: [woundPerformer],
      targets: { who: target('target a character you control', (ctx) => ctx.g.charactersOf(ctx.player).filter((c) => c !== ctx.performer && ctx.g.whereIs(c) !== ctx.g.whereIs(ctx.performer!))) },
      *effect(ctx) { const w = ctx.performer && ctx.g.whereIs(ctx.performer); if (w) yield* move(ctx.g, ctx.targets.who, w, ctx); },
    },
  ],
});

// 15 · Gallant Deeds (Heroic, Honor)
// City Action: Target an opposing engaged character • That character and your performer both en garde.
register('Gallant Deeds', {
  abilities: [{
    type: 'action', city: true, label: 'en garde an opposing engaged character and your performer',
    targets: { foe: opposingCharacter((_ctx, c) => c.engaged, 'target an opposing engaged character') },
    *effect(ctx) { yield* enGarde(ctx.g, ctx.targets.foe, ctx); yield* enGarde(ctx.g, ctx.performer!, ctx); },
  }],
});

// 15 · Hexenjagd (Hunt, Zeal)
// Forced: When your round ends • Move your participant Home engaged unless the adversary is a Sorcerer.
// Reaction: When a Sorcerer ability targets a card • Wound your performer at that location and cancel the effects.
register('Hexenjagd', {
  abilities: [
    {
      type: 'forced', performer: 'none', label: 'move your participant Home engaged (unless the adversary is a Sorcerer)', on: { event: 'roundEnd', moment: 'after' },
      when: (ctx) => ctx.g.duel?.played?.uuid === ctx.self.uuid && ctx.ev?.card?.controller === ctx.self.controller,
      *effect(ctx) {
        const d = ctx.g.duel, me = ctx.ev!.card!;
        if (d && hasTrait(adversaryOf(d, me), 'Sorcerer')) return;
        if (ctx.g.whereIs(me) && (yield* move(ctx.g, me, 'home', ctx))) yield* engage(ctx.g, me, ctx);
      },
    },
    {
      type: 'reaction', zone: 'hand', label: "cancel a Sorcerer ability's effects (wound your performer there)", on: { event: 'target', moment: 'after' },
      when: (ctx) => {
        const src = ctx.ev?.source, t = ctx.ev?.card;
        return !!src && !!t && src.ability.trait === 'Sorcerer' && !src.cancelled && !!ctx.performer && ctx.g.whereIs(ctx.performer) === ctx.g.whereIs(t);
      },
      costs: [woundPerformer],
      *effect(ctx) { ctx.ev!.source!.cancelled = true; },
    },
  ],
});

// 15 · Master of Valroux Style (Flourish, Valroux)
// While the adversary is engaged, this card has -1 cost.
// Duelist Maneuver: +1 [Riposte] and draw a card. During the adversary's next round, their combat card gains +1 [Thrust].
register('Master of Valroux Style', {
  abilities: [{
    type: 'maneuver', trait: 'Duelist', label: "+1 Riposte and draw a card (the adversary's next card gains +1 Thrust)",
    costMod: (ctx) => (adversary(ctx)?.engaged ? -1 : 0),
    *effect(ctx) {
      boostPlayed(ctx, { riposte: 1 });
      yield* draw(ctx.g, ctx.player, 1, ctx);
      const { d, adv } = duelParts(ctx);
      if (d && adv) nextRoundMod(d, adv, { thrust: 1 });
    },
  }],
});

// 15 · Roll the Bones (Flourish, Cheating) — SailsDB shorthand.
// Maneuver: Gamble for free (+1 card if Scoundrel) and choose one. Add its combat values to this instead, sink all gambled cards.
// Ruling: sink all unused cards (docs/rulings.md).
register('Roll the Bones', {
  manual: SHORTHAND,
  abilities: [{
    type: 'maneuver', label: 'gamble for free and add one card\'s values to this card',
    *effect(ctx) {
      const g = ctx.g, me = ctx.performer, p = g.player(ctx.player)!;
      if (!me || !g.duel?.played) return;
      const n = 2 + (hasTrait(me, 'Scoundrel') ? 1 : 0);
      if (p.zones.factionDeck.length < n) g.reshuffleDiscard(p);
      const top = p.zones.factionDeck.slice(0, n);
      if (!top.length) return;
      const pick = yield* pickOne(ctx, top, 'Roll the Bones: add which card\'s combat values?', { reveal: true });
      for (const c of top) sink(g, c);
      if (!pick) return;
      const v = combatValues(pick.def);
      boostPlayed(ctx, { riposte: v.riposte, parry: v.parry, thrust: v.thrust });
      g.addLog(`Roll the Bones adds ${pick.def.name}'s values; the revealed cards sink.`);
    },
  }],
});

// 15 · Siesta (Rest, Recuperation)
// City Action: Move your performer Home engaged. Then, they heal a wound.
register('Siesta', {
  abilities: [{
    type: 'action', city: true, label: 'move your performer Home engaged, then they heal a wound',
    *effect(ctx) {
      const me = ctx.performer!;
      if (yield* sendHome(ctx, me)) yield* engage(ctx.g, me, ctx);
      yield* heal(ctx.g, me, 1, ctx);
    },
  }],
});

// 14 · Matushka's Efficiency (Sorcery, Dar Matushki)
// Sorcerer Action: You may engage your performer. If you do, ignore all costs • Move target character you control from this
// location to any other one.
// Sorcerer Maneuver: Move both participants to an adjacent location. (The duel continues.)
register("Matushka's Efficiency", {
  abilities: [
    {
      type: 'action', trait: 'Sorcerer', label: "move one of your characters from your performer's location to any other", waiver: engagePerformer,
      targets: { who: target('target a character you control at this location', (ctx) => ctx.g.charactersOf(ctx.player).filter((c) => ctx.g.whereIs(c) === ctx.g.whereIs(ctx.performer!))) },
      *effect(ctx) {
        const c = ctx.targets.who as CardInstance, from = ctx.g.whereIs(c);
        const to = yield* pickLocation(ctx, [...cityLocations(ctx.g), 'home'].filter((l) => l !== from) as Where[], `Matushka's Efficiency: move ${c.def.name} where?`);
        if (to) yield* move(ctx.g, c, to, ctx);
      },
    },
    {
      type: 'maneuver', trait: 'Sorcerer', label: 'move both participants to an adjacent location',
      *effect(ctx) {
        const { me, adv } = duelParts(ctx), w = cityOf(ctx);
        if (!me || !adv || !w) return;
        const to = yield* pickLocation(ctx, adjacentCity(w), "Matushka's Efficiency: move both participants where?");
        if (!to) return;
        yield* move(ctx.g, me, to, ctx);
        if (ctx.g.whereIs(adv) === w) yield* move(ctx.g, adv, to, ctx);
      },
    },
  ],
});

// 14 · Objection! (Bureaucracy, Cunning)
// Reaction: When a pressure succeeds with a difference of 1 or less • The pressure fails instead.
register('Objection!', {
  abilities: [{
    type: 'reaction', zone: 'hand', performer: 'none', label: 'the pressure fails instead', on: { event: 'pressure', moment: 'after' },
    when: (ctx) => { const d = ctx.ev?.data as { success?: boolean; mine?: number; best?: number } | undefined; return !!d?.success && (d.mine ?? 0) - (d.best ?? 0) <= 1; },
    *effect(ctx) { (ctx.ev!.data as { success: boolean }).success = false; ctx.g.addLog('Objection! The pressure fails instead.'); },
  }],
});

// 14 · Strength of Ten (Flourish, Relentless, Unique)
// Action: Spend a Renown • Take two more actions. Send this card to The Locker.
// Maneuver: Gain +X[Thrust] where X is equal to your participant's base [Combat]. Send this card to The Locker.
register('Strength of Ten', {
  abilities: [
    {
      type: 'action', performer: 'none', label: 'spend a Renown: take two more actions', costs: [spendRenown],
      *effect(ctx) { ctx.data.afterwards = 'locker'; grantActions(ctx.g, ctx.player, 2); ctx.g.addLog(`${ctx.g.player(ctx.player)!.name} will take two more actions.`); },
    },
    {
      type: 'maneuver', label: '+X Thrust (base Combat), then this card goes to The Locker',
      *effect(ctx) {
        if (ctx.performer) boostPlayed(ctx, { thrust: baseStat(ctx.performer, 'combat') });
        ctx.g.toLocker(ctx.self); ctx.g.addLog('Strength of Ten goes to The Locker.');
      },
    },
  ],
});

// 14 · Tending the Wounded (Faith, Penance)
// Action: Discard any number of cards • Target non-Leader character you control heals a wound for each card discarded this way.
register('Tending the Wounded', {
  abilities: [{
    type: 'action', performer: 'none', label: 'discard cards: one of your non-Leaders heals a wound per card',
    targets: { who: target('target a wounded non-Leader character you control', (ctx) => ctx.g.charactersOf(ctx.player).filter((c) => !isLeader(c) && c.wounds > 0)) },
    costs: [{
      label: 'Discard any number of cards', can: () => true,
      *pay(ctx) {
        const hand = ctx.g.player(ctx.player)!.zones.hand;
        const ids = yield* pickCards(ctx.g, ctx.player, 'Tending the Wounded: discard any number of cards', hand.map((c) => c.uuid), { min: 0, max: hand.length, optional: true, okLabel: 'Discard' });
        const cards = hand.filter((c) => ids.includes(c.uuid));
        for (const c of cards) ctx.g.discard(c);
        if (cards.length) ctx.g.addLog(`${ctx.g.player(ctx.player)!.name} discards ${cards.map((c) => c.def.name).join(', ')}.`);
        ctx.data.discarded = cards.length;
        return true;
      },
    }],
    *effect(ctx) { yield* heal(ctx.g, ctx.targets.who, ctx.data.discarded ?? 0, ctx); },
  }],
});

// 14 · Valiant Spirit (Flourish, Duty)
// Action: En garde your non-Mercenary performer.
// Maneuver: En garde your non-Mercenary participant.
register('Valiant Spirit', {
  abilities: [
    { type: 'action', label: 'en garde your non-Mercenary performer', when: (ctx) => !!ctx.performer?.engaged && !isMercenary(ctx.performer), *effect(ctx) { yield* enGarde(ctx.g, ctx.performer!, ctx); } },
    { type: 'maneuver', label: 'en garde your non-Mercenary participant', when: (ctx) => !!ctx.performer && !isMercenary(ctx.performer), *effect(ctx) { yield* enGarde(ctx.g, ctx.performer!, ctx); } },
  ],
});

// 13 · Move Along (Challenge, Provocation)
// City Action: Your performer issues a [Com] challenge to target opposing character. They may move Home engaged. If they do, cancel the challenge.
register('Move Along', {
  abilities: [{
    type: 'action', city: true, label: 'issue a Combat challenge (they may go Home engaged instead)', targets: { foe: opposingCharacter() },
    *effect(ctx) {
      yield* challenge(ctx.g, ctx.performer!, ctx.targets.foe, 'combat', ctx, {
        *beforeResponse(d: Duel) {
          const t = d.target;
          const go = yield* confirm(ctx.g, t.controller!, `Move Along: move ${t.def.name} Home engaged to cancel the challenge?`, undefined, 'Go Home', 'Stay');
          if (!go || !(yield* sendHome(ctx, t))) return false;
          yield* engage(ctx.g, t, ctx);
          return true;
        },
      });
    },
  }],
});

// 13 · Pull the Strand (Sorcery, Sorte, Unique)
// Sorcerer Strega Action: Engage your opposed performer • Pressure their location with [Inf]. Target opposing character adds to
// your total instead. If successful, claim the location.
register('Pull the Strand', {
  abilities: [{
    type: 'action', trait: 'Sorcerer', label: 'pressure with Influence; an opposing character counts for you', costs: [engagePerformer],
    when: (ctx) => hasTrait(ctx.performer!, 'Strega') && opposing(ctx.g, ctx.performer).length > 0,
    targets: { foe: opposingCharacter() },
    *effect(ctx) {
      const foe = ctx.targets.foe as CardInstance;
      yield* pressureAndClaim(ctx, 'influence', cityOf(ctx), { countFor: (c) => (c === foe ? ctx.player : null) });
    },
  }],
});

// 12 · Curious (Hubris, Flourish)
// Action: Wound your performer • Move them to an adjacent location controlled by an opponent.
// Gambling Maneuver: Wound your participant • +2 [Riposte].
const opponentControls = (ctx: Ctx, l: LocationId) => { const c = ctx.g.location(l)!.controller; return !!c && c !== ctx.player; };
register('Curious', {
  abilities: [
    {
      type: 'action', label: 'move your performer to an adjacent location an opponent controls', costs: [woundPerformer],
      when: (ctx) => adjacentCity(ctx.g.whereIs(ctx.performer!)).some((l) => l !== ctx.g.whereIs(ctx.performer!) && opponentControls(ctx, l)),
      *effect(ctx) {
        const w = ctx.g.whereIs(ctx.performer!);
        const to = yield* pickLocation(ctx, adjacentCity(w).filter((l) => l !== w && opponentControls(ctx, l)), 'Curious: move where?');
        if (to) yield* move(ctx.g, ctx.performer!, to, ctx);
      },
    },
    { type: 'maneuver', gambling: true, label: 'wound your participant: +2 Riposte', costs: [woundPerformer], *effect(ctx) { boostPlayed(ctx, { riposte: 2 }); } },
  ],
});

// 12 · For the Family (Glory, Zeal)
// Red Hand City Action: Destroy your performer • Engage target character at that location. If they are already engaged, send them Home instead.
register('For the Family', {
  abilities: [{
    type: 'action', city: true, trait: 'Red Hand', label: 'destroy your performer: engage a character there (or send them Home)',
    targets: { who: target('target a character at that location', (ctx) => charactersAt(ctx.g, cityOf(ctx)).filter((c) => c !== ctx.performer)) },
    costs: [{ label: 'Destroy your performer', can: (ctx) => !!ctx.performer, *pay(ctx) { return yield* destroy(ctx.g, ctx.performer!, ctx); } }],
    *effect(ctx) {
      const c = ctx.targets.who as CardInstance;
      if (!ctx.g.whereIs(c)) return;
      if (c.engaged) yield* sendHome(ctx, c); else yield* engage(ctx.g, c, ctx);
    },
  }],
});

// 12 · Hop on Board (Relentless, Ad Hoc, Flourish)
// Maneuver: Swap your participant with your other character at this location.
// Gambling Maneuver: Swap your participant with your other character at this location. Then +1[rip].
const swapOptions = (ctx: Ctx) => mineAt(ctx.g, ctx.player, cityOf(ctx)).filter((c) => c !== ctx.performer);
function* hopOnBoard(ctx: Ctx) {
  const { d, me } = duelParts(ctx);
  const inc = yield* pickOne(ctx, swapOptions(ctx), 'Hop on Board: swap in which character?');
  if (d && me && inc) swapParticipant(ctx.g, d, me, inc);
}
register('Hop on Board', {
  abilities: [
    { type: 'maneuver', label: 'swap your participant with another of your characters here', when: (ctx) => swapOptions(ctx).length > 0, *effect(ctx) { yield* hopOnBoard(ctx); } },
    { type: 'maneuver', gambling: true, label: 'swap your participant, then +1 Riposte', when: (ctx) => swapOptions(ctx).length > 0, *effect(ctx) { yield* hopOnBoard(ctx); boostPlayed(ctx, { riposte: 1 }); } },
  ],
});

// 12 · Iron and Velvet (Challenge, Kulachniy Boi)
// City Action: Your unequipped performer issues a [Com] challenge to target opposing character.
// Maneuver: Wound each participant equipped with an attachment.
register('Iron and Velvet', {
  abilities: [
    {
      type: 'action', city: true, label: 'your unequipped performer issues a Combat challenge', when: (ctx) => !ctx.performer!.attachments.some((a) => !a.faceDown),
      targets: { foe: opposingCharacter() },
      *effect(ctx) { yield* challenge(ctx.g, ctx.performer!, ctx.targets.foe, 'combat', ctx); },
    },
    {
      type: 'maneuver', label: 'wound each participant equipped with an attachment',
      *effect(ctx) { const d = ctx.g.duel; if (d) for (const c of [d.challenger, d.target]) if (c.attachments.some((a) => !a.faceDown)) yield* wound(ctx.g, c, 1, ctx, 'Iron and Velvet'); },
    },
  ],
});

// 12 · Predatory Pursuit (Hunt, Relentless)
// City Reaction: After an enemy character moved from this location to a different City location • Move your performer from this
// location to their new one and wound the enemy character.
register('Predatory Pursuit', {
  abilities: [{
    type: 'reaction', zone: 'hand', city: true, label: 'follow them and wound them', on: { event: 'move', moment: 'after' },
    when: (ctx) => {
      const ev = ctx.ev, c = ev?.card;
      return !!c && c.controller !== ctx.player && !!ev.from && ev.from !== 'home' && !!ev.to && ev.to !== 'home' && ev.to !== ev.from
        && !!ctx.performer && ctx.g.whereIs(ctx.performer) === ev.from;
    },
    *effect(ctx) {
      const c = ctx.ev!.card!, to = ctx.g.whereIs(c);
      if (!to || to === 'home') return;
      yield* move(ctx.g, ctx.performer!, to, ctx);
      yield* wound(ctx.g, c, 1, ctx, 'Predatory Pursuit');
    },
  }],
});

// 12 · Robbery (Flourish, Crime, Theft) — SailsDB shorthand.
// Pirate City Action: Pay all costs to equip from opponent's discard to your Pirate.
// Pirate Maneuver: Pay all costs to equip from adversary or opponent's discard to your participant.
const opponentsDiscardAttachments = (ctx: Ctx) => ctx.g.players.filter((p) => p.id !== ctx.player).flatMap((p) => p.zones.discard).filter((c) => c.def.type === 'attachment');
/** "Equip it to your performer, paying all costs" (Robbery, Liberating Goods, A Fine Addition…). True if equipped. */
function* payAndEquip(ctx: Ctx, att: CardInstance, host: CardInstance): Proc<boolean> {
  const cost = costOf(ctx.g, att, ctx.player);
  if (!canAfford(ctx.g, ctx.player, cost, { exclude: att })) { ctx.g.addLog(`${ctx.g.player(ctx.player)!.name} cannot pay ${cost} for ${att.def.name}.`); return false; }
  if (!(yield* payWealth(ctx.g, ctx.player, cost, att.def.name, { exclude: att, card: att, cancellable: false }))) return false;
  return yield* equip(ctx.g, host, att, ctx.player, ctx);
}
register('Robbery', {
  manual: SHORTHAND,
  abilities: [
    {
      type: 'action', city: true, trait: 'Pirate', label: "equip an attachment from an opponent's discard pile, paying its cost",
      targets: { att: target("target an attachment in an opponent's discard pile", (ctx) => opponentsDiscardAttachments(ctx).filter((a) => canAfford(ctx.g, ctx.player, costOf(ctx.g, a, ctx.player), { exclude: ctx.self }))) },
      *effect(ctx) { yield* payAndEquip(ctx, ctx.targets.att, ctx.performer!); },
    },
    {
      type: 'maneuver', trait: 'Pirate', label: "equip an attachment from the adversary or an opponent's discard pile, paying its cost",
      *effect(ctx) {
        const adv = adversary(ctx);
        const options = [...opponentsDiscardAttachments(ctx), ...(adv?.attachments.filter((a) => !a.faceDown) ?? [])];
        const att = yield* pickOne(ctx, options, 'Robbery: equip which attachment?', { optional: true, reveal: true });
        if (att && ctx.performer) yield* payAndEquip(ctx, att, ctx.performer);
      },
    },
  ],
});

// 12 · Subtle (Sorcery, Sorte, Virtue, Cunning)
// Sorcerer Strega Reaction: When your performer intervenes • The challenge becomes an [Inf] challenge.
// (Use [Inf] for restricted hostilities, including all current threat.)
register('Subtle', {
  abilities: [{
    type: 'reaction', zone: 'hand', trait: 'Sorcerer', label: 'the challenge becomes an Influence challenge', on: { event: 'intervene', moment: 'after' },
    when: (ctx) => ctx.ev?.card === ctx.performer && hasTrait(ctx.performer!, 'Strega') && !!ctx.g.duel,
    *effect(ctx) { setDuelStat(ctx.g, ctx.g.duel!, 'influence'); },
  }],
});

// 12 · Unfortunate (Hubris)
// Forced: When your round ends • Equip this card to the adversary from your dueling line.
// The equipped character has -1[Fin] and gains "Action: Discard two cards • Destroy this card."
register('Unfortunate', {
  constant: (g, self) => { const h = hostOf(g, self); return h ? [{ kind: 'stat', stat: 'finesse', n: -1, applies: (c) => c === h }] : []; },
  abilities: [
    {
      type: 'forced', performer: 'none', zone: 'any', label: 'equip this card to the adversary', on: { event: 'roundEnd', moment: 'after' },
      when: (ctx) => {
        const d = ctx.g.duel;
        return !!d && ctx.g.player(ctx.self.owner)!.zones.duelingLine.includes(ctx.self) && ctx.ev?.card?.controller === ctx.self.owner;
      },
      *effect(ctx) {
        const d = ctx.g.duel!, adv = adversaryOf(d, ctx.ev!.card!);
        if (ctx.g.whereIs(adv)) yield* equip(ctx.g, adv, ctx.self, ctx.player, ctx);
      },
    },
    { type: 'action', performer: 'equipped', label: 'discard two cards: destroy Unfortunate', costs: [discardCards(2)], *effect(ctx) { yield* destroy(ctx.g, ctx.self, ctx); } },
  ],
});

// 12 · Unyielding Loyalty (Camaraderie, Zeal)
// Reaction: When one or more of your cards is targeted, destroy your Red Hand or discard a Thug from your hand • Cancel the effects.
const redHandsOf = (ctx: Ctx) => ctx.g.charactersOf(ctx.player).filter((c) => hasTrait(c, 'Red Hand'));
const thugsInHand = (ctx: Ctx) => ctx.g.player(ctx.player)!.zones.hand.filter((c) => c !== ctx.self && isThug(c));
register('Unyielding Loyalty', {
  abilities: [{
    type: 'reaction', zone: 'hand', performer: 'none', label: 'cancel the effects', on: { event: 'target', moment: 'after' },
    when: (ctx) => ctx.ev?.card?.controller === ctx.player && !!ctx.ev.source && !ctx.ev.source.cancelled && ctx.ev.source.player !== ctx.player,
    costs: [{
      label: 'Destroy your Red Hand or discard a Thug from your hand', can: (ctx) => redHandsOf(ctx).length + thugsInHand(ctx).length > 0,
      *pay(ctx) {
        const c = yield* pickOne(ctx, [...redHandsOf(ctx), ...thugsInHand(ctx)], 'Unyielding Loyalty: destroy a Red Hand, or discard a Thug from hand', { reveal: true });
        if (!c) return false;
        if (ctx.g.whereIs(c)) return yield* destroy(ctx.g, c, ctx);
        yield* discardFromHand(ctx.g, ctx.player, 1, ctx, { filter: (x) => x === c });
        return true;
      },
    }],
    *effect(ctx) { ctx.ev!.source!.cancelled = true; },
  }],
});

// 12 · Wily (Virtue, Flourish)
// If this card was gambled, it has -1 cost.
// Scoundrel Maneuver: Move all threat from your participant to the adversary.
register('Wily', {
  costMod: (g, self) => (g.duel?.gambled.includes(self.uuid) ? -1 : 0),
  abilities: [{
    type: 'maneuver', trait: 'Scoundrel', label: 'move all your threat to the adversary',
    *effect(ctx) {
      const { d, me, adv } = duelParts(ctx);
      if (!d || !me || !adv || !ctx.g.whereIs(adv)) return;
      const n = d.pools[me.uuid] ?? 0;
      d.pools[me.uuid] = 0; d.pools[adv.uuid] = (d.pools[adv.uuid] ?? 0) + n;
      ctx.g.addLog(`Wily: ${n} threat moves from ${me.def.name} to ${adv.def.name}.`);
    },
  }],
});

// 12 · Wrath of the Don (Demoralize, Duress, Zeal)
// City Action: Wound your performer • Target opposing en garde character may engage. If they do not, en garde your performer.
register('Wrath of the Don', {
  abilities: [{
    type: 'action', city: true, label: 'an opposing character may engage, or your performer en gardes', costs: [woundPerformer],
    targets: { foe: opposingCharacter((_ctx, c) => !c.engaged, 'target an opposing en garde character') },
    *effect(ctx) { if (!(yield* mayEngage(ctx, ctx.targets.foe, `${ctx.performer!.def.name} en gardes`)) && ctx.g.whereIs(ctx.performer!)) yield* enGarde(ctx.g, ctx.performer!, ctx); },
  }],
});

// 11 · Confusion (Hubris, Duress)
// City Reaction: After an opponent passes • They must move an en garde character from their Home to a City location.
register('Confusion', {
  abilities: [{
    type: 'reaction', zone: 'hand', city: true, label: 'they must move an en garde character from Home into the City', on: { event: 'pass', moment: 'after' },
    when: (ctx) => !!ctx.ev?.player && ctx.ev.player !== ctx.player && ctx.g.player(ctx.ev.player)!.zones.home.some((c) => isCharacter(c) && !c.engaged && !c.faceDown),
    *effect(ctx) {
      const them = ctx.ev!.player!, g = ctx.g;
      const c = yield* pickOne(ctx, g.player(them)!.zones.home.filter((x) => isCharacter(x) && !x.engaged && !x.faceDown), 'Confusion: move which character into the City?', { chooser: them });
      if (!c) return;
      const to = yield* pickLocation({ ...ctx, player: them }, cityLocations(g), `Confusion: move ${c.def.name} where?`);
      if (to) yield* move(g, c, to, ctx);
    },
  }],
});

// 11 · Follow the Thread (Flourish, Sorcery, Sorte)
// Sorcerer Strega Action: Move your performer to an adjacent location where there is an enemy character or an available Mercenary.
// Strega Maneuver: -1[Thrust] • Wound the adversary.
const followable = (ctx: Ctx) => {
  const w = ctx.g.whereIs(ctx.performer!);
  return adjacentCity(w).filter((l) => l !== w && (charactersAt(ctx.g, l).some((c) => c.controller !== ctx.player)
    || ctx.g.location(l)!.cards.some((c) => c.owner === null && c.controller === null && isMercenary(c))));
};
register('Follow the Thread', {
  abilities: [
    {
      type: 'action', trait: 'Sorcerer', label: 'move to an adjacent location with an enemy or an available Mercenary',
      when: (ctx) => hasTrait(ctx.performer!, 'Strega') && followable(ctx).length > 0,
      *effect(ctx) { const to = yield* pickLocation(ctx, followable(ctx), 'Follow the Thread: move where?'); if (to) yield* move(ctx.g, ctx.performer!, to, ctx); },
    },
    {
      type: 'maneuver', trait: 'Strega', label: '−1 Thrust: wound the adversary',
      costs: [{ label: '−1 Thrust', can: (ctx) => (ctx.g.duel?.played?.thrust ?? 0) >= 1, *pay(ctx) { boostPlayed(ctx, { thrust: -1 }); return true; } }],
      *effect(ctx) { yield* woundAdversary(ctx); },
    },
  ],
});

// 11 · Gold or Steel (Flourish, Crime, Theft)
// Pirate Maneuver: If your participant has more [Com] than the adversary • Draw a card unless the adversary suffers a wound.
// Duelist Maneuver: If your participant has more [Fin] than the adversary • Draw a card unless the adversary suffers a wound.
function* drawUnlessWound(ctx: Ctx) {
  const adv = adversary(ctx);
  if (adv?.controller && ctx.g.whereIs(adv)) {
    const pick = yield* pickOption(ctx, `${ctx.self.def.name}: ${adv.def.name} suffers a wound, or ${ctx.g.player(ctx.player)!.name} draws a card`,
      [{ id: 'wound', label: `${adv.def.name} suffers a wound` }, { id: 'draw', label: 'Let them draw a card' }], adv.controller);
    if (pick === 'wound') { yield* wound(ctx.g, adv, 1, ctx, ctx.self.def.name); return; }
  }
  yield* draw(ctx.g, ctx.player, 1, ctx);
}
register('Gold or Steel', {
  abilities: [
    { type: 'maneuver', trait: 'Pirate', label: 'draw a card unless the adversary takes a wound (more Combat)', when: (ctx) => more(ctx, 'combat'), *effect(ctx) { yield* drawUnlessWound(ctx); } },
    { type: 'maneuver', trait: 'Duelist', label: 'draw a card unless the adversary takes a wound (more Finesse)', when: (ctx) => more(ctx, 'finesse'), *effect(ctx) { yield* drawUnlessWound(ctx); } },
  ],
});

// 11 · Leverage (Bureaucracy, Villainous)
// This card has -1 cost if your Leader is a Villain or Pirate.
// City Action: If this location is controlled by an opponent • Engage an opposing character.
register('Leverage', {
  costMod: (g, _self, player) => (isA(g.leaderOf(player), 'Villain', 'Pirate') ? -1 : 0),
  abilities: [{
    type: 'action', city: true, label: 'engage an opposing character (location an opponent controls)',
    when: (ctx) => { const w = cityOf(ctx); return !!w && opponentControls(ctx, w) && opposing(ctx.g, ctx.performer).some((c) => !c.engaged); },
    *effect(ctx) { const c = yield* pickOne(ctx, opposing(ctx.g, ctx.performer).filter((x) => !x.engaged), 'Leverage: engage which character?'); if (c) yield* engage(ctx.g, c, ctx); },
  }],
});

// 11 · Matushka's Sight (Sorcery, Dar Matushki)
// Sorcerer Action: Look at the top five cards of any deck. You may discard any number of them up to your performer's [Inf].
// Replace the rest in any order. You may engage your performer. If you do, draw a card.
register("Matushka's Sight", {
  abilities: [{
    type: 'action', trait: 'Sorcerer', label: 'look at the top five cards of a deck, discard some, maybe draw',
    *effect(ctx) {
      const g = ctx.g;
      const owner = g.players.length === 1 ? ctx.player : yield* pickOption(ctx, "Matushka's Sight: look at whose deck?", g.players.map((p) => ({ id: p.id, label: p.id === ctx.player ? 'Your deck' : `${p.name}'s deck` })));
      yield* lookSinkReorder(ctx, owner, 5, { discardInstead: true, maxSink: stat(ctx.performer!, 'influence') });
      const me = ctx.performer!;
      if (!me.engaged && g.whereIs(me) && (yield* confirm(g, ctx.player, `Matushka's Sight: engage ${me.def.name} to draw a card?`)) && (yield* engage(g, me, ctx))) yield* draw(g, ctx.player, 1, ctx);
    },
  }],
});

// 11 · Valroux Exemplar (Valroux, Flourish, Demoralize)
// If your participant has more [Fin] than the adversary, this card has -1 cost.
// Duelist Maneuver: +1[Riposte] for each other card in your dueling line. If you have three or more other cards in your dueling
// line, the adversary discards a card.
register('Valroux Exemplar', {
  abilities: [{
    type: 'maneuver', trait: 'Duelist', label: '+1 Riposte per other card in your dueling line (3+: the adversary discards)',
    costMod: (ctx) => (more(ctx, 'finesse') ? -1 : 0),
    *effect(ctx) {
      const n = otherLineCards(ctx);
      boostPlayed(ctx, { riposte: n });
      if (n >= 3) yield* adversaryDiscards(ctx);
    },
  }],
});

// 11 · You're Embarrassing Yourself (Flourish, Demoralize, Valroux)
// Reaction: When a challenge is issued by an opposing Mercenary • Cancel it.
// Maneuver: If the adversary is a Mercenary • +1 [Riposte].
register("You're Embarrassing Yourself", {
  abilities: [
    {
      type: 'reaction', zone: 'hand', performer: 'none', label: 'cancel the challenge', on: { event: 'challenge', moment: 'before' },
      when: (ctx) => {
        const ch = ctx.ev?.data?.challenger as CardInstance | undefined;
        return !!ch && isMercenary(ch) && ch.controller !== ctx.player && ctx.ev?.card?.controller === ctx.player && !ctx.ev.cancelled;
      },
      *effect(ctx) { ctx.ev!.cancelled = true; ctx.g.addLog('The challenge is cancelled.'); },
    },
    plus('+1 Riposte (the adversary is a Mercenary)', { riposte: 1 }, { when: (ctx) => isMercenary(adversary(ctx) ?? ctx.self) && !!adversary(ctx) }),
  ],
});

// 10 · A New Strategy (Logistics, Savvy)
// Action: Spend a Renown • Draw two cards. Send this card to The Locker.
register('A New Strategy', {
  abilities: [{
    type: 'action', performer: 'none', label: 'spend a Renown: draw two cards', costs: [spendRenown],
    *effect(ctx) { ctx.data.afterwards = 'locker'; yield* draw(ctx.g, ctx.player, 2, ctx); },
  }],
});

// 10 · Fate's Kiss (Sorcery, Sorte)
// Sorcerer Strega Action: Choose a risk from your discard pile and place it face-down under target opposing character •
// When that character is destroyed, put that risk into your hand.
register("Fate's Kiss", {
  abilities: [{
    type: 'action', trait: 'Sorcerer', label: 'place a risk from your discard pile under an opposing character',
    when: (ctx) => hasTrait(ctx.performer!, 'Strega') && ctx.g.player(ctx.player)!.zones.discard.some((c) => c.def.type === 'risk'),
    targets: { foe: opposingCharacter() },
    *effect(ctx) {
      const g = ctx.g, foe = ctx.targets.foe as CardInstance;
      const r = yield* pickOne(ctx, g.player(ctx.player)!.zones.discard.filter((c) => c.def.type === 'risk'), "Fate's Kiss: choose a risk from your discard pile", { reveal: true });
      if (!r || !g.whereIs(foe)) return;
      // Kept facedown under the character, like an attachment nobody can see or use.
      g.detach(r); r.faceDown = true; foe.attachments.push(r);
      g.addLog(`A facedown card is placed under ${foe.def.name}.`);
      later(g, {
        label: `Fate's Kiss: ${g.player(ctx.player)!.name} takes the hidden risk back`, player: ctx.player,
        on: { event: 'destroy', moment: 'before' }, when: (ev) => ev.card === foe && foe.attachments.includes(r),
        *effect() { g.detach(r); r.faceDown = false; g.player(r.owner)!.zones.hand.push(r); },
      });
    },
  }],
});

// 10 · Justice Served Cold (Flourish, Heroic, Challenge)
// City Action: Your performer issues a [com] challenge to target opposing Mercenary or Thug.
// Maneuver: If the adversary is a Mercenary or Thug • +1[Riposte].
const mercOrThug = (c: CardInstance | null) => !!c && (isMercenary(c) || isThug(c));
register('Justice Served Cold', {
  abilities: [
    {
      type: 'action', city: true, label: 'issue a Combat challenge to a Mercenary or Thug',
      targets: { foe: opposingCharacter((_ctx, c) => mercOrThug(c), 'target an opposing Mercenary or Thug') },
      *effect(ctx) { yield* challenge(ctx.g, ctx.performer!, ctx.targets.foe, 'combat', ctx); },
    },
    plus('+1 Riposte (the adversary is a Mercenary or Thug)', { riposte: 1 }, { when: (ctx) => mercOrThug(adversary(ctx)) }),
  ],
});

// 10 · Murder (Flourish, Villainous, Crime)
// Thug Maneuver: Wound adversary. Duelist Maneuver: Wound adversary. Spy Maneuver: Wound adversary.
register('Murder', {
  abilities: ['Thug', 'Duelist', 'Spy'].map((t): Ability => ({ type: 'maneuver', trait: t, label: `wound the adversary (${t})`, *effect(ctx) { yield* woundAdversary(ctx); } })),
});

// 10 · Twist of the Arcana (Sorcery, Sorte)
// Sorcerer Strega City Action: Target two of your characters at your performer's location • Move up to two wounds between them.
register('Twist of the Arcana', {
  abilities: [{
    type: 'action', city: true, trait: 'Sorcerer', label: 'move up to two wounds between two of your characters here',
    when: (ctx) => hasTrait(ctx.performer!, 'Strega') && mineAt(ctx.g, ctx.player, cityOf(ctx)).length >= 2 && mineAt(ctx.g, ctx.player, cityOf(ctx)).some((c) => c.wounds > 0),
    *effect(ctx) {
      const g = ctx.g, mine = mineAt(g, ctx.player, cityOf(ctx));
      const from = yield* pickOne(ctx, mine.filter((c) => c.wounds > 0), 'Twist of the Arcana: move wounds FROM which character?');
      const to = from && (yield* pickOne(ctx, mine.filter((c) => c !== from), `Twist of the Arcana: move them TO which character?`));
      if (!from || !to) return;
      const n = Number(yield* pickOption(ctx, 'Twist of the Arcana: how many wounds?', [1, 2].filter((k) => k <= from.wounds).map((k) => ({ id: String(k), label: `${k}` }))));
      from.wounds -= n;
      g.addLog(`${n} wound${n > 1 ? 's' : ''} move${n > 1 ? '' : 's'} from ${from.def.name} to ${to.def.name}.`);
      // Moving wounds onto a character is not "suffering" them, but it can still destroy them.
      to.wounds += n;
      if (to.wounds >= stat(to, 'resolve')) yield* destroy(g, to, ctx);
    },
  }],
});

// 9 · Bloody Entrance (Sorcery, Porté)
// Sorcerer Action: Wound your performer • Move them to any location, then they may perform another action.
// (It must be performed and they must be the performer of the action)
register('Bloody Entrance', {
  abilities: [{
    type: 'action', trait: 'Sorcerer', label: 'move your performer anywhere, then they take another action', costs: [woundPerformer],
    *effect(ctx) {
      const me = ctx.performer!, from = ctx.g.whereIs(me);
      if (!from) return;
      const to = yield* pickLocation(ctx, [...cityLocations(ctx.g), 'home'].filter((l) => l !== from) as Where[], 'Bloody Entrance: move where?');
      if (to) yield* move(ctx.g, me, to, ctx);
      if (ctx.g.whereIs(me)) grantActions(ctx.g, ctx.player, 1, me);
    },
  }],
});

// 9 · Collateral Damage (Flourish, Villainous)
// Maneuver: Wound a character at this location that is not a participant in the duel. If they have Brute, wound them again.
register('Collateral Damage', {
  abilities: [{
    type: 'maneuver', label: 'wound a bystander here (twice if a Brute)',
    when: (ctx) => { const d = ctx.g.duel; return !!d && charactersAt(ctx.g, cityOf(ctx)).some((c) => c !== d.challenger && c !== d.target); },
    *effect(ctx) {
      const d = ctx.g.duel!;
      const c = yield* pickOne(ctx, charactersAt(ctx.g, cityOf(ctx)).filter((x) => x !== d.challenger && x !== d.target), 'Collateral Damage: wound which character?');
      if (!c) return;
      yield* wound(ctx.g, c, 1, ctx, 'Collateral Damage');
      if (isBrute(c) && ctx.g.whereIs(c)) yield* wound(ctx.g, c, 1, ctx, 'Collateral Damage');
    },
  }],
});

// 9 · Commanding (Virtue, Stalwart)
// Leader Action: Target an opposing character • Move them Home.
// Leader Reaction: When Renown would be moved from this location • Cancel the movement.
register('Commanding', {
  abilities: [
    { type: 'action', leader: true, label: 'move an opposing character Home', targets: { foe: opposingCharacter() }, *effect(ctx) { yield* sendHome(ctx, ctx.targets.foe); } },
    {
      type: 'reaction', zone: 'hand', leader: true, label: 'cancel the Renown movement', on: { event: 'renownMoved', moment: 'before' },
      when: (ctx) => !!ctx.performer && (ctx.ev?.data as { from?: string } | undefined)?.from === ctx.g.whereIs(ctx.performer) && !ctx.ev?.cancelled,
      *effect(ctx) { ctx.ev!.cancelled = true; ctx.g.addLog('The Renown stays where it is.'); },
    },
  ],
});

// 9 · I Know that Trick! (Flourish, Prepared)
// Maneuver: Copy the effects of a Technique on the adversary or one of their equipped attachments.
const adversaryTechniques = (ctx: Ctx) => {
  const adv = adversary(ctx);
  if (!adv) return [];
  return [adv, ...adv.attachments.filter((a) => !a.faceDown)].flatMap((c) => abilitiesOf(c).filter((a) => a.type === 'technique').map((ability) => ({ card: c, ability })));
};
register('I Know that Trick!', {
  abilities: [{
    type: 'maneuver', label: "copy the effects of the adversary's Technique", when: (ctx) => adversaryTechniques(ctx).length > 0,
    *effect(ctx) {
      const options = adversaryTechniques(ctx);
      const pick = yield* pickOption(ctx, 'I Know that Trick!: copy which Technique?', options.map((o, i) => ({ id: String(i), label: `${o.card.def.name}: ${o.ability.label}` })));
      const o = options[Number(pick)];
      if (o) { ctx.g.addLog(`I Know that Trick! copies ${o.card.def.name}: ${o.ability.label}.`); yield* copyEffects(ctx, o.ability); }
    },
  }],
});

// 9 · Matushka's Song (Sorcery, Dar Matushki, Flourish)
// Sorcerer City Action: You may engage your performer, if you do, ignore all costs • Heal two wounds from another character at this location.
// Gambling Maneuver: If you control a Sorcerer at this location • Heal two wounds from your participant.
register("Matushka's Song", {
  abilities: [
    {
      type: 'action', city: true, trait: 'Sorcerer', label: 'heal two wounds from another character here', waiver: engagePerformer,
      targets: { who: target('target another wounded character at this location', (ctx) => charactersAt(ctx.g, cityOf(ctx)).filter((c) => c !== ctx.performer && c.wounds > 0)) },
      *effect(ctx) { yield* heal(ctx.g, ctx.targets.who, 2, ctx); },
    },
    {
      type: 'maneuver', gambling: true, label: 'heal two wounds from your participant (Sorcerer here)',
      when: (ctx) => mineAt(ctx.g, ctx.player, cityOf(ctx)).some((c) => hasTrait(c, 'Sorcerer')),
      *effect(ctx) { yield* heal(ctx.g, ctx.performer!, 2, ctx); },
    },
  ],
});

// 8 · Blood Like Winter (Immovable, Relentless)
// City Reaction: When your opponent's risk targets your performer • Pressure your performer's location with [Com]. If successful, cancel the effects.
register('Blood Like Winter', {
  abilities: [{
    type: 'reaction', zone: 'hand', city: true, label: 'pressure with Combat to cancel the risk', on: { event: 'target', moment: 'after' },
    when: (ctx) => {
      const src = ctx.ev?.source;
      return !!src && src.player !== ctx.player && src.self.def.type === 'risk' && !src.cancelled && ctx.ev?.card === ctx.performer;
    },
    *effect(ctx) {
      const w = cityOf(ctx);
      if (w && (yield* pressure(ctx.g, w, ctx.player, 'combat', ctx.performer, ctx))) { ctx.ev!.source!.cancelled = true; }
    },
  }],
});

// 8 · Comforting (Flourish, Virtue, Abash)
// Maneuver: Discard threat from your participant in excess of your adversary's stat value used for the duel.
register('Comforting', {
  abilities: [{
    type: 'maneuver', label: "discard your threat above the adversary's dueling stat",
    *effect(ctx) {
      const { d, me, adv } = duelParts(ctx);
      if (!d || !me || !adv) return;
      const cap = stat(adv, d.stat), n = d.pools[me.uuid] ?? 0;
      if (n > cap) { d.pools[me.uuid] = cap; ctx.g.addLog(`Comforting: ${me.def.name} discards ${n - cap} threat.`); }
    },
  }],
});

// 8 · Divine Discipline (Flourish, Faith, Penance)
// Zealot City Action: Wound all characters at your performer's location.
// Maneuver: Wound your participant • +X[Thrust] where X is the number of wounds on your participant.
register('Divine Discipline', {
  abilities: [
    {
      type: 'action', city: true, trait: 'Zealot', label: "wound every character at your performer's location",
      *effect(ctx) { for (const c of charactersAt(ctx.g, cityOf(ctx))) yield* wound(ctx.g, c, 1, ctx, 'Divine Discipline'); },
    },
    {
      type: 'maneuver', label: 'wound your participant: +1 Thrust per wound on them', costs: [woundPerformer],
      *effect(ctx) { if (ctx.performer && ctx.g.whereIs(ctx.performer)) boostPlayed(ctx, { thrust: ctx.performer.wounds }); },
    },
  ],
});

// 8 · Friends at Court (Bureaucracy, Rumor)
// City Reaction: After a duel where your adversary was destroyed • Pressure your performer's location with [Inf]. If successful, claim the location.
register('Friends at Court', {
  abilities: [{
    type: 'reaction', zone: 'hand', city: true, label: 'pressure with Influence to claim', on: { event: 'duelEnd', moment: 'after' },
    when: (ctx) => {
      const d = (ctx.ev?.data as { duel?: Duel } | undefined)?.duel;
      if (!d) return false;
      const mine = [d.challenger, d.target].find((c) => c.controller === ctx.player || c.owner === ctx.player);
      const theirs = mine && adversaryOf(d, mine);
      return !!theirs && d.destroyed.includes(theirs.uuid);
    },
    *effect(ctx) { yield* pressureAndClaim(ctx, 'influence'); },
  }],
});

// 8 · Paid Off (Cunning, Villainous)
// While your performer is a Villain or Scoundrel, this card has -1 cost.
// City Action: Engage target Mercenary opposing your performer. If they are already engaged, move them Home instead.
register('Paid Off', {
  abilities: [{
    type: 'action', city: true, label: 'engage an opposing Mercenary (or send them Home)', costMod: cheaperIfPerformer('Villain', 'Scoundrel'),
    targets: { merc: opposingCharacter((_ctx, c) => isMercenary(c), 'target a Mercenary opposing your performer') },
    *effect(ctx) { const m = ctx.targets.merc as CardInstance; if (m.engaged) yield* sendHome(ctx, m); else yield* engage(ctx.g, m, ctx); },
  }],
});

// 8 · Passionate (Virtue)
// Duelist Reaction: After your performer intervenes • En garde them.
// Pirate Reaction: After your performer's challenge is accepted, if their adversary intervened • En garde your performer.
register('Passionate', {
  abilities: [
    {
      type: 'reaction', zone: 'hand', trait: 'Duelist', label: 'en garde your intervening performer', on: { event: 'intervene', moment: 'after' },
      when: (ctx) => ctx.ev?.card === ctx.performer && !!ctx.performer?.engaged,
      *effect(ctx) { yield* enGarde(ctx.g, ctx.performer!, ctx); },
    },
    {
      type: 'reaction', zone: 'hand', trait: 'Pirate', label: 'en garde your challenger (the adversary intervened)', on: { event: 'accept', moment: 'after' },
      when: (ctx) => !!ctx.g.duel?.intervened && ctx.g.duel.challenger === ctx.performer && !!ctx.performer?.engaged,
      *effect(ctx) { yield* enGarde(ctx.g, ctx.performer!, ctx); },
    },
  ],
});

// 8 · Research (Discovery, Scholarship) — SailsDB shorthand.
// Action: Choose 3 differently named cards in your discard. Opponent chooses 1 to put in your hand. Locker this.
register('Research', {
  manual: SHORTHAND,
  abilities: [{
    type: 'action', performer: 'none', label: 'choose 3 cards in your discard pile; your opponent gives you one',
    when: (ctx) => new Set(ctx.g.player(ctx.player)!.zones.discard.map((c) => c.def.name)).size >= 3,
    *effect(ctx) {
      ctx.data.afterwards = 'locker';
      const g = ctx.g, pile = g.player(ctx.player)!.zones.discard;
      const chosen: CardInstance[] = [];
      for (let i = 0; i < 3; i++) {
        const c = yield* pickOne(ctx, pile.filter((x) => !chosen.some((y) => y.def.name === x.def.name)), `Research: choose a differently named card (${i + 1}/3)`, { reveal: true });
        if (c) chosen.push(c);
      }
      const opp = g.opponentOf(ctx.player).id;
      const gift = yield* pickOne(ctx, chosen, `Research: choose one for ${g.player(ctx.player)!.name}'s hand`, { chooser: opp, reveal: true });
      if (gift) { g.relocate(gift, g.player(ctx.player)!.zones.hand); g.addLog(`${g.player(ctx.player)!.name} puts ${gift.def.name} into their hand.`); }
    },
  }],
});

// 8 · Rough 'em Up (Flourish, Brawl, Gang, Zeal)
// Maneuver: +1 [Thrust] for each of your Red Hands at this location. After you resolve your wounds, you may destroy your Thug at
// this location. If you do, gain Lethal. (Ruling: after threat resolves, before the round ends.)
register("Rough 'em Up", {
  abilities: [{
    type: 'maneuver', label: '+1 Thrust per Red Hand here; you may destroy a Thug here for Lethal',
    *effect(ctx) {
      const g = ctx.g, d = g.duel, me = ctx.performer;
      boostPlayed(ctx, { thrust: mineAt(g, ctx.player, cityOf(ctx)).filter((c) => hasTrait(c, 'Red Hand')).length });
      if (!d || !me) return;
      d.atRoundEnd.unshift(function* () {
        const thugs = mineAt(g, ctx.player, g.whereIs(me)).filter(isThug);
        const t = thugs.length ? yield* pickOne(ctx, thugs, "Rough 'em Up: destroy a Thug here to gain Lethal?", { optional: true }) : null;
        if (t && (yield* destroy(g, t, ctx))) { d.lethal[me.uuid] = true; g.addLog(`${me.def.name} gains Lethal.`); }
      });
    },
  }],
});

// 8 · Sabotage (Flourish, Demoralize, Vandalize)
// City Action: Destroy all engaged attachments equipped to target opposing character. Then, engage each of their equipped attachments.
// Maneuver: Destroy all engaged attachments equipped to the adversary.
function* destroyEngagedAttachments(ctx: Ctx, c: CardInstance) {
  for (const a of c.attachments.filter((x) => x.engaged && !x.faceDown)) yield* destroy(ctx.g, a, ctx);
}
register('Sabotage', {
  abilities: [
    {
      type: 'action', city: true, label: "destroy an opposing character's engaged attachments, then engage the rest",
      targets: { foe: opposingCharacter((_ctx, c) => c.attachments.some((a) => !a.faceDown), 'target an opposing equipped character') },
      *effect(ctx) {
        const foe = ctx.targets.foe as CardInstance;
        yield* destroyEngagedAttachments(ctx, foe);
        for (const a of foe.attachments.filter((x) => !x.faceDown)) yield* engage(ctx.g, a, ctx);
      },
    },
    { type: 'maneuver', label: "destroy the adversary's engaged attachments", *effect(ctx) { const a = adversary(ctx); if (a) yield* destroyEngagedAttachments(ctx, a); } },
  ],
});

// 8 · Sunder (Flourish, Demoralize)
// Maneuver: If you have greater or equal [Com] than the adversary • Destroy target attachment on them.
register('Sunder', {
  abilities: [{
    type: 'maneuver', label: 'destroy an attachment on the adversary (equal or more Combat)', when: (ctx) => more(ctx, 'combat', true),
    targets: { att: target('target an attachment on the adversary', (ctx) => adversary(ctx)?.attachments.filter((a) => !a.faceDown) ?? []) },
    *effect(ctx) { yield* destroy(ctx.g, ctx.targets.att, ctx); },
  }],
});

// 8 · Voice of the Gods (Sorcery, Galdr, Stort Merke)
// Sorcerer City Action: Engage your performer • En garde target character at your performer's location. Send this card to The Locker.
register('Voice of the Gods', {
  abilities: [{
    type: 'action', city: true, trait: 'Sorcerer', label: 'engage your performer: en garde a character here', costs: [engagePerformer],
    targets: { who: target("target an engaged character at your performer's location", (ctx) => charactersAt(ctx.g, cityOf(ctx)).filter((c) => c.engaged || c === ctx.performer)) },
    *effect(ctx) { ctx.data.afterwards = 'locker'; yield* enGarde(ctx.g, ctx.targets.who, ctx); },
  }],
});

// 8 · Yield (Eisenfaust, Demoralize, Provocation)
// City Action: Engage a Melee Weapon or Eisenfaust attachment equipped to your performer and target an opposing non-Leader •
// They may engage. If they do not, wound them.
const meleeOrEisenfaust = (ctx: Ctx) => ctx.performer?.attachments.filter((a) => !a.faceDown && !a.engaged && ((hasTrait(a, 'Melee') && hasTrait(a, 'Weapon')) || hasTrait(a, 'Eisenfaust'))) ?? [];
const engageWeapon: Cost = {
  label: 'Engage a Melee Weapon or Eisenfaust attachment equipped to your performer', can: (ctx) => meleeOrEisenfaust(ctx).length > 0,
  *pay(ctx) { const a = yield* pickOne(ctx, meleeOrEisenfaust(ctx), `${ctx.self.def.name}: engage which attachment?`); return !!a && (yield* engage(ctx.g, a, ctx)); },
};
register('Yield', {
  abilities: [{
    type: 'action', city: true, label: 'an opposing non-Leader engages, or is wounded', costs: [engageWeapon],
    targets: { foe: opposingCharacter((_ctx, c) => !isLeader(c), 'target an opposing non-Leader') },
    *effect(ctx) { if (!(yield* mayEngage(ctx, ctx.targets.foe, 'they are wounded'))) yield* wound(ctx.g, ctx.targets.foe, 1, ctx, 'Yield'); },
  }],
});

// 7 · Ambush (Brawl, Gang)
// While you have a character with Brute at the location of a challenge, this card has -1 cost.
// Reaction: When a challenge is issued • Other characters cannot intervene.
register('Ambush', {
  abilities: [{
    type: 'reaction', zone: 'hand', performer: 'none', label: 'other characters cannot intervene', on: { event: 'challenge', moment: 'after' },
    when: (ctx) => !!ctx.g.duel && !ctx.g.duel.blockIntervene,
    costMod: (ctx) => { const d = ctx.g.duel; return d && mineAt(ctx.g, ctx.player, ctx.g.whereIs(d.target)).some(isBrute) ? -1 : 0; },
    *effect(ctx) { ctx.g.duel!.blockIntervene = true; ctx.g.addLog('Other characters cannot intervene.'); },
  }],
});

// 7 · Astute (Virtue, Cunning)
// City Action: Target an opposing character • If their controller does not control this location, they claim it and you move a
// Renown from this location to another.
register('Astute', {
  abilities: [{
    type: 'action', city: true, label: 'an opponent claims this location; you move a Renown from it', targets: { foe: opposingCharacter() },
    *effect(ctx) {
      const w = cityOf(ctx), foe = ctx.targets.foe as CardInstance;
      if (!w || !foe.controller || ctx.g.location(w)!.controller === foe.controller) return;
      yield* claim(ctx.g, w, foe.controller, ctx);
      if (ctx.g.location(w)!.renown <= 0) return;
      const to = yield* pickLocation(ctx, cityLocations(ctx.g).filter((l) => l !== w), 'Astute: move a Renown to which location?');
      if (to && to !== 'home') yield* moveRenown(ctx.g, w, to, 1, ctx);
    },
  }],
});

// 7 · Battle of Wits (Flourish, Challenge, Rescue)
// Diplomat City Action: Your performer issues a [Inf] challenge to target opposing character with 1[Inf] or more.
// Maneuver: +X[Thrust] where X is equal to your participant's [Inf]. If your participant is a Diplomat, gain Lethal.
register('Battle of Wits', {
  abilities: [
    {
      type: 'action', city: true, trait: 'Diplomat', label: 'issue an Influence challenge',
      targets: { foe: opposingCharacter((_ctx, c) => stat(c, 'influence') >= 1, 'target an opposing character with 1 Influence or more') },
      *effect(ctx) { yield* challenge(ctx.g, ctx.performer!, ctx.targets.foe, 'influence', ctx); },
    },
    {
      type: 'maneuver', label: '+X Thrust (Influence); Lethal if a Diplomat',
      *effect(ctx) {
        const me = ctx.performer!;
        boostPlayed(ctx, { thrust: stat(me, 'influence') });
        if (hasTrait(me, 'Diplomat') && ctx.g.duel?.played) { ctx.g.duel.played.lethal = true; ctx.g.addLog(`${me.def.name} gains Lethal.`); }
      },
    },
  ],
});

// 7 · Devotion (Faith)
// Action: Look at the top three cards of your deck. Sink one, put one into your hand, and add the last to a location facedown.
// At the end of the day, if you control that location, put the added card into your hand. Otherwise, discard it.
register('Devotion', {
  abilities: [{
    type: 'action', performer: 'none', label: 'top three: sink one, take one, hide one at a location',
    *effect(ctx) {
      const g = ctx.g, p = g.player(ctx.player)!;
      if (p.zones.factionDeck.length < 3) g.reshuffleDiscard(p);
      let top = p.zones.factionDeck.slice(0, 3);
      const sunk = yield* pickOne(ctx, top, 'Devotion: sink which card?', { reveal: true });
      if (sunk) { sink(g, sunk); top = top.filter((c) => c !== sunk); }
      const kept = yield* pickOne(ctx, top, 'Devotion: put which card into your hand?', { reveal: true });
      if (kept) { g.relocate(kept, p.zones.hand); top = top.filter((c) => c !== kept); }
      const hidden = top[0];
      if (!hidden) return;
      const loc = (yield* pickLocation(ctx, cityLocations(g), 'Devotion: add the last card facedown to which location?')) as LocationId | null;
      if (!loc) return;
      g.detach(hidden); hidden.faceDown = true; hidden.controller = ctx.player; g.location(loc)!.cards.push(hidden);
      g.addLog(`${p.name} adds a facedown card to ${g.location(loc)!.name}.`);
      // "At the end of the day": checked when Dusk begins, while locations are still controlled.
      later(g, {
        label: 'Devotion: the hidden card returns', player: ctx.player, on: { event: 'phaseStart', moment: 'after' }, when: (ev) => ev.phase === 'dusk',
        *effect() {
          if (!g.location(loc)!.cards.includes(hidden)) return;
          hidden.faceDown = false;
          if (g.location(loc)!.controller === ctx.player) { g.relocate(hidden, p.zones.hand); g.addLog(`${p.name} puts ${hidden.def.name} into their hand.`); }
          else { g.discard(hidden); g.addLog(`${hidden.def.name} is discarded.`); }
        },
      });
    },
  }],
});

// 7 · Iron Reply (Flourish, Eisenfaust)
// While your participant is equipped with an Eisenfaust attachment, this card has -1 cost.
// Maneuver: If your participant has equal or greater [Com] than the adversary, or is equipped with an Eisenfaust attachment • Wound the adversary.
register('Iron Reply', {
  abilities: [{
    type: 'maneuver', label: 'wound the adversary (equal or more Combat, or Eisenfaust)',
    costMod: (ctx) => (equippedWith(ctx.performer, 'Eisenfaust') ? -1 : 0),
    when: (ctx) => more(ctx, 'combat', true) || equippedWith(ctx.performer, 'Eisenfaust'),
    *effect(ctx) { yield* woundAdversary(ctx); },
  }],
});

// 7 · Manipulative (Hubris, Sorcery, Sorte)
// Strega Reaction: After target character is mustered from an Approach deck • Wound them unless their controller returns that character
// to their Approach deck and musters a different character. Wound them again if you control three or more Strega.
register('Manipulative', {
  abilities: [{
    type: 'reaction', zone: 'hand', trait: 'Strega', label: 'wound the mustered character unless they swap it', on: { event: 'muster', moment: 'after' },
    when: (ctx) => !!ctx.ev?.card && ctx.g.phase === 'planning' && ctx.ev.card.controller !== null && !!ctx.g.whereIs(ctx.ev.card),
    *effect(ctx) {
      const g = ctx.g, c = ctx.ev!.card!, owner = c.controller!, p = g.player(owner)!;
      const n = g.charactersOf(ctx.player).filter((x) => hasTrait(x, 'Strega')).length >= 3 ? 2 : 1;
      const others = p.zones.approachDeck.filter((x) => x.def.type === 'character');
      if (others.length) {
        const pick = yield* pickOption(ctx, `Manipulative: ${c.def.name} takes ${n} wound${n > 1 ? 's' : ''}, unless you muster someone else`,
          [{ id: 'swap', label: `Return ${c.def.name} and muster another` }, { id: 'wound', label: `${c.def.name} is wounded` }], owner);
        if (pick === 'swap') {
          const other = yield* pickOne(ctx, others, 'Manipulative: muster which character instead?', { chooser: owner, reveal: true });
          if (other) {
            g.relocate(c, p.zones.approachDeck); c.engaged = false;
            g.relocate(other, p.zones.home); other.controller = owner;
            g.today[owner] = { ...g.today[owner], character: other };
            g.addLog(`${p.name} returns ${c.def.name} and musters ${other.def.name} instead.`);
            yield* crewCap(g, owner);
            return;
          }
        }
      }
      yield* wound(g, c, n, ctx, 'Manipulative');
    },
  }],
});

// 7 · Proper Drama (Flourish, Savvy, El Punal Occulto)
// Scoundrel Maneuver: +1[Riposte]. If the adversary gambles during their next round, you choose their combat card.
// Duelist Maneuver: The adversary cannot gamble during their next round.
register('Proper Drama', {
  abilities: [
    {
      type: 'maneuver', trait: 'Scoundrel', label: "+1 Riposte; you choose the adversary's card if they gamble next round",
      *effect(ctx) { boostPlayed(ctx, { riposte: 1 }); const { d, adv } = duelParts(ctx); if (d && adv) d.gambleChooser[adv.uuid] = ctx.player; },
    },
    {
      type: 'maneuver', trait: 'Duelist', label: 'the adversary cannot gamble during their next round',
      *effect(ctx) { const { d, adv } = duelParts(ctx); if (d && adv) { d.noGamble[adv.uuid] = true; ctx.g.addLog(`${adv.def.name} cannot gamble next round.`); } },
    },
  ],
});

// 7 · Ussuran Intrigue (Cunning, Bureaucracy)
// City Reaction: When any player moves or adds any amount of Renown to any location • Pressure your performer's location with [Inf].
// You succeed even if tied. If successful, move one of that Renown to their location instead. (Even during Planning.)
register('Ussuran Intrigue', {
  abilities: [{
    type: 'reaction', zone: 'hand', city: true, label: 'pressure with Influence to take one of that Renown',
    on: [{ event: 'renownAdded', moment: 'before' }, { event: 'renownMoved', moment: 'before' }],
    when: (ctx) => { const w = cityOf(ctx); return !!w && !ctx.ev?.cancelled && ctx.ev?.location !== w && !(ctx.ev?.data as { redirect?: string })?.redirect; },
    *effect(ctx) {
      const w = cityOf(ctx);
      if (w && (yield* pressure(ctx.g, w, ctx.player, 'influence', ctx.performer, ctx, { tieWins: true }))) (ctx.ev!.data as { redirect?: LocationId }).redirect = w;
    },
  }],
});

// 6 · A Heroic End (Flourish, Heroic)
// Maneuver: Final Strike • Add two threat to the adversary and gain Lethal.
register('A Heroic End', {
  abilities: [{
    type: 'maneuver', label: 'Final Strike: add two threat to the adversary and gain Lethal',
    *effect(ctx) {
      const { d, me, adv } = duelParts(ctx);
      if (!d || !me || !adv) return;
      finalStrike(ctx, 'two threat to the adversary, and Lethal', function* () {
        addThreat(ctx.g, d, adv, 2);
        d.lethal[me.uuid] = true;
      });
    },
  }],
});

// 6 · Fate's Burden (Sorcery, Sorte)
// Forced: At the end of High Drama, if this card is equipped • Destroy it.
// Sorcerer Strega Action: Equip this card to an opposing character. This ability cannot be copied.
// The equipped character gains: "Forced: When this character would en garde • Destroy this card instead."
const destroyAtEndOfHighDrama: Ability = {
  type: 'forced', performer: 'none', label: 'destroy it at the end of High Drama', on: { event: 'phaseEnd', moment: 'after' },
  when: (ctx) => ctx.ev?.phase === 'highDrama' && !!hostOf(ctx.g, ctx.self), *effect(ctx) { yield* destroy(ctx.g, ctx.self, ctx); },
};
register("Fate's Burden", {
  abilities: [
    destroyAtEndOfHighDrama,
    {
      type: 'action', trait: 'Sorcerer', label: 'equip this card to an opposing character',
      when: (ctx) => hasTrait(ctx.performer!, 'Strega'), targets: { foe: opposingCharacter() },
      *effect(ctx) { yield* equip(ctx.g, ctx.targets.foe, ctx.self, ctx.player, ctx); },
    },
    {
      type: 'forced', performer: 'none', label: 'destroy this card instead of becoming en garde', on: { event: 'enGarde', moment: 'before' },
      when: (ctx) => !!hostOf(ctx.g, ctx.self) && ctx.ev?.card === hostOf(ctx.g, ctx.self),
      *effect(ctx) { ctx.ev!.cancelled = true; yield* destroy(ctx.g, ctx.self, ctx); },
    },
  ],
});

// 6 · Greed (Envy, Covetous, Villainous)
// Reaction: When a Renown would be moved to or from your performer's location • Cancel the movement.
// En Garde Reaction: When a player would collect Renown from your performer's location • They collect one fewer. (Even during Plunder.)
register('Greed', {
  abilities: [
    {
      type: 'reaction', zone: 'hand', label: 'cancel the Renown movement', on: { event: 'renownMoved', moment: 'before' },
      when: (ctx) => { const w = cityOf(ctx); return !!w && !ctx.ev?.cancelled && (ctx.ev?.location === w || (ctx.ev?.data as { from?: string })?.from === w); },
      *effect(ctx) { ctx.ev!.cancelled = true; ctx.g.addLog('The Renown stays where it is.'); },
    },
    {
      type: 'reaction', zone: 'hand', enGarde: true, label: 'they collect one fewer Renown', on: { event: 'collect', moment: 'before' },
      when: (ctx) => { const w = cityOf(ctx); return !!w && ctx.ev?.location === w && (ctx.ev.amount ?? 0) > 0; },
      *effect(ctx) { ctx.ev!.amount = (ctx.ev!.amount ?? 0) - 1; ctx.g.addLog('Greed: they collect one fewer.'); },
    },
  ],
});

// 6 · La Voix des Sans Voix (Inspiring, Camaraderie, Unique)
// Diplomat City Action: Engage your performer • En garde another character you control at this location. Then, that character may
// heal a wound. If they do not, draw a card.
register('La Voix des Sans Voix', {
  abilities: [{
    type: 'action', city: true, trait: 'Diplomat', label: 'en garde another of your characters here; heal or draw', costs: [engagePerformer],
    targets: { who: target('target another character you control at this location', (ctx) => mineAt(ctx.g, ctx.player, cityOf(ctx)).filter((c) => c !== ctx.performer)) },
    *effect(ctx) {
      const c = ctx.targets.who as CardInstance;
      yield* enGarde(ctx.g, c, ctx);
      const healIt = c.wounds > 0 && (yield* pickOption(ctx, `La Voix des Sans Voix: ${c.def.name} heals a wound, or you draw a card`, [{ id: 'heal', label: 'Heal a wound' }, { id: 'draw', label: 'Draw a card' }])) === 'heal';
      if (healIt) yield* heal(ctx.g, c, 1, ctx); else yield* draw(ctx.g, ctx.player, 1, ctx);
    },
  }],
});

// 6 · Loyal (Hubris, Camaraderie, Flourish)
// Reaction: When a pressure occurs, if you control more non-Mercenaries at that location than each opponent • Add +1 to your total.
// Maneuver: Wound your other character at this location • +1[Riposte] or +2[Thrust].
const nonMercsAt = (g: Ctx['g'], loc: LocationId, player: string) => charactersAt(g, loc).filter((c) => c.controller === player && !isMercenary(c)).length;
const otherHere = (ctx: Ctx) => mineAt(ctx.g, ctx.player, cityOf(ctx)).filter((c) => c !== ctx.performer && (!ctx.g.duel || (c !== ctx.g.duel.challenger && c !== ctx.g.duel.target)));
register('Loyal', {
  abilities: [
    {
      type: 'reaction', zone: 'hand', performer: 'none', label: '+1 to your total', on: { event: 'pressure', moment: 'before' },
      when: (ctx) => {
        const loc = ctx.ev?.location;
        if (!loc) return false;
        const mine = nonMercsAt(ctx.g, loc, ctx.player);
        return ctx.g.players.every((p) => p.id === ctx.player || mine > nonMercsAt(ctx.g, loc, p.id));
      },
      *effect(ctx) { const b = (ctx.ev!.data as { bonus: Record<string, number> }).bonus; b[ctx.player] = (b[ctx.player] ?? 0) + 1; ctx.g.addLog(`Loyal: +1 to ${ctx.g.player(ctx.player)!.name}'s total.`); },
    },
    {
      type: 'maneuver', label: 'wound your other character here: +1 Riposte or +2 Thrust',
      costs: [{
        label: 'Wound your other character at this location', can: (ctx) => otherHere(ctx).length > 0,
        *pay(ctx) { const c = yield* pickOne(ctx, otherHere(ctx), 'Loyal: wound which of your characters?'); if (!c) return false; yield* wound(ctx.g, c, 1, ctx, 'Loyal'); return true; },
      }],
      *effect(ctx) {
        const pick = yield* pickOption(ctx, 'Loyal: choose', [{ id: 'r', label: '+1 Riposte' }, { id: 't', label: '+2 Thrust' }]);
        boostPlayed(ctx, pick === 'r' ? { riposte: 1 } : { thrust: 2 });
      },
    },
  ],
});

// 6 · Trial of Faith (Faith, Zeal)
// City Reaction: When your performer's location is pressured with [Inf], wound them • Each player adds +1 to their total for each wound
// on their characters at this location. Then, if your performer is a Zealot, they may heal a wound.
register('Trial of Faith', {
  abilities: [{
    type: 'reaction', zone: 'hand', city: true, label: 'each player adds their wounds here to their total', on: { event: 'pressure', moment: 'before' },
    when: (ctx) => ctx.ev?.stat === 'influence' && !!cityOf(ctx) && ctx.ev.location === cityOf(ctx),
    costs: [woundPerformer],
    *effect(ctx) {
      const g = ctx.g, loc = ctx.ev!.location!, b = (ctx.ev!.data as { bonus: Record<string, number> }).bonus;
      for (const p of g.players) {
        const n = charactersAt(g, loc).filter((c) => c.controller === p.id).reduce((s, c) => s + c.wounds, 0);
        if (n) { b[p.id] = (b[p.id] ?? 0) + n; g.addLog(`Trial of Faith: +${n} to ${p.name}'s total.`); }
      }
      const me = ctx.performer!;
      if (hasTrait(me, 'Zealot') && me.wounds > 0 && g.whereIs(me) && (yield* confirm(g, ctx.player, `Trial of Faith: ${me.def.name} heals a wound?`))) yield* heal(g, me, 1, ctx);
    },
  }],
});

// 5 · Arson (Crime, Sabotage)
// Red Hand City Action: Wound your performer • Remove a Renown and discard target available City card from your performer's location.
register('Arson', {
  abilities: [{
    type: 'action', city: true, trait: 'Red Hand', label: 'remove a Renown and discard an available City card here', costs: [woundPerformer],
    targets: { card: target("target an available City card at your performer's location", (ctx) => available(ctx.g).filter((c) => ctx.g.whereIs(c) === cityOf(ctx))) },
    *effect(ctx) {
      const w = cityOf(ctx);
      if (w) removeRenown(ctx.g, w, 1);
      if (ctx.g.whereIs(ctx.targets.card)) { ctx.g.discard(ctx.targets.card); ctx.g.addLog(`${ctx.targets.card.def.name} is discarded.`); }
    },
  }],
});

// 5 · Courageous (Virtue, Challenge, Flourish, Heroic)
// Duelist City Action: Target an opposing character • If their controller has more characters at this location than you, your
// performer issues a [Com] challenge to that character.
// Gambling Maneuver: +1[Parry] and +1[Thrust] for each opposing character.
register('Courageous', {
  abilities: [
    {
      type: 'action', city: true, trait: 'Duelist', label: 'issue a Combat challenge (outnumbered)',
      targets: { foe: opposingCharacter((ctx, c) => mineAt(ctx.g, c.controller!, cityOf(ctx)).length > mineAt(ctx.g, ctx.player, cityOf(ctx)).length, 'target an opposing character whose side outnumbers yours') },
      *effect(ctx) { yield* challenge(ctx.g, ctx.performer!, ctx.targets.foe, 'combat', ctx); },
    },
    {
      type: 'maneuver', gambling: true, label: '+1 Parry and +1 Thrust per opposing character',
      *effect(ctx) { const n = opposing(ctx.g, ctx.performer).length; boostPlayed(ctx, { parry: n, thrust: n }); },
    },
  ],
});

// 5 · Fate's Silence (Sorcery, Sorte, Unique)
// Forced: At the end of High Drama, if this card is equipped • Destroy it.
// Sorcerer Strega Action: Equip this card to target opposing non-Leader. This ability cannot be copied.
// The equipped character treats their text box as blank. (They cannot use any of their abilities).
register("Fate's Silence", {
  constant: (g, self) => { const h = hostOf(g, self); return h ? [{ kind: 'blank', applies: (c) => c === h }] : []; },
  abilities: [
    destroyAtEndOfHighDrama,
    {
      type: 'action', trait: 'Sorcerer', label: 'equip this card to an opposing non-Leader (blank text box)',
      when: (ctx) => hasTrait(ctx.performer!, 'Strega'), targets: { foe: opposingCharacter((_ctx, c) => !isLeader(c), 'target an opposing non-Leader') },
      *effect(ctx) { yield* equip(ctx.g, ctx.targets.foe, ctx.self, ctx.player, ctx); },
    },
  ],
});

// 5 · Insightful (Virtue, Flourish)
// Maneuver: Look at the top three cards of your adversary's deck. Reveal one and add its [par] or [thr] to this card. Replace them in
// any order. If your participant is an Academic, sink any of those cards instead of replacing them.
register('Insightful', {
  abilities: [{
    type: 'maneuver', label: "add the Parry or Thrust of a card from the adversary's deck",
    *effect(ctx) {
      const g = ctx.g, adv = adversary(ctx);
      const owner = adv?.owner ?? adv?.controller;
      if (!owner) return;
      const top = g.player(owner)!.zones.factionDeck.slice(0, 3);
      const pick = yield* pickOne(ctx, top, 'Insightful: reveal which card?', { reveal: true });
      if (pick) {
        const v = combatValues(pick.def);
        const which = yield* pickOption(ctx, `Insightful: add ${pick.def.name}'s Parry (${v.parry}) or Thrust (${v.thrust})?`, [{ id: 'parry', label: `+${v.parry} Parry` }, { id: 'thrust', label: `+${v.thrust} Thrust` }]);
        g.addLog(`Insightful reveals ${pick.def.name}.`);
        boostPlayed(ctx, { [which]: which === 'parry' ? v.parry : v.thrust });
      }
      yield* lookSinkReorder(ctx, owner, 3, { maxSink: hasTrait(ctx.performer!, 'Academic') ? 3 : 0 });
    },
  }],
});

// 5 · Liberating Goods (Crime, Theft)
// City Action: Take control of target non-Unique attachment in an opponent's discard pile. Equip it to your performer, paying all costs.
register('Liberating Goods', {
  abilities: [{
    type: 'action', city: true, label: "equip a non-Unique attachment from an opponent's discard pile, paying its cost",
    targets: { att: target("target a non-Unique attachment in an opponent's discard pile", (ctx) => opponentsDiscardAttachments(ctx).filter((a) => !isUnique(a) && canAfford(ctx.g, ctx.player, costOf(ctx.g, a, ctx.player), { exclude: ctx.self }))) },
    *effect(ctx) { yield* payAndEquip(ctx, ctx.targets.att, ctx.performer!); },
  }],
});

// 5 · My Fight, Alone (Flourish, Relentless)
// City Action: If your performer is the only character you control at this location • They heal a wound.
// Maneuver: If this is your only character at this location • +1 [Riposte].
const alone = (ctx: Ctx) => mineAt(ctx.g, ctx.player, cityOf(ctx)).length === 1;
register('My Fight, Alone', {
  abilities: [
    { type: 'action', city: true, label: 'your lone performer heals a wound', when: (ctx) => alone(ctx) && ctx.performer!.wounds > 0, *effect(ctx) { yield* heal(ctx.g, ctx.performer!, 1, ctx); } },
    plus('+1 Riposte (your only character here)', { riposte: 1 }, { when: alone }),
  ],
});

// 5 · Overzealous (Flourish, Hubris, Faith, Zeal)
// Maneuver: Final Strike • En garde target character at this location. If your participant was a Zealot or Hunter, draw a card.
register('Overzealous', {
  abilities: [{
    type: 'maneuver', label: 'Final Strike: en garde a character here; draw if a Zealot or Hunter',
    *effect(ctx) {
      const me = ctx.performer, w = cityOf(ctx);
      if (!me) return;
      const zealot = isA(me, 'Zealot', 'Hunter');
      finalStrike(ctx, 'en garde a character', function* () {
        const c = yield* pickOne(ctx, charactersAt(ctx.g, w).filter((x) => x.engaged), 'Overzealous: en garde which character?');
        if (c) yield* enGarde(ctx.g, c, ctx);
        if (zealot) yield* draw(ctx.g, ctx.player, 1, ctx);
      });
    },
  }],
});

// 5 · Precision (Flourish, Ranged)
// Maneuver: Gain Lethal. (Ignore Restricted Hostilities until your next round.)
register('Precision', {
  abilities: [{ type: 'maneuver', label: 'gain Lethal', *effect(ctx) { if (ctx.g.duel?.played) { ctx.g.duel.played.lethal = true; ctx.g.addLog(`${ctx.performer?.def.name} gains Lethal.`); } } }],
});

// 5 · Seek Each Devil (Hunt, Faith, Relentless)
// While your performer is an Academic or Hunter, this card has -1 cost.
// En Garde Action: Target an enemy character at an adjacent City location • Move your performer there. Then, each other player who
// controls a Sorcerer or Monster there discards a card.
register('Seek Each Devil', {
  abilities: [{
    type: 'action', enGarde: true, label: 'move to an adjacent enemy; Sorcerer or Monster controllers there discard', costMod: cheaperIfPerformer('Academic', 'Hunter'),
    targets: {
      foe: target('target an enemy character at an adjacent City location', (ctx) => {
        const w = ctx.g.whereIs(ctx.performer!);
        return enemiesOf(ctx.g, ctx.player).filter((c) => { const x = ctx.g.whereIs(c); return x && x !== 'home' && x !== w && adjacentCity(w).includes(x); });
      }),
    },
    *effect(ctx) {
      const w = ctx.g.whereIs(ctx.targets.foe);
      if (!w || w === 'home' || !(yield* move(ctx.g, ctx.performer!, w, ctx))) return;
      for (const p of ctx.g.players) {
        if (p.id === ctx.player) continue;
        if (charactersAt(ctx.g, w).some((c) => c.controller === p.id && isA(c, 'Sorcerer', 'Monster'))) yield* discardFromHand(ctx.g, p.id, 1, ctx);
      }
    },
  }],
});

// 5 · Shield Rite (Sorcery, Shamanism, Rite)
// En Garde Sorcerer Reaction: When an opponent's ability would wound your performer • Wound target opposing character instead.
// Sorcerer Maneuver: If the adversary is engaged • +1[riposte]. If your participant is en garde, draw a card.
register('Shield Rite', {
  abilities: [
    {
      type: 'reaction', zone: 'hand', enGarde: true, trait: 'Sorcerer', label: 'an opposing character takes the wound instead', on: { event: 'wound', moment: 'before' },
      when: (ctx) => !!ctx.ev?.source && ctx.ev.source.player !== ctx.player && ctx.ev.card === ctx.performer && !ctx.ev.cancelled,
      targets: { foe: opposingCharacter() },
      *effect(ctx) {
        const n = ctx.ev!.amount ?? 1;
        ctx.ev!.cancelled = true;
        yield* wound(ctx.g, ctx.targets.foe, n, ctx, 'Shield Rite');
      },
    },
    {
      type: 'maneuver', trait: 'Sorcerer', label: '+1 Riposte (adversary engaged); draw if you are en garde', when: (ctx) => !!adversary(ctx)?.engaged,
      *effect(ctx) { boostPlayed(ctx, { riposte: 1 }); if (!ctx.performer?.engaged) yield* draw(ctx.g, ctx.player, 1, ctx); },
    },
  ],
});

// 5 · Silver Tongue (Cunning, Savvy)
// While your performer is a Merchant or Scoundrel, this card has -1 cost.
// En Garde Action: If your performer is a non-Hero • They recruit target available Mercenary at their location, paying all costs.
// They may parley without engaging.
register('Silver Tongue', {
  abilities: [{
    type: 'action', enGarde: true, label: 'recruit an available Mercenary here (parley without engaging)', costMod: cheaperIfPerformer('Merchant', 'Scoundrel'),
    when: (ctx) => !hasTrait(ctx.performer!, 'Hero'),
    targets: { merc: target("target an available Mercenary at your performer's location", (ctx) => available(ctx.g, (c) => isMercenary(c) && isCharacter(c)).filter((c) => ctx.g.whereIs(c) === cityOf(ctx))) },
    *effect(ctx) {
      const g = ctx.g, m = ctx.targets.merc as CardInstance, w = cityOf(ctx);
      const negotiable = (m.def.keywords ?? []).includes('Negotiable');
      const cost = costOf(g, m, ctx.player);
      const opts = { negotiableAt: negotiable ? w : null, card: m, cancellable: false, parleyFree: true };
      if (!canAfford(g, ctx.player, cost, opts)) { g.addLog(`${g.player(ctx.player)!.name} cannot pay ${cost} for ${m.def.name}.`); return; }
      if (!(yield* payWealth(g, ctx.player, cost, m.def.name, opts))) return;
      yield* recruit(g, m, ctx.player, ctx);
      yield* crewCap(g, ctx.player);
    },
  }],
});

// 5 · Superstitious (Flourish, Hubris, Faith)
// Maneuver: If the adversary is a Sorcerer or Monster • +2 [Parry] or +2 [Thrust].
register('Superstitious', {
  abilities: [{
    type: 'maneuver', label: '+2 Parry or +2 Thrust (the adversary is a Sorcerer or Monster)', when: (ctx) => isA(adversary(ctx), 'Sorcerer', 'Monster'),
    *effect(ctx) { const p = yield* pickOption(ctx, 'Superstitious: choose', [{ id: 'parry', label: '+2 Parry' }, { id: 'thrust', label: '+2 Thrust' }]); boostPlayed(ctx, { [p]: 2 }); },
  }],
});

// 5 · Unravel the Thread (Sorcery, Sorte)
// Sorcerer Reaction: When your performer reveals this card while gambling • Reveal additional cards equal to their [inf]. Their Sorceries
// gain +1[parry] this round.
// Sorcerer Action: Sink up to two cards from a single discard pile. Then, draw a card and sink this card.
register('Unravel the Thread', {
  abilities: [
    {
      type: 'reaction', zone: 'any', performer: 'none', label: 'reveal more cards; their Sorceries gain +1 Parry this round', on: { event: 'gamble', moment: 'before' },
      when: (ctx) => {
        const who = ctx.ev?.card, shown = ctx.ev?.data?.revealed as CardInstance[] | undefined;
        return !!who && who.controller === ctx.player && hasTrait(who, 'Sorcerer') && !!shown?.includes(ctx.self);
      },
      *effect(ctx) {
        const g = ctx.g, who = ctx.ev!.card!, p = g.player(ctx.player)!;
        const shown = ctx.ev!.data!.revealed as CardInstance[];
        const more = p.zones.factionDeck.filter((c) => !shown.includes(c)).slice(0, stat(who, 'influence'));
        shown.push(...more);
        g.lasting.push({ until: 'round', source: 'Unravel the Thread', mod: { kind: 'combat', parry: 1, applies: (part, card) => part === who && hasTrait(card, 'Sorcery') } });
        g.addLog(`Unravel the Thread: ${more.length} more card${more.length === 1 ? '' : 's'} revealed; ${who.def.name}'s Sorceries gain +1 Parry this round.`);
      },
    },
    {
      type: 'action', trait: 'Sorcerer', label: 'sink up to two cards from a discard pile, then draw a card',
      *effect(ctx) {
        const g = ctx.g;
        ctx.data.afterwards = 'sink';
        const piles = g.players.filter((p) => p.zones.discard.length > 0);
        const whose = piles.length > 1 ? yield* pickOption(ctx, 'Unravel the Thread: sink cards from whose discard pile?', piles.map((p) => ({ id: p.id, label: p.id === ctx.player ? 'Your discard pile' : `${p.name}'s discard pile` }))) : piles[0]?.id;
        const pile = whose ? g.player(whose)!.zones.discard : [];
        const ids = yield* pickCards(g, ctx.player, 'Unravel the Thread: sink up to two cards', pile.map((c) => c.uuid), { min: 0, max: Math.min(2, pile.length), optional: true, reveal: pile.map((c) => g.cardView(c)), okLabel: 'Sink' });
        for (const c of pile.filter((x) => ids.includes(x.uuid))) sink(g, c);
        if (ids.length) g.addLog(`${ids.length} card${ids.length > 1 ? 's' : ''} sink to the bottom of their deck.`);
        yield* draw(g, ctx.player, 1, ctx);
      },
    },
  ],
});

// 5 · Worldly (Discovery, Flourish)
// City Action: Choose a controlled City location with no Renown or no characters • It becomes uncontrolled.
// Maneuver: +1[thrust]. If this location is uncontrolled, +1[riposte] instead.
const worldlyTargets = (g: Ctx['g']) => g.locations.filter((l) => l.controller && (l.renown === 0 || charactersAt(g, l.id).length === 0)).map((l) => l.id);
register('Worldly', {
  abilities: [
    {
      type: 'action', city: true, label: 'a controlled location with no Renown or no characters becomes uncontrolled', when: (ctx) => worldlyTargets(ctx.g).length > 0,
      *effect(ctx) { const l = yield* pickLocation(ctx, worldlyTargets(ctx.g), 'Worldly: which location becomes uncontrolled?'); if (l && l !== 'home') yield* makeUncontrolled(ctx.g, l, ctx); },
    },
    {
      type: 'maneuver', label: '+1 Thrust (+1 Riposte instead if this location is uncontrolled)',
      *effect(ctx) { const w = cityOf(ctx); boostPlayed(ctx, w && !ctx.g.location(w)!.controller ? { riposte: 1 } : { thrust: 1 }); },
    },
  ],
});

// 4 · Borets (Flourish, Kulachniy Boi)
// Maneuver: For the rest of the duel, other Maneuvers and Techniques cannot be used.
register('Borets', {
  abilities: [{ type: 'maneuver', label: 'no other Maneuvers or Techniques for the rest of the duel', *effect(ctx) { if (ctx.g.duel) { ctx.g.duel.noAbilities = true; ctx.g.addLog('For the rest of the duel, no other Maneuvers or Techniques can be used.'); } } }],
});

// 4 · Diplomatic Immunity (Flourish, Bureaucracy, Camaraderie)
// Diplomat Action: If you control more Diplomats at your performer's location than the amount of Renown there • Claim that location.
// Maneuver +1[Riposte] for each Diplomat you control at this location.
const diplomatsHere = (ctx: Ctx) => mineAt(ctx.g, ctx.player, cityOf(ctx)).filter((c) => hasTrait(c, 'Diplomat')).length;
register('Diplomatic Immunity', {
  abilities: [
    {
      type: 'action', trait: 'Diplomat', label: 'claim the location (more Diplomats than Renown there)',
      when: (ctx) => { const w = cityOf(ctx); return !!w && diplomatsHere(ctx) > ctx.g.location(w)!.renown; },
      *effect(ctx) { const w = cityOf(ctx); if (w) yield* claim(ctx.g, w, ctx.player, ctx); },
    },
    { type: 'maneuver', label: '+1 Riposte per Diplomat you control here', *effect(ctx) { boostPlayed(ctx, { riposte: diplomatsHere(ctx) }); } },
  ],
});

// 4 · Disarm (Flourish, Demoralize)
// While your participant has more [Fin] than the adversary, this card has -1 cost.
// Maneuver: Target the adversary's Weapon • They may destroy it. If they do not, wound them.
register('Disarm', {
  abilities: [{
    type: 'maneuver', label: "the adversary destroys their Weapon, or is wounded", costMod: (ctx) => (more(ctx, 'finesse') ? -1 : 0),
    targets: { weapon: target("target the adversary's Weapon", (ctx) => adversary(ctx)?.attachments.filter((a) => !a.faceDown && hasTrait(a, 'Weapon')) ?? []) },
    *effect(ctx) {
      const adv = adversary(ctx), w = ctx.targets.weapon as CardInstance;
      if (!adv?.controller) return;
      const pick = yield* pickOption(ctx, `Disarm: destroy ${w.def.name}, or ${adv.def.name} is wounded`, [{ id: 'destroy', label: `Destroy ${w.def.name}` }, { id: 'wound', label: 'Take a wound' }], adv.controller);
      if (pick === 'destroy') yield* destroy(ctx.g, w, ctx); else yield* wound(ctx.g, adv, 1, ctx, 'Disarm');
    },
  }],
});

// 4 · Honorable (Virtue, Challenge, Unique)
// En Garde Leader Action: If you control fewer characters than an opponent • Your performer issues a challenge to target opposing
// non-Leader controlled by that opponent, using your choice of [com], [fin], or [inf].
const outnumberedBy = (ctx: Ctx, p: string) => ctx.g.charactersOf(p).length > ctx.g.charactersOf(ctx.player).length;
register('Honorable', {
  abilities: [{
    type: 'action', enGarde: true, leader: true, label: 'challenge with Combat, Finesse or Influence (fewer characters)',
    targets: { foe: opposingCharacter((ctx, c) => !isLeader(c) && outnumberedBy(ctx, c.controller!), 'target an opposing non-Leader of an opponent with more characters') },
    *effect(ctx) { const s = yield* pickStat(ctx, 'challenge with which stat?'); yield* challenge(ctx.g, ctx.performer!, ctx.targets.foe, s, ctx); },
  }],
});

// 4 · Nothing Personal (Flourish, Aldana) — SailsDB shorthand.
// Maneuver: The adversary takes a wound. Yours has 3+ Combat, adversary may take a wound else lose control of location.
register('Nothing Personal', {
  manual: SHORTHAND,
  abilities: [{
    type: 'maneuver', label: 'wound the adversary; with 3+ Combat, another wound or they lose the location',
    *effect(ctx) {
      const adv = adversary(ctx), w = cityOf(ctx);
      if (!adv) return;
      yield* wound(ctx.g, adv, 1, ctx, 'Nothing Personal');
      if (stat(ctx.performer!, 'combat') < 3 || !adv.controller || !ctx.g.whereIs(adv)) return;
      const theirs = !!w && ctx.g.location(w)!.controller === adv.controller;
      const pick = theirs ? yield* pickOption(ctx, `Nothing Personal: ${adv.def.name} takes another wound, or you lose control of ${ctx.g.location(w!)!.name}`,
        [{ id: 'wound', label: 'Take a wound' }, { id: 'lose', label: 'Lose control of the location' }], adv.controller) : 'wound';
      if (pick === 'wound') yield* wound(ctx.g, adv, 1, ctx, 'Nothing Personal'); else yield* makeUncontrolled(ctx.g, w!, ctx);
    },
  }],
});

// 4 · Status Matters (Flourish, Demoralize, Valroux)
// Action: Target a location with no characters or only Mercenaries • It becomes uncontrolled. (Ruling: not a City Action.)
// Maneuver: While the adversary is a Mercenary, this card has -1 cost • Engage the adversary. If they are already engaged, wound them instead.
const noneOrMercs = (g: Ctx['g']) => g.locations.filter((l) => l.controller && charactersAt(g, l.id).every((c) => isMercenary(c))).map((l) => l.id);
register('Status Matters', {
  abilities: [
    {
      type: 'action', performer: 'none', label: 'a location with no characters or only Mercenaries becomes uncontrolled', when: (ctx) => noneOrMercs(ctx.g).length > 0,
      *effect(ctx) { const l = yield* pickLocation(ctx, noneOrMercs(ctx.g), 'Status Matters: which location?'); if (l && l !== 'home') yield* makeUncontrolled(ctx.g, l, ctx); },
    },
    {
      type: 'maneuver', label: 'engage the adversary (wound them if already engaged)', costMod: (ctx) => (isMercenary(adversary(ctx) ?? ctx.self) && adversary(ctx) ? -1 : 0),
      *effect(ctx) { const a = adversary(ctx); if (!a) return; if (a.engaged) yield* wound(ctx.g, a, 1, ctx, 'Status Matters'); else yield* engage(ctx.g, a, ctx); },
    },
  ],
});

// 3 · A Costly Accord (Bureaucracy)
// En Garde Diplomat Action: Target an opposing non-Leader that is en garde • They may engage. If they do not, claim this location.
register('A Costly Accord', {
  abilities: [{
    type: 'action', enGarde: true, trait: 'Diplomat', label: 'an opposing non-Leader engages, or you claim this location',
    targets: { foe: opposingCharacter((_ctx, c) => !isLeader(c) && !c.engaged, 'target an opposing en garde non-Leader') },
    *effect(ctx) { const w = cityOf(ctx); if (!(yield* mayEngage(ctx, ctx.targets.foe, 'they claim this location')) && w) yield* claim(ctx.g, w, ctx.player, ctx); },
  }],
});

// 3 · Bravado (Pride, Flourish)
// Duelist Reaction: When your adversary's round of a duel ends • Add a threat to your Duelist participant.
// (The duel ends only if there is no threat remaining in any threat pool.)
// Duelist Maneuver: +1[parry]
register('Bravado', {
  abilities: [
    {
      type: 'reaction', zone: 'hand', performer: 'none', label: 'add a threat to your Duelist participant (the duel goes on)', on: { event: 'roundEnd', moment: 'after' },
      when: (ctx) => {
        const d = ctx.g.duel, ender = ctx.ev?.card;
        if (!d || !ender || ender.controller === ctx.player) return false;
        const mine = adversaryOf(d, ender);
        return mine.controller === ctx.player && hasTrait(mine, 'Duelist') && !!ctx.g.whereIs(mine);
      },
      *effect(ctx) { const d = ctx.g.duel!; addThreat(ctx.g, d, adversaryOf(d, ctx.ev!.card!), 1); },
    },
    plus('+1 Parry', { parry: 1 }, { trait: 'Duelist' }),
  ],
});

// 3 · Celerity (Challenge)
// Duelist City Action: Engage your performer • They issue a [fin] challenge to target opposing character. Only characters with 3[fin]
// or more can intervene. These effects cannot be cancelled.
register('Celerity', {
  abilities: [{
    type: 'action', city: true, trait: 'Duelist', uncancellable: true, label: 'issue a Finesse challenge (cannot be cancelled)', costs: [engagePerformer],
    targets: { foe: opposingCharacter() },
    *effect(ctx) { yield* challenge(ctx.g, ctx.performer!, ctx.targets.foe, 'finesse', ctx, { canIntervene: (c) => stat(c, 'finesse') >= 3, uncancellable: true }); },
  }],
});

// 3 · Fraternité (Duty, Ad Hoc, Camaraderie)
// Reaction: When an ability is announced • Your character gains Musketeer until the action resolves.
// Reaction: When a challenge is issued • Your character gains Musketeer until the action resolves.
function* becomeMusketeer(ctx: Ctx) {
  const c = yield* pickOne(ctx, ctx.g.charactersOf(ctx.player).filter((x) => !hasTrait(x, 'Musketeer')), 'Fraternité: which character gains Musketeer?');
  if (!c) return;
  ctx.g.lasting.push({ until: 'action', source: 'Fraternité', mod: { kind: 'trait', trait: 'Musketeer', applies: (x) => x === c } });
  ctx.g.addLog(`${c.def.name} gains Musketeer until the action resolves.`);
}
const anyNonMusketeer = (ctx: Ctx) => ctx.g.charactersOf(ctx.player).some((x) => !hasTrait(x, 'Musketeer'));
register('Fraternité', {
  abilities: [
    { type: 'reaction', zone: 'hand', performer: 'none', label: 'your character gains Musketeer', on: { event: 'ability', moment: 'after' }, when: (ctx) => anyNonMusketeer(ctx) && ctx.ev?.card !== ctx.self, *effect(ctx) { yield* becomeMusketeer(ctx); } },
    { type: 'reaction', zone: 'hand', performer: 'none', label: 'your character gains Musketeer', on: { event: 'challenge', moment: 'after' }, when: anyNonMusketeer, *effect(ctx) { yield* becomeMusketeer(ctx); } },
  ],
});

// 3 · Iaijutsu Strike (Naito, ryu, Kenjutsu, Flourish)
// Duelist Maneuver: +1[riposte]. If this location is uncontrolled, claim it.
// Duelist Maneuver: +1[riposte]. If this location is controlled, it becomes uncontrolled.
register('Iaijutsu Strike', {
  abilities: [
    {
      type: 'maneuver', trait: 'Duelist', label: '+1 Riposte; claim this location if uncontrolled',
      *effect(ctx) { boostPlayed(ctx, { riposte: 1 }); const w = cityOf(ctx); if (w && !ctx.g.location(w)!.controller) yield* claim(ctx.g, w, ctx.player, ctx); },
    },
    {
      type: 'maneuver', trait: 'Duelist', label: '+1 Riposte; this location becomes uncontrolled',
      *effect(ctx) { boostPlayed(ctx, { riposte: 1 }); const w = cityOf(ctx); if (w && ctx.g.location(w)!.controller) yield* makeUncontrolled(ctx.g, w, ctx); },
    },
  ],
});

// 3 · It's Personal (Flourish, Aldana) — SailsDB shorthand.
// Maneuver: Participant was wounded this duel. Wound the Adversary, if they are destroyed claim the Location.
register("It's Personal", {
  manual: SHORTHAND,
  abilities: [{
    type: 'maneuver', label: 'wound the adversary (you were wounded this duel); claim if they are destroyed',
    when: (ctx) => !!ctx.performer && !!ctx.g.duel?.wounded.includes(ctx.performer.uuid),
    *effect(ctx) {
      const adv = adversary(ctx), w = cityOf(ctx);
      if (!adv) return;
      yield* wound(ctx.g, adv, 1, ctx, "It's Personal");
      if (!ctx.g.whereIs(adv) && w) yield* claim(ctx.g, w, ctx.player, ctx);
    },
  }],
});

// 3 · No More Words! (Challenge, Eisenfaust, Zeal)
// En Garde Action: Engage a Melee Weapon or Eisenfaust attachment equipped to your performer • They issue a [com] challenge to target opposing character.
register('No More Words!', {
  abilities: [{
    type: 'action', enGarde: true, label: 'engage your weapon: issue a Combat challenge', costs: [engageWeapon], targets: { foe: opposingCharacter() },
    *effect(ctx) { yield* challenge(ctx.g, ctx.performer!, ctx.targets.foe, 'combat', ctx); },
  }],
});

// 3 · Second Wind (Relentless, Zeal)
// City Action: If your performer has two or more wounds • They heal a wound.
// Gambling Maneuver: +1[Parry]. Your participant's threat is not converted to wounds this round unless your adversary is absent.
// (The threat remains for your next round.)
register('Second Wind', {
  abilities: [
    { type: 'action', city: true, label: 'heal a wound (two or more wounds)', when: (ctx) => ctx.performer!.wounds >= 2, *effect(ctx) { yield* heal(ctx.g, ctx.performer!, 1, ctx); } },
    {
      type: 'maneuver', gambling: true, label: "+1 Parry; your threat isn't converted to wounds this round",
      *effect(ctx) { boostPlayed(ctx, { parry: 1 }); const { d, me } = duelParts(ctx); if (d && me) d.holdThreat[me.uuid] = true; },
    },
  ],
});

// 3 · Severing Arc (Flourish, Dismemberment, Unique)
// After the adversary performs a Technique, if this card is in your dueling line, they suffer a wound.
// Duelist Maneuver: +1[thrust]. Engage the adversary and each of their equipped attachments.
register('Severing Arc', {
  abilities: [
    {
      type: 'forced', performer: 'none', label: 'the adversary suffers a wound', on: { event: 'technique', moment: 'after' },
      when: (ctx) => {
        const d = ctx.g.duel;
        return !!d && ctx.ev?.player !== ctx.self.owner && ctx.g.player(ctx.self.owner)!.zones.duelingLine.includes(ctx.self) && !!d.active;
      },
      *effect(ctx) { const a = ctx.g.duel?.active; if (a) yield* wound(ctx.g, a, 1, ctx, 'Severing Arc'); },
    },
    {
      type: 'maneuver', trait: 'Duelist', label: '+1 Thrust; engage the adversary and their attachments',
      *effect(ctx) {
        boostPlayed(ctx, { thrust: 1 });
        const a = adversary(ctx);
        if (!a) return;
        yield* engage(ctx.g, a, ctx);
        for (const x of a.attachments.filter((y) => !y.faceDown)) yield* engage(ctx.g, x, ctx);
      },
    },
  ],
});

// 3 · Victorious (Virtue, Flourish, Glory, Triumph)
// Forced: After your adversary is destroyed, if this card is in your dueling line • Draw a card.
// Gambling Maneuver: +1[Thrust].
/** "After your adversary is destroyed, if this card is in your dueling line". */
const adversaryDestroyed = (ctx: Ctx) => {
  const d = ctx.g.duel, c = ctx.ev?.card;
  return !!d && !!c && (c === d.challenger || c === d.target) && c.controller !== ctx.self.owner
    && ctx.g.player(ctx.self.owner)!.zones.duelingLine.includes(ctx.self);
};
register('Victorious', {
  abilities: [
    { type: 'forced', performer: 'none', label: 'draw a card', on: { event: 'destroy', moment: 'after' }, when: adversaryDestroyed, *effect(ctx) { yield* draw(ctx.g, ctx.self.owner!, 1, ctx); } },
    plus('+1 Thrust', { thrust: 1 }, { gambling: true }),
  ],
});

// 2 · Altruistic (Virtue)
// Reaction: When an opponent's ability would wound, move, or engage your character • Your performer at that location suffers those
// effects instead. (If they are able)
register('Altruistic', {
  abilities: [{
    type: 'reaction', zone: 'hand', label: 'your performer there suffers it instead', on: [{ event: 'wound', moment: 'before' }, { event: 'move', moment: 'before' }, { event: 'engage', moment: 'before' }],
    when: (ctx) => {
      const ev = ctx.ev, c = ev?.card;
      return !!c && !!ev?.source && ev.source.player !== ctx.player && c.controller === ctx.player && !ev.cancelled
        && !!ctx.performer && ctx.performer !== c && ctx.g.whereIs(ctx.performer) === ctx.g.whereIs(c);
    },
    *effect(ctx) {
      const ev = ctx.ev!, me = ctx.performer!, g = ctx.g;
      ev.cancelled = true;
      g.addLog(`${me.def.name} steps in for ${ev.card!.def.name}.`);
      if (ev.type === 'wound') yield* wound(g, me, ev.amount ?? 1, ev.source ?? null, 'Altruistic');
      else if (ev.type === 'engage') yield* engage(g, me, ev.source ?? null);
      else if (ev.to) yield* move(g, me, ev.to, ev.source ?? null);
    },
  }],
});

// 2 · Answering the Call (Flourish, Camaraderie, Duty)
// Maneuver: Until your next round, your target Mercenary at this location takes all wounds your participant would suffer instead.
register('Answering the Call', {
  abilities: [{
    type: 'maneuver', label: 'a Mercenary of yours here takes your wounds until your next round',
    targets: { merc: target('target your Mercenary at this location', (ctx) => mineAt(ctx.g, ctx.player, cityOf(ctx)).filter((c) => isMercenary(c) && c !== ctx.performer)) },
    *effect(ctx) {
      const g = ctx.g, d = g.duel, me = ctx.performer, merc = ctx.targets.merc as CardInstance;
      if (!d || !me) return;
      const until = d.round + 2; // your next round
      later(g, {
        label: `Answering the Call: ${merc.def.name} takes the wounds instead`, player: ctx.player, until: 'duel', once: false,
        on: { event: 'wound', moment: 'before' },
        when: (ev) => ev.card === me && !ev.cancelled && g.duel === d && d.round < until && !!g.whereIs(merc) && g.whereIs(merc) === g.whereIs(me),
        *effect(ev) { const n = ev.amount ?? 0; ev.cancelled = true; yield* wound(g, merc, n, ctx, 'Answering the Call'); },
      });
    },
  }],
});

// 2 · Arrogant (Flourish, Hubris, Challenge)
// City Action: Your performer issues a [Com] challenge to target opposing character with equal or lower [Inf].
// Gambling Maneuver: If your participant has more [Inf] than the adversary • +1[Riposte] and draw a card.
register('Arrogant', {
  abilities: [
    {
      type: 'action', city: true, label: 'issue a Combat challenge (equal or lower Influence)',
      targets: { foe: opposingCharacter((ctx, c) => stat(c, 'influence') <= stat(ctx.performer!, 'influence'), 'target an opposing character with equal or lower Influence') },
      *effect(ctx) { yield* challenge(ctx.g, ctx.performer!, ctx.targets.foe, 'combat', ctx); },
    },
    { type: 'maneuver', gambling: true, label: '+1 Riposte and draw a card (more Influence)', when: (ctx) => more(ctx, 'influence'), *effect(ctx) { boostPlayed(ctx, { riposte: 1 }); yield* draw(ctx.g, ctx.player, 1, ctx); } },
  ],
});

// 2 · Boon (Sorcery, Glamour)
// Sorcerer City Action: Engage your performer • Equip this card to a character at this location. This ability cannot be copied.
// The equipped character gains: "+1 [Com], [Fin], and [Inf]. At the end of the Day, discard this card."
register('Boon', {
  constant: (g, self) => {
    const h = hostOf(g, self);
    return h ? (['combat', 'finesse', 'influence'] as StatName[]).map((s) => ({ kind: 'stat' as const, stat: s, n: 1, applies: (c: CardInstance) => c === h })) : [];
  },
  abilities: [
    {
      type: 'action', city: true, trait: 'Sorcerer', label: 'equip this card to a character here (+1 Combat, Finesse, Influence)', costs: [engagePerformer],
      targets: { who: target('target a character at this location', (ctx) => charactersAt(ctx.g, cityOf(ctx))) },
      *effect(ctx) { yield* equip(ctx.g, ctx.targets.who, ctx.self, ctx.player, ctx); },
    },
    { type: 'forced', performer: 'none', label: 'discard this card at the end of the Day', on: { event: 'endOfDay', moment: 'after' }, when: (ctx) => !!hostOf(ctx.g, ctx.self), *effect(ctx) { ctx.g.discard(ctx.self); ctx.g.addLog('Boon is discarded.'); } },
  ],
});

// 2 · Cornered (Challenge, Hunt, Zeal)
// City Action: Engage your performer • They issue a [Com] challenge to target opposing Sorcerer or Monster. If they refuse, engage them.
// Wound any character that intervenes.
register('Cornered', {
  abilities: [{
    type: 'action', city: true, label: 'challenge a Sorcerer or Monster (engage them if they refuse)', costs: [engagePerformer],
    targets: { foe: opposingCharacter((_ctx, c) => isA(c, 'Sorcerer', 'Monster'), 'target an opposing Sorcerer or Monster') },
    *effect(ctx) {
      const foe = ctx.targets.foe as CardInstance;
      const r = yield* challenge(ctx.g, ctx.performer!, foe, 'combat', ctx, { *onIntervene(c) { yield* wound(ctx.g, c, 1, ctx, 'Cornered'); } });
      if (r === 'refused' && ctx.g.whereIs(foe)) yield* engage(ctx.g, foe, ctx);
    },
  }],
});

// 2 · Glorious (Virtue, Flourish)
// Forced: After your adversary is destroyed, if this card is in your dueling line • Your participant heals a wound.
// Gambling Maneuver: If your participant has equal or greater [Inf] than the adversary • Wound the adversary.
register('Glorious', {
  abilities: [
    {
      type: 'forced', performer: 'none', label: 'your participant heals a wound', on: { event: 'destroy', moment: 'after' }, when: adversaryDestroyed,
      *effect(ctx) { const d = ctx.g.duel; const mine = d && [d.challenger, d.target].find((c) => c.controller === ctx.self.owner); if (mine) yield* heal(ctx.g, mine, 1, ctx); },
    },
    { type: 'maneuver', gambling: true, label: 'wound the adversary (equal or more Influence)', when: (ctx) => more(ctx, 'influence', true), *effect(ctx) { yield* woundAdversary(ctx); } },
  ],
});

// 2 · Point of Order (Bureaucracy, Authority, Demoralize)
// City Action: Target an opposing character with lower [inf] than your performer • They may engage. If they do not, they must move to
// an adjacent City location.
register('Point of Order', {
  abilities: [{
    type: 'action', city: true, label: 'an opposing character with lower Influence engages, or moves away',
    targets: { foe: opposingCharacter((ctx, c) => stat(c, 'influence') < stat(ctx.performer!, 'influence'), 'target an opposing character with lower Influence') },
    *effect(ctx) {
      const foe = ctx.targets.foe as CardInstance;
      if (yield* mayEngage(ctx, foe, 'they move to an adjacent City location')) return;
      const w = ctx.g.whereIs(foe);
      const to = yield* pickLocation({ ...ctx, player: foe.controller! }, adjacentCity(w).filter((l) => l !== w), `Point of Order: move ${foe.def.name} where?`);
      if (to) yield* move(ctx.g, foe, to, ctx);
    },
  }],
});

// 2 · Rattle the Rigging (Challenge, Provocation)
// En Garde Action: Target opponent chooses one of their characters opposing your performer. The chosen character issues a [com]
// challenge to your performer. If your performer is a Duelist, their first combat card gains +1[riposte].
register('Rattle the Rigging', {
  abilities: [{
    type: 'action', enGarde: true, label: 'an opposing character (their choice) must challenge your performer',
    when: (ctx) => opposing(ctx.g, ctx.performer).length > 0,
    *effect(ctx) {
      const g = ctx.g, me = ctx.performer!;
      const foes = opposing(g, me);
      const opp = foes[0]?.controller;
      if (!opp) return;
      const who = yield* pickOne(ctx, foes.filter((c) => c.controller === opp), 'Rattle the Rigging: which of your characters challenges?', { chooser: opp });
      if (!who) return;
      yield* challenge(g, who, me, 'combat', ctx, {
        *onAccept(d) { if (hasTrait(me, 'Duelist') && d.target === me) nextRoundMod(d, me, { riposte: 1 }); },
      });
    },
  }],
});

// 2 · Tip the Scales (Flourish, Fortune)
// While your performer is a Scoundrel or Diplomat, this card has -1 cost.
// City Action: Move your performer to an adjacent City location with more Renown.
// Maneuver: +1[parry] or +1[thrust]
const richerNeighbours = (ctx: Ctx) => { const w = cityOf(ctx); return w ? adjacentCity(w).filter((l) => ctx.g.location(l)!.renown > ctx.g.location(w)!.renown) : []; };
register('Tip the Scales', {
  abilities: [
    {
      type: 'action', city: true, label: 'move to an adjacent location with more Renown', costMod: cheaperIfPerformer('Scoundrel', 'Diplomat'), when: (ctx) => richerNeighbours(ctx).length > 0,
      *effect(ctx) { const to = yield* pickLocation(ctx, richerNeighbours(ctx), 'Tip the Scales: move where?'); if (to) yield* move(ctx.g, ctx.performer!, to, ctx); },
    },
    { type: 'maneuver', label: '+1 Parry or +1 Thrust', *effect(ctx) { const p = yield* pickOption(ctx, 'Tip the Scales: choose', [{ id: 'parry', label: '+1 Parry' }, { id: 'thrust', label: '+1 Thrust' }]); boostPlayed(ctx, { [p]: 1 }); } },
  ],
});

// 2 · Vantage Point (Ranged, Ambush)
// En Garde Reaction: When a pressure occurs at an adjacent location, if your performer is equipped with a Ranged Weapon • Target opponent
// applies -1 to their total. Then, wound target character at that location unless they engage.
register('Vantage Point', {
  abilities: [{
    type: 'reaction', zone: 'hand', enGarde: true, label: "−1 to an opponent's total; wound a character there unless they engage", on: { event: 'pressure', moment: 'before' },
    when: (ctx) => { const w = ctx.performer && ctx.g.whereIs(ctx.performer), loc = ctx.ev?.location; return rangedWeapon(ctx.performer) && !!w && !!loc && w !== loc && (w === 'home' || adjacentCity(w).includes(loc)); },
    *effect(ctx) {
      const g = ctx.g, loc = ctx.ev!.location!, b = (ctx.ev!.data as { bonus: Record<string, number> }).bonus;
      const opp = g.opponentOf(ctx.player).id;
      b[opp] = (b[opp] ?? 0) - 1;
      g.addLog(`Vantage Point: −1 to ${g.player(opp)!.name}'s total.`);
      const c = yield* pickOne(ctx, charactersAt(g, loc), 'Vantage Point: target which character there?');
      if (c && !(yield* mayEngage(ctx, c, 'they are wounded'))) yield* wound(g, c, 1, ctx, 'Vantage Point');
    },
  }],
});

// 1 · A Fine Addition... (Extortion, Fortune, Villainous)
// En Garde Merchant Action: Take control of target attachment equipped to an opposing character and equip it to a your character at this
// location, paying all costs. Its last controller draws a card unless your Leader is a Villain.
register('A Fine Addition...', {
  abilities: [{
    type: 'action', enGarde: true, trait: 'Merchant', label: 'take an opposing attachment and equip it to your character here',
    targets: { att: target('target an attachment equipped to an opposing character', (ctx) => opposing(ctx.g, ctx.performer).flatMap((c) => c.attachments.filter((a) => !a.faceDown))) },
    *effect(ctx) {
      const g = ctx.g, att = ctx.targets.att as CardInstance, last = att.controller;
      const host = yield* pickOne(ctx, mineAt(g, ctx.player, cityOf(ctx)), `A Fine Addition: equip ${att.def.name} to which character?`);
      if (!host || !(yield* payAndEquip(ctx, att, host))) return;
      if (last && !hasTrait(g.leaderOf(ctx.player) ?? ctx.self, 'Villain')) yield* draw(g, last, 1, ctx);
    },
  }],
});

// 1 · Bernoulli's Approach (Flourish, Bernoulli)
// While the adversary has more wounds than your participant, this card has -1 cost.
// Duelist Maneuver: -3[thrust] • +2[riposte].
// Duelist Maneuver: -1[parry] • +2[thrust]
const valueCost = (k: 'riposte' | 'parry' | 'thrust', n: number): Cost => ({
  label: `−${n} ${k[0].toUpperCase()}${k.slice(1)}`, can: (ctx) => (ctx.g.duel?.played?.[k] ?? 0) >= n,
  *pay(ctx) { boostPlayed(ctx, { [k]: -n }); return true; },
});
const bernoulliCost = (ctx: Ctx) => { const { me, adv } = duelParts(ctx); return me && adv && adv.wounds > me.wounds ? -1 : 0; };
register("Bernoulli's Approach", {
  abilities: [
    { type: 'maneuver', trait: 'Duelist', label: '−3 Thrust: +2 Riposte', costs: [valueCost('thrust', 3)], costMod: bernoulliCost, *effect(ctx) { boostPlayed(ctx, { riposte: 2 }); } },
    { type: 'maneuver', trait: 'Duelist', label: '−1 Parry: +2 Thrust', costs: [valueCost('parry', 1)], costMod: bernoulliCost, *effect(ctx) { boostPlayed(ctx, { thrust: 2 }); } },
  ],
});

// 1 · Cats in Every Corner (Ad Hoc, Discovery)
// En Garde Academic Action: Discard an available City Card at this location • Look at the top five cards of the City Deck. You may add
// one to this location, then sink the rest. Then, your performer may perform another action.
register('Cats in Every Corner', {
  abilities: [{
    type: 'action', enGarde: true, trait: 'Academic', label: 'look at five City cards, add one here, then your performer acts again',
    costs: [{
      label: 'Discard an available City card at this location', can: (ctx) => available(ctx.g).some((c) => ctx.g.whereIs(c) === cityOf(ctx)),
      *pay(ctx) {
        const c = yield* pickOne(ctx, available(ctx.g).filter((x) => ctx.g.whereIs(x) === cityOf(ctx)), 'Cats in Every Corner: discard which City card?');
        if (!c) return false;
        ctx.g.discard(c); ctx.g.addLog(`${c.def.name} is discarded.`);
        return true;
      },
    }],
    *effect(ctx) {
      const g = ctx.g, w = cityOf(ctx), top = g.cityDeck.slice(0, 5);
      const pick = top.length ? yield* pickOne(ctx, top, 'Cats in Every Corner: add one to this location? (the rest sink)', { optional: true, reveal: true }) : null;
      for (const c of top) if (c !== pick) { g.detach(c); g.cityDeck.push(c); }
      if (pick && w) {
        g.detach(pick); g.cityDeck.unshift(pick); // put it on top, then reveal it here as a normal "add a City Card"
        yield* addCityCard(g, w, ctx);
      }
      if (ctx.performer && g.whereIs(ctx.performer)) grantActions(g, ctx.player, 1, ctx.performer);
    },
  }],
});

// 1 · Depose (Duty, Arrest, Justice)
// En Garde Musketeer Action: Target an opposing character • Move them and your performer to a City location you control, or one where you
// control a Leader.
register('Depose', {
  abilities: [{
    type: 'action', enGarde: true, trait: 'Musketeer', label: 'move an opposing character and your performer to a location you control (or where your Leader is)',
    when: (ctx) => cityLocations(ctx.g).some((l) => ctx.g.location(l)!.controller === ctx.player || ctx.g.whereIs(ctx.g.leaderOf(ctx.player) ?? ctx.self) === l),
    targets: { foe: opposingCharacter() },
    *effect(ctx) {
      const g = ctx.g;
      const dests = cityLocations(g).filter((l) => g.location(l)!.controller === ctx.player || (g.leaderOf(ctx.player) && g.whereIs(g.leaderOf(ctx.player)!) === l));
      const to = yield* pickLocation(ctx, dests, 'Depose: move them where?');
      if (!to) return;
      yield* move(g, ctx.targets.foe, to, ctx);
      yield* move(g, ctx.performer!, to, ctx);
    },
  }],
});

// 1 · Rapsodia (Discovery, Performance, Faith)
// While your performer is an Zealot, Academic, or Bard, this card has -1 cost.
// City Action: Engage your performer and lose control of a City location • Claim your performer's location.
register('Rapsodia', {
  abilities: [{
    type: 'action', city: true, label: "lose control of a location to claim your performer's location", costMod: cheaperIfPerformer('Zealot', 'Academic', 'Bard'),
    when: (ctx) => { const w = cityOf(ctx); return !!w && ctx.g.location(w)!.controller !== ctx.player; },
    costs: [engagePerformer, {
      label: 'Lose control of a City location', can: (ctx) => controlledCount(ctx.g, ctx.player) > 0,
      *pay(ctx) {
        const l = yield* pickLocation(ctx, ctx.g.locations.filter((x) => x.controller === ctx.player).map((x) => x.id), 'Rapsodia: lose control of which location?');
        return !!l && l !== 'home' && (yield* makeUncontrolled(ctx.g, l, ctx));
      },
    }],
    *effect(ctx) { const w = cityOf(ctx); if (w) yield* claim(ctx.g, w, ctx.player, ctx); },
  }],
});

// 1 · Solvente Universal (Alquimia, Acid, Chymystry)
// Academic City Action: Target an opposing equipped character • Send an attachment equipped to them to The Locker. Wound that character.
// Academic Maneuver: Wound the adversary.
register('Solvente Universal', {
  abilities: [
    {
      type: 'action', city: true, trait: 'Academic', label: 'send an opposing attachment to The Locker and wound its character',
      targets: { foe: opposingCharacter((_ctx, c) => c.attachments.some((a) => !a.faceDown), 'target an opposing equipped character') },
      *effect(ctx) {
        const foe = ctx.targets.foe as CardInstance;
        const a = yield* pickOne(ctx, foe.attachments.filter((x) => !x.faceDown), 'Solvente Universal: which attachment?');
        if (a) yield* sendToLocker(ctx.g, a, ctx);
        yield* wound(ctx.g, foe, 1, ctx, 'Solvente Universal');
      },
    },
    { type: 'maneuver', trait: 'Academic', label: 'wound the adversary', *effect(ctx) { yield* woundAdversary(ctx); } },
  ],
});

// 0 · Panacea (Alquimia, Spagyrics, Invigorant)
// When paying for this card, Alquimia and Discovery cards gain Wealth.
// Academic City Action: En garde a target character at your performer's location. They heal a wound.
// Academic Maneuver: En Garde your participant. They heal a wound.
register('Panacea', {
  payRule: { wealth: (c) => isA(c, 'Alquimia', 'Discovery') },
  abilities: [
    {
      type: 'action', city: true, trait: 'Academic', label: 'en garde a character here; they heal a wound',
      targets: { who: target("target a character at your performer's location", (ctx) => charactersAt(ctx.g, cityOf(ctx))) },
      *effect(ctx) { yield* enGarde(ctx.g, ctx.targets.who, ctx); yield* heal(ctx.g, ctx.targets.who, 1, ctx); },
    },
    { type: 'maneuver', trait: 'Academic', label: 'en garde your participant; they heal a wound', *effect(ctx) { yield* enGarde(ctx.g, ctx.performer!, ctx); yield* heal(ctx.g, ctx.performer!, 1, ctx); } },
  ],
});

// 0 · Provoking the Pack (Flourish, Camaraderie, Gang)
// City Action: If your performer is opposed • Move your adjacent Thug or Bodyguard to this location.
// Gambling Maneuver: If you control a Thug or Bodyguard at this location • +1[Riposte].
const thugOrBodyguard = (c: CardInstance) => isA(c, 'Thug', 'Bodyguard');
register('Provoking the Pack', {
  abilities: [
    {
      type: 'action', city: true, label: 'bring an adjacent Thug or Bodyguard here', when: (ctx) => opposing(ctx.g, ctx.performer).length > 0,
      targets: { who: target('target your adjacent Thug or Bodyguard', (ctx) => adjacentTo(ctx.g, cityOf(ctx)).filter((c) => c.controller === ctx.player && thugOrBodyguard(c))) },
      *effect(ctx) { const w = cityOf(ctx); if (w) yield* move(ctx.g, ctx.targets.who, w, ctx); },
    },
    plus('+1 Riposte (your Thug or Bodyguard here)', { riposte: 1 }, { gambling: true, when: (ctx) => mineAt(ctx.g, ctx.player, cityOf(ctx)).some((c) => c !== ctx.performer && thugOrBodyguard(c)) }),
  ],
});

