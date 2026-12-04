// ─────────────────────────────────────────────────────────────
// The practice opponent.
//
// The bot is just another player: it reads the same prompts and the
// same list of available actions a browser would get, and answers
// through `game.handleAction`, the same door as a human. So it can't
// cheat, and if the rules engine changes, the bot follows. (It does
// read the printed cards and the public table, which any player can.)
//
// It has two personalities:
//
//  • SMART (the default, what you play against). No lookahead: it scores
//    each option with simple rules of thumb and takes the best one.
//     – Planning: the character that fits its crew best (shared traits,
//       e.g. Musketeers), and a scheme with good Initiative and Panache.
//     – High Drama, in order: claim where it wins (most Renown first);
//       challenge when the odds are good; equip / recruit / use card
//       Actions when it can spare the cards; move a character from Home
//       to where it can win a claim, next to its friends; else pass.
//     – Challenged: picks the best defender among the target and the
//       characters that may intervene (and knows when intervening is
//       free, like Odette's Musketeers); refuses only when it's cheap.
//     – Duels: plays the card that leaves it the fewest wounds and puts
//       the most threat on the adversary; uses Techniques and Maneuvers
//       when their effect helps this round and their cost is bearable.
//     – Reactions: uses them unless the cost is too high.
//
//  • CHAOS (`{ chaos: true }`, for the fuzz test in test/real-cards.ts):
//    the original simple bot, which uses card abilities at random. Random
//    play reaches odd corners of the card scripts that sensible play never
//    would, which is what a stress test wants.
// ─────────────────────────────────────────────────────────────
import type { Game, CardInstance, Prompt } from './Game.ts';
import { stat, wealthValue, combatValues, isCharacter, isLeader } from './rules/stats.ts';
import { adversaryOf, type Duel } from './rules/duel.ts';
import { abilitiesOf } from './engine/abilities.ts';
import { modsOf, traitsOf } from './engine/modifiers.ts';
import type { Ability, Cost } from './engine/types.ts';
import type { GameAction } from '../shared/types.ts';

const pickRandom = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];

export interface BotOpts {
  /** The old random bot (abilities at random): a fuzz tester for card scripts. */
  chaos?: boolean;
}

/** Does the bot have something to do right now? */
export function botHasTurn(g: Game, botId: string): boolean {
  if (g.winner) return false;
  if (g.tutorial?.holdsBot()) return false; // the tutorial's guide is explaining something: wait
  return !!g.promptFor(botId) || (g.priority === botId && g.prompts.length === 0 && !g.duel);
}

/** Take ONE step (answer one prompt or take one action). Returns false if stuck. */
export function botStep(g: Game, botId: string, opts: BotOpts = {}): boolean {
  // In the tutorial, the bot follows the lesson's script (tutorial.ts) instead of thinking.
  const scripted = g.tutorial?.botMove(g);
  if (scripted) return g.handleAction(botId, scripted) === null;
  return opts.chaos ? chaosStep(g, botId) : smartStep(g, botId);
}

// ═════════════════════════════════════════════════════════════
//  Shared: answering a prompt the same way in both personalities
// ═════════════════════════════════════════════════════════════

type Reply = (choice: string, uuids?: string[]) => boolean;

/** Paying a cost: parley if possible, else discard the cheapest cards that cover it. */
function payCost(g: Game, prompt: Prompt, reply: Reply): boolean {
  const find = (u: string) => g.find(u)?.card;
  const sel = prompt.select;
  const parley = prompt.buttons.find((b) => b.id.startsWith('parley:'));
  if (parley) return reply(parley.id);
  const need = Number(prompt.title.match(/Pay (\d+)/)?.[1] ?? 0);
  const hand = (sel?.uuids ?? []).map(find).filter(Boolean) as CardInstance[];
  // Take the biggest cards until the cost is covered, then drop any card that isn't needed
  // (the server refuses overpaying: "you selected more cards than you need").
  hand.sort((a, b) => wealthValue(b) - wealthValue(a));
  const chosen: CardInstance[] = []; let value = 0;
  for (const c of hand) { if (value >= need) break; chosen.push(c); value += wealthValue(c); }
  for (const c of [...chosen].reverse()) if (value - wealthValue(c) >= need) { chosen.splice(chosen.indexOf(c), 1); value -= wealthValue(c); }
  if (value >= need && reply('pay', chosen.map((c) => c.uuid))) return true;
  // Some cards change what counts as Wealth while paying (Panacea): try small combinations until one is accepted.
  for (let size = 1; size <= Math.min(4, hand.length); size++) {
    const combos = (from: number, left: number, acc: CardInstance[]): CardInstance[][] =>
      left === 0 ? [acc] : hand.slice(from).flatMap((c, i) => combos(from + i + 1, left - 1, [...acc, c]));
    for (const combo of combos(0, size, [])) if (reply('pay', combo.map((c) => c.uuid))) return true;
  }
  return reply('cancel');
}

