// ─────────────────────────────────────────────────────────────
// Attachments, most-played first (deck counts out of 117 public SailsDB decks, Nov 2026).
// Each script quotes the card's text above it (SailsDB wording).
//
// How to read an attachment script:
//   • Its abilities are performed by the character it is equipped to (performer 'equipped'),
//     so `ctx.performer` is the host. `hostOf(g, self)` finds the host from anywhere.
//   • "Engage this card" is `engageSelf`; "Destroy this card" is `destroySelf`.
//   • A Technique is used in a duel by the active participant; their attachments' Techniques count.
//   • "May only equip to your Duelist" is `canEquip`; the Equip action and every equip effect obey it.
//   • `constant` returns always-on rules while the card is equipped ("Equipped character gains Zealot").
// ─────────────────────────────────────────────────────────────
import { register } from '../engine/registry.ts';
import {
  addRenown, claim, destroy, discardFromHand, draw, engage, equip, heal, move, moveRenown, pressure, sendToLocker, sink, wound,
} from '../engine/effects.ts';
import { hasTrait } from '../engine/modifiers.ts';
import { abilitiesOf, canUse, hostOf, newCtx, useAbility } from '../engine/abilities.ts';
import { pickCards } from '../engine/proc.ts';
import { adversaryOf, challenge, nextRoundMod } from '../rules/duel.ts';
import { isCharacter, isLeader, stat, type CardInstance } from '../rules/stats.ts';
import {
  addThreat, adjacentCity, adversary, available, charactersAt, cityLocations, copyEffects, destroySelf, engagePerformer, engageSelf,
  equippedWith, isA, mayEngage, mineAt, opposing, opposingCharacter, pickLocation, pickOne, pickOption, target,
} from './dsl.ts';
import { boostPlayed } from './neutral.ts';
import type { Ability, CardScript, Cost, Ctx, Mod, Where } from '../engine/types.ts';
import type { Game } from '../Game.ts';
import type { LocationId } from '../../shared/types.ts';

// ── Helpers ──────────────────────────────────────────────────

/** "May only equip to your Duelist" (one of these traits, if any are given). */
const yours = (...traits: string[]): CardScript['canEquip'] => (_g, _self, host, player) =>
  host.controller === player && (traits.length === 0 || traits.some((t) => hasTrait(host, t)));
/** Always-on text that only applies to the equipped character: `on(g, self, (host) => [...mods])`. */
const forHost = (make: (host: CardInstance, g: Game) => Mod[]): CardScript['constant'] => (g, self) => {
  const h = hostOf(g, self);
  return h ? make(h, g) : [];
};
/** "Equipped character gains Zealot". */
const gains = (trait: string) => forHost((h) => [{ kind: 'trait', trait, applies: (c) => c === h }]);
/** The host's City location (null at Home). */
const hostCity = (ctx: Ctx): LocationId | null => {
  const h = hostOf(ctx.g, ctx.self), w = h ? ctx.g.whereIs(h) : null;
  return w && w !== 'home' ? w : null;
};
/** "−1 [Parry]" as a cost on a Technique. */
const valueCost = (k: 'riposte' | 'parry' | 'thrust', n: number): Cost => ({
  label: `−${n} ${k[0].toUpperCase()}${k.slice(1)}`, can: (ctx) => (ctx.g.duel?.played?.[k] ?? 0) >= n,
  *pay(ctx) { boostPlayed(ctx, { [k]: -n }); return true; },
});
const plusTech = (label: string, v: Parameters<typeof boostPlayed>[1], extra: Partial<Ability> = {}): Ability =>
  ({ type: 'technique', label, ...extra, *effect(ctx) { boostPlayed(ctx, v); } });
/** Is the host one of the two participants of the current duel? */
const hostInDuel = (ctx: Ctx) => { const d = ctx.g.duel, h = hostOf(ctx.g, ctx.self); return !!d && !!h && (d.challenger === h || d.target === h); };
const gainLethal = (ctx: Ctx) => { if (ctx.g.duel?.played) { ctx.g.duel.played.lethal = true; ctx.g.addLog(`${ctx.performer?.def.name} gains Lethal.`); } };

// ─────────────────────────────────────────────────────────────
// 23 · Concealed Flintlock (Flourish, Weapon, Ranged, Pistol, Stealth; Offhand)
// Maneuver: Equip this card to your participant from your dueling line. If they have 1[Com] or less, draw a card.
// Technique: Your adversary may suffer a wound. If they do not, +1[Parry].
register('Concealed Flintlock', {
  abilities: [
    {
      type: 'maneuver', label: 'equip this card to your participant (draw if Combat 1 or less)',
      *effect(ctx) {
        const me = ctx.performer;
        if (!me) return;
        if ((yield* equip(ctx.g, me, ctx.self, ctx.player, ctx)) && stat(me, 'combat') <= 1) yield* draw(ctx.g, ctx.player, 1, ctx);
      },
    },
    {
      type: 'technique', label: 'the adversary suffers a wound, or +1 Parry',
      *effect(ctx) {
        const a = adversary(ctx);
        const take = !!a?.controller && ctx.g.whereIs(a) !== null && (yield* pickOption(ctx, `Concealed Flintlock: ${a.def.name} suffers a wound, or ${ctx.performer!.def.name} gets +1 Parry`,
          [{ id: 'wound', label: `${a.def.name} suffers a wound` }, { id: 'parry', label: 'They get +1 Parry' }], a.controller)) === 'wound';
        if (take) yield* wound(ctx.g, a!, 1, ctx, 'Concealed Flintlock'); else boostPlayed(ctx, { parry: 1 });
      },
    },
  ],
});

// 22 · Dark Gift (Sorcery, Corruption, Unique)
// Action: Engage this card • Wound the equipped performer and move them to an adjacent location.
// Action: Engage this card • The equipped performer heals a wound.
register('Dark Gift', {
  abilities: [
    {
      type: 'action', label: 'wound the equipped character and move them to an adjacent location', costs: [engageSelf],
      *effect(ctx) {
        const me = ctx.performer!, w = ctx.g.whereIs(me);
        yield* wound(ctx.g, me, 1, ctx, 'Dark Gift');
        if (!ctx.g.whereIs(me)) return;
        const dests: Where[] = w === 'home' ? cityLocations(ctx.g) : [...adjacentCity(w).filter((l) => l !== w), 'home'];
        const to = yield* pickLocation(ctx, dests, 'Dark Gift: move where?');
        if (to) yield* move(ctx.g, me, to, ctx);
      },
    },
    { type: 'action', label: 'the equipped character heals a wound', costs: [engageSelf], when: (ctx) => (ctx.performer?.wounds ?? 0) > 0, *effect(ctx) { yield* heal(ctx.g, ctx.performer!, 1, ctx); } },
  ],
});

