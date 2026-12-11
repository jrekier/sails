// ─────────────────────────────────────────────────────────────
// High Drama actions.
//
// `available()` lists every action the player with priority can take
// right now. The browser shows these as menu items. When the player
// picks one, the game process (flow.ts) checks it is in that list and
// runs `perform()`: so the list IS the rules check, written once, and
// the UI can never offer an illegal move.
//
// Rulebook actions: Move, Claim, Challenge, Recruit, Equip, use a Card
// Action, Pass. Wealth costs are paid by discarding cards from hand
// (Wealth cards count 2 and go to The Locker); Negotiable cards can be
// parleyed by engaging your en garde non-Mercenary characters there.
//
// Card Actions: if the card has a script (src/server/cards/), the
// engine resolves it; otherwise the player resolves the text by hand.
// ─────────────────────────────────────────────────────────────
import type { Game, PlayerState } from '../Game.ts';
import {
  stat, isDash, isBrute, isCharacter, hasKeyword, isOffhand, type CardInstance,
} from './stats.ts';
import { crewCap } from './flow.ts';
import { challenge } from './duel.ts';
import { abilitiesOf, canAfford, canUse, costOf as engineCost, newCtx, payWealth, useAbility } from '../engine/abilities.ts';
import { ADJACENT, canControl, claim, engage, equip, move, pressure, pressureTotals, recruit } from '../engine/effects.ts';
import { scriptFor } from '../engine/registry.ts';
import { cannot, modsOf } from '../engine/modifiers.ts';
import { happen } from '../engine/events.ts';
import type { Proc } from '../engine/proc.ts';
import type { AvailableAction, HDAction, LocationId, LogAct } from '../../shared/types.ts';

export { ADJACENT };

const hasActionText = (c: CardInstance) => /Action:/.test(c.def.text ?? '');

