// ─────────────────────────────────────────────────────────────
// Events and Reaction windows.
//
// Every rules step that a card might listen to goes through `happen()`:
//
//   1. BEFORE window: Forced abilities, then Reactions, that listen to
//      this event at the 'before' moment. They may cancel the event
//      (ev.cancelled) or change it (ev.amount, ev.data…).
//   2. If not cancelled: the change itself (apply).
//   3. AFTER window: the same for the 'after' moment.
//
// Window order (rulebook, First Player Token): Forced abilities resolve
// first, in turn order starting with the First Player; then players in
// turn order get the chance to use a Reaction. After someone reacts,
// the chance goes round again, until every player passes in a row.
// A Reaction's own effects are events too, so they open their own
// (nested) windows: that is how Reactions to Reactions work.
// See docs/rulings.md for the sources.
// ─────────────────────────────────────────────────────────────
import type { Game } from '../Game.ts';
import type { CardInstance } from '../rules/stats.ts';
import { choose, type Proc } from './proc.ts';
import { activeCards, traitsOf } from './modifiers.ts';
import { abilitiesOf, canUse, newCtx, useAbility } from './abilities.ts';
import type { Ability, GameEvent, Moment } from './types.ts';
import { order } from '../rules/flow.ts';
import { scriptFor } from './registry.ts';

interface Trigger { card: CardInstance; ability: Ability; player: string }

/** Cards whose triggered abilities may answer an event: in play, plus hands (Reaction risks) and Homes. */
function candidates(g: Game, ev: GameEvent): CardInstance[] {
  const out = activeCards(g);
  for (const p of g.players) for (const c of p.zones.hand) out.push(c);
  if (g.limbo) out.push(...g.limbo);
  // The card the event is about may be somewhere unusual (e.g. being equipped from hand).
  if (ev.card) out.push(ev.card);
  // Cards revealed from a deck while gambling may react to being revealed (Unravel the Thread).
  const revealed = ev.data?.revealed;
  if (Array.isArray(revealed)) out.push(...(revealed as CardInstance[]));
  return [...new Set(out)];
}

/** Who would use a triggered ability on this card. Uncontrolled City cards: the First Player. */
function userOf(g: Game, c: CardInstance): string | null {
  return c.controller ?? c.owner ?? g.firstPlayer ?? g.players[0]?.id ?? null;
}

export function triggered(g: Game, ev: GameEvent, moment: Moment, type: 'forced' | 'reaction'): Trigger[] {
  const out: Trigger[] = [];
  for (const card of candidates(g, ev)) {
    for (const ability of abilitiesOf(card)) {
      if (ability.type !== type || !listensTo(ability, ev, moment)) continue;
      // An uncontrolled City event's Reaction ("if you control this location") may be used by any player;
      // everything else belongs to its controller (or, for uncontrolled City cards, the First Player).
      const shared = type === 'reaction' && card.def.type === 'event' && card.owner === null && card.controller === null;
      const users = shared ? g.players.map((p) => p.id) : [userOf(g, card)].filter((x): x is string => !!x);
      for (const player of users) if (canUse(g, newCtx(g, card, ability, player, ev))) out.push({ card, ability, player });
    }
  }
  return out;
}