// 21 · Lodestone (Trinket, Compass)
// Opponents' abilities cannot move the equipped character Home.
// City Action: Sink this card • Move your performer Home.
register('Lodestone', {
  constant: forHost((h) => [{ kind: 'protect', what: 'moveHome', applies: (c, src) => c === h && !!src && src.player !== h.controller }]),
  abilities: [{
    type: 'action', city: true, label: 'sink this card: move the equipped character Home',
    costs: [{ label: 'Sink this card', can: () => true, *pay(ctx) { sink(ctx.g, ctx.self); ctx.g.addLog('Lodestone sinks to the bottom of its deck.'); return true; } }],
    *effect(ctx) { yield* move(ctx.g, ctx.performer!, 'home', ctx); },
  }],
});

// 20 · Langschwert (Weapon, Melee, Sword)
// Technique: +1 [Thrust]. Technique: +1 [Thrust]. (Two Techniques: one per round, each once per duel.)
register('Langschwert', { abilities: [plusTech('+1 Thrust', { thrust: 1 }), plusTech('+1 Thrust (second)', { thrust: 1 })] });

// 20 · Tabard of the Fallen Musketeer (Attire, Tabard, Oathsworn, Unique)
// May only equip to your non-Diplomat and they gain Musketeer.
// City Action: Engage the equipped performer • Pressure with [Inf]. You succeed even if tied. If successful, claim this location.
register('Tabard of the Fallen Musketeer', {
  canEquip: (_g, _self, host, player) => host.controller === player && !hasTrait(host, 'Diplomat'),
  constant: gains('Musketeer'),
  abilities: [{
    type: 'action', city: true, label: 'pressure with Influence (ties win) to claim', costs: [engagePerformer],
    *effect(ctx) {
      const w = hostCity(ctx);
      if (w && (yield* pressure(ctx.g, w, ctx.player, 'influence', ctx.performer, ctx, { tieWins: true }))) yield* claim(ctx.g, w, ctx.player, ctx);
    },
  }],
});

// 20 · Throwing Knife (Weapon, Ranged, Knife)
// Technique: Destroy this card • +1 Thrust.
register('Throwing Knife', { abilities: [plusTech('destroy this card: +1 Thrust', { thrust: 1 }, { costs: [destroySelf] })] });

// 18 · Stiletto (Weapon, Melee, Knife, Ambrogia)
// Reaction: When a challenge is issued at this location, engage this card • Wound the challenger or the character they challenged.
// (This occurs before intervening.)
register('Stiletto', {
  abilities: [{
    type: 'reaction', performer: 'none', label: 'wound the challenger or the challenged character', on: { event: 'challenge', moment: 'after' },
    when: (ctx) => { const w = hostCity(ctx); return !!w && ctx.g.whereIs(ctx.ev?.card ?? ctx.self) === w; },
    costs: [engageSelf],
    *effect(ctx) {
      const ch = ctx.ev!.data!.challenger as CardInstance, t = ctx.ev!.card!;
      const c = yield* pickOne(ctx, [ch, t].filter((x) => ctx.g.whereIs(x)), 'Stiletto: wound which character?');
      if (c) yield* wound(ctx.g, c, 1, ctx, 'Stiletto');
    },
  }],
});

// 17 · Mastercrafted Rapier (Weapon, Melee, Sword)
// May only equip to your Duelist. Technique: +1 [Riposte].
register('Mastercrafted Rapier', { canEquip: yours('Duelist'), abilities: [plusTech('+1 Riposte', { riposte: 1 })] });

// 16 · Corpse Speak (Sorcery, Unguent)
// May only equip to your Sorcerer. The equipped character's [Inf] is set to 0.
// Action: Engage the equipped performer • Play target risk from your discard pile as if it was from your hand. Send this card to The Locker.
const riskActionsInDiscard = (ctx: Ctx) => ctx.g.player(ctx.player)!.zones.discard.filter((r) => {
  const ab = r.def.type === 'risk' && abilitiesOf(r).find((a) => a.type === 'action');
  // The performer must be able to stay as engaged as the risk needs: we only check the risk could be played at all.
  return !!ab && canUse(ctx.g, newCtx(ctx.g, r, ab, ctx.player), { playFrom: true });
});
register('Corpse Speak', {
  canEquip: yours('Sorcerer'),
  constant: forHost((h) => [{ kind: 'setStat', stat: 'influence', value: 0, applies: (c) => c === h }]),
  abilities: [{
    type: 'action', label: 'play a risk from your discard pile, then this card goes to The Locker', costs: [engagePerformer],
    targets: { risk: target('target a risk in your discard pile', riskActionsInDiscard) },
    *effect(ctx) {
      const r = ctx.targets.risk as CardInstance;
      const ab = abilitiesOf(r).find((a) => a.type === 'action');
      if (ab) yield* useAbility(ctx.g, r, ab, ctx.player, undefined, { playFrom: true });
      if (hostOf(ctx.g, ctx.self)) yield* sendToLocker(ctx.g, ctx.self, ctx);
    },
  }],
});

// 16 · Polished Flintlock (Weapon, Ranged, Pistol)
// City Action: Target an opposing character • They may engage. If they do not, wound them and engage this card.
// Technique: Engage this card • Gain Lethal.
register('Polished Flintlock', {
  abilities: [
    {
      type: 'action', city: true, label: 'an opposing character engages, or is wounded', targets: { foe: opposingCharacter() },
      *effect(ctx) {
        if (yield* mayEngage(ctx, ctx.targets.foe, 'they are wounded')) return;
        yield* wound(ctx.g, ctx.targets.foe, 1, ctx, 'Polished Flintlock');
        yield* engage(ctx.g, ctx.self, ctx);
      },
    },
    { type: 'technique', label: 'engage this card: gain Lethal', costs: [engageSelf], *effect(ctx) { gainLethal(ctx); } },
  ],
});