export function available(g: Game, me: PlayerState): AvailableAction[] {
  if (g.phase !== 'highDrama' || g.priority !== me.id || !g.awaitingTurn || g.prompts.length || g.duel || g.winner) return [];
  const out: AvailableAction[] = [{ label: 'Pass', card: null, action: { kind: 'pass' } }];
  const mine = g.charactersOf(me.id);
  const costOf = (c: CardInstance, host?: CardInstance) => engineCost(g, c, me.id, host);
  const afford = (cost: number, opts: Parameters<typeof canAfford>[3] = {}) =>
    canAfford(g, me.id, cost, opts) ? undefined : `can't afford: costs ${cost}`;

  /** Card Actions: scripted ones are resolved by the engine, others by hand. */
  const cardActions = (x: CardInstance, menuCard: string) => {
    const script = scriptFor(x.def);
    if (script) {
      abilitiesOf(x).forEach((ab, i) => {
        if (ab.type !== 'action') return;
        if (canUse(g, newCtx(g, x, ab, me.id))) out.push({ label: `${x.def.name}: ${ab.label}`, card: menuCard, action: { kind: 'useAbility', target: x.uuid, ability: i } });
      });
      if (!script.manual) return;
    }
    if (hasActionText(x) && x.def.type !== 'risk') out.push({ label: `Use ${x.def.name}'s Action (resolve the text yourself)`, card: menuCard, action: { kind: 'useAbility', target: x.uuid } });
  };

  /**
   * Who an attachment may be equipped to: your characters, unless its text says otherwise
   * ("May only equip to your Duelist", "May equip to any non-Leader character": CardScript.canEquip/equipsOpponents).
   */
  const hostsFor = (a: CardInstance) => {
    const s = scriptFor(a.def);
    let pool = s?.equipsOpponents ? g.players.flatMap((p) => g.charactersOf(p.id)) : mine;
    if (isOffhand(a.def)) pool = pool.filter((h) => !cannot(g, 'equipOffhand', h)); // Wayland Greywall
    return s?.canEquip ? pool.filter((h) => s.canEquip!(g, a, h, me.id)) : pool;
  };

  /**
   * Who `c` may target with the Challenge action. Normally: enemy characters at the same location.
   * Cards widen it (Servo: characters opposing your Red Hands at adjacent locations), narrow it
   * (Wilhelm: only Villains, Sorcerers and Monsters) or force it (Vladislav must be the target).
   */
  const challengeTargets = (c: CardInstance, where: LocationId): CardInstance[] => {
    const ok = (x: CardInstance) => !!x.controller && x.controller !== me.id && isCharacter(x) && !x.faceDown && !cannot(g, 'beChallenged', x) && !cannot(g, 'beChallengedCombat', x);
    let list = g.location(where)!.cards.filter(ok);
    const must = modsOf(g, 'mustTarget');
    const forced = list.filter((x) => must.some((m) => m.applies(x)));
    if (forced.length) list = forced;
    for (const m of modsOf(g, 'challengeReach').filter((m) => m.applies(c))) list.push(...m.targets(c).filter((x) => ok(x) && !list.includes(x)));
    for (const m of modsOf(g, 'challengeLimit').filter((m) => m.applies(c))) list = list.filter(m.allowed);
    return list;
  };
  /** "May issue a challenge even while engaged" (Carmella, once per Day). */
  const engagedOk = (c: CardInstance) => modsOf(g, 'whileEngaged').some((m) => m.applies(c) && (!m.oncePerDay || !g.usedDay.has(m.oncePerDay)));

  for (const c of mine) {
    const where = g.whereIs(c);
    if (!where) continue;
    // Move: Home → any City location for free; City → adjacent location (or Home) by engaging.
    if (!c.engaged) {
      const dests: (LocationId | 'home')[] = where === 'home' ? ['docks', 'forums', 'bazaar'] : [...ADJACENT[where], 'home'];
      for (const to of dests) {
        const name = to === 'home' ? 'Home' : g.location(to)!.name;
        out.push({ label: `Move to ${name}${where === 'home' ? '' : ' (engages)'}`, card: c.uuid, action: { kind: 'move', performer: c.uuid, to } });
      }
    }
    if (where !== 'home' && (!c.engaged || engagedOk(c))) {
      // Claim: engage, then pressure with Influence; strictly highest wins.
      if (!c.engaged && !isDash(c, 'influence') && canControl(g, where)) {
        const pr = pressureTotals(g, where, 'influence', me.id, c);
        const theirs = Math.max(0, ...Object.entries(pr).filter(([id]) => id !== me.id).map(([, v]) => v));
        out.push({ label: `Claim ${g.location(where)!.name} (Influence ${pr[me.id]} vs ${theirs})`, card: c.uuid, action: { kind: 'claim', performer: c.uuid } });
      }
      // Challenge: engage, duel an opposing character at the same location.
      if (!isDash(c, 'combat') && !cannot(g, 'issueCombatChallenge', c) && !cannot(g, 'issueChallenge', c)) {
        for (const t of challengeTargets(c, where)) {
          out.push({ label: `Challenge ${t.def.name} (Combat ${stat(c, 'combat')} vs ${stat(t, 'combat')})`, card: c.uuid, action: { kind: 'challenge', performer: c.uuid, target: t.uuid } });
        }
      }
    }
    // Attachments can be clicked on the table, so their Actions are in their own menu.
    for (const x of [c, ...c.attachments]) cardActions(x, x.uuid);
  }

  // Cards in hand.
  for (const h of me.zones.hand) {
    const cost = costOf(h);
    if (h.def.type === 'attachment') {
      for (const c of hostsFor(h)) { const k = costOf(h, c); out.push({ label: `Equip to ${c.def.name} (cost ${k})`, card: h.uuid, action: { kind: 'equip', performer: c.uuid, target: h.uuid }, disabled: afford(k, { exclude: h }) }); }
    } else if (isCharacter(h) && isBrute(h)) {
      out.push({ label: `Bring into play at Home (cost ${cost})`, card: h.uuid, action: { kind: 'playBrute', target: h.uuid }, disabled: afford(cost, { exclude: h }) });
    } else if (h.def.type === 'risk') {
      if (scriptFor(h.def)) cardActions(h, h.uuid);
      else if (hasActionText(h)) out.push({ label: `Play for its Action (cost ${cost}, then resolve the text yourself)`, card: h.uuid, action: { kind: 'playRisk', target: h.uuid }, disabled: afford(cost, { exclude: h }) });
    }
  }
  // Cards in your Home that aren't characters (e.g. an event card put there).
  for (const x of me.zones.home.filter((c) => !isCharacter(c) && !c.faceDown)) cardActions(x, x.uuid);

  // City cards where you have a character.
  for (const loc of g.locations) {
    const here = mine.filter((c) => g.whereIs(c) === loc.id);
    if (!here.length) continue;
    for (const x of loc.cards.filter((c) => c.controller === null)) {
      const cost = costOf(x);
      const negotiableAt = hasKeyword(x.def, 'Negotiable') ? loc.id : null;
      if (isCharacter(x)) out.push({ label: `Recruit (cost ${cost}${negotiableAt ? ', Negotiable' : ''})`, card: x.uuid, action: { kind: 'recruit', target: x.uuid }, disabled: afford(cost, { negotiableAt }) });
      if (x.def.type === 'attachment') for (const c of hostsFor(x).filter((h) => here.includes(h))) { const k = costOf(x, c); out.push({ label: `Equip to ${c.def.name} (cost ${k})`, card: x.uuid, action: { kind: 'equip', performer: c.uuid, target: x.uuid }, disabled: afford(k) }); }
      if (x.def.type === 'event' || x.def.type === 'location') cardActions(x, x.uuid);
    }
  }
  // An extra action that one character must perform ("they may perform another action. It must be
  // performed and they must be the performer", Bloody Entrance): only actions they perform. Card
  // Actions are already filtered (engine/abilities.ts performers). Pass only if there's nothing else.
  if (g.turnPerformer) {
    const p = g.turnPerformer;
    const theirs = out.filter((a) => (a.action.kind === 'useAbility' && a.action.ability !== undefined)
      || ((a.action.kind === 'move' || a.action.kind === 'claim' || a.action.kind === 'challenge') && a.action.performer === p));
    return theirs.some((a) => !a.disabled) ? theirs : out.filter((a) => a.action.kind === 'pass');
  }
  return out;
}

