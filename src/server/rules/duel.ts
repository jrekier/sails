// ─────────────────────────────────────────────────────────────
// Duels (rulebook "Challenges and Duels").
//
// 1. A challenge is issued. The challenged player accepts, refuses, or
//    intervenes: engages another en garde character at the same location,
//    who becomes the target AND accepts ("the duel may be accepted by the
//    original target or a different character via intervening").
//    Refusing: the target takes wounds equal to the challenger's stat.
// 2. Accepting: the target starts with threat = the challenger's stat.
//    Rounds alternate, the accepting character first. Each round the
//    active participant plays a combat card from hand, or GAMBLES
//    (reveal the top 2 of the Faction Deck, play one engaged, sink the
//    other; at most their Finesse times per duel), or (after round 1)
//    plays nothing.
// 3. Up to one Technique (from the participant or their attachments)
//    and one Maneuver (on the combat card just played) per round.
// 4. The card resolves Riposte → Parry → Thrust:
//      Riposte X: move up to X of your threat to the adversary
//      Parry X:   remove up to X of your threat
//      Thrust X:  add X threat to the adversary
//    Then threat left in YOUR pool becomes wounds on you, capped by the
//    ADVERSARY's dueling stat ("Restricted Hostilities") unless they have
//    Lethal (until their next round).
// 5. The duel ends when no threat is left in any pool.
//
// Every step is an event (challenge, accept, refuse, intervene,
// duelStart, roundStart, combatCard, gamble, roundEnd, duelEnd), so
// cards can hook in. Scripted Techniques/Maneuvers appear as buttons;
// the +/− dials stay for cards that are still resolved by hand.
// ─────────────────────────────────────────────────────────────
import type { Game } from '../Game.ts';
import { stat, isCharacter, isCombatCard, combatValues, isLeader, type CardInstance } from './stats.ts';
import { ask, confirm, pickCards, type Proc } from '../engine/proc.ts';
import { happen } from '../engine/events.ts';
import { discardFromHand, wound, engage } from '../engine/effects.ts';
import { abilitiesOf, canUse, newCtx, useAbility } from '../engine/abilities.ts';
import { allMods, cannot, expire, modsOf } from '../engine/modifiers.ts';
import type { Ability, Ctx, Mod } from '../engine/types.ts';
import type { DuelExchange, StatName } from '../../shared/types.ts';
import { isRaiderSeat, raiderIntervener } from '../siege.ts';

export interface Played { uuid: string; riposte: number; parry: number; thrust: number; lethal: boolean }

export interface Duel {
  challenger: CardInstance;
  target: CardInstance;
  stat: StatName;
  stage: 'response' | 'round' | 'resolve';
  round: number;
  active: CardInstance | null;
  pools: Record<string, number>;
  gambles: Record<string, number>;
  played: Played | null;
  lethal: Record<string, boolean>;   // ignores Restricted Hostilities until that participant's next round
  intervened: boolean;
  gambled: string[];                 // uuids of cards that came from gambling
  history: DuelExchange[];           // each round's exchange, for the arena
  /** "During the adversary's next round, their combat card has −1 [Thrust]": applied when their next card is played. */
  nextRound: Record<string, { riposte: number; parry: number; thrust: number }>;
  source: Ctx | null;                // the ability that issued the challenge (null = the Challenge action)
  /** "When your round ends, move your participant…": effects waiting for the end of this round. */
  atRoundEnd: ((g: Game) => Proc)[];
  /** Characters a card has said cannot intervene in this challenge (Henri Michelet). */
  noIntervene: string[];
  /** "Other characters cannot intervene" from a Reaction to the challenge (Ambush). */
  blockIntervene: boolean;
  /** A card made this character intervene ("Move them to that location and they intervene": Heroic Intervention). */
  forcedIntervener: CardInstance | null;
  /** Participants wounded during this duel ("Participant was wounded this duel": It's Personal). */
  wounded: string[];
  /** Participants destroyed during this duel ("After a duel where your adversary was destroyed"). */
  destroyed: string[];
  /** "The adversary cannot gamble during their next round" (Proper Drama), by participant uuid. */
  noGamble: Record<string, boolean>;
  /** "If the adversary gambles during their next round, you choose their combat card" (Proper Drama): participant → chooser. */
  gambleChooser: Record<string, string>;
  /** "Your participant's threat is not converted to wounds this round" (Second Wind), by participant uuid. */
  holdThreat: Record<string, boolean>;
  /** "For the rest of the duel, other Maneuvers and Techniques cannot be used" (Borets). */
  noAbilities: boolean;
  /** "The adversary cannot activate Techniques during their next round" (Panzerhand), by participant uuid. */
  noTechniques: Record<string, boolean>;
  /** "During the adversary's next round, they reveal one less card when they gamble" (Gallegos Blade), by participant uuid. */
  revealMod: Record<string, number>;
  /** "Unequip this card and play it as your combat card. Gain Lethal" (Grandfather's Hammer): this round's card is already chosen. */
  forcedCard: { card: CardInstance; lethal: boolean } | null;
  /** "During the adversary's next round, they cannot use Maneuvers" (Maryam), by participant uuid. */
  noManeuvers: Record<string, boolean>;
  /** The last Maneuver used this round, for "After they perform a Maneuver • Copy the effects" (Miyato and Ota). */
  lastManeuver: { card: CardInstance; ability: Ability; by: string } | null;
  /** "The duel ends" now, whatever threat is left (Sigurd Ulfsen). */
  over: boolean;
}