/** Anything else (Done, Continue, Crew Cap, Dusk discard, choosing cards): select what's required and press the main button. */
function answerGeneric(prompt: Prompt, reply: Reply): boolean {
  const sel = prompt.select;
  const primary = prompt.buttons.find((b) => b.primary && !b.disabled) ?? prompt.buttons[0];
  const n = sel ? Math.max(sel.min, Math.min(1, sel.max)) : 0;
  const uuids = sel ? [...sel.uuids].sort(() => Math.random() - 0.5).slice(0, n) : [];
  if (reply(primary.id, uuids)) return true;
  return reply(primary.id, sel ? sel.uuids.slice(-sel.min) : []);
}

// ═════════════════════════════════════════════════════════════
//  SMART
// ═════════════════════════════════════════════════════════════

/** Things already tried this duel round / this Day, so a refused or fizzled option isn't retried forever. */
const tried = new WeakMap<object, Set<string>>();
const triedSet = (key: object) => { let s = tried.get(key); if (!s) tried.set(key, s = new Set()); return s; };

function smartStep(g: Game, botId: string): boolean {
  const prompt = g.promptFor(botId);
  if (!prompt) return smartTurn(g, botId);
  const reply: Reply = (choice, uuids = []) => g.handleAction(botId, { type: 'respond', promptId: prompt.id, choice, uuids }) === null;
  const ids = prompt.buttons.map((b) => b.id);

  if (prompt.title.startsWith('Planning')) return planApproach(g, botId, prompt, reply);
  if (ids.includes('accept') && g.duel) return answerChallenge(g, botId, prompt, reply);
  if (ids.includes('play') && ids.includes('gamble') && g.duel) return playRound(g, botId, prompt, reply);
  if (prompt.reveal && prompt.select && prompt.title.startsWith('Gamble') && g.duel) return pickGambled(g, prompt, reply);
  if (prompt.title.startsWith('Pay ')) return payCost(g, prompt, reply);
  if (prompt.title.startsWith('Reaction?')) return react(g, botId, prompt, reply);
  if (ids.includes('resolve') && ids.includes('riposte+') && g.duel) return resolveCard(g, botId, prompt, reply);
  if (prompt.title.endsWith('use a Maneuver on it?') && g.duel) return extraManeuver(g, botId, prompt, reply);

  // A choice between options (no cards to pick): any enabled one.
  const usable = prompt.buttons.filter((b) => !b.disabled && b.id !== 'cancel');
  if (!prompt.select && usable.length > 1) return reply(pickRandom(usable).id);
  return answerGeneric(prompt, reply);
}

// ── Reading the table ────────────────────────────────────────

const hpOf = (c: CardInstance) => stat(c, 'resolve') - c.wounds;          // wounds it can still take
const combatCardsIn = (cards: CardInstance[]) => cards.filter((c) => c.def.riposte !== undefined || c.def.thrust !== undefined || c.def.parry !== undefined);
const opponentOf = (g: Game, me: string) => g.players.find((p) => p.id !== me)?.id ?? null;
/** Total Influence a player has at a location (what a claim counts). */
const influenceAt = (g: Game, locId: string, player: string | null) =>
  (g.location(locId)?.cards ?? []).filter((c) => c.controller === player && isCharacter(c) && !c.faceDown)
    .reduce((s, c) => s + Math.max(0, stat(c, 'influence')), 0);
