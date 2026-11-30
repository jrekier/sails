// ─────────────────────────────────────────────────────────────
// Duels.
//
// 1. A challenge: the target's controller Accepts, Refuses, or
//    Intervenes (engages another character there, who becomes the target).
//    Refusing: the target takes wounds equal to the challenger's stat.
// 2. Accepting: the target starts with threat = the challenger's stat.
//    Rounds alternate, the accepting character first. Each round the
//    active participant plays a combat card from hand, or GAMBLES
//    (reveal the top 2 of the Faction Deck, play one, sink the other
//    to the bottom; max gambles per duel = their Finesse), or (after
//    round 1) plays nothing.
// 3. The card resolves Riposte → Parry → Thrust:
//      Riposte X: move up to X of your threat to the adversary
//      Parry X:   remove up to X of your threat
//      Thrust X:  add X threat to the adversary
//    Then any threat left in YOUR pool becomes wounds on you, capped by
//    the ADVERSARY's dueling stat ("Restricted Hostilities"), unless
//    they used a Lethal effect since their last round.
// 4. The duel ends when no one has threat left.
//
// Techniques and Maneuvers (card text) are applied by the player:
// before resolving, they can adjust the R/P/T values and mark Lethal.
// ─────────────────────────────────────────────────────────────
import type { Game } from '../Game.ts';
import { stat, isCharacter, isCombatCard, combatValues, type CardInstance } from './stats.ts';
import type { StatName } from '../../shared/types.ts';

export interface Duel {
  challenger: CardInstance;
  target: CardInstance;
  stat: StatName;
  stage: 'response' | 'round' | 'resolve';
  round: number;
  active: CardInstance | null;
  pools: Record<string, number>;
  gambles: Record<string, number>;
  played: { uuid: string; riposte: number; parry: number; thrust: number; lethal: boolean } | null;
  lethal: Record<string, boolean>;   // ignores Restricted Hostilities until that participant's next round
  intervened: boolean;
  onEnd: () => void;
}

const statLabel = (s: StatName) => s[0].toUpperCase() + s.slice(1);

export function startDuel(g: Game, challenger: CardInstance, target: CardInstance, s: StatName, onEnd: () => void) {
  g.duel = {
    challenger, target, stat: s, stage: 'response', round: 0, active: null,
    pools: { [challenger.uuid]: 0, [target.uuid]: 0 }, gambles: { [challenger.uuid]: 0, [target.uuid]: 0 },
    played: null, lethal: {}, intervened: false, onEnd,
  };
  g.addLog(`⚔ ${challenger.def.name} challenges ${target.def.name} (${statLabel(s)} ${stat(challenger, s)}).`);
  askResponse(g);
}

function adversaryOf(d: Duel, c: CardInstance) { return c === d.challenger ? d.target : d.challenger; }
function inPlay(g: Game, c: CardInstance) { return g.whereIs(c) !== null && isCharacter(c); }
function together(g: Game, a: CardInstance, b: CardInstance) { return inPlay(g, a) && inPlay(g, b) && g.whereIs(a) === g.whereIs(b); }

function askResponse(g: Game) {
  const d = g.duel!;
  const owner = g.player(d.target.controller)!;
  const n = stat(d.challenger, d.stat);
  const where = g.whereIs(d.target);
  const interveners = d.intervened ? [] : g.charactersOf(owner.id)
    .filter((c) => c !== d.target && !c.engaged && g.whereIs(c) === where);
  g.ask({
    player: owner.id,
    title: `${d.challenger.def.name} challenges ${d.target.def.name}`,
    text: `<b>Accept</b>: duel. ${d.target.def.name} starts with ${n} threat and must play a card first.<br>`
      + `<b>Refuse</b>: ${d.target.def.name} takes ${n} wound${n === 1 ? '' : 's'} (Resolve ${stat(d.target, 'resolve')}, ${d.target.wounds} already).`
      + (interveners.length ? '<br><b>Intervene</b>: select one of your en garde characters here; they engage and become the target.' : ''),
    buttons: [
      { id: 'accept', label: 'Accept', primary: true },
      { id: 'refuse', label: 'Refuse' },
      ...(interveners.length ? [{ id: 'intervene', label: 'Intervene with selected' }] : []),
    ],
    select: interveners.length ? { uuids: interveners.map((c) => c.uuid), min: 0, max: 1 } : undefined,
    waiting: `Waiting for ${owner.name} to answer the challenge`,
    handle: (choice, uuids) => {
      if (choice === 'intervene') {
        const c = interveners.find((x) => x.uuid === uuids[0]);
        if (!c) return 'Select the character who intervenes';
        c.engaged = true;
        d.pools = { [d.challenger.uuid]: 0, [c.uuid]: 0 };
        d.gambles = { [d.challenger.uuid]: 0, [c.uuid]: 0 };
        d.target = c; d.intervened = true;
        g.addLog(`${c.def.name} intervenes and becomes the target.`);
        askResponse(g);
        return null;
      }
      if (choice === 'refuse') {
        g.addLog(`${d.target.def.name} refuses the challenge.`);
        g.wound(d.target, n, `refusing ${d.challenger.def.name}`);
        return endDuel(g);
      }
      // accept
      d.pools[d.target.uuid] = n;
      d.round = 1; d.active = d.target;
      g.addLog(`${d.target.def.name} accepts and takes ${n} threat. Round 1: ${d.target.def.name}.`);
      askRound(g);
      return null;
    },
  });
}

