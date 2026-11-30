// ─────────────────────────────────────────────────────────────
// High Drama actions.
//
// `available()` lists every action the player with priority can take
// right now. The browser shows these as menu items. `perform()` only
// accepts an action that is in that list: so the list IS the rules
// check, written once, and the UI can never offer an illegal move.
//
// Rulebook actions: Move, Claim, Challenge, Recruit, Equip, use a Card
// Action, Pass. Wealth costs are paid by discarding cards from hand
// (Wealth cards count 2 and go to The Locker); Negotiable cards can be
// parleyed by engaging your en garde non-Mercenary characters there.
// ─────────────────────────────────────────────────────────────
import type { Game, PlayerState } from '../Game.ts';
import {
  num, stat, isDash, isBrute, isMercenary, isCharacter, hasKeyword, wealthValue, slotOf, type CardInstance,
} from './stats.ts';
import { checkCrewCap, enterPhase } from './flow.ts';
import { startDuel } from './duel.ts';
import type { AvailableAction, HDAction, LocationId } from '../../shared/types.ts';

/** The Forums sits between The Docks and The Grand Bazaar. Every Home touches all three. */
const ADJACENT: Record<LocationId, LocationId[]> = { docks: ['forums'], forums: ['docks', 'bazaar'], bazaar: ['forums'] };

const hasAction = (c: CardInstance) => /Action:/.test(c.def.text ?? '');
const costOf = (c: CardInstance) => Math.max(0, num(c.def.cost));

/** Influence each player brings to a location (all their characters there, engaged or not). */
export function pressure(g: Game, loc: LocationId) {
  const out: Record<string, number> = Object.fromEntries(g.players.map((p) => [p.id, 0]));
  for (const c of g.location(loc)!.cards) if (c.controller && isCharacter(c)) out[c.controller] += stat(c, 'influence');
  return out;
}