const charsAt = (g: Game, locId: string, player: string | null) =>
  (g.location(locId)?.cards ?? []).filter((c) => c.controller === player && isCharacter(c) && !c.faceDown);
/** Traits that say something about synergy: not the faction name, which every card in the deck shares. */
function synergyTraits(c: CardInstance): string[] {
  const skip = new Set([c.def.faction, 'Leader', 'Mercenary'].filter(Boolean) as string[]);
  return traitsOf(c).filter((t) => !skip.has(t));
}
const shares = (a: CardInstance, b: CardInstance) => { const t = new Set(synergyTraits(b)); return synergyTraits(a).filter((x) => t.has(x)).length; };

/**
 * How much an ability's costs hurt, from their printed labels ("Wound your performer", "Discard a card"…).
 * `fragile`: the character who'd pay a wound is about to be destroyed.
 */
function costPenalty(costs: Cost[] | undefined, fragile = false): number {
  let p = 0;
  for (const c of costs ?? []) {
    const l = c.label.toLowerCase();
    if (l.includes('destroy')) p += 2;
    else if (l.includes('wound')) p += fragile ? 20 : 1.2;
    else if (l.includes('discard')) p += 0.7 * Number(l.match(/discard (\d+)/)?.[1] ?? 1);
    else if (l.includes('renown')) p += 2;
    else if (l.includes('engage')) p += 0.3;
    else if (l.includes('sink')) p += 0.2;
    else p += 0.3;
  }
  return p;
}

/** Find the ability behind a button label "<card name>: <ability label>" among some cards. */
function abilityByLabel(cards: CardInstance[], label: string): { card: CardInstance; ability: Ability } | null {
  for (const card of cards) for (const ability of abilitiesOf(card)) {
    if (label === `${card.def.name}: ${ability.label}` || label === `${card.def.name}, ${ability.label}`) return { card, ability };
  }
  return null;
}
const allMyCards = (g: Game, me: string) => {
  const p = g.player(me)!;
  const inPlay = [...p.zones.home, ...g.locations.flatMap((l) => l.cards)].filter((c) => c.controller === me || c.owner === me);
  return [...inPlay, ...inPlay.flatMap((c) => c.attachments), ...p.zones.hand, ...p.zones.duelingLine];
};

// ── Planning ─────────────────────────────────────────────────

/** One character that fits the crew already in play, one scheme with good Initiative and Panache. */
function planApproach(g: Game, me: string, prompt: Prompt, reply: Reply): boolean {
  const cards = (prompt.select?.uuids ?? []).map((u) => g.find(u)?.card).filter(Boolean) as CardInstance[];
  const crew = g.charactersOf(me);
  const charScore = (c: CardInstance) =>
    stat(c, 'influence') * 1.0 + stat(c, 'combat') * 0.8 + stat(c, 'finesse') * 0.3 + stat(c, 'resolve') * 0.3
    + crew.reduce((s, x) => s + Math.min(1, shares(c, x)) * 0.7, 0) + Math.random() * 0.5;
  const schemeScore = (c: CardInstance) => Number(c.def.initiative ?? 0) / 25 + Number(c.def.panacheMod ?? 0) * 1.2 + Math.random() * 0.8;
  const best = <T,>(xs: T[], f: (x: T) => number) => xs.map((x) => [x, f(x)] as const).sort((a, b) => b[1] - a[1])[0]?.[0];
  const char = best(cards.filter((c) => c.def.type === 'character'), charScore);
  const scheme = best(cards.filter((c) => c.def.type === 'scheme'), schemeScore);
  return reply('choose', [scheme?.uuid ?? '', char?.uuid ?? ''].filter(Boolean));
}

// ── Answering a challenge ────────────────────────────────────