// 15 · Gallegos Blade (Weapon, Melee, Sword, Aldana)
// When the equipped character gambles during a duel, reveal an additional card.
// Technique: -1 [Parry] • During the adversary's next round, they reveal one less card when they gamble.
register('Gallegos Blade', {
  constant: forHost((h) => [{ kind: 'gambleExtra', n: 1, applies: (c) => c === h }]),
  abilities: [{
    type: 'technique', label: "−1 Parry: the adversary reveals one less card next round", costs: [valueCost('parry', 1)],
    *effect(ctx) { const d = ctx.g.duel, a = adversary(ctx); if (d && a) { d.revealMod[a.uuid] = (d.revealMod[a.uuid] ?? 0) - 1; ctx.g.addLog(`${a.def.name} reveals one less card if they gamble next round.`); } },
  }],
});

// 15 · Mysta (Animal, Cat, Menace, Unique)
// Forced: When this card would be put in the discard pile, sink it instead.
// Technique: The adversary cannot gamble during their next round.
// Reaction: After an opposing character issues a challenge • Equip this card to your character at this location.
register('Mysta', {
  whenDiscarded: (g, self) => {
    const owner = g.player(self.owner);
    if (!owner) return false;
    owner.zones.factionDeck.push(self);
    g.addLog('Mysta sinks to the bottom of its deck instead.');
    return true;
  },
  abilities: [
    {
      type: 'technique', label: 'the adversary cannot gamble next round',
      *effect(ctx) { const d = ctx.g.duel, a = adversary(ctx); if (d && a) { d.noGamble[a.uuid] = true; ctx.g.addLog(`${a.def.name} cannot gamble next round.`); } },
    },
    {
      type: 'reaction', zone: 'hand', performer: 'none', label: 'equip Mysta to your character there', on: { event: 'challenge', moment: 'after' },
      when: (ctx) => {
        const ch = ctx.ev?.data?.challenger as CardInstance | undefined;
        return !!ch && ch.controller !== ctx.player && mineAt(ctx.g, ctx.player, ctx.g.whereIs(ch)).length > 0;
      },
      *effect(ctx) {
        const ch = ctx.ev!.data!.challenger as CardInstance;
        const host = yield* pickOne(ctx, mineAt(ctx.g, ctx.player, ctx.g.whereIs(ch)), 'Mysta: equip to which character?');
        if (host) yield* equip(ctx.g, host, ctx.self, ctx.player, ctx);
      },
    },
  ],
});

// 13 · Cavalier Hat (Attire, Hat)
// May only equip to your Duelist. City Action: Engage the equipped performer • They issue a [Fin] challenge to target opposing character.
register('Cavalier Hat', {
  canEquip: yours('Duelist'),
  abilities: [{
    type: 'action', city: true, label: 'issue a Finesse challenge', costs: [engagePerformer], targets: { foe: opposingCharacter() },
    *effect(ctx) { yield* challenge(ctx.g, ctx.performer!, ctx.targets.foe, 'finesse', ctx); },
  }],
});

// 13 · Cross of the Martyrs (Holy, Relic, Battle Standard, Unique)
// Cannot equip to Sorcerers. Equipped character gains Zealot.
// Reaction: When an opponent targets your character at this location, wound your performer • That opponent targets your performer instead.
register('Cross of the Martyrs', {
  canEquip: (_g, _self, host, player) => host.controller === player && !hasTrait(host, 'Sorcerer'),
  constant: gains('Zealot'),
  abilities: [{
    type: 'reaction', label: 'the equipped character becomes the target instead', on: { event: 'target', moment: 'after' },
    when: (ctx) => {
      const src = ctx.ev?.source, t = ctx.ev?.card, me = ctx.performer;
      return !!src && !!t && !!me && src.player !== ctx.player && !src.cancelled && t.controller === ctx.player && t !== me
        && !!hostCity(ctx) && ctx.g.whereIs(t) === hostCity(ctx) && Object.values(src.targets).includes(t);
    },
    costs: [{ label: 'Wound your performer', can: (ctx) => !!ctx.performer, *pay(ctx) { yield* wound(ctx.g, ctx.performer!, 1, ctx, 'Cross of the Martyrs'); return true; } }],
    *effect(ctx) {
      const src = ctx.ev!.source!, t = ctx.ev!.card!, me = ctx.performer!;
      if (!ctx.g.whereIs(me)) return;
      for (const [k, v] of Object.entries(src.targets)) if (v === t) src.targets[k] = me;
      ctx.g.addLog(`${me.def.name} becomes the target instead of ${t.def.name}.`);
    },
  }],
});

// 13 · El Gato's Mask (Attire, Mask, Unique)
// Equipped character gains Scoundrel.
// Gambling Technique: If your participant has greater [Fin] than the adversary • Reveal two random cards from their hand. They choose and
// discard one revealed attachment. (If any were attachments.)
register("El Gato's Mask", {
  constant: gains('Scoundrel'),
  abilities: [{
    type: 'technique', gambling: true, label: "reveal two random cards from the adversary's hand; they discard a revealed attachment",
    when: (ctx) => { const a = adversary(ctx); return !!a && !!ctx.performer && stat(ctx.performer, 'finesse') > stat(a, 'finesse'); },
    *effect(ctx) {
      const a = adversary(ctx), p = a?.controller ? ctx.g.player(a.controller) : null;
      if (!p) return;
      const shown = [...p.zones.hand].sort(() => Math.random() - 0.5).slice(0, 2);
      ctx.g.addLog(`El Gato's Mask reveals ${shown.map((c) => c.def.name).join(' and ') || 'nothing'} from ${p.name}'s hand.`);
      const atts = shown.filter((c) => c.def.type === 'attachment');
      if (!atts.length) return;
      const c = yield* pickOne({ ...ctx, player: p.id }, atts, "El Gato's Mask: discard which revealed attachment?", { reveal: true });
      if (c) yield* discardFromHand(ctx.g, p.id, 1, ctx, { filter: (x) => x === c });
    },
  }],
});