export function available(g: Game, me: PlayerState): AvailableAction[] {
  if (g.phase !== 'highDrama' || g.priority !== me.id || g.prompts.length || g.duel || g.winner) return [];
  const out: AvailableAction[] = [{ label: 'Pass', card: null, action: { kind: 'pass' } }];
  const mine = g.charactersOf(me.id);
  const handValue = (except?: CardInstance) => me.zones.hand.filter((c) => c !== except).reduce((s, c) => s + wealthValue(c), 0);
  const parleyAt = (loc: LocationId | null) => (loc ? g.location(loc)!.cards
    .filter((c) => c.controller === me.id && isCharacter(c) && !isMercenary(c) && !c.engaged)
    .reduce((s, c) => s + stat(c, 'influence'), 0) : 0);
  const afford = (cost: number, except?: CardInstance, parley = 0) =>
    handValue(except) + parley >= cost ? undefined : `can't afford: costs ${cost}`;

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
    if (where !== 'home' && !c.engaged) {
      // Claim: engage, then pressure with Influence; strictly highest wins.
      if (!isDash(c, 'influence')) {
        const pr = pressure(g, where);
        const theirs = Math.max(...Object.entries(pr).filter(([id]) => id !== me.id).map(([, v]) => v));
        out.push({ label: `Claim ${g.location(where)!.name} (Influence ${pr[me.id]} vs ${theirs})`, card: c.uuid, action: { kind: 'claim', performer: c.uuid } });
      }
      // Challenge: engage, duel an opposing character at the same location.
      if (!isDash(c, 'combat')) {
        for (const t of g.location(where)!.cards.filter((x) => x.controller && x.controller !== me.id && isCharacter(x))) {
          out.push({ label: `Challenge ${t.def.name} (Combat ${stat(c, 'combat')} vs ${stat(t, 'combat')})`, card: c.uuid, action: { kind: 'challenge', performer: c.uuid, target: t.uuid } });
        }
      }
    }
    for (const x of [c, ...c.attachments]) {
      if (hasAction(x)) out.push({ label: `Use ${x === c ? 'an' : `${x.def.name}'s`} Action (resolve the text yourself)`, card: c.uuid, action: { kind: 'useAbility', target: x.uuid } });
    }
  }

  // Cards in hand.
  for (const h of me.zones.hand) {
    const cost = costOf(h);
    if (h.def.type === 'attachment') {
      for (const c of mine) out.push({ label: `Equip to ${c.def.name} (cost ${cost})`, card: h.uuid, action: { kind: 'equip', performer: c.uuid, target: h.uuid }, disabled: afford(cost, h) });
    } else if (isCharacter(h) && isBrute(h)) {
      out.push({ label: `Bring into play at Home (cost ${cost})`, card: h.uuid, action: { kind: 'playBrute', target: h.uuid }, disabled: afford(cost, h) });
    } else if (h.def.type === 'risk' && hasAction(h)) {
      out.push({ label: `Play for its Action (cost ${cost}, then resolve the text yourself)`, card: h.uuid, action: { kind: 'playRisk', target: h.uuid }, disabled: afford(cost, h) });
    }
  }

  // Available City cards where you have a character.
  for (const loc of g.locations) {
    const here = mine.filter((c) => g.whereIs(c) === loc.id);
    if (!here.length) continue;
    for (const x of loc.cards.filter((c) => c.controller === null)) {
      const cost = costOf(x);
      const parley = hasKeyword(x.def, 'Negotiable') ? parleyAt(loc.id) : 0;
      if (isCharacter(x)) out.push({ label: `Recruit (cost ${cost}${parley ? ', Negotiable' : ''})`, card: x.uuid, action: { kind: 'recruit', target: x.uuid }, disabled: afford(cost, undefined, parley) });
      if (x.def.type === 'attachment') for (const c of here) out.push({ label: `Equip to ${c.def.name} (cost ${cost})`, card: x.uuid, action: { kind: 'equip', performer: c.uuid, target: x.uuid }, disabled: afford(cost) });
      if ((x.def.type === 'event' || x.def.type === 'location') && hasAction(x)) out.push({ label: 'Use its Action (resolve the text yourself)', card: x.uuid, action: { kind: 'useAbility', target: x.uuid } });
    }
  }
  return out;
}

/** Validate against `available()`, then carry the action out. */
export function perform(g: Game, me: PlayerState, action: HDAction): string | null {
  const key = JSON.stringify(action);
  const match = available(g, me).find((a) => JSON.stringify(a.action) === key);
  if (!match) return g.priority !== me.id ? "It's not your turn" : 'That action is not possible right now';
  if (match.disabled) return `Not possible: ${match.disabled}`;

  const card = (uuid: string) => g.find(uuid)!.card;
  switch (action.kind) {
    case 'pass': {
      g.passes++;
      g.addLog(`${me.name} passes.`);
      if (g.passes >= g.players.length) { g.addLog('Everyone has passed in a row: High Drama ends.'); enterPhase(g, 'plunder'); }
      else g.priority = g.nextPlayer(me.id);
      return null;
    }
    case 'move': {
      const c = card(action.performer);
      const from = g.whereIs(c);
      if (from !== 'home') c.engaged = true;
      g.relocate(c, action.to === 'home' ? g.homeOf(c) : g.location(action.to)!.cards);
      g.addLog(`${me.name} moves ${c.def.name} to ${action.to === 'home' ? 'Home' : g.location(action.to)!.name}${from !== 'home' ? ' (engaged)' : ''}.`);
      return endAction(g, me);
    }
    case 'claim': {
      const c = card(action.performer);
      const loc = g.location(g.whereIs(c) as LocationId)!;
      c.engaged = true;
      const pr = pressure(g, loc.id);
      const mineP = pr[me.id];
      const best = Math.max(...Object.entries(pr).filter(([id]) => id !== me.id).map(([, v]) => v));
      if (mineP > best) { loc.controller = me.id; g.addLog(`${c.def.name} claims ${loc.name}: Influence ${mineP} vs ${best}. ${me.name} controls it.`); }
      else g.addLog(`${c.def.name} tries to claim ${loc.name} but fails: Influence ${mineP} vs ${best} (must be strictly higher).`);
      return endAction(g, me);
    }
    case 'challenge': {
      const c = card(action.performer);
      c.engaged = true;
      startDuel(g, c, card(action.target), 'combat', () => endAction(g, me));
      return null;
    }
    case 'recruit': {
      const m = card(action.target);
      const loc = g.whereIs(m) as LocationId;
      return pay(g, me, m, { negotiableAt: hasKeyword(m.def, 'Negotiable') ? loc : null }, () => {
        m.controller = me.id; m.engaged = false;
        g.addLog(`${me.name} recruits ${m.def.name} at ${g.location(loc)!.name}.`);
        checkCrewCap(g, me.id, () => endAction(g, me));
      });
    }
    case 'equip': {
      const host = card(action.performer);
      const a = card(action.target);
      return pay(g, me, a, { exclude: a }, () => {
        g.detach(a);
        a.controller = me.id; a.engaged = false; a.faceDown = false;
        const slot = slotOf(a.def);
        if (slot) for (const old of host.attachments.filter((x) => slotOf(x.def) === slot)) {
          g.addLog(`${old.def.name} is destroyed: ${host.def.name} can only have one ${slot}.`);
          g.discard(old);
        }
        host.attachments.push(a);
        g.addLog(`${me.name} equips ${a.def.name} to ${host.def.name}.`);
        return endAction(g, me);
      });
    }
    case 'playBrute': {
      const b = card(action.target);
      return pay(g, me, b, { exclude: b }, () => {
        g.relocate(b, me.zones.home);
        g.addLog(`${me.name} brings ${b.def.name} into play at Home (Brute).`);
        return endAction(g, me);
      });
    }
    case 'playRisk': {
      const r = card(action.target);
      return pay(g, me, r, { exclude: r }, () => {
        g.addLog(`${me.name} plays ${r.def.name}. Resolve its text now: ${stripTags(r.def.text)}`);
        g.discard(r);
        return endAction(g, me);
      });
    }
    case 'useAbility': {
      const x = card(action.target);
      g.addLog(`${me.name} uses ${x.def.name}'s Action. Resolve it now (manual tools): ${stripTags(x.def.text)}`);
      return endAction(g, me);
    }
  }
}

/** An action is done: priority passes clockwise and the pass streak resets. */
export function endAction(g: Game, me: PlayerState): null {
  if (g.phase !== 'highDrama' || g.winner) return null;
  g.passes = 0;
  g.priority = g.nextPlayer(me.id);
  return null;
}

/**
 * Pay a wealth cost: ask the player which cards to discard. Parley
 * buttons appear for Negotiable cards. Cancel = the action never happened.
 */
function pay(g: Game, me: PlayerState, forCard: CardInstance, opts: { exclude?: CardInstance; negotiableAt?: LocationId | null }, then: () => void): string | null {
  let remaining = costOf(forCard);
  if (remaining === 0) { then(); return null; }
  const askPayment = () => {
    const hand = me.zones.hand.filter((c) => c !== opts.exclude);
    const parleyers = opts.negotiableAt ? g.location(opts.negotiableAt)!.cards
      .filter((c) => c.controller === me.id && isCharacter(c) && !isMercenary(c) && !c.engaged) : [];
    g.ask({
      player: me.id,
      title: `Pay ${remaining} wealth for ${forCard.def.name}`,
      text: 'Select cards from your hand to discard. Each is worth 1; <b>Wealth</b> cards are worth 2 and go to The Locker.'
        + (parleyers.length ? '<br>Negotiable: you may <b>parley</b>: engage a non-Mercenary character here to reduce the cost by their Influence.' : ''),
      select: { uuids: hand.map((c) => c.uuid), min: 0, max: hand.length },
      buttons: [
        { id: 'pay', label: 'Pay', primary: true },
        ...parleyers.map((c) => ({ id: `parley:${c.uuid}`, label: `Parley: engage ${c.def.name} (−${stat(c, 'influence')})` })),
        { id: 'cancel', label: 'Cancel' },
      ],
      waiting: `Waiting for ${me.name} to pay a cost`,
      handle: (choice, uuids) => {
        if (choice === 'cancel') { g.addLog(`${me.name} changes their mind.`); return null; }
        if (choice.startsWith('parley:')) {
          const c = parleyers.find((x) => `parley:${x.uuid}` === choice);
          if (!c) return 'That character cannot parley';
          c.engaged = true;
          remaining = Math.max(0, remaining - stat(c, 'influence'));
          g.addLog(`${c.def.name} parleys: the cost drops to ${remaining}.`);
          if (remaining === 0) then(); else askPayment();
          return null;
        }
        const chosen = hand.filter((c) => uuids.includes(c.uuid));
        const value = chosen.reduce((s, c) => s + wealthValue(c), 0);
        if (value < remaining) return `Not enough: you selected ${value}, the cost is ${remaining}`;
        if (chosen.some((c) => value - wealthValue(c) >= remaining)) return 'You selected more cards than you need';
        for (const c of chosen) { if (wealthValue(c) === 2) g.toLocker(c); else g.discard(c); }
        g.addLog(`${me.name} pays ${remaining} by discarding ${chosen.map((c) => c.def.name).join(', ')}.`);
        then();
        return null;
      },
    });
  };
  askPayment();
  return null;
}

export const stripTags = (t?: string) => (t ?? '').replace(/<br>|<hr>/g, ' ').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