function askRound(g: Game) {
  const d = g.duel!;
  const me = d.active!;
  d.stage = 'round'; d.played = null;
  delete d.lethal[me.uuid]; // Lethal lasts until your next round
  const p = g.player(me.controller)!;
  const playable = p.zones.hand.filter((c) => isCombatCard(c.def));
  const finesse = stat(me, 'finesse');
  const canGamble = d.gambles[me.uuid] < finesse && (p.zones.factionDeck.length + p.zones.discard.length) > 0;
  const mustPlay = d.round === 1 && (playable.length > 0 || canGamble);
  const adv = adversaryOf(d, me);
  g.ask({
    player: p.id,
    title: `Duel round ${d.round}: ${me.def.name}`,
    text: `Threat on ${me.def.name}: <b>${d.pools[me.uuid]}</b> · on ${adv.def.name}: <b>${d.pools[adv.uuid] ?? 0}</b>.<br>`
      + `Select a card from your hand to play, or gamble (${d.gambles[me.uuid]}/${finesse} used).`
      + (mustPlay ? '<br>The first round requires a card.' : ''),
    select: { uuids: playable.map((c) => c.uuid), min: 0, max: 1 },
    buttons: [
      { id: 'play', label: 'Play selected card', primary: true },
      { id: 'gamble', label: `Gamble (${finesse - d.gambles[me.uuid]} left)`, disabled: !canGamble },
      ...(!mustPlay ? [{ id: 'skip', label: `Don't play (take the threat)` }] : []),
    ],
    waiting: `Waiting for ${p.name}: duel round ${d.round}`,
    handle: (choice, uuids) => {
      if (choice === 'skip') {
        if (mustPlay) return 'You must play a card in the first round';
        g.addLog(`${me.def.name} plays no card.`);
        takeThreat(g, me);
        return nextRound(g);
      }
      if (choice === 'gamble') {
        if (!canGamble) return 'You cannot gamble any more in this duel';
        return gamble(g, me);
      }
      const c = playable.find((x) => x.uuid === uuids[0]);
      if (!c) return 'Select a combat card from your hand';
      g.relocate(c, p.zones.duelingLine);
      return askResolve(g, me, c);
    },
  });
}

function gamble(g: Game, me: CardInstance): null {
  const d = g.duel!;
  const p = g.player(me.controller)!;
  if (p.zones.factionDeck.length < 2) g.reshuffleDiscard(p);
  const top = p.zones.factionDeck.slice(0, 2);
  d.gambles[me.uuid]++;
  g.addLog(`${me.def.name} gambles: ${p.name} reveals ${top.map((c) => c.def.name).join(' and ')}.`);
  if (top.length === 1) { g.relocate(top[0], p.zones.duelingLine); top[0].engaged = true; return askResolve(g, me, top[0]); }
  const reveal = top.map((c) => ({ uuid: c.uuid, owner: c.owner, controller: c.controller, faceDown: false, engaged: false, wounds: 0, def: c.def }));
  g.ask({
    player: p.id,
    title: 'Gamble: choose one card to play',
    text: 'The other card sinks to the bottom of your Faction Deck.',
    reveal,
    select: { uuids: top.map((c) => c.uuid), min: 1, max: 1 },
    buttons: [{ id: 'ok', label: 'Play this one', primary: true }],
    waiting: `Waiting for ${p.name} to choose a gambled card`,
    handle: (_c, uuids) => {
      const chosen = top.find((c) => c.uuid === uuids[0]);
      if (!chosen) return 'Choose one of the two cards';
      const sunk = top.find((c) => c !== chosen)!;
      g.relocate(sunk, p.zones.factionDeck); // relocate pushes to the end = bottom of the deck
      g.relocate(chosen, p.zones.duelingLine);
      chosen.engaged = true; // gambled cards enter the dueling line engaged
      g.addLog(`${chosen.def.name} is played; ${sunk.def.name} sinks to the bottom.`);
      askResolve(g, me, chosen);
      return null;
    },
  });
  return null;
}