/** Is this action in the list? Returns an error message, or null. */
export function validate(g: Game, me: PlayerState, action: HDAction): string | null {
  const key = JSON.stringify(action);
  const match = available(g, me).find((a) => JSON.stringify(a.action) === key);
  if (!match) return g.priority !== me.id ? "It's not your turn" : 'That action is not possible right now';
  if (match.disabled) return `Not possible: ${match.disabled}`;
  return null;
}

/**
 * Carry out a validated action. Returns false if the player backed out
 * (e.g. cancelled paying a cost): then it's still their turn.
 */
export function* perform(g: Game, me: PlayerState, action: HDAction): Proc<boolean> {
  const card = (uuid: string) => g.find(uuid)!.card;
  const costOf = (c: CardInstance, host?: CardInstance) => engineCost(g, c, me.id, host);
  switch (action.kind) {
    case 'pass': {
      yield* happen(g, { type: 'pass', player: me.id }, () => { g.addLog(`${me.name} passes.`, { quiet: true }); }); // the header says it
      return true;
    }
    case 'move': {
      const c = card(action.performer);
      const from = g.whereIs(c);
      if (from !== 'home') yield* engage(g, c, null, { reason: 'move' });
      yield* move(g, c, action.to, null, {
        log: `${me.name} moves ${c.def.name} to ${action.to === 'home' ? 'Home' : g.location(action.to)!.name}${from !== 'home' ? ' (engaged)' : ''}.`,
        quiet: from === 'home', // the log's header already says it; a move that engages keeps its line
      });
      return true;
    }
    case 'claim': {
      const c = card(action.performer);
      const loc = g.whereIs(c) as LocationId;
      yield* engage(g, c, null);
      g.addLog(`${c.def.name} tries to claim ${g.location(loc)!.name}.`);
      if (yield* pressure(g, loc, me.id, 'influence', c, null)) yield* claim(g, loc, me.id, null);
      else g.addLog('The claim fails: Influence must be strictly higher.');
      return true;
    }
    case 'challenge': {
      const c = card(action.performer);
      const t = card(action.target);
      // Challenging while engaged (Carmella) uses up her once per Day.
      if (c.engaged) for (const m of modsOf(g, 'whileEngaged').filter((m) => m.applies(c) && m.oncePerDay)) g.usedDay.add(m.oncePerDay!);
      yield* engage(g, c, null);
      // A challenge to an adjacent location (Servo Scarpa): "When he does, move him there."
      const tw = g.whereIs(t);
      if (tw && tw !== g.whereIs(c)) yield* move(g, c, tw, null);
      yield* challenge(g, c, t, 'combat', null);
      return true;
    }
    case 'recruit': {
      const m = card(action.target);
      const loc = g.whereIs(m) as LocationId;
      const paid = yield* payWealth(g, me.id, costOf(m), m.def.name, { negotiableAt: hasKeyword(m.def, 'Negotiable') ? loc : null, card: m });
      if (!paid) return false;
      yield* recruit(g, m, me.id, null);
      yield* crewCap(g, me.id);
      return true;
    }
    case 'equip': {
      const host = card(action.performer);
      const a = card(action.target);
      if (!(yield* payWealth(g, me.id, costOf(a, host), a.def.name, { exclude: a, card: a }))) return false;
      yield* equip(g, host, a, me.id, null);
      return true;
    }
    case 'playBrute': {
      const b = card(action.target);
      if (!(yield* payWealth(g, me.id, costOf(b), b.def.name, { exclude: b, card: b }))) return false;
      yield* happen(g, { type: 'enterPlay', card: b, player: me.id }, () => {
        g.relocate(b, me.zones.home);
        b.controller = me.id;
        g.addLog(`${me.name} brings ${b.def.name} into play at Home (Brute).`);
      });
      return true;
    }
    case 'playRisk': {
      const r = card(action.target);
      if (!(yield* payWealth(g, me.id, costOf(r), r.def.name, { exclude: r, card: r }))) return false;
      g.addLog(`${me.name} plays ${r.def.name}. Resolve its text now: ${stripTags(r.def.text)}`);
      g.discard(r);
      return true;
    }
    case 'useAbility': {
      const x = card(action.target);
      if (action.ability === undefined) {
        g.addLog(`${me.name} uses ${x.def.name}'s Action. Resolve it now (manual tools): ${stripTags(x.def.text)}`);
        return true;
      }
      const ab = abilitiesOf(x)[action.ability];
      return !!ab && (yield* useAbility(g, x, ab, me.id));
    }
  }
}