/** Run one window. */
export function* emit(g: Game, ev: GameEvent, moment: Moment): Proc {
  if (g.winner) return;
  // 1. Forced abilities, First Player first. A player with several orders them.
  const done = new Set<string>();
  for (;;) {
    if (g.winner || (moment === 'before' && ev.cancelled)) return;
    const forced = triggered(g, ev, moment, 'forced').filter((t) => !done.has(key(t)));
    if (!forced.length) break;
    const pid = turnOrder(g).find((id) => forced.some((t) => t.player === id))!;
    const mine = forced.filter((t) => t.player === pid);
    let next = mine[0];
    if (mine.length > 1) {
      const pick = yield* choose(g, pid, 'Several Forced abilities: choose which resolves first',
        mine.map((t, i) => ({ id: String(i), label: `${t.card.def.name}: ${t.ability.label}`, primary: i === 0 })), describe(g, ev));
      next = mine[Number(pick)] ?? mine[0];
    }
    done.add(key(next));
    yield* useAbility(g, next.card, next.ability, next.player, ev);
  }
  // 1b. Delayed effects set up earlier by abilities ("When that character is destroyed…"): they work
  //     like Forced abilities that aren't printed on a card in play. Oldest first.
  for (const d of [...g.delayed]) {
    if (g.winner || (moment === 'before' && ev.cancelled)) return;
    if (!g.delayed.includes(d) || d.on.event !== ev.type || d.on.moment !== moment || !d.when(ev)) continue;
    if (d.once !== false) g.delayed.splice(g.delayed.indexOf(d), 1);
    g.addLog(`⚙ ${d.label}.`);
    yield* d.effect(ev);
  }
  // 2. Reactions: round and round until everyone passes in a row.
  const players = turnOrder(g);
  let passes = 0, i = 0;
  while (passes < players.length) {
    if (g.winner || (moment === 'before' && ev.cancelled)) return;
    const pid = players[i++ % players.length];
    const options = triggered(g, ev, moment, 'reaction').filter((t) => t.player === pid);
    if (!options.length) { passes++; continue; }
    const pick = yield* choose(g, pid, `Reaction? ${describe(g, ev)}`, [
      ...options.map((t, k) => ({ id: String(k), label: `${t.card.def.name}: ${t.ability.label}` })),
      { id: 'pass', label: 'No reaction', primary: true },
    ], 'You may use one of these Reactions now.');
    if (pick === 'pass') { passes++; continue; }
    const t = options[Number(pick)];
    if (!t) { passes++; continue; }
    passes = 0;
    yield* useAbility(g, t.card, t.ability, t.player, ev);
  }
}

/**
 * The standard shape of anything that happens: before window → change → after window.
 * Returns false if a 'before' listener cancelled it.
 */
export function* happen(g: Game, ev: GameEvent, apply: () => void | Proc): Proc<boolean> {
  ev.was ??= ev.card ? { controller: ev.card.controller, where: g.whereIs(ev.card), traits: traitsOf(ev.card) } : undefined;
  yield* emit(g, ev, 'before');
  // "These effects cannot be cancelled": the event goes ahead anyway.
  if (ev.cancelled && (ev.uncancellable || ev.source?.ability.uncancellable)) {
    ev.cancelled = false;
    g.addLog('That cannot be cancelled: it happens anyway.');
  }
  if (ev.cancelled || g.winner) return false;
  const r = apply();
  if (r && typeof (r as Proc).next === 'function') yield* (r as Proc);
  dropInvalidAttachments(g);
  yield* emit(g, ev, 'after');
  return true;
}

/**
 * "May only equip to your character that has a Weapon. (If they lose their Weapon, destroy this card.)"
 * (Unsavory Salve): attachments whose script says they must stay valid are destroyed as soon as they aren't.
 */
function dropInvalidAttachments(g: Game) {
  for (const host of activeCards(g)) for (const a of [...host.attachments]) {
    const must = scriptFor(a.def)?.mustStay;
    if (must && !a.faceDown && !must(g, a, host)) { g.addLog(`${a.def.name} is destroyed: it can no longer stay on ${host.def.name}.`); g.discard(a); }
  }
}

export const listensTo = (a: Ability, ev: GameEvent, moment: Moment) =>
  (Array.isArray(a.on) ? a.on : a.on ? [a.on] : []).some((t) => t.event === ev.type && t.moment === moment);

const key = (t: Trigger) => `${t.card.uuid}:${abilitiesOf(t.card).indexOf(t.ability)}`;
const turnOrder = (g: Game) => (g.firstPlayer ? order(g) : g.players.map((p) => p.id));