function answerChallenge(g: Game, me: string, prompt: Prompt, reply: Reply): boolean {
  const d = g.duel!;
  const ids = prompt.buttons.map((b) => b.id);
  const n = stat(d.challenger, d.stat);                               // the threat on whoever accepts
  const hand = g.player(me)!.zones.hand;
  const cards = combatCardsIn(hand).length;
  const free = (c: CardInstance) => modsOf(g, 'intervene').some((m) => m.free && m.applies(c, d));
  // How well a character would do in this duel. The challenger's stat caps the wounds we take
  // and ours caps the wounds we deal (Restricted Hostilities).
  const defence = (c: CardInstance) => {
    const hp = hpOf(c);
    let s = stat(c, d.stat) * 1.2 + hp * 1.0 + stat(c, 'finesse') * 0.3;
    if (isLeader(c)) s -= 3;                                          // losing the Leader loses the game
    if (n >= hp && cards === 0) s -= 6;                               // no cards to stop the threat: it would die
    return s;
  };
  let best = d.target, bestScore = defence(d.target);
  if (ids.includes('intervene')) {
    for (const u of prompt.select?.uuids ?? []) {
      const c = g.find(u)?.card; if (!c) continue;
      const s = defence(c) - (free(c) ? 0 : 0.8);                     // intervening engages them, unless it's free
      if (s > bestScore + 0.5) { best = c; bestScore = s; }
    }
  }
  if (best !== d.target && reply('intervene', [best.uuid])) return true;
  // Refuse when it costs little: the wounds won't destroy the target and there's no good duel to be had.
  const hp = hpOf(d.target);
  const refuseCheap = ids.includes('refuse') && n < hp && (cards === 0 || (n <= 1 && stat(d.challenger, d.stat) >= stat(d.target, d.stat) + 2));
  return reply(refuseCheap ? 'refuse' : 'accept');
}

// ── Duel rounds ──────────────────────────────────────────────

/**
 * How good is playing these values this round? Riposte sends our threat back, Parry removes it,
 * Thrust adds threat to the adversary; what's left becomes wounds on us (capped by the adversary's stat).
 */
function roundScore(g: Game, d: Duel, me: CardInstance, v: { riposte: number; parry: number; thrust: number; lethal?: boolean }) {
  const adv = adversaryOf(d, me);
  const T = d.pools[me.uuid] ?? 0;
  const back = Math.min(v.riposte, T);
  const left = Math.max(0, T - back - v.parry);
  const wounds = Math.min(left, Math.max(0, stat(adv, d.stat)));
  const dies = wounds >= hpOf(me);
  const pressure = back + v.thrust;                                   // threat the adversary must now answer
  const advDanger = (d.pools[adv.uuid] ?? 0) + pressure >= hpOf(adv) ? 1 : 0;
  return -wounds * 2 - (dies ? (isLeader(me) ? 40 : 15) : 0) + pressure * 1.0 + advDanger + (v.lethal ? 1 : 0);
}

function playRound(g: Game, me: string, prompt: Prompt, reply: Reply): boolean {
  const d = g.duel!;
  const self = d.active!;
  const options = (prompt.select?.uuids ?? []).map((u) => g.find(u)?.card).filter(Boolean) as CardInstance[];
  const canGamble = !prompt.buttons.find((b) => b.id === 'gamble')?.disabled;
  const scored = options.map((c) => [c, roundScore(g, d, self, combatValues(c.def)) - (wealthValue(c) - 1) * 0.4] as const)
    .sort((a, b) => b[1] - a[1]);
  const none = roundScore(g, d, self, { riposte: 0, parry: 0, thrust: 0 });
  // Gamble when the hand has nothing that helps (a gamble averages a couple of points spread over the three values).
  if (canGamble && (!scored.length || scored[0][1] < none + 1.5) && (d.pools[self.uuid] ?? 0) > 0) return reply('gamble');
  if (scored.length && (scored[0][1] > none || !prompt.buttons.some((b) => b.id === 'skip'))) return reply('play', [scored[0][0].uuid]);
  if (canGamble && !scored.length) return reply('gamble');
  if (prompt.buttons.some((b) => b.id === 'skip')) return reply('skip');
  return scored.length ? reply('play', [scored[0][0].uuid]) : reply('gamble');
}

