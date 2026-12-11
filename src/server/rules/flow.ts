// ─────────────────────────────────────────────────────────────
// The Day: Dawn → Planning → High Drama → Plunder → Dusk, five times.
//
// The whole game is ONE process (see engine/proc.ts): `game()` below is
// a generator that loops over Days and phases. Whenever a player must
// decide, it pauses (`yield*`) and resumes with their answer.
//
// Every phase opens a "start" and an "end" window (events phaseStart /
// phaseEnd), which is where cards saying "At the end of High Drama" or
// "At the beginning of Dusk" hook in. Dawn reveals City cards as
// 'reveal' events ("When this card is revealed"), and Dusk moves each
// character Home through the normal move effect, so "before a character
// moves" Reactions work even during Dusk (Eko Sorridi).
//
// Scheme text is resolved by the engine if the scheme has a script,
// otherwise the player applies it with the manual tools.
// ─────────────────────────────────────────────────────────────
import type { Game } from '../Game.ts';
import { num, isBrute, isCharacter, stat, type CardInstance } from './stats.ts';
import { ask, askAll, turn, type Proc } from '../engine/proc.ts';
import { happen } from '../engine/events.ts';
import { collectRenown, enGarde, move } from '../engine/effects.ts';
import { cannot, expire } from '../engine/modifiers.ts';
import { automationOf, scriptFor } from '../engine/registry.ts';
import { newCtx } from '../engine/abilities.ts';
import { actOf, perform } from './actions.ts';
import { PHASES, type Phase } from '../../shared/types.ts';
import { isRaiderSeat, siegeAssassination, siegeDawn, siegeHighDrama, siegePlunder, undaunted } from '../siege.ts';

const LABEL: Record<string, string> = { dawn: 'Dawn', planning: 'Planning', highDrama: 'High Drama', plunder: 'Plunder', dusk: 'Dusk' };
const CORE = ['docks', 'forums', 'bazaar'];

/** The game, from `start` (default: Dawn of the current Day) until someone wins. */
export function* game(g: Game, start: Phase = 'dawn'): Proc {
  let i = PHASES.indexOf(start);
  // "During setup…" abilities (Don Constanzo Scarpa), once, before the first Dawn.
  if (!g.setupDone && g.day === 1 && start === 'dawn') {
    g.setupDone = true;
    for (const p of g.players) yield* happen(g, { type: 'setup', player: p.id }, () => {});
  }
  while (!g.winner) {
    const phase = PHASES[i];
    g.phase = phase;
    g.addLog(`── Day ${g.day}: ${LABEL[phase]} ──`);
    yield* happen(g, { type: 'phaseStart', phase }, () => {});
    if (g.winner) return;
    // City Under Siege (siege.ts) changes Dawn, High Drama and Plunder; Planning and Dusk skip the Raiders.
    if (phase === 'dawn') yield* (g.siege ? siegeDawn(g) : dawn(g));
    if (phase === 'planning') yield* planning(g);
    if (phase === 'highDrama') yield* (g.siege ? siegeHighDrama(g) : highDrama(g));
    if (phase === 'plunder') { yield* (g.siege ? siegePlunder(g) : plunder(g)); if (g.winner) return; }
    if (phase === 'dusk') yield* dusk(g);
    if (g.winner) return;
    yield* happen(g, { type: 'phaseEnd', phase }, () => {});
    expire(g, 'phase');
    if (phase === 'dusk') {
      if (g.winner) return;
      if (g.day >= 5) { if (g.siege) undaunted(g); else fifthDay(g); return; }
      expire(g, 'day');
      g.usedDay.clear();
      g.dayLog = [];
      g.day++;
      i = 0;
    } else i++;
  }
}

// ── Dawn ─────────────────────────────────────────────────────
function* dawn(g: Game): Proc {
  // Reveal the top City Deck card onto each City location, in order.
  for (const loc of g.locations) {
    if (g.cityDeck.length === 0 && g.cityDiscard.length) { g.cityDeck = g.cityDiscard; g.cityDiscard = []; }
    const c = g.cityDeck.shift();
    if (!c) continue;
    loc.cards.push(c);
    const auto = scriptFor(c.def) ? '' : (c.def.text ? ' (Check its text: "when revealed" effects happen now.)' : '');
    yield* happen(g, { type: 'reveal', card: c, location: loc.id }, () => { g.addLog(`${c.def.name} appears at ${loc.name}.${auto}`); });
  }
}