const phaseName = (p?: string) => ({ dawn: 'Dawn', planning: 'Planning', highDrama: 'High Drama', plunder: 'Plunder', dusk: 'Dusk' } as Record<string, string>)[p ?? ''] ?? p ?? '?';

/** A short description of an event for prompts. */
export function describe(g: Game, ev: GameEvent): string {
  const n = ev.card ? g.name(ev.card) : '';
  const where = (w?: string | null) => (w === 'home' ? 'Home' : w ? g.location(w)?.name ?? w : '?');
  switch (ev.type) {
    case 'move': return `${n} moves from ${where(ev.from)} to ${where(ev.to)}`;
    case 'engage': return `${n} becomes engaged`;
    case 'wound': return `${n} would suffer ${ev.amount} wound${ev.amount === 1 ? '' : 's'}`;
    case 'destroy': return `${n} is destroyed`;
    case 'toLocker': return `${n} is sent to The Locker`;
    case 'recruit': return `${n} is recruited`;
    case 'equip': return `${n} is equipped`;
    case 'reveal': return `${n} is revealed`;
    case 'challenge': return `a challenge is issued to ${n}`;
    case 'refuse': return `${n} refuses the challenge`;
    case 'duelEnd': return 'the duel ends';
    case 'roundStart': return `round ${ev.amount} begins`;
    case 'pressure': return `a pressure at ${where(ev.location)}`;
    case 'claim': return `${where(ev.location)} is claimed`;
    case 'ability': return `${n}'s ability is announced`;
    case 'target': return `${n} is targeted`;
    case 'phaseStart': return `the start of ${phaseName(ev.phase)}`;
    case 'phaseEnd': return `the end of ${phaseName(ev.phase)}`;
    case 'actionResolved': return `${g.player(ev.player ?? null)?.name ?? 'a player'}'s action resolves`;
    case 'abilityResolved': return `${n}'s ability resolves`;
    case 'payCost': return `${g.player(ev.player ?? null)?.name ?? 'a player'} pays ${ev.amount} for ${n || 'a card'}`;
    case 'collect': return `${g.player(ev.player ?? null)?.name ?? 'a player'} collects Renown from ${where(ev.location)}`;
    case 'renownAdded': return `a Renown is added to ${where(ev.location)}`;
    case 'renownMoved': return `a Renown moves to ${where(ev.location)}`;
    case 'renownGained': return `${g.player(ev.player ?? null)?.name ?? 'a player'} gains Renown`;
    case 'uncontrolled': return `${where(ev.location)} becomes uncontrolled`;
    case 'enGarde': return `${n} becomes en garde`;
    case 'heal': return `${n} heals`;
    case 'muster': return `${n} musters`;
    case 'enterPlay': return `${n} enters play`;
    case 'draw': return `${g.player(ev.player ?? null)?.name ?? 'a player'} draws`;
    case 'discardFromHand': return `${g.player(ev.player ?? null)?.name ?? 'a player'} discards`;
    case 'discardFromPlay': return `${n} is discarded`;
    case 'accept': return `${n} accepts the challenge`;
    case 'intervene': return `${n} intervenes`;
    case 'duelStart': return 'the duel begins';
    case 'roundEnd': return `round ${ev.amount} ends`;
    case 'gamble': return `${n} gambles`;
    case 'combatCard': return `${n} is played`;
    case 'technique': return `${n}'s Technique`;
    case 'maneuver': return `${n}'s Maneuver`;
    case 'search': return `${g.player(ev.player ?? null)?.name ?? 'a player'} searches their deck`;
    case 'setup': return 'setup';
    case 'endOfDay': return 'the end of the Day';
    case 'pass': return `${g.player(ev.player ?? null)?.name ?? 'a player'} passes`;
    default: return `${ev.type}${n ? `: ${n}` : ''}`;
  }
}