// 13 · Harpoon (Weapon, Ranged, Harpoon)
// Gambling Technique: Engage this card • The adversary has -1[Fin], cannot be swapped, and cannot move for the remainder of the duel.
register('Harpoon', {
  abilities: [{
    type: 'technique', gambling: true, label: "engage this card: the adversary has −1 Finesse and can't move or be swapped", costs: [engageSelf],
    *effect(ctx) {
      const a = adversary(ctx);
      if (!a) return;
      ctx.g.lasting.push(
        { until: 'duel', source: 'Harpoon', mod: { kind: 'stat', stat: 'finesse', n: -1, applies: (c) => c === a } },
        { until: 'duel', source: 'Harpoon', mod: { kind: 'cannot', what: 'move', applies: (c) => c === a } },
        { until: 'duel', source: 'Harpoon', mod: { kind: 'cannot', what: 'swap', applies: (c) => c === a } },
      );
      ctx.g.addLog(`${a.def.name} is harpooned: −1 Finesse, cannot move or be swapped for the rest of the duel.`);
    },
  }],
});

// 12 · Grandfather's Hammer (Weapon, Melee, Hammer, Unique)
// Reaction: After your round of the duel begins • Unequip this card and play it as your combat card. Gain Lethal.
// Technique: +2 [Thrust].
register("Grandfather's Hammer", {
  abilities: [
    {
      type: 'reaction', performer: 'none', label: 'play the Hammer as your combat card, with Lethal', on: { event: 'roundStart', moment: 'after' },
      when: (ctx) => { const h = hostOf(ctx.g, ctx.self); return !!h && ctx.ev?.card === h && h.controller === ctx.player && !!ctx.g.duel && !ctx.g.duel.forcedCard; },
      *effect(ctx) { ctx.g.duel!.forcedCard = { card: ctx.self, lethal: true }; ctx.g.addLog("Grandfather's Hammer will be this round's combat card."); },
    },
    plusTech('+2 Thrust', { thrust: 2 }),
  ],
});

// 12 · Mireli Sabre (Weapon, Melee, Sword, Mireli)
// Technique: +1[Parry] if the equipped participant has 2 [Fin] or more; and +1 [Thrust] if the equipped participant has 3 [Combat] or more.
register('Mireli Sabre', {
  abilities: [{
    type: 'technique', label: '+1 Parry (Finesse 2+) and +1 Thrust (Combat 3+)',
    when: (ctx) => !!ctx.performer && (stat(ctx.performer, 'finesse') >= 2 || stat(ctx.performer, 'combat') >= 3),
    *effect(ctx) {
      const me = ctx.performer!;
      boostPlayed(ctx, { parry: stat(me, 'finesse') >= 2 ? 1 : 0, thrust: stat(me, 'combat') >= 3 ? 1 : 0 });
    },
  }],
});

// 12 · Temnota (Poluchatel, Animal, Raven, Unique)
// Equipped character gains Sorcerer.
// City Action: Target an available attachment at this location • Send it to The Locker. Then, if it was an Artifact, add a Renown to this location.
register('Temnota', {
  constant: gains('Sorcerer'),
  abilities: [{
    type: 'action', city: true, label: 'send an available attachment here to The Locker (Artifact: add a Renown)',
    targets: { att: target('target an available attachment at this location', (ctx) => available(ctx.g, (c) => c.def.type === 'attachment').filter((c) => ctx.g.whereIs(c) === hostCity(ctx))) },
    *effect(ctx) {
      const a = ctx.targets.att as CardInstance, w = hostCity(ctx);
      const artifact = hasTrait(a, 'Artifact');
      yield* sendToLocker(ctx.g, a, ctx);
      if (artifact && w) yield* addRenown(ctx.g, w, 1, ctx);
    },
  }],
});

// 12 · The Cat's Glass (Trinket, Unique)
// Reaction: When a character at this location accepts a challenge, engage this card • For the rest of the duel, while the adversary is at
// this location, they reveal one less card when gambling. ("The adversary" = the participant of the other side.)
register("The Cat's Glass", {
  abilities: [{
    type: 'reaction', performer: 'none', label: 'the adversary reveals one less card when gambling here', on: { event: 'accept', moment: 'after' },
    when: (ctx) => { const w = hostCity(ctx), d = ctx.g.duel; return !!w && !!d && ctx.g.whereIs(ctx.ev?.card ?? ctx.self) === w && [d.challenger, d.target].some((c) => c.controller !== ctx.player); },
    costs: [engageSelf],
    *effect(ctx) {
      const d = ctx.g.duel!, w = hostCity(ctx)!;
      const them = [d.challenger, d.target].find((c) => c.controller !== ctx.player)!;
      ctx.g.lasting.push({ until: 'duel', source: "The Cat's Glass", mod: { kind: 'gambleExtra', n: -1, applies: (c) => c === them && ctx.g.whereIs(c) === w } });
      ctx.g.addLog(`${them.def.name} reveals one less card when gambling here, for the rest of the duel.`);
    },
  }],
});

// 11 · Kaspar's Panzerhand (Armor, Eisenfaust, Unique; Offhand)
// Offhand. This card cannot be moved.
// Reaction: When the equipped participant's adversary announces a Technique • Cancel its effects.
// Technique: If the equipped character has a Melee Weapon • +1 [Riposte].
/** "When the equipped participant's adversary announces a Technique/Maneuver": an 'ability' event by the other side. */
const adversaryAnnounces = (ctx: Ctx, types: string[]) => {
  const src = ctx.ev?.source;
  return hostInDuel(ctx) && !!src && src.player !== ctx.player && types.includes(src.ability.type) && !src.cancelled;
};
register("Kaspar's Panzerhand", {
  abilities: [
    { type: 'reaction', performer: 'none', label: "cancel the adversary's Technique", on: { event: 'ability', moment: 'after' }, when: (ctx) => adversaryAnnounces(ctx, ['technique']), *effect(ctx) { ctx.ev!.source!.cancelled = true; } },
    plusTech('+1 Riposte (with a Melee Weapon)', { riposte: 1 }, { when: (ctx) => equippedWith(ctx.performer, 'Melee', 'Weapon') }),
  ],
});