// ── Planning ─────────────────────────────────────────────────
function* planning(g: Game): Proc {
  g.today = {};
  // City Under Siege: "Raiders do not have an approach deck and will not muster a character or scheme."
  const seats = g.players.filter((p) => !isRaiderSeat(g, p.id));
  for (const p of g.players) g.today[p.id] = { scheme: null, character: null };
  // 1–2. Everyone secretly picks a scheme and a character, at the same time.
  const specs = seats.map((p) => {
    g.today[p.id] = { scheme: null, character: null };
    const choices = p.zones.approachDeck;
    const needScheme = choices.some((c) => c.def.type === 'scheme');
    const needChar = choices.some((c) => c.def.type === 'character');
    const count = Number(needScheme) + Number(needChar);
    return {
      player: p.id,
      title: 'Planning: choose your approach',
      text: 'Secretly pick <b>one scheme</b> and <b>one character</b> from your Approach Deck. Both are revealed when everyone has chosen.',
      buttons: [{ id: 'choose', label: 'Confirm choice', primary: true }],
      select: { uuids: choices.map((c) => c.uuid), min: count, max: count },
      waiting: `Waiting for ${p.name} to choose their approach`,
      validate: ({ uuids }: { uuids: string[] }) => {
        const picked = uuids.map((u) => choices.find((c) => c.uuid === u)).filter(Boolean) as CardInstance[];
        const s = picked.filter((c) => c.def.type === 'scheme').length, ch = picked.filter((c) => c.def.type === 'character').length;
        return s !== Number(needScheme) || ch !== Number(needChar) || picked.length !== count ? 'Pick exactly one scheme and one character' : null;
      },
      onAnswer: (uuids: string[]) => {
        const picked = uuids.map((u) => choices.find((c) => c.uuid === u)!).filter(Boolean);
        for (const c of picked) { c.faceDown = true; g.relocate(c, p.zones.home); }
        g.today[p.id] = { scheme: picked.find((c) => c.def.type === 'scheme') ?? null, character: picked.find((c) => c.def.type === 'character') ?? null };
        g.addLog(`${p.name} has chosen their approach.`);
      },
    };
  });
  yield* askAll(specs);

  // 3. Reveal everything at once. 4. Initiative.
  for (const p of seats) for (const c of [g.today[p.id].scheme, g.today[p.id].character]) if (c) c.faceDown = false;
  for (const p of seats) g.addLog(`${p.name} reveals ${[g.today[p.id].scheme, g.today[p.id].character].filter(Boolean).map((c) => c!.def.name).join(' and ')}.`);
  if (g.siege) g.addLog(`${g.player(g.firstPlayer)?.name ?? 'You'} keeps the First Player Token (City Under Siege).`);
  else initiative(g);
  // "When revealed" effects, in turn order.
  for (const id of order(g)) for (const c of [g.today[id].scheme, g.today[id].character]) if (c) yield* happen(g, { type: 'reveal', card: c, player: id }, () => {});

  // 5. Muster, starting with the First Player (characters are already at Home, en garde).
  for (const id of order(g)) {
    const c = g.today[id].character;
    if (!c) continue;
    yield* happen(g, { type: 'muster', card: c, player: id, to: 'home' }, () => { g.addLog(`${c.def.name} joins ${g.player(id)!.name}'s Crew at Home.`); });
    yield* crewCap(g, id);
  }

  // 6. Resolve schemes, starting with the First Player.
  for (const id of order(g)) {
    const p = g.player(id)!;
    const scheme = g.today[id].scheme;
    if (!scheme) continue;
    const script = scriptFor(scheme.def);
    if (script?.scheme) {
      g.addLog(`${p.name} resolves ${scheme.def.name}.`);
      yield* script.scheme(newCtx(g, scheme, { type: 'forced', label: 'scheme', effect: function* () {} }, id));
      if (!script.manual) continue;
    }
    yield* ask({
      player: id,
      title: `Resolve your scheme: ${scheme.def.name}`,
      text: `${scheme.def.text ?? ''}<br><br><i>${script?.manual ? `Still by hand: ${script.manual}. ` : ''}Apply the text above the bar now with the manual tools (e.g. tap a location's Renown +), then press Done.</i>`,
      buttons: [{ id: 'done', label: 'Done', primary: true }],
      waiting: `Waiting for ${p.name} to resolve ${scheme.def.name}`,
    });
    g.addLog(`${p.name} resolved ${scheme.def.name}.`);
  }

  // 7. Draw: Leader's Panache, modified by today's scheme.
  for (const p of seats) {
    const leader = g.leaderOf(p.id);
    const panache = Math.max(0, num(leader?.def.panache) + num(g.today[p.id].scheme?.def.panacheMod));
    p.panacheToday = panache;
    const n = g.draw(p, panache);
    g.addLog(`${p.name} draws ${n} (Panache ${panache}).`);
  }
}