/** How a challenge turned out (for "If the challenge is refused…"). */
export type ChallengeResult = 'refused' | 'fought' | 'fizzled';

export interface ChallengeOpts {
  unrefusable?: boolean;             // "Issue an unrefusable challenge"
  onlyLeadersRefuse?: boolean;       // Guild Triskelion
  canRefuse?: (c: CardInstance) => boolean;    // "Only characters with 3 [Fin] or more may refuse" (Aja)
  noIntervene?: boolean;             // "Other characters cannot intervene"
  canIntervene?: (c: CardInstance) => boolean; // "Only Duelists may intervene"
  refuseByDiscard?: boolean;         // "It can only be refused by discarding a card"
  onIntervene?: (c: CardInstance) => Proc; // "If another character intervenes, wound them or draw a card"
  onAccept?: (d: Duel) => Proc;      // "If the challenge is accepted, add a threat to your participant"
  uncancellable?: boolean;           // "These effects cannot be cancelled" (Unsanctioned Duel, Celerity)
  /** Before the target answers: "They may move Home engaged. If they do, cancel the challenge" (Move Along). True = cancelled. */
  beforeResponse?: (d: Duel) => Proc<boolean>;
}

const statLabel = (s: StatName) => s[0].toUpperCase() + s.slice(1);
export const adversaryOf = (d: Duel, c: CardInstance) => (c === d.challenger ? d.target : d.challenger);
const inPlay = (g: Game, c: CardInstance) => g.whereIs(c) !== null && isCharacter(c);
const together = (g: Game, a: CardInstance, b: CardInstance) => inPlay(g, a) && inPlay(g, b) && g.whereIs(a) === g.whereIs(b);

/** Make a participant's next combat card weaker or stronger ("during the adversary's next round…"). */
export function nextRoundMod(d: Duel, participant: CardInstance, v: Partial<{ riposte: number; parry: number; thrust: number }>) {
  const m = (d.nextRound[participant.uuid] ??= { riposte: 0, parry: 0, thrust: 0 });
  m.riposte += v.riposte ?? 0; m.parry += v.parry ?? 0; m.thrust += v.thrust ?? 0;
}

/** "This duel becomes a duel of [Fin]" (You Cheated!, Subtle). Restricted Hostilities uses the new stat from now on, current threat included. */
export function setDuelStat(g: Game, d: Duel, s: StatName) {
  if (d.stat === s) return;
  d.stat = s;
  g.addLog(`The duel becomes a duel of ${statLabel(s)}.`);
}

/** A new character takes a participant's place, with their threat (Daniella Dietrich, Bastien Girard). */
export function swapParticipant(g: Game, d: Duel, out: CardInstance, inc: CardInstance) {
  if (cannot(g, 'swap', out)) { g.addLog(`${out.def.name} cannot be swapped out of the duel.`); return; }
  if (d.challenger === out) d.challenger = inc; else if (d.target === out) d.target = inc; else return;
  for (const rec of [d.pools, d.gambles] as Record<string, number>[]) { rec[inc.uuid] = rec[out.uuid] ?? 0; delete rec[out.uuid]; }
  if (d.lethal[out.uuid]) { d.lethal[inc.uuid] = true; delete d.lethal[out.uuid]; }
  if (d.active === out) d.active = inc;
  g.addLog(`${inc.def.name} swaps in for ${out.def.name}.`);
}