/** Gambled: keep the revealed card that plays best right now. */
function pickGambled(g: Game, prompt: Prompt, reply: Reply): boolean {
  const d = g.duel!;
  const opts = prompt.select!.uuids.map((u) => g.find(u)?.card).filter(Boolean) as CardInstance[];
  opts.sort((a, b) => roundScore(g, d, d.active!, combatValues(b.def)) - roundScore(g, d, d.active!, combatValues(a.def)));
  return reply(prompt.buttons.find((b) => b.primary)?.id ?? 'ok', [opts[0].uuid]);
}

/**
 * What a Technique or Maneuver is worth this round, read from its label ("+1 Riposte",
 * "−1 Thrust: wound the adversary", "gain Lethal"…) and its costs.
 */
function abilityValue(g: Game, d: Duel, me: CardInstance, v: { riposte: number; parry: number; thrust: number; lethal: boolean }, ab: Ability | null, text: string): number {
  const l = text.toLowerCase().replace(/−/g, '-');
  const after = { ...v };
  let known = false, extra = 0;
  for (const m of l.matchAll(/([+-])\s?(\d+)\s*\[?(riposte|parry|thrust)/g)) {
    const k = m[3] as 'riposte' | 'parry' | 'thrust';
    after[k] = Math.max(0, after[k] + (m[1] === '+' ? 1 : -1) * Number(m[2]));
    known = true;
    if (l.includes(' or ')) break;                                    // "+1 Parry or …": count the first option only
  }
  if (/wound the adversary|adversary suffers a wound|wound each participant/.test(l)) { extra += 1.5; known = true; }
  if (/lethal/.test(l) && !v.lethal) { after.lethal = true; known = true; }
  if (/adversary discards|cannot gamble|cannot use techniques/.test(l)) { extra += 0.6; known = true; }
  if (/wound your participant|wound your other|wound daniella/.test(l)) extra -= hpOf(me) <= 1 ? 20 : 1.2;
  const delta = roundScore(g, d, me, after) - roundScore(g, d, me, v);
  return delta + extra + (known ? 0 : 0.4) - costPenalty(ab?.costs, hpOf(me) <= 1);
}

/** Before a combat card resolves: use the Techniques and Maneuvers that help, then Resolve. */
function resolveCard(g: Game, me: string, prompt: Prompt, reply: Reply): boolean {
  const d = g.duel!;
  const self = d.active!;
  const m = prompt.title.match(/Riposte (\d+) · Parry (\d+) · Thrust (\d+)/);
  const v = { riposte: Number(m?.[1] ?? 0), parry: Number(m?.[2] ?? 0), thrust: Number(m?.[3] ?? 0), lethal: prompt.title.includes('Lethal') };
  const done = triedSet(d);
  const pool = [self, ...self.attachments, ...g.player(me)!.zones.duelingLine];
  let best: { id: string; score: number; key: string } | null = null;
  for (const b of prompt.buttons.filter((x) => x.id.startsWith('ab:'))) {
    const key = `${d.round}|${b.label}`;
    if (done.has(key)) continue;
    const text = b.label.replace(/^(Technique|Maneuver): /, '');
    const found = abilityByLabel(pool, text);
    const score = abilityValue(g, d, self, v, found?.ability ?? null, found?.ability.label ?? text);
    if (score > 0.2 && (!best || score > best.score)) best = { id: b.id, score, key };
  }
  if (best) { done.add(best.key); return reply(best.id); }
  return reply('resolve');
}

/** "Use a Maneuver on it?" for an additional combat card (Broken-time). */
function extraManeuver(g: Game, me: string, prompt: Prompt, reply: Reply): boolean {
  const d = g.duel!;
  const self = d.active!;
  const v = d.played ?? { riposte: 0, parry: 0, thrust: 0, lethal: false };
  const pool = g.player(me)!.zones.duelingLine;
  const scored = prompt.buttons.filter((b) => b.id !== 'no').map((b) => {
    const text = b.label.replace(/^Maneuver: /, '');
    const found = pool.flatMap((c) => abilitiesOf(c).map((ability) => ({ c, ability }))).find((x) => x.ability.label === text);
    return [b.id, abilityValue(g, d, self, v, found?.ability ?? null, text)] as const;
  }).sort((a, b) => b[1] - a[1]);
  return reply(scored[0] && scored[0][1] > 0.2 ? scored[0][0] : 'no');
}

// ── Reactions ────────────────────────────────────────────────

/** A Reaction offered to us is on one of our cards, so it usually helps us: use the cheapest worthwhile one. */
function react(g: Game, me: string, prompt: Prompt, reply: Reply): boolean {
  const cards = allMyCards(g, me);
  const scored = prompt.buttons.filter((b) => b.id !== 'pass').map((b) => {
    const found = abilityByLabel(cards, b.label);
    return [b.id, 1 - costPenalty(found?.ability.costs)] as const;
  }).sort((a, b) => b[1] - a[1]);
  return reply(scored[0] && scored[0][1] > 0 ? scored[0][0] : 'pass');
}

// ── High Drama: choosing an action ───────────────────────────

function smartTurn(g: Game, me: string): boolean {
  if (g.priority !== me) return false;
  const actions = g.viewFor(me).actions.filter((a) => !a.disabled);
  const act = (a: (typeof actions)[0]) => g.handleAction(me, { type: 'act', action: a.action }) === null;
  const opp = opponentOf(g, me);
  const player = g.player(me)!;
  const handSize = player.zones.hand.length;
  const cardsInHand = combatCardsIn(player.zones.hand).length;
  const card = (u: string | undefined) => (u ? g.find(u)?.card : undefined);
  const costIn = (label: string) => Number(label.match(/cost (\d+)/)?.[1] ?? 0);
  const today = triedSet(g);
  const scored: { a: (typeof actions)[0]; score: number }[] = [];

  for (const a of actions) {
    const x = a.action;
    // 1. Claim where we win the pressure and don't already control it. More Renown first.
    if (x.kind === 'claim') {
      const m = a.label.match(/Influence (\d+) vs (\d+)/);
      const c = card(x.performer); const where = c && g.whereIs(c);
      const loc = where && where !== 'home' ? g.location(where) : null;
      if (m && loc && Number(m[1]) > Number(m[2]) && loc.controller !== me) scored.push({ a, score: 10 + loc.renown * 2 });
    }
    // 2. Challenge when the odds are good.
    if (x.kind === 'challenge') {
      const c = card(x.performer), t = card(x.target);
      if (!c || !t) continue;
      const myC = stat(c, 'combat'), theirC = stat(t, 'combat');
      const where = g.whereIs(t);
      const loc = where && where !== 'home' ? g.location(where) : null;
      let s = (myC - theirC) * 1.0;
      if (myC >= hpOf(t)) s += isLeader(t) ? 5 : 2;                      // refusing would destroy them: they must duel
      if (isLeader(c) && theirC >= hpOf(c)) s -= 5;                       // don't risk the Leader
      if (theirC >= hpOf(c)) s -= 1.5;
      s += cardsInHand >= 2 ? 0.5 : cardsInHand === 0 ? -3 : -1;
      if (loc && (loc.controller === opp || influenceAt(g, loc.id, opp) > influenceAt(g, loc.id, me))) s += 1 + loc.renown * 0.5;
      if (s >= 1.5) scored.push({ a, score: 5 + s });
    }
    // 3. Equip, recruit, bring in a Brute: when we can spare the cards (keep some for duels).
    if (x.kind === 'equip' && handSize - costIn(a.label) >= 3) {
      const host = card(x.performer);
      scored.push({ a, score: 4 + (host && !isLeader(host) ? 0.3 : 0) + Math.random() * 0.2 });
    }
    if (x.kind === 'recruit' && handSize - costIn(a.label) >= 2) {
      const cap = Number(g.leaderOf(me)?.def.crewCap ?? 99);
      if (g.crewCount(me) < cap) scored.push({ a, score: 4.5 });
    }
    if (x.kind === 'playBrute' && handSize - costIn(a.label) >= 3) scored.push({ a, score: 3.5 });
    // 4. Scripted card Actions (and Risks): worth a try when cheap, once each per Day.
    if (x.kind === 'useAbility' && x.ability !== undefined) {
      const key = `${g.day}|${x.target}|${x.ability}`;
      const c = card(x.target);
      const ab = c ? abilitiesOf(c)[x.ability] : undefined;
      if (!ab || today.has(key)) continue;
      const wealth = c!.def.type === 'risk' ? Number(c!.def.cost ?? 0) : 0;
      if (handSize - wealth < 2) continue;
      const s = 1.5 - costPenalty(ab.costs) - wealth * 0.3;
      if (s > 0.3) scored.push({ a, score: 3 + s });
    }
  }

  // 5. Move a character from Home: to where it can win a claim, next to its friends, away from danger.
  for (const a of actions) {
    const x = a.action;
    if (x.kind !== 'move') continue;
    const c = card(x.performer);
    if (!c || g.whereIs(c) !== 'home' || x.to === 'home') continue;
    const loc = g.location(x.to)!;
    const mine = influenceAt(g, loc.id, me), theirs = influenceAt(g, loc.id, opp);
    const after = mine + Math.max(0, stat(c, 'influence'));
    let s = loc.renown * 1.2;
    if (loc.controller !== me) s += after > theirs ? 2.5 : after + 2 > theirs ? 0.8 : 0;
    else s -= 1;
    const friends = charsAt(g, loc.id, me);
    s += friends.reduce((t, f) => t + Math.min(1, shares(c, f)) * 0.8, 0) + friends.length * 0.2;
    const threat = Math.max(0, ...charsAt(g, loc.id, opp).filter((o) => !o.engaged).map((o) => stat(o, 'combat')));
    if (threat >= hpOf(c)) s -= isLeader(c) ? 3 : 1.5;
    scored.push({ a, score: 1 + s * 0.3 + Math.random() * 0.1 });       // below claims, challenges and spending
  }

  scored.sort((p, q) => q.score - p.score);
  for (const { a } of scored) {
    if (a.action.kind === 'useAbility') today.add(`${g.day}|${a.action.target}|${a.action.ability}`);
    if (act(a)) return true;
  }
  // Nothing useful: pass. (An extra action that must be performed doesn't offer Pass: take any action.)
  if (!actions.some((a) => a.action.kind === 'pass') && actions.length) return act(pickRandom(actions));
  return g.handleAction(me, { type: 'act', action: { kind: 'pass' } }) === null;
}

// ═════════════════════════════════════════════════════════════
//  CHAOS: the original simple bot (abilities at random)
// ═════════════════════════════════════════════════════════════

function chaosStep(g: Game, botId: string): boolean {
  const me = g.player(botId)!;
  const prompt = g.promptFor(botId);
  const act = (a: GameAction) => g.handleAction(botId, a) === null;

  if (prompt) {
    const reply: Reply = (choice, uuids = []) => act({ type: 'respond', promptId: prompt.id, choice, uuids });
    const find = (u: string) => g.find(u)?.card;
    const sel = prompt.select;
    const ids = prompt.buttons.map((b) => b.id);

    // Planning: one scheme + one character.
    if (prompt.title.startsWith('Planning')) {
      const cards = sel!.uuids.map(find).filter(Boolean) as CardInstance[];
      const chars = cards.filter((c) => c.def.type === 'character').sort((a, b) => stat(b, 'influence') - stat(a, 'influence'));
      const schemes = cards.filter((c) => c.def.type === 'scheme');
      return reply('choose', [schemes.length ? pickRandom(schemes).uuid : '', chars[0]?.uuid ?? ''].filter(Boolean));
    }
    // Challenge response.
    if (ids.includes('accept') && ids.includes('refuse')) {
      const d = g.duel!;
      const wouldDie = d.target.wounds + stat(d.challenger, d.stat) >= stat(d.target, 'resolve');
      const hasCards = me.zones.hand.some((c) => c.def.riposte !== undefined || c.def.thrust !== undefined);
      return reply(wouldDie || hasCards ? 'accept' : 'refuse');
    }
    // Duel round: choose the best card for the situation.
    if (ids.includes('play') && ids.includes('gamble')) {
      const d = g.duel!;
      const mine = d.active!;
      const threat = d.pools[mine.uuid] ?? 0;
      const options = (sel?.uuids ?? []).map(find).filter(Boolean) as CardInstance[];
      if (options.length) {
        const score = (c: CardInstance) => { const v = combatValues(c.def); return threat > 0 ? v.parry + v.riposte * 1.5 + v.thrust * 0.5 : v.thrust; };
        options.sort((a, b) => score(b) - score(a));
        return reply('play', [options[0].uuid]);
      }
      if (!prompt.buttons.find((b) => b.id === 'gamble')?.disabled) return reply('gamble');
      return reply('skip');
    }
    // Gamble: keep the better of the two revealed cards.
    if (prompt.reveal && sel && prompt.title.startsWith('Gamble')) {
      const opts = sel.uuids.map(find).filter(Boolean) as CardInstance[];
      opts.sort((a, b) => { const x = combatValues(a.def), y = combatValues(b.def); return (y.parry + y.riposte + y.thrust) - (x.parry + x.riposte + x.thrust); });
      return reply('ok', [opts[0].uuid]);
    }
    if (prompt.title.startsWith('Pay ')) return payCost(g, prompt, reply);
    // Reaction windows: react about half the time.
    if (prompt.title.startsWith('Reaction?')) {
      const options = prompt.buttons.filter((b) => b.id !== 'pass');
      return reply(Math.random() < 0.6 && options.length ? pickRandom(options).id : 'pass');
    }
    // Resolving a combat card: sometimes use a Technique or Maneuver first.
    const scripted = prompt.buttons.filter((b) => b.id.startsWith('ab:'));
    if (scripted.length && Math.random() < 0.5) return reply(pickRandom(scripted).id);
    // A choice between options (no cards to pick): any enabled one.
    const usable = prompt.buttons.filter((b) => !b.disabled && b.id !== 'cancel' && !/^(riposte|parry|thrust)[+-]$|^lethal$/.test(b.id));
    if (!sel && usable.length > 1 && !scripted.length) return reply(pickRandom(usable).id);
    return answerGeneric(prompt, reply);
  }

  if (g.priority !== botId) return false;
  const actions = g.viewFor(botId).actions.filter((a) => !a.disabled);
  const take = (pred: (label: string, a: typeof actions[0]) => boolean) => {
    const a = actions.find((x) => pred(x.label, x));
    return a ? act({ type: 'act', action: a.action }) : null;
  };

  // 0. Sometimes use an automated card Action, or recruit / equip what we can afford.
  if (Math.random() < 0.25 && take((_l, a) => a.action.kind === 'useAbility' && a.action.ability !== undefined)) return true;
  if (Math.random() < 0.3 && take((_l, a) => a.action.kind === 'recruit' || a.action.kind === 'equip')) return true;

  // 1. Claim where we'd win the pressure (and don't already control it).
  const winningClaim = take((label, a) => {
    if (a.action.kind !== 'claim') return false;
    const m = label.match(/Influence (\d+) vs (\d+)/);
    const performer = g.find((a.action as { performer: string }).performer)?.card;
    const where = performer && g.whereIs(performer);
    return !!m && Number(m[1]) > Number(m[2]) && g.location(where as string)?.controller !== botId;
  });
  if (winningClaim) return true;

  // 2. Challenge a clearly weaker character (sometimes).
  if (Math.random() < 0.5) {
    const ch = take((label, a) => {
      if (a.action.kind !== 'challenge') return false;
      const m = label.match(/Combat (\d+) vs (\d+)/);
      return !!m && Number(m[1]) >= Number(m[2]) + 1;
    });
    if (ch) return true;
  }

  // 3. Move an idle character from Home into the City, preferring locations we don't control.
  const fromHome = actions.filter((a) => a.action.kind === 'move' && !a.label.includes('engages') && !a.label.includes('Home'));
  if (fromHome.length) {
    const ours = new Set(g.locations.filter((l) => l.controller === botId).map((l) => l.name));
    const best = fromHome.filter((a) => ![...ours].some((n) => a.label.endsWith(n)));
    if (act({ type: 'act', action: pickRandom(best.length ? best : fromHome).action })) return true;
  }

  // 4. Nothing useful: pass. (An extra action that must be performed doesn't offer Pass: take any action.)
  if (!actions.some((a) => a.action.kind === 'pass') && actions.length) return act({ type: 'act', action: pickRandom(actions).action });
  return act({ type: 'act', action: { kind: 'pass' } });
}