function initiative(g: Game) {
  const inits = g.players.map((p) => ({ id: p.id, init: num(g.today[p.id].scheme?.def.initiative) }));
  const best = Math.max(...inits.map((x) => x.init));
  const top = inits.filter((x) => x.init === best);
  if (top.length === 1) {
    g.firstPlayer = top[0].id;
    g.addLog(`Initiative ${best}: ${g.player(top[0].id)!.name} takes the First Player Token.`);
  } else if (g.firstPlayer === null) {
    g.firstPlayer = top[Math.floor(Math.random() * top.length)].id;
    g.addLog(`Initiative tied at ${best} and no one holds the token: ${g.player(g.firstPlayer)!.name} gets it at random.`);
  } else {
    g.firstPlayer = g.nextPlayer(g.firstPlayer);
    g.addLog(`Initiative tied at ${best}: the token passes to ${g.player(g.firstPlayer)!.name}.`);
  }
}

/** Players in turn order, starting with the First Player. */
export function order(g: Game) {
  if (!g.firstPlayer) return g.players.map((p) => p.id);
  const out = [g.firstPlayer];
  while (out.length < g.players.length) out.push(g.nextPlayer(out[out.length - 1]));
  return out;
}

/** Over Crew Cap? Choose characters to send to The Locker. (Leader counts, Brutes don't.) */
export function* crewCap(g: Game, playerId: string): Proc {
  const p = g.player(playerId)!;
  const cap = num(g.leaderOf(playerId)?.def.crewCap) || 99;
  const over = g.crewCount(playerId) - cap;
  if (over <= 0) return;
  const crew = g.charactersOf(playerId).filter((c) => !isBrute(c));
  const a = yield* ask({
    player: playerId,
    title: `Crew Cap ${cap}: send ${over} character${over > 1 ? 's' : ''} to The Locker`,
    buttons: [{ id: 'ok', label: 'Send to The Locker', primary: true }],
    select: { uuids: crew.map((c) => c.uuid), min: over, max: over },
    waiting: `Waiting for ${p.name} to reduce their Crew`,
    validate: ({ uuids }) => (crew.filter((c) => uuids.includes(c.uuid)).length !== over ? `Choose exactly ${over}` : null),
  });
  for (const c of crew.filter((x) => a.uuids.includes(x.uuid))) { g.addLog(`${c.def.name} goes to The Locker (over Crew Cap).`); g.toLocker(c); }
}