/** Issue a challenge and play out the whole duel. Returns when the duel is over. */
export function* challenge(g: Game, challenger: CardInstance, target: CardInstance, s: StatName, source: Ctx | null, opts: ChallengeOpts = {}): Proc<ChallengeResult> {
  const d: Duel = {
    challenger, target, stat: s, stage: 'response', round: 0, active: null,
    pools: { [challenger.uuid]: 0, [target.uuid]: 0 }, gambles: { [challenger.uuid]: 0, [target.uuid]: 0 },
    played: null, lethal: {}, intervened: false, gambled: [], history: [], nextRound: {}, source, atRoundEnd: [], noIntervene: [],
    blockIntervene: false, forcedIntervener: null, wounded: [], destroyed: [], noGamble: {}, gambleChooser: {}, holdThreat: {}, noAbilities: false,
    noTechniques: {}, revealMod: {}, forcedCard: null, noManeuvers: {}, lastManeuver: null, over: false,
  };
  g.duel = d;
  if (cannot(g, 'issueChallenge', challenger)) {
    g.addLog(`${challenger.def.name} cannot issue challenges.`);
    yield* endDuel(g, false);
    return 'fizzled';
  }
  if (cannot(g, 'beChallenged', target) || (s === 'combat' && cannot(g, 'beChallengedCombat', target))) {
    g.addLog(`${target.def.name} cannot be challenged.`);
    yield* endDuel(g, false);
    return 'fizzled';
  }
  const issued = yield* happen(g, { type: 'challenge', card: target, source, stat: s, data: { challenger }, uncancellable: opts.uncancellable }, () => {
    g.addLog(`⚔ ${challenger.def.name} challenges ${target.def.name} (${statLabel(s)} ${stat(challenger, s)}).`);
  });
  if (!issued || !together(g, challenger, d.target)) {
    if (issued) g.addLog('The challenge fizzles: the characters are no longer together.');
    yield* endDuel(g, false);
    return 'fizzled';
  }

  // "They may move Home engaged. If they do, cancel the challenge" (Move Along).
  if (opts.beforeResponse && (yield* opts.beforeResponse(d))) {
    g.addLog('The challenge is cancelled.');
    yield* endDuel(g, false);
    return 'fizzled';
  }

  // ── Response ──
  const owner = g.player(d.target.controller)!;
  const n = stat(challenger, s);
  const where = g.whereIs(d.target);
  const canRefuse = !opts.unrefusable && !cannot(g, 'refuse', d.target) && !(opts.onlyLeadersRefuse && !isLeader(d.target))
    && (opts.canRefuse?.(d.target) ?? true)
    && !modsOf(g, 'noRefuse').some((m) => m.applies(d.target, challenger))   // Mōri Daichi, Jesse Nkansa
    && (!opts.refuseByDiscard || g.player(d.target.controller)!.zones.hand.length > 0);
  // Who may intervene: your en garde characters here, unless a card says otherwise.
  const ivMods = modsOf(g, 'intervene');
  const interveneMod = (c: CardInstance) => ivMods.filter((m) => m.applies(c, d));
  // "Even while engaged": an intervene Mod, or "Once per Day, Carmella may … intervene in one even while engaged".
  const engagedOk = (c: CardInstance) => modsOf(g, 'whileEngaged').find((m) => m.applies(c) && (!m.oncePerDay || !g.usedDay.has(m.oncePerDay)));
  const interveners = opts.noIntervene || d.blockIntervene ? [] : g.charactersOf(owner.id).filter((c) => c !== d.target && g.whereIs(c) === where
    && (!c.engaged || interveneMod(c).some((m) => m.whileEngaged) || !!engagedOk(c))
    && !cannot(g, 'intervene', c) && (opts.canIntervene?.(c) ?? true) && !d.noIntervene.includes(c.uuid));
  // A card already made someone intervene (Heroic Intervention): no question to ask.
  const forced = d.forcedIntervener && d.forcedIntervener.controller === owner.id && g.whereIs(d.forcedIntervener) === where && d.forcedIntervener !== d.target
    ? d.forcedIntervener : null;
  // City Under Siege: "Raiders always accept challenges." A Raider with Brute Squad (or Jemy) may have to intervene.
  const raiders = !forced && isRaiderSeat(g, owner.id);
  const stepIn = raiders ? yield* raiderIntervener(g, d.target, interveners) : null;
  if (raiders && !stepIn) g.addLog(`The Raiders always accept challenges.`);
  const a = forced ? { choice: 'intervene', uuids: [forced.uuid] } : raiders ? (stepIn ? { choice: 'intervene', uuids: [stepIn.uuid] } : { choice: 'accept', uuids: [] as string[] }) : yield* ask({
    player: owner.id,
    title: `${challenger.def.name} challenges ${d.target.def.name}`,
    text: `<b>Accept</b>: duel. ${d.target.def.name} starts with ${n} threat and must play a card first.<br>`
      + (canRefuse ? `<b>Refuse</b>: ${opts.refuseByDiscard ? 'discard a card; ' : ''}${d.target.def.name} takes ${n} wound${n === 1 ? '' : 's'} (Resolve ${stat(d.target, 'resolve')}, ${d.target.wounds} already).`
        : `${d.target.def.name} <b>cannot refuse</b> this challenge.`)
      + (interveners.length ? '<br><b>Intervene</b>: select one of your characters here; they engage and accept in their place.' : ''),
    buttons: [
      { id: 'accept', label: 'Accept', primary: true },
      ...(canRefuse ? [{ id: 'refuse', label: 'Refuse' }] : []),
      ...(interveners.length ? [{ id: 'intervene', label: 'Intervene with selected' }] : []),
    ],
    select: interveners.length ? { uuids: interveners.map((c) => c.uuid), min: 0, max: 1 } : undefined,
    waiting: `Waiting for ${owner.name} to answer the challenge`,
    validate: ({ choice, uuids }) => {
      if (choice === 'refuse' && !canRefuse) return `${d.target.def.name} cannot refuse`;
      if (choice === 'intervene' && !interveners.some((c) => c.uuid === uuids[0])) return 'Select the character who intervenes';
      return null;
    },
  });

  if (a.choice === 'refuse') {
    if (opts.refuseByDiscard) yield* discardFromHand(g, owner.id, 1, source);
    const refused = yield* happen(g, { type: 'refuse', card: d.target, source, data: { challenger } }, () => {
      g.addLog(`${d.target.def.name} refuses the challenge.`);
    });
    if (refused) yield* wound(g, d.target, n, source, `refusing ${challenger.def.name}`);
    yield* endDuel(g, false);
    return refused ? 'refused' : 'fizzled';
  }
  if (a.choice === 'intervene') {
    const c = forced ?? stepIn ?? interveners.find((x) => x.uuid === a.uuids[0])!;
    yield* happen(g, { type: 'intervene', card: c, source, data: { challenger, original: d.target } }, function* () {
      const instead = interveneMod(c).map((m) => m.engageInstead?.(c)).find(Boolean);
      if (c.engaged) { const m = engagedOk(c); if (m?.oncePerDay) g.usedDay.add(m.oncePerDay); }
      if (interveneMod(c).some((m) => m.free)) g.addLog(`${c.def.name} intervenes without engaging.`);
      else if (instead) { yield* engage(g, instead, null); g.addLog(`${c.def.name} engages ${instead.def.name} instead of herself.`); } // Rena Klingenhalter
      else yield* engage(g, c, null);
      d.pools = { [challenger.uuid]: 0, [c.uuid]: 0 };
      d.gambles = { [challenger.uuid]: 0, [c.uuid]: 0 };
      d.target = c; d.intervened = true;
      g.addLog(`${c.def.name} intervenes and accepts the challenge.`);
    });
    if (opts.onIntervene) yield* opts.onIntervene(c);
  }
  yield* happen(g, { type: 'accept', card: d.target, source, data: { challenger } }, () => {
    d.pools[d.target.uuid] = n;
    g.addLog(`${d.target.def.name} accepts and takes ${n} threat.`);
  });
  if (opts.onAccept) yield* opts.onAccept(d);
  yield* happen(g, { type: 'duelStart', card: d.target, source, data: { challenger } }, () => {});

  // ── Rounds ──
  d.round = 0; d.active = d.target;
  for (;;) {
    if (g.winner || g.duel !== d) return 'fought';
    if (d.over) break;                       // "The duel ends" (Sigurd Ulfsen)
    d.round++;
    yield* round(g, d);
    if (g.winner || g.duel !== d) return 'fought';
    for (const c of [d.challenger, d.target]) if (!inPlay(g, c)) d.pools[c.uuid] = 0;
    if ([d.challenger, d.target].every((c) => (d.pools[c.uuid] ?? 0) === 0)) break;
    const other = adversaryOf(d, d.active!);
    if (inPlay(g, other)) d.active = other;
  }
  yield* endDuel(g, true);
  return 'fought';
}