/** Show the card's values; the player may adjust them for Techniques/Maneuvers, then resolve. */
function askResolve(g: Game, me: CardInstance, card: CardInstance): null {
  const d = g.duel!;
  d.stage = 'resolve';
  d.played ??= { uuid: card.uuid, ...combatValues(card.def), lethal: false };
  const v = d.played;
  const p = g.player(me.controller)!;
  g.ask({
    player: p.id,
    title: `${card.def.name}: Riposte ${v.riposte} · Parry ${v.parry} · Thrust ${v.thrust}${v.lethal ? ' · Lethal' : ''}`,
    text: `${card.def.text ? `${card.def.text}<br><br>` : ''}<i>If a Technique or this card's Maneuver changes the values, adjust them here (pay any costs with the manual tools). Then resolve.</i>`,
    buttons: [
      { id: 'resolve', label: 'Resolve', primary: true },
      { id: 'riposte+', label: 'Riposte +1' }, { id: 'riposte-', label: 'Riposte −1' },
      { id: 'parry+', label: 'Parry +1' }, { id: 'parry-', label: 'Parry −1' },
      { id: 'thrust+', label: 'Thrust +1' }, { id: 'thrust-', label: 'Thrust −1' },
      { id: 'lethal', label: v.lethal ? 'Lethal ✓' : 'Lethal' },
    ],
    waiting: `Waiting for ${p.name} to resolve ${card.def.name}`,
    handle: (choice) => {
      const m = choice.match(/^(riposte|parry|thrust)([+-])$/);
      if (m) { const k = m[1] as 'riposte'; v[k] = Math.max(0, v[k] + (m[2] === '+' ? 1 : -1)); askResolve(g, me, card); return null; }
      if (choice === 'lethal') { v.lethal = !v.lethal; askResolve(g, me, card); return null; }
      resolveCard(g, me, card);
      return null;
    },
  });
  return null;
}

function resolveCard(g: Game, me: CardInstance, card: CardInstance) {
  const d = g.duel!;
  const v = d.played!;
  const adv = adversaryOf(d, me);
  const send = (n: number, what: string) => {
    if (n <= 0) return;
    if (together(g, me, adv)) d.pools[adv.uuid] = (d.pools[adv.uuid] ?? 0) + n;
    else g.addLog(`${n} threat from ${what} is lost: ${adv.def.name} isn't here.`);
  };
  const ripo = Math.min(v.riposte, d.pools[me.uuid]);
  d.pools[me.uuid] -= ripo; send(ripo, 'Riposte');
  const parried = Math.min(v.parry, d.pools[me.uuid]);
  d.pools[me.uuid] -= parried;
  send(v.thrust, 'Thrust');
  if (v.lethal) d.lethal[me.uuid] = true;
  g.addLog(`${me.def.name} plays ${card.def.name}: ripostes ${ripo}, parries ${parried}, thrusts ${v.thrust}${v.lethal ? ' (Lethal)' : ''}.`);
  takeThreat(g, me);
  nextRound(g);
}

/** Threat left in your pool becomes wounds, capped by the adversary's stat. */
function takeThreat(g: Game, me: CardInstance) {
  const d = g.duel!;
  const n = d.pools[me.uuid] ?? 0;
  if (n <= 0) return;
  const adv = adversaryOf(d, me);
  const cap = d.lethal[adv.uuid] ? Infinity : stat(adv, d.stat);
  const wounds = Math.min(n, cap);
  d.pools[me.uuid] = 0;
  if (n > wounds) g.addLog(`Restricted Hostilities: ${adv.def.name} can inflict at most ${cap}; ${n - wounds} threat is discarded.`);
  g.wound(me, wounds, `${adv.def.name}'s threat`);
}

function nextRound(g: Game): null {
  const d = g.duel;
  if (!d || g.winner) return null;
  const alive = [d.challenger, d.target].filter((c) => inPlay(g, c));
  for (const c of [d.challenger, d.target]) if (!inPlay(g, c)) d.pools[c.uuid] = 0;
  if (alive.every((c) => (d.pools[c.uuid] ?? 0) === 0)) return endDuel(g);
  d.round++;
  const other = adversaryOf(d, d.active!);
  d.active = inPlay(g, other) ? other : d.active;
  g.addLog(`Round ${d.round}: ${d.active!.def.name}.`);
  askRound(g);
  return null;
}

function endDuel(g: Game): null {
  const d = g.duel;
  if (!d) return null; // already cleared (e.g. the game just ended)
  for (const c of [d.challenger, d.target]) {
    const p = g.player(c.owner ?? c.controller);
    if (p) for (const x of [...p.zones.duelingLine]) g.discard(x);
  }
  g.addLog('The duel is over.');
  g.duel = null;
  d.onEnd();
  return null;
}