// ── High Drama ───────────────────────────────────────────────
function* highDrama(g: Game): Proc {
  g.priority = g.firstPlayer;
  g.passes = 0;
  g.extraTurns = []; g.turnPerformer = null;
  g.addLog(`${g.player(g.priority)!.name} acts first. Take one action per turn; the phase ends when everyone passes in a row.`);
  while (g.passes < g.players.length && !g.winner) {
    const me = g.player(g.priority)!;
    const action = yield* turn(me.id);
    g.beginAct(actOf(g, me, action));          // the log groups this action's lines under one header
    const done = yield* perform(g, me, action);
    if (g.winner) return;
    if (!done) { g.endAct(); continue; }       // backed out: still their turn
    // "After an Action resolves" (Soline el Gato): every action except passing.
    if (action.kind !== 'pass') yield* happen(g, { type: 'actionResolved', player: me.id, data: { kind: action.kind } }, () => {});
    expire(g, 'action');                       // "until the action resolves" (Fraternité)
    g.endAct();
    if (g.winner) return;
    g.passes = action.kind === 'pass' ? g.passes + 1 : 0;
    // Extra actions granted by a card ("Take two more actions", "they may perform another action"):
    // the same player acts again straight away. Passing gives up the rest of them.
    g.turnPerformer = null;
    if (action.kind === 'pass') g.extraTurns = g.extraTurns.filter((t) => t.player !== me.id);
    const extra = g.extraTurns[0]?.player === me.id ? g.extraTurns.shift()! : null;
    if (extra && extra.performer && !g.charactersOf(me.id).some((c) => c.uuid === extra.performer)) {
      g.addLog('The extra action is lost: its performer has left play.');
    } else if (extra) {
      g.turnPerformer = extra.performer;
      g.passes = 0;
      const who = extra.performer ? g.find(extra.performer)?.card.def.name : null;
      g.addLog(`${me.name} takes another action${who ? ` (${who} must perform it)` : ''}.`);
      continue;                                // priority stays with them
    }
    g.priority = g.nextPlayer(me.id);
  }
  g.priority = null; g.turnPerformer = null; g.extraTurns = [];
  g.addLog('Everyone has passed in a row: High Drama ends.');
}

// ── Plunder ──────────────────────────────────────────────────
function* plunder(g: Game): Proc {
  g.priority = null;
  // a. Dominance: control all three core locations.
  for (const p of g.players) {
    if (CORE.every((id) => g.location(id)!.controller === p.id)) return declareWinner(g, p.id, 'Dominance Victory: controls The Docks, The Forums and The Grand Bazaar');
  }
  // b. Collect the Renown from every location you control (an event: Ekaterina makes opponents collect one fewer).
  for (const loc of g.locations) {
    if (!loc.controller || loc.renown === 0) continue;
    yield* collectRenown(g, loc.controller, loc.id, loc.renown, null);
  }
  // b.ii Conditional Renown from schemes and Leaders that aren't automated yet: those players apply it by hand.
  const byHand = g.players.filter((p) => [g.leaderOf(p.id), g.today[p.id]?.scheme].some((c) => c && automationOf(c.def) !== 'full'));
  yield* askAll(byHand.map((p) => ({
    player: p.id,
    title: 'Plunder: conditional Renown',
    text: 'Location Renown has been collected. If your scheme or Leader gives conditional Renown, add it now with the Renown + button, then continue.',
    buttons: [{ id: 'ok', label: 'Continue', primary: true }],
    waiting: `Waiting for ${p.name} to finish Plunder`,
  })));
  // c. Economic Victory: 7+ Renown. If several, most Renown; a tie plays on.
  const rich = g.players.filter((p) => p.renown >= 7).sort((a, b) => b.renown - a.renown);
  if (rich.length === 1 || (rich.length > 1 && rich[0].renown > rich[1].renown)) {
    return declareWinner(g, rich[0].id, `Economic Victory with ${rich[0].renown} Renown`);
  }
  // d. End of the fifth Day: most Renown, then tiebreakers.
  if (g.day >= 5) fifthDay(g);
}

function fifthDay(g: Game) {
  const score = (id: string) => [
    g.player(id)!.renown,
    g.locations.filter((l) => l.controller === id).length,
    g.charactersOf(id).reduce((s, c) => s + stat(c, 'influence'), 0),
    -(g.leaderOf(id)?.wounds ?? 99),
  ];
  const ranked = [...g.players].sort((a, b) => {
    const x = score(a.id), y = score(b.id);
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return y[i] - x[i];
    return 0;
  });
  const [a, b] = ranked.map((p) => score(p.id));
  if (a.every((v, i) => v === b[i])) return declareWinner(g, 'draw', 'End of Day 5: completely tied');
  return declareWinner(g, ranked[0].id, `End of Day 5 with ${ranked[0].renown} Renown`);
}