function* round(g: Game, d: Duel): Proc {
  const me = d.active!;
  d.stage = 'round'; d.played = null;
  delete d.lethal[me.uuid]; // Lethal lasts until your next round
  g.addLog(`Round ${d.round}: ${me.def.name}.`, { style: 'round' });
  yield* happen(g, { type: 'roundStart', card: me, amount: d.round, data: { duel: d } }, () => {});
  if (g.duel !== d || !inPlay(g, me)) return;

  const p = g.player(me.controller)!;
  // A card already chosen for this round by a Reaction (Grandfather's Hammer): no question.
  const forced = d.forcedCard && (d.forcedCard.card.controller === p.id || d.forcedCard.card.owner === p.id) ? d.forcedCard : null;
  d.forcedCard = null;
  const playable = p.zones.hand.filter((c) => isCombatCard(c.def));
  const finesse = stat(me, 'finesse');
  const canGamble = () => !d.noGamble[me.uuid] && d.gambles[me.uuid] < finesse && (p.zones.factionDeck.length + p.zones.discard.length) > 0;
  const mustPlay = d.round === 1 && (playable.length > 0 || canGamble());
  const adv = adversaryOf(d, me);
  // City Under Siege: "During duels, Raiders only play combat cards by gambling… When a Raider has reached their
  // maximum number of gambles (limited to their [Fin]), they can no longer gamble and take all threat as wounds."
  const raider = isRaiderSeat(g, p.id);
  const a = forced ? { choice: 'forced', uuids: [] as string[] } : raider ? { choice: canGamble() ? 'gamble' : 'skip', uuids: [] as string[] } : yield* ask({
    player: p.id,
    title: `Duel round ${d.round}: ${me.def.name}`,
    text: `Threat on ${me.def.name}: <b>${d.pools[me.uuid]}</b> · on ${adv.def.name}: <b>${d.pools[adv.uuid] ?? 0}</b>.<br>`
      + `Select a card from your hand to play, or gamble (${d.gambles[me.uuid]}/${finesse} used).`
      + (mustPlay ? '<br>The first round requires a card.' : ''),
    select: { uuids: playable.map((c) => c.uuid), min: 0, max: 1 },
    buttons: [
      { id: 'play', label: 'Play selected card', primary: true },
      { id: 'gamble', label: `Gamble (${finesse - d.gambles[me.uuid]} left)`, disabled: !canGamble() },
      ...(!mustPlay ? [{ id: 'skip', label: `Don't play (take the threat)` }] : []),
    ],
    waiting: `Waiting for ${p.name}: duel round ${d.round}`,
    validate: ({ choice, uuids }) => {
      if (choice === 'skip') return mustPlay ? 'You must play a card in the first round' : null;
      if (choice === 'gamble') return canGamble() ? null : 'You cannot gamble any more in this duel';
      return playable.some((x) => x.uuid === uuids[0]) ? null : 'Select a combat card from your hand';
    },
  });

  let card: CardInstance | null = null;
  if (forced) { card = forced.card; g.relocate(card, p.zones.duelingLine); card.engaged = false; g.addLog(`${me.def.name} plays ${card.def.name} as their combat card.`); }
  else if (a.choice === 'skip') g.addLog(raider ? `${me.def.name} cannot gamble any more and takes the threat.` : `${me.def.name} plays no card.`);
  else if (a.choice === 'gamble') card = yield* gamble(g, d, me);
  else { card = playable.find((x) => x.uuid === a.uuids[0])!; g.relocate(card, p.zones.duelingLine); }

  if (card) {
    // Announcing the combat card. A Reaction may replace it (Mireli's Revision: "Discard it. They gamble
    // and play one for free instead") by setting data.card.
    const ann = { type: 'combatCard' as const, card, player: p.id, data: { participant: me, gambled: d.gambled.includes(card.uuid), card } as { participant: CardInstance; gambled: boolean; card: CardInstance | null } };
    yield* happen(g, ann, () => {});
    if (g.duel !== d) return;
    card = ann.data.card;
  }
  if (card) {
    const pen = d.nextRound[me.uuid];
    const base = combatValues(card.def);
    d.played = {
      uuid: card.uuid,
      riposte: Math.max(0, base.riposte + (pen?.riposte ?? 0)),
      parry: Math.max(0, base.parry + (pen?.parry ?? 0)),
      thrust: Math.max(0, base.thrust + (pen?.thrust ?? 0)),
      lethal: false,
    };
    if (pen) { delete d.nextRound[me.uuid]; g.addLog(`${card.def.name}'s values are modified by an earlier Technique.`); }
    if (forced?.lethal) d.played.lethal = true;
    // Always-on changes to this participant's combat card (Yevgeni +1 Thrust, Rosa gains Lethal…).
    for (const m of modsOf(g, 'combat').filter((x) => x.applies(me, card, d))) {
      const p = d.played;
      p.riposte = Math.max(0, p.riposte + (m.riposte ?? 0));
      p.parry = Math.max(0, p.parry + (m.parry ?? 0));
      p.thrust = Math.max(0, p.thrust + (m.thrust ?? 0));
      if (m.lethal) p.lethal = true;
    }
    yield* techniquesAndManeuvers(g, d, me, card);
    if (g.duel !== d) return;
    if (inPlay(g, me)) yield* resolveCard(g, d, me, card!);
    else g.addLog(`${me.def.name} has left play: ${card.def.name} does nothing.`);
  } else {
    const wounds = yield* takeThreat(g, d, me);
    d.history.push({ round: d.round, by: me.uuid, card: null, gambled: false, riposte: 0, parry: 0, thrust: 0, lethal: false, wounds });
  }
  if (g.duel !== d) return;
  yield* happen(g, { type: 'roundEnd', card: me, amount: d.round, data: { duel: d } }, function* () {
    // "When your round ends…" effects queued this round (Hidden Corridors, Regroup), after wounds.
    const queued = d.atRoundEnd; d.atRoundEnd = [];
    for (const f of queued) yield* f(g);
  });
  // "During their next round" effects end with that round.
  delete d.noGamble[me.uuid]; delete d.gambleChooser[me.uuid]; delete d.holdThreat[me.uuid];
  delete d.noTechniques[me.uuid]; delete d.revealMod[me.uuid]; delete d.noManeuvers[me.uuid]; d.lastManeuver = null;
  expire(g, 'round');
}