// 11 · Sabre (Weapon, Melee, Sword)
// Technique: +1 [thr]. Technique: Engage this card • +1 [rip].
register('Sabre', { abilities: [plusTech('+1 Thrust', { thrust: 1 }), plusTech('engage this card: +1 Riposte', { riposte: 1 }, { costs: [engageSelf] })] });

// 10 · Kaiser Schnurrbart (Animal, Hound, Tracker, Unique)
// Equipped character gains Hunter.
// City Reaction: After an opposing character moves to an adjacent City location, engage this card • Move the equipped character to their new
// location and engage that character.
register('Kaiser Schnurrbart', {
  constant: gains('Hunter'),
  abilities: [{
    type: 'reaction', city: true, label: 'follow them and engage them', on: { event: 'move', moment: 'after' },
    when: (ctx) => {
      const ev = ctx.ev, c = ev?.card, w = hostCity(ctx);
      return !!c && !!w && c.controller !== ctx.player && isCharacter(c) && ev.from === w && !!ev.to && ev.to !== 'home' && adjacentCity(w).includes(ev.to as LocationId);
    },
    costs: [engageSelf],
    *effect(ctx) {
      const c = ctx.ev!.card!, to = ctx.g.whereIs(c);
      if (!to || to === 'home') return;
      yield* move(ctx.g, ctx.performer!, to, ctx);
      yield* engage(ctx.g, c, ctx);
    },
  }],
});

// 10 · Main Gauche (Weapon, Melee, Dagger; Offhand)
// May only equip to your Duelist. Technique: +1[Parry]. If your participant has 3[fin] or more, +1[Riposte] instead.
register('Main Gauche', {
  canEquip: yours('Duelist'),
  abilities: [{ type: 'technique', label: '+1 Parry (+1 Riposte instead with Finesse 3+)', *effect(ctx) { boostPlayed(ctx, stat(ctx.performer!, 'finesse') >= 3 ? { riposte: 1 } : { parry: 1 }); } }],
});

// 9 · Croc de Lion (Weapon, Melee, Dagger, Unique; Offhand)
// Duelist Technique: Engage target attachment equipped to the adversary.
// Duelist Technique: Destroy target engaged attachment equipped to the adversary.
const advAttachments = (ctx: Ctx) => adversary(ctx)?.attachments.filter((a) => !a.faceDown) ?? [];
register('Croc de Lion', {
  abilities: [
    {
      type: 'technique', trait: 'Duelist', label: "engage an attachment on the adversary",
      targets: { att: target('target an en garde attachment on the adversary', (ctx) => advAttachments(ctx).filter((a) => !a.engaged)) },
      *effect(ctx) { yield* engage(ctx.g, ctx.targets.att, ctx); },
    },
    {
      type: 'technique', trait: 'Duelist', label: 'destroy an engaged attachment on the adversary',
      targets: { att: target('target an engaged attachment on the adversary', (ctx) => advAttachments(ctx).filter((a) => a.engaged)) },
      *effect(ctx) { yield* destroy(ctx.g, ctx.targets.att, ctx); },
    },
  ],
});

// 9 · Éventail (Attire, Fan)
// May only equip to your Diplomat. While equipped character is en garde, they gain +1[Inf].
register('Éventail', {
  canEquip: yours('Diplomat'),
  constant: forHost((h) => [{ kind: 'stat', stat: 'influence', n: 1, applies: (c) => c === h && !c.engaged }]),
});

// 9 · The Red Scepter (Attire, Heirloom, Unique)
// May only equip to your Red Hand. Technique: Wound your other character at this location and engage this card • +1[Parry].
const otherHere = (ctx: Ctx) => mineAt(ctx.g, ctx.player, hostCity(ctx)).filter((c) => c !== ctx.performer && (!ctx.g.duel || (c !== ctx.g.duel.challenger && c !== ctx.g.duel.target)));
register('The Red Scepter', {
  canEquip: yours('Red Hand'),
  abilities: [plusTech('wound another of your characters here, engage this card: +1 Parry', { parry: 1 }, {
    costs: [{
      label: 'Wound your other character at this location', can: (ctx) => otherHere(ctx).length > 0,
      *pay(ctx) { const c = yield* pickOne(ctx, otherHere(ctx), 'The Red Scepter: wound which of your characters?'); if (!c) return false; yield* wound(ctx.g, c, 1, ctx, 'The Red Scepter'); return true; },
    }, engageSelf],
  })],
});

// 8 · Dame of Swords (Trinket, Card, Relic, Unique)
// Technique: Copy the effects of a Technique on your participant or one of their attachments. Sink this card.
const ownTechniques = (ctx: Ctx) => {
  const me = ctx.performer;
  if (!me) return [];
  // Never another Dame of Swords: two copying each other would copy forever.
  return [me, ...me.attachments.filter((a) => !a.faceDown && a !== ctx.self && a.def.name !== 'Dame of Swords')].flatMap((c) => abilitiesOf(c).filter((a) => a.type === 'technique').map((ability) => ({ card: c, ability })));
};
register('Dame of Swords', {
  abilities: [{
    type: 'technique', label: 'copy a Technique of your participant or their attachments, then sink this card', when: (ctx) => ownTechniques(ctx).length > 0,
    *effect(ctx) {
      const options = ownTechniques(ctx);
      const pick = yield* pickOption(ctx, 'Dame of Swords: copy which Technique?', options.map((o, i) => ({ id: String(i), label: `${o.card.def.name}: ${o.ability.label}` })));
      const o = options[Number(pick)];
      if (o) { ctx.g.addLog(`Dame of Swords copies ${o.card.def.name}: ${o.ability.label}.`); yield* copyEffects(ctx, o.ability); }
      if (ctx.g.find(ctx.self.uuid)) { sink(ctx.g, ctx.self); ctx.g.addLog('Dame of Swords sinks to the bottom of its deck.'); }
    },
  }],
});

// 8 · Sturdy Shield (Armor, Shield; Offhand)
// May only equip to your character with 2[com] or more. Technique: Engage this card • +1[parry]. Gambling Technique: +1[parry].
register('Sturdy Shield', {
  canEquip: (_g, _self, host, player) => host.controller === player && stat(host, 'combat') >= 2,
  abilities: [plusTech('engage this card: +1 Parry', { parry: 1 }, { costs: [engageSelf] }), plusTech('+1 Parry (gambled card)', { parry: 1 }, { gambling: true })],
});