/**
 * How the log's header names an action (Game.beginAct): who acts, what kind of action, and where or whom.
 * Called before `perform`, so every card is still where the player saw it.
 */
export function actOf(g: Game, me: PlayerState, action: HDAction): LogAct {
  const name = (uuid: string) => g.find(uuid)?.card.def.name.trim() ?? '?';
  const place = (to: LocationId | 'home') => (to === 'home' ? 'Home' : g.location(to)!.name);
  switch (action.kind) {
    case 'move': return { player: me.id, kind: 'move', actor: name(action.performer), detail: place(action.to) };
    case 'claim': {
      const w = g.whereIs(g.find(action.performer)!.card);
      return { player: me.id, kind: 'claim', actor: name(action.performer), detail: w && w !== 'home' ? place(w as LocationId) : undefined };
    }
    case 'challenge': return { player: me.id, kind: 'challenge', actor: name(action.performer), detail: name(action.target) };
    case 'recruit': return { player: me.id, kind: 'recruit', actor: name(action.target) };
    case 'equip': return { player: me.id, kind: 'equip', actor: name(action.target), detail: name(action.performer) };
    case 'playBrute': return { player: me.id, kind: 'brute', actor: name(action.target) };
    case 'playRisk': return { player: me.id, kind: 'risk', actor: name(action.target) };
    case 'useAbility': {
      const c = g.find(action.target)?.card;
      return { player: me.id, kind: c?.def.type === 'risk' ? 'risk' : 'action', actor: name(action.target) };
    }
    case 'pass': return { player: me.id, kind: 'pass', actor: me.name };
  }
}

export const stripTags = (t?: string) => (t ?? '').replace(/<br>|<hr>/g, ' ').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