/**
 * Gamble: reveal the top 2 cards (more with "reveal an additional card"), play one, sink the rest.
 *   free: "gamble and play one for free" (Mireli's Revision): doesn't count against the Finesse limit.
 * "If the adversary gambles during their next round, you choose their combat card" (Proper Drama)
 * is read from d.gambleChooser. Reactions to the 'gamble' event may add cards to data.revealed
 * before they are shown (Unravel the Thread: "reveal additional cards").
 */
export function* gamble(g: Game, d: Duel, me: CardInstance, opts: { free?: boolean } = {}): Proc<CardInstance | null> {
  const p = g.player(me.controller)!;
  const extra = allMods(g).filter((m): m is Extract<Mod, { kind: 'gambleExtra' }> => m.kind === 'gambleExtra' && m.applies(me)).reduce((s, m) => s + m.n, 0);
  // Always at least one card. A Raider reveals exactly one: "The amount of cards they reveal by gambling can never be increased or reduced."
  const n = isRaiderSeat(g, p.id) ? 1 : Math.max(1, 2 + extra + (d.revealMod[me.uuid] ?? 0));
  if (p.zones.factionDeck.length < n) g.reshuffleDiscard(p);
  // Devil Jonah's Bones: the gambler may reveal from the bottom of the deck instead. Then the
  // cards not played "sink" to the top, the far end from where they came. (The gambler decides,
  // even when someone else chooses the card to play.)
  const fromBottom = !isRaiderSeat(g, p.id) && modsOf(g, 'gambleFromBottom').some((m) => m.applies(me)) && p.zones.factionDeck.length > 0
    && (yield* confirm(g, p.id, `Gamble with ${me.def.name}: reveal from the bottom of your Faction Deck?`,
      "Devil Jonah's Bones: if you do, the cards you don't play sink to the top of the deck.", 'From the bottom', 'From the top'));
  const top = fromBottom ? p.zones.factionDeck.slice(-n).reverse() : p.zones.factionDeck.slice(0, n);
  if (!opts.free) d.gambles[me.uuid]++;
  if (!top.length) return null;
  const chooser = d.gambleChooser[me.uuid] ?? p.id;
  let chosen = top[0];
  const ev = { type: 'gamble' as const, card: me, player: p.id, data: { revealed: top } };
  yield* happen(g, ev, function* () {
    const shown = ev.data.revealed;
    chosen = shown[0];
    g.addLog(`${me.def.name} gambles${opts.free ? ' (for free)' : ''}: ${p.name} reveals${fromBottom ? ' from the bottom' : ''} ${shown.map((c) => c.def.name).join(', ')}.`);
    if (shown.length > 1) {
      const ids = yield* pickCards(g, chooser, `Gamble: choose one card to play${chooser !== p.id ? ` for ${me.def.name}` : ''}`, shown.map((c) => c.uuid), {
        text: `The others sink to the ${fromBottom ? 'top' : 'bottom'} of the Faction Deck.`, reveal: shown.map((c) => g.cardView(c)), okLabel: 'Play this one',
      });
      chosen = shown.find((c) => c.uuid === ids[0]) ?? shown[0];
    }
    for (const c of shown) if (c !== chosen) {
      g.relocate(c, p.zones.factionDeck); // relocate appends = bottom
      if (fromBottom) p.zones.factionDeck.unshift(p.zones.factionDeck.pop()!); // …or to the top
    }
    g.relocate(chosen, p.zones.duelingLine);
    chosen.engaged = true; // gambled cards enter the dueling line engaged
    d.gambled.push(chosen.uuid);
    if (shown.length > 1) g.addLog(`${chosen.def.name} is played; the rest sink to the ${fromBottom ? 'top' : 'bottom'}.`);
  });
  return chosen;
}