// 8 · Syrneth Compass (Artifact, Syrneth, Unique)
// City Action: Engage this card • Move the equipped character to a location where there is a Scion or an Artifact. (The Artifact may be available or equipped.)
const compassTargets = (ctx: Ctx) => cityLocations(ctx.g).filter((l) => l !== ctx.g.whereIs(ctx.performer!) && ctx.g.location(l)!.cards.some((c) =>
  (isCharacter(c) && hasTrait(c, 'Scion')) || hasTrait(c, 'Artifact') || c.attachments.some((a) => a !== ctx.self && !a.faceDown && hasTrait(a, 'Artifact'))));
register('Syrneth Compass', {
  abilities: [{
    type: 'action', city: true, label: 'move to a location with a Scion or an Artifact', costs: [engageSelf], when: (ctx) => compassTargets(ctx).length > 0,
    *effect(ctx) { const to = yield* pickLocation(ctx, compassTargets(ctx), 'Syrneth Compass: move where?'); if (to) yield* move(ctx.g, ctx.performer!, to, ctx); },
  }],
});

// 8 · Torres Cloak (Weapon, Melee, Cloak, Torres; Offhand)
// May only equip to your Duelist.
// Reaction: When the equipped participant's adversary would resolve a Maneuver or Technique, engage this card • Cancel the effects unless they discard a card.
register('Torres Cloak', {
  canEquip: yours('Duelist'),
  abilities: [{
    type: 'reaction', performer: 'none', label: 'cancel their Maneuver or Technique unless they discard a card', on: { event: 'ability', moment: 'after' },
    when: (ctx) => adversaryAnnounces(ctx, ['technique', 'maneuver']), costs: [engageSelf],
    *effect(ctx) {
      const src = ctx.ev!.source!, them = src.player;
      const hand = ctx.g.player(them)!.zones.hand;
      if (hand.length && (yield* pickOption(ctx, `Torres Cloak: discard a card, or ${src.self.def.name} is cancelled`, [{ id: 'discard', label: 'Discard a card' }, { id: 'cancel', label: 'Let it be cancelled' }], them)) === 'discard') {
        yield* discardFromHand(ctx.g, them, 1, ctx);
        return;
      }
      src.cancelled = true;
    },
  }],
});

// 8 · Unsavory Salve (Sorcery, Unguent)
// May only equip to your character that has a Weapon. (If they lose their Weapon, destroy this card.)
// Technique: -1 [Thrust] • Wound the adversary. (Must have minimum of 1 Thrust)
const hasWeapon = (h: CardInstance) => equippedWith(h, 'Weapon');
register('Unsavory Salve', {
  canEquip: (_g, _self, host, player) => host.controller === player && hasWeapon(host),
  mustStay: (_g, _self, host) => hasWeapon(host),
  abilities: [{
    type: 'technique', label: '−1 Thrust: wound the adversary', costs: [valueCost('thrust', 1)],
    *effect(ctx) { const a = adversary(ctx); if (a) yield* wound(ctx.g, a, 1, ctx, 'Unsavory Salve'); },
  }],
});

// 7 · Improvised Weapon (Flourish, Weapon, Melee, Ad Hoc)
// Reaction: When your round ends, equip this card to your participant from your dueling line ignoring all costs.
// Technique: Destroy this card • +1 [Thrust].
// Maneuver: +1 [Parry].
register('Improvised Weapon', {
  abilities: [
    {
      type: 'reaction', performer: 'none', label: 'equip it to your participant', on: { event: 'roundEnd', moment: 'after' },
      when: (ctx) => !!ctx.g.duel && ctx.g.player(ctx.self.owner)!.zones.duelingLine.includes(ctx.self) && ctx.ev?.card?.controller === ctx.self.owner && !!ctx.g.whereIs(ctx.ev.card),
      *effect(ctx) { yield* equip(ctx.g, ctx.ev!.card!, ctx.self, ctx.player, ctx); },
    },
    plusTech('destroy this card: +1 Thrust', { thrust: 1 }, { costs: [destroySelf] }),
    { type: 'maneuver', label: '+1 Parry', *effect(ctx) { boostPlayed(ctx, { parry: 1 }); } },
  ],
});

// 7 · Matushka's Shears (Weapon, Melee, Dar Matushki, Unique)
// May only equip to your Strega.
// Sorcerer City Reaction: When an opposing character is sent to The Locker, engage this card • Their controller wounds their Leader unless they
// sink two cards from their hand.
register("Matushka's Shears", {
  canEquip: yours('Strega'),
  abilities: [{
    type: 'reaction', city: true, trait: 'Sorcerer', label: 'their Leader is wounded unless they sink two cards', on: { event: 'toLocker', moment: 'after' },
    when: (ctx) => { const was = ctx.ev?.was; return !!was && !!was.controller && was.controller !== ctx.player && !!hostCity(ctx) && was.where === hostCity(ctx) && isCharacter(ctx.ev!.card!); },
    costs: [engageSelf],
    *effect(ctx) {
      const them = ctx.ev!.was!.controller!, g = ctx.g, p = g.player(them)!;
      if (p.zones.hand.length >= 2 && (yield* pickOption(ctx, "Matushka's Shears: sink two cards from your hand, or your Leader is wounded", [{ id: 'sink', label: 'Sink two cards' }, { id: 'wound', label: 'Wound my Leader' }], them)) === 'sink') {
        const ids = yield* pickCards(g, them, "Matushka's Shears: sink which two cards?", p.zones.hand.map((c) => c.uuid), { min: 2, max: 2, okLabel: 'Sink' });
        for (const c of p.zones.hand.filter((x) => ids.includes(x.uuid))) sink(g, c);
        g.addLog(`${p.name} sinks two cards.`);
        return;
      }
      const l = g.leaderOf(them);
      if (l) yield* wound(g, l, 1, ctx, "Matushka's Shears");
    },
  }],
});