// ── Dusk ─────────────────────────────────────────────────────
function* dusk(g: Game): Proc {
  // a. Locations become uncontrolled.
  for (const loc of g.locations) loc.controller = null;
  // b. Each character becomes en garde and returns Home (as a move: cards can react to it).
  for (const loc of g.locations) {
    for (const c of [...loc.cards]) {
      if (!c.controller || !isCharacter(c)) continue;
      if (isRaiderSeat(g, c.controller)) continue; // the Raiders have no Home: they stay in the City
      if (cannot(g, 'moveHomeAtDusk', c)) { g.addLog(`${c.def.name} stays at ${loc.name} tonight.`); continue; }
      yield* move(g, c, 'home', null, { log: `${c.def.name} returns Home.` });
      if (g.winner) return;
    }
  }
  for (const c of g.players.flatMap((p) => p.zones.home).concat(g.locations.flatMap((l) => l.cards))) {
    if (c.engaged && isCharacter(c) && c.controller) yield* enGarde(g, c, null);
  }
  // "Before the end of the Day (after moving Home during Dusk)" (Don Constanzo Scarpa).
  yield* happen(g, { type: 'endOfDay' }, () => {});
  if (g.winner) return;
  // c. Leftover City cards are discarded (characters a player controls stay theirs).
  for (const loc of g.locations) for (const c of [...loc.cards]) {
    if (c.controller === null) {
      if (scriptFor(c.def)?.staysAtDusk?.(g, c)) { g.addLog(`${c.def.name} stays at ${loc.name}.`); continue; }
      // A player's own card left at a location (Eager Blade) goes to its owner's discard pile, not the City's.
      if (c.owner) { g.discard(c); continue; }
      g.detach(c); c.attachments.forEach((a) => g.discard(a)); g.cityDiscard.push(c);
    }
  }
  // d. Schemes go to The Locker; Brutes are discarded; manual modifiers end.
  for (const p of g.players) {
    for (const c of [...p.zones.home]) {
      c.mods = {};
      if (c.def.type === 'scheme') g.toLocker(c);
      else if (isBrute(c) && !cannot(g, 'discardAtDusk', c)) { g.addLog(`${c.def.name} (Brute) is discarded at the end of the Day.`); g.discard(c); }
    }
    for (const c of [...p.zones.duelingLine]) g.discard(c);
  }
  g.addLog('Locations are uncontrolled, everyone returns Home en garde, leftover City cards are discarded and schemes go to The Locker. (Renown on locations stays.)');
  // e. Discard down to the Leader's UNMODIFIED Panache.
  const over = g.players.filter((p) => !isRaiderSeat(g, p.id)).map((p) => ({ p, limit: num(g.leaderOf(p.id)?.def.panache) })).filter(({ p, limit }) => p.zones.hand.length > limit);
  yield* askAll(over.map(({ p, limit }) => {
    const extra = p.zones.hand.length - limit;
    return {
      player: p.id,
      title: `Dusk: discard ${extra} card${extra > 1 ? 's' : ''} (hand limit ${limit})`,
      buttons: [{ id: 'ok', label: 'Discard', primary: true }],
      select: { uuids: p.zones.hand.map((c) => c.uuid), min: extra, max: extra },
      waiting: `Waiting for ${p.name} to discard down`,
      validate: ({ uuids }: { uuids: string[] }) => (p.zones.hand.filter((c) => uuids.includes(c.uuid)).length !== extra ? `Choose exactly ${extra}` : null),
      onAnswer: (uuids: string[]) => {
        for (const c of p.zones.hand.filter((x) => uuids.includes(x.uuid))) g.discard(c);
        g.addLog(`${p.name} discards ${extra} card${extra > 1 ? 's' : ''} at Dusk.`);
      },
    };
  }));
}

// ── Victory ──────────────────────────────────────────────────
export function checkAssassination(g: Game) {
  if (g.winner) return;
  if (g.siege) return siegeAssassination(g); // Assassination (Reis) or Execution (your Leader)
  const withLeader = g.players.filter((p) => g.leaderOf(p.id));
  if (withLeader.length === 1) declareWinner(g, withLeader[0].id, 'Assassination Victory: the only Leader left standing');
  else if (withLeader.length === 0) declareWinner(g, 'draw', 'Both Leaders have fallen');
}

export function declareWinner(g: Game, id: string, reason: string) {
  g.winner = id;
  g.phase = 'finished';
  g.prompts = []; g.priority = null; g.duel = null; g.awaitingTurn = false;
  g.addLog(id === 'draw' ? `🏆 The game is a draw. ${reason}.`.replace('🏆', '🏁') : `🏆 ${g.player(id)!.name} wins! ${reason}.`);
}