/** Maneuvers on a card that the active participant could use now (paying the card's cost). */
export function maneuversOn(g: Game, d: Duel, me: CardInstance, card: CardInstance): Ability[] {
  if (d.noAbilities || cannot(g, 'performManeuver', me) || d.noManeuvers[me.uuid]) return [];
  return abilitiesOf(card).filter((ab) => ab.type === 'maneuver' && (!ab.gambling || d.gambled.includes(card.uuid)) && canUse(g, newCtx(g, card, ab, me.controller!)));
}

/**
 * "Play one as an additional combat card. You may use a Maneuver on it, paying all costs" (Broken-time).
 * The card joins the dueling line and its values are added to this round's card.
 */
export function* additionalCombatCard(g: Game, d: Duel, me: CardInstance, card: CardInstance): Proc {
  const p = g.player(me.controller)!;
  g.relocate(card, p.zones.duelingLine);
  const v = combatValues(card.def);
  if (d.played) { d.played.riposte += v.riposte; d.played.parry += v.parry; d.played.thrust += v.thrust; }
  g.addLog(`${card.def.name} is played as an additional combat card (+${v.riposte} Riposte, +${v.parry} Parry, +${v.thrust} Thrust).`);
  yield* happen(g, { type: 'combatCard', card, player: p.id, data: { participant: me, gambled: false, additional: true } }, () => {});
  const options = maneuversOn(g, d, me, card);
  if (!options.length) return;
  const pick = yield* ask({
    player: p.id, title: `${card.def.name}: use a Maneuver on it?`,
    buttons: [...options.map((ab, i) => ({ id: String(i), label: `Maneuver: ${ab.label}` })), { id: 'no', label: 'No', primary: true }],
    waiting: `Waiting for ${p.name}`,
  });
  const ab = options[Number(pick.choice)];
  if (ab && (yield* useAbility(g, card, ab, p.id))) yield* happen(g, { type: 'maneuver', card, player: p.id }, () => {});
}