// 5 · Leather Spaulders (Armor; *+1 Resolve)
// May only equip to your character with 2[fin] or more.
// Reaction: When an opponent's ability would wound the equipped character, engage this card • Ignore that wound. (The wound is not taken.)
register('Leather Spaulders', {
  canEquip: (_g, _self, host, player) => host.controller === player && stat(host, 'finesse') >= 2,
  abilities: [{
    type: 'reaction', performer: 'none', label: 'ignore the wound', on: { event: 'wound', moment: 'before' },
    when: (ctx) => !!ctx.ev?.source && ctx.ev.source.player !== ctx.player && ctx.ev.card === hostOf(ctx.g, ctx.self) && !ctx.ev.cancelled,
    costs: [engageSelf],
    *effect(ctx) { ctx.ev!.cancelled = true; ctx.g.addLog(`${ctx.ev!.card!.def.name} ignores the wound.`); },
  }],
});

// 5 · Panzerhand (Armor, Eisenfaust; Offhand)
// Reaction: When equipped participant's adversary announces a combat card • It has -1 [Riposte].
// Technique: The adversary cannot activate Techniques during their next round.
register('Panzerhand', {
  abilities: [
    {
      type: 'reaction', performer: 'none', label: 'their combat card has −1 Riposte', on: { event: 'combatCard', moment: 'after' },
      when: (ctx) => { const who = ctx.ev?.data?.participant as CardInstance | undefined; return hostInDuel(ctx) && !!who && who !== hostOf(ctx.g, ctx.self) && !ctx.ev?.data?.additional; },
      *effect(ctx) { nextRoundMod(ctx.g.duel!, ctx.ev!.data!.participant as CardInstance, { riposte: -1 }); },
    },
    {
      type: 'technique', label: 'the adversary cannot use Techniques next round',
      *effect(ctx) { const d = ctx.g.duel, a = adversary(ctx); if (d && a) { d.noTechniques[a.uuid] = true; ctx.g.addLog(`${a.def.name} cannot use Techniques next round.`); } },
    },
  ],
});

// 3 · Legion's Caress (Poison, Sabotage, Unique)
// May equip to any non-Leader character at a City location. Forced: After the equipped character en gardes • Wound them.
register("Legion's Caress", {
  equipsOpponents: true,
  canEquip: (g, _self, host) => !isLeader(host) && g.whereIs(host) !== 'home' && g.whereIs(host) !== null,
  abilities: [{
    type: 'forced', performer: 'none', label: 'wound the equipped character', on: { event: 'enGarde', moment: 'after' },
    when: (ctx) => !!ctx.ev?.card && ctx.ev.card === hostOf(ctx.g, ctx.self),
    *effect(ctx) { yield* wound(ctx.g, ctx.ev!.card!, 1, ctx, "Legion's Caress"); },
  }],
});

// 3 · Pompon (Animal, Pet, Dog, Unique; *+1 Influence)
// May only equip to your Diplomat.
// Reaction: When a pressure at this location would succeed by one or fewer, engage this card • It fails instead.
// Technique: Engage this card • +1[par].
register('Pompon', {
  canEquip: yours('Diplomat'),
  abilities: [
    {
      type: 'reaction', performer: 'none', label: 'the pressure fails instead', on: { event: 'pressure', moment: 'after' },
      when: (ctx) => {
        const d = ctx.ev?.data as { success?: boolean; mine?: number; best?: number } | undefined;
        return !!hostCity(ctx) && ctx.ev?.location === hostCity(ctx) && !!d?.success && (d.mine ?? 0) - (d.best ?? 0) <= 1;
      },
      costs: [engageSelf],
      *effect(ctx) { (ctx.ev!.data as { success: boolean }).success = false; ctx.g.addLog('Pompon: the pressure fails instead.'); },
    },
    plusTech('engage this card: +1 Parry', { parry: 1 }, { costs: [engageSelf] }),
  ],
});

// 2 · Assassin's Garb (Attire, Mantle, Stealth)
// May only equip to your Duelist, Spy, or Assassin.
// During a duel, while their adversary is wounded, the equipped character gains +1[fin] and reveals an additional card when they gamble.
register("Assassin's Garb", {
  canEquip: yours('Duelist', 'Spy', 'Assassin'),
  constant: forHost((h, g) => {
    const active = (c: CardInstance) => { const d = g.duel; return c === h && !!d && (d.challenger === h || d.target === h) && adversaryOf(d, h).wounds > 0; };
    return [{ kind: 'stat', stat: 'finesse', n: 1, applies: active }, { kind: 'gambleExtra', n: 1, applies: active }];
  }),
});

// 2 · Drachenblut (Sorcery, Unguent, Invigorant)
// Reaction: After a Hunter or Berserker equips this card • They heal a wound.
// Gambling Technique: At the end of your round, each participant gains a threat.
register('Drachenblut', {
  abilities: [
    {
      type: 'reaction', performer: 'none', label: 'they heal a wound', on: { event: 'equip', moment: 'after' },
      when: (ctx) => { const h = hostOf(ctx.g, ctx.self); return ctx.ev?.card === ctx.self && !!h && isA(h, 'Hunter', 'Berserker') && h.wounds > 0; },
      *effect(ctx) { yield* heal(ctx.g, hostOf(ctx.g, ctx.self)!, 1, ctx); },
    },
    {
      type: 'technique', gambling: true, label: 'at the end of your round, each participant gains a threat',
      *effect(ctx) { ctx.g.duel?.atRoundEnd.push(function* (g) { const d = g.duel; if (d) for (const c of [d.challenger, d.target]) addThreat(g, d, c, 1); }); },
    },
  ],
});

// 2 · Jägerarmbrust (Weapon, Ranged, Crossbow, Unique)
// When the equipped character gambles, reveal an additional card.
// Technique: Engage this card • +1[thrust]. If your participant is an Academic or Hunter, the adversary discards a card.
register('Jägerarmbrust', {
  constant: forHost((h) => [{ kind: 'gambleExtra', n: 1, applies: (c) => c === h }]),
  abilities: [{
    type: 'technique', label: 'engage this card: +1 Thrust (Academic or Hunter: the adversary discards)', costs: [engageSelf],
    *effect(ctx) {
      boostPlayed(ctx, { thrust: 1 });
      const a = adversary(ctx);
      if (a?.controller && isA(ctx.performer, 'Academic', 'Hunter')) yield* discardFromHand(ctx.g, a.controller, 1, ctx);
    },
  }],
});