/** Scripted Techniques and Maneuvers the active participant could use now. */
function duelAbilities(g: Game, d: Duel, me: CardInstance, card: CardInstance, usedT: boolean, usedM: boolean) {
  const out: { card: CardInstance; ability: Ability }[] = [];
  if (d.noAbilities) return out;   // Borets
  const player = me.controller!;
  const consider = (c: CardInstance, type: 'technique' | 'maneuver') => {
    for (const ab of abilitiesOf(c)) {
      if (ab.type !== type) continue;
      if (ab.gambling && !d.gambled.includes(card.uuid)) continue;
      if (canUse(g, newCtx(g, c, ab, player))) out.push({ card: c, ability: ab });
    }
  };
  if (!usedT && !d.noTechniques[me.uuid]) { consider(me, 'technique'); me.attachments.forEach((x) => consider(x, 'technique')); }
  if (!usedM && !cannot(g, 'performManeuver', me) && !d.noManeuvers[me.uuid]) consider(card, 'maneuver');
  return out;
}

/** Show the card's values; the player may use one Technique and one Maneuver, or adjust by hand, then resolve. */
function* techniquesAndManeuvers(g: Game, d: Duel, me: CardInstance, card: CardInstance): Proc {
  d.stage = 'resolve';
  const p = g.player(me.controller)!;
  if (isRaiderSeat(g, p.id)) return; // Raiders have no Techniques or Maneuvers to choose: their card just resolves
  let usedT = false, usedM = false;
  for (;;) {
    if (g.duel !== d || !inPlay(g, me)) return;   // a Technique's cost may have destroyed the participant
    const v = d.played!;
    const scripted = duelAbilities(g, d, me, card, usedT, usedM);
    const a = yield* ask({
      player: p.id,
      title: `${card.def.name}: Riposte ${v.riposte} · Parry ${v.parry} · Thrust ${v.thrust}${v.lethal ? ' · Lethal' : ''}`,
      text: `${card.def.text ? `${card.def.text}<br><br>` : ''}You may use up to one Technique and one Maneuver this round.`
        + '<br><i>For a card that is not automated yet, adjust the values by hand (pay its costs with the manual tools).</i>',
      buttons: [
        { id: 'resolve', label: 'Resolve', primary: true },
        ...scripted.map((s, i) => ({ id: `ab:${i}`, label: `${s.ability.type === 'technique' ? 'Technique' : 'Maneuver'}: ${s.card.def.name}, ${s.ability.label}` })),
        { id: 'riposte+', label: 'Riposte +1' }, { id: 'riposte-', label: 'Riposte −1' },
        { id: 'parry+', label: 'Parry +1' }, { id: 'parry-', label: 'Parry −1' },
        { id: 'thrust+', label: 'Thrust +1' }, { id: 'thrust-', label: 'Thrust −1' },
        { id: 'lethal', label: v.lethal ? 'Lethal ✓' : 'Lethal' },
      ],
      waiting: `Waiting for ${p.name} to resolve ${card.def.name}`,
    });
    const m = a.choice.match(/^(riposte|parry|thrust)([+-])$/);
    if (m) { const k = m[1] as 'riposte'; v[k] = Math.max(0, v[k] + (m[2] === '+' ? 1 : -1)); continue; }
    if (a.choice === 'lethal') { v.lethal = !v.lethal; continue; }
    if (a.choice.startsWith('ab:')) {
      const s = scripted[Number(a.choice.slice(3))];
      if (!s) continue;
      const used = yield* useAbility(g, s.card, s.ability, p.id);
      if (used) {
        if (s.ability.type === 'technique') { usedT = true; yield* happen(g, { type: 'technique', card: s.card, player: p.id }, () => {}); }
        else { usedM = true; d.lastManeuver = { card: s.card, ability: s.ability, by: me.uuid }; yield* happen(g, { type: 'maneuver', card: s.card, player: p.id }, () => {}); }
      }
      continue;
    }
    return;
  }
}

function* resolveCard(g: Game, d: Duel, me: CardInstance, card: CardInstance): Proc {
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
  const lead = `${me.def.name} plays ${card.def.name}`; // the log draws the values as chips after it
  g.addLog(`${lead}: ripostes ${ripo}, parries ${parried}, thrusts ${v.thrust}${v.lethal ? ' (Lethal)' : ''}.`,
    { cut: lead.length, combat: { riposte: ripo, parry: parried, thrust: v.thrust, lethal: v.lethal || undefined } });
  const wounds = yield* takeThreat(g, d, me);
  d.history.push({ round: d.round, by: me.uuid, card: card.uuid, gambled: d.gambled.includes(card.uuid), riposte: ripo, parry: parried, thrust: v.thrust, lethal: v.lethal, wounds });
}

/** Threat left in your pool becomes wounds, capped by the adversary's stat. */
function* takeThreat(g: Game, d: Duel, me: CardInstance): Proc<number> {
  const n = d.pools[me.uuid] ?? 0;
  if (n <= 0) return 0;
  const adv = adversaryOf(d, me);
  if (d.holdThreat[me.uuid] && together(g, me, adv)) { g.addLog(`${me.def.name}'s threat is not converted to wounds this round.`); return 0; }
  const cap = d.lethal[adv.uuid] ? Infinity : stat(adv, d.stat);
  const w = Math.min(n, cap);
  d.pools[me.uuid] = 0;
  if (n > w) g.addLog(`Restricted Hostilities: ${adv.def.name} can inflict at most ${cap}; ${n - w} threat is discarded.`);
  return yield* wound(g, me, w, null, `${adv.def.name}'s threat`);
}

/**
 * The duel ends. A fought duel goes through a 'duelEnd' event: its BEFORE
 * window is "When the duel would end" (Relentless), its AFTER window is
 * "After a duel" (Takama Siad). Cards in the dueling lines are discarded.
 */
function* endDuel(g: Game, fought: boolean): Proc {
  const d = g.duel;
  if (!d) return;
  const cleanup = () => {
    for (const c of [d.challenger, d.target]) {
      const p = g.player(c.owner ?? c.controller);
      if (p) for (const x of [...p.zones.duelingLine]) g.discard(x);
    }
    g.addLog(fought ? 'The duel is over.' : 'The challenge is over.');
    g.duel = null;
    g.usedDuel.clear();
    expire(g, 'duel');
  };
  if (!fought) return cleanup();
  const ev = { type: 'duelEnd' as const, card: d.target, data: { challenger: d.challenger, target: d.target, duel: d } };
  const ended = yield* happen(g, ev, cleanup);
  if (!ended && g.duel === d) cleanup(); // nothing may stop a duel from ending
}