// 2 · Shackles (Chains, Restraint)
// This card may only equip to an opposing character that has less [Fin] than your performer.
// Equipped character cannot move. Forced: At the end of High Drama • Destroy this attachment.
register('Shackles', {
  equipsOpponents: true,
  canEquip: (g, _self, host, player) => host.controller !== player && opposing(g, host).some((c) => c.controller === player && stat(c, 'finesse') > stat(host, 'finesse')),
  constant: forHost((h) => [{ kind: 'cannot', what: 'move', applies: (c) => c === h }]),
  abilities: [{
    type: 'forced', performer: 'none', label: 'destroy Shackles at the end of High Drama', on: { event: 'phaseEnd', moment: 'after' },
    when: (ctx) => ctx.ev?.phase === 'highDrama' && !!hostOf(ctx.g, ctx.self), *effect(ctx) { yield* destroy(ctx.g, ctx.self, ctx); },
  }],
});

// 1 · Ciphered Tome (Alquimia, Codex, Unique)
// May only equip to your Academic.
// City Action: Engage this card • Move a Renown from this location to another City location.
// City Action: Engage this card • Move your performer to another location with more Renown.
const richer = (ctx: Ctx) => { const w = hostCity(ctx); return w ? cityLocations(ctx.g).filter((l) => l !== w && ctx.g.location(l)!.renown > ctx.g.location(w)!.renown) : []; };
register('Ciphered Tome', {
  canEquip: yours('Academic'),
  abilities: [
    {
      type: 'action', city: true, label: 'move a Renown from here to another City location', costs: [engageSelf],
      when: (ctx) => { const w = hostCity(ctx); return !!w && ctx.g.location(w)!.renown > 0; },
      *effect(ctx) {
        const w = hostCity(ctx)!;
        const to = yield* pickLocation(ctx, cityLocations(ctx.g).filter((l) => l !== w), 'Ciphered Tome: move a Renown to which location?');
        if (to && to !== 'home') yield* moveRenown(ctx.g, w, to, 1, ctx);
      },
    },
    {
      type: 'action', city: true, label: 'move to another location with more Renown', costs: [engageSelf], when: (ctx) => richer(ctx).length > 0,
      *effect(ctx) { const to = yield* pickLocation(ctx, richer(ctx), 'Ciphered Tome: move where?'); if (to) yield* move(ctx.g, ctx.performer!, to, ctx); },
    },
  ],
});

// 0 · Duckfoot Pistol (Weapon, Ranged, Pistol)
// Action: Destroy this card • Wound all non-Leader characters at this location.
register('Duckfoot Pistol', {
  abilities: [{
    type: 'action', label: 'destroy this card: wound every non-Leader here', costs: [destroySelf], when: (ctx) => !!hostCity(ctx),
    *effect(ctx) {
      const w = ctx.performer ? ctx.g.whereIs(ctx.performer) : null;
      for (const c of charactersAt(ctx.g, w).filter((x) => !isLeader(x))) yield* wound(ctx.g, c, 1, ctx, 'Duckfoot Pistol');
    },
  }],
});

// 0 · Eager Blade (Corruption, Weapon, Melee, Sword, Unique)
// Forced: After this card enters a discard pile • Add it to [The Grand Bazaar].
// When the equipped character plays a combat card, destroy this card and gain +1 [Riposte].
register('Eager Blade', {
  whenDiscarded: (g, self) => {
    // It is still its owner's card, but lies at The Grand Bazaar for anyone with a character there to equip.
    g.location('bazaar')!.cards.push(self);
    self.controller = null;
    g.addLog('Eager Blade turns up at The Grand Bazaar.');
    return true;
  },
  abilities: [{
    type: 'forced', performer: 'none', label: 'destroy it: +1 Riposte', on: { event: 'combatCard', moment: 'after' },
    when: (ctx) => { const h = hostOf(ctx.g, ctx.self); return !!h && ctx.ev?.data?.participant === h && !ctx.ev?.data?.additional; },
    *effect(ctx) {
      const h = hostOf(ctx.g, ctx.self)!;
      nextRoundMod(ctx.g.duel!, h, { riposte: 1 });
      yield* destroy(ctx.g, ctx.self, ctx);
    },
  }],
});

// 0 · Smuggled Item (Artifact)
// Action: Destroy this card • Equip an attachment from your hand or a City location to this character, ignoring all costs. (It must be available.)
const smuggleable = (ctx: Ctx, host: CardInstance) => [
  ...ctx.g.player(ctx.player)!.zones.hand.filter((c) => c.def.type === 'attachment'),
  ...available(ctx.g, (c) => c.def.type === 'attachment').filter((c) => ctx.g.whereIs(c) === ctx.g.whereIs(host)),
];
register('Smuggled Item', {
  abilities: [{
    type: 'action', label: 'destroy this card: equip an attachment for free', costs: [destroySelf],
    when: (ctx) => !!ctx.performer && smuggleable(ctx, ctx.performer).length > 0,
    *effect(ctx) {
      const host = ctx.performer!;
      if (!ctx.g.whereIs(host)) return;
      const a = yield* pickOne(ctx, smuggleable(ctx, host), 'Smuggled Item: equip which attachment?', { reveal: true });
      if (a) yield* equip(ctx.g, host, a, ctx.player, ctx);
    },
  }],
});

// 0 · Sorte Deck (Sorte, Trinket)
// Reaction: After a character at this location is wounded, engage this card • Heal a wound from them, or two instead if the equipped character is a Strega.
register('Sorte Deck', {
  abilities: [{
    type: 'reaction', performer: 'none', label: 'heal a wound from them (two with a Strega)', on: { event: 'wound', moment: 'after' },
    when: (ctx) => { const c = ctx.ev?.card, w = hostCity(ctx); return !!c && !!w && ctx.g.whereIs(c) === w && c.wounds > 0; },
    costs: [engageSelf],
    *effect(ctx) { yield* heal(ctx.g, ctx.ev!.card!, hasTrait(hostOf(ctx.g, ctx.self)!, 'Strega') ? 2 : 1, ctx); },
  }],
});

