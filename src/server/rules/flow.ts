// ─────────────────────────────────────────────────────────────
// The Day: Dawn → Planning → High Drama → Plunder → Dusk.
//
// Each phase follows the comprehensive rulebook's numbered steps.
// When a step needs a player's decision, we `g.ask()` and hand over a
// function to run when they answer ("continuation"). That's why some
// functions here take a `then` callback: the game waits for a human.
//
// Card text ("when revealed" effects, scheme effects, conditional
// Renown) is NOT automated: the prompt shows the text and the players
// apply it with the manual tools, then press Done.
// ─────────────────────────────────────────────────────────────
import type { Game } from '../Game.ts';
import { num, isBrute, stat, type CardInstance } from './stats.ts';
import type { Phase } from '../../shared/types.ts';

const LABEL: Record<string, string> = { dawn: 'Dawn', planning: 'Planning', highDrama: 'High Drama', plunder: 'Plunder', dusk: 'Dusk' };
const CORE = ['docks', 'forums', 'bazaar'];

export function startDay(g: Game) { enterPhase(g, 'dawn'); }

export function enterPhase(g: Game, phase: Phase) {
  if (g.winner) return;
  g.phase = phase;
  g.addLog(`── Day ${g.day}: ${LABEL[phase]} ──`);
  if (phase === 'dawn') return dawn(g);
  if (phase === 'planning') return planning(g);
  if (phase === 'highDrama') return highDrama(g);
  if (phase === 'plunder') return plunder(g);
  if (phase === 'dusk') return dusk(g);
}

// ── Dawn ─────────────────────────────────────────────────────
function dawn(g: Game) {
  // Reveal the top City Deck card onto each City location, in order.
  for (const loc of g.locations) {
    if (g.cityDeck.length === 0 && g.cityDiscard.length) { g.cityDeck = g.cityDiscard; g.cityDiscard = []; }
    const c = g.cityDeck.shift();
    if (c) { loc.cards.push(c); g.addLog(`${c.def.name} appears at ${loc.name}.${c.def.text ? ' (Check its text: "when revealed" effects happen now.)' : ''}`); }
  }
  enterPhase(g, 'planning');
}

// ── Planning ─────────────────────────────────────────────────
function planning(g: Game) {
  g.today = {};
  for (const p of g.players) {
    g.today[p.id] = { scheme: null, character: null };
    const choices = p.zones.approachDeck;
    const needScheme = choices.some((c) => c.def.type === 'scheme');
    const needChar = choices.some((c) => c.def.type === 'character');
    const count = Number(needScheme) + Number(needChar);
    g.ask({
      player: p.id,
      title: 'Planning: choose your approach',
      text: 'Secretly pick <b>one scheme</b> and <b>one character</b> from your Approach Deck. Both are revealed when everyone has chosen.',
      buttons: [{ id: 'choose', label: 'Confirm choice', primary: true }],
      select: { uuids: choices.map((c) => c.uuid), min: count, max: count },
      waiting: `Waiting for ${p.name} to choose their approach`,
      handle: (_choice, uuids) => {
        const picked = uuids.map((u) => choices.find((c) => c.uuid === u)).filter(Boolean) as CardInstance[];
        const scheme = picked.filter((c) => c.def.type === 'scheme');
        const character = picked.filter((c) => c.def.type === 'character');
        if (scheme.length !== Number(needScheme) || character.length !== Number(needChar) || picked.length !== count) {
          return 'Pick exactly one scheme and one character';
        }
        for (const c of picked) { c.faceDown = true; g.relocate(c, p.zones.home); }
        g.today[p.id] = { scheme: scheme[0] ?? null, character: character[0] ?? null };
        g.addLog(`${p.name} has chosen their approach.`);
        if (g.players.every((x) => g.promptFor(x.id) === null)) reveal(g);
        return null;
      },
    });
  }
}

function reveal(g: Game) {
  // 3. Reveal everything at once.
  for (const p of g.players) {
    const { scheme, character } = g.today[p.id];
    for (const c of [scheme, character]) if (c) c.faceDown = false;
    g.addLog(`${p.name} reveals ${[scheme, character].filter(Boolean).map((c) => c!.def.name).join(' and ')}.`);
  }
  // 4. Initiative: highest scheme Initiative takes the First Player Token.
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
  // 5. Muster, starting with the First Player (characters are already at Home, en garde).
  muster(g, order(g), 0);
}

/** Players in turn order, starting with the First Player. */
export function order(g: Game) {
  const out = [g.firstPlayer!];
  while (out.length < g.players.length) out.push(g.nextPlayer(out[out.length - 1]));
  return out;
}

function muster(g: Game, ids: string[], i: number) {
  if (i >= ids.length) return resolveSchemes(g, ids, 0);
  const c = g.today[ids[i]].character;
  if (c) g.addLog(`${c.def.name} joins ${g.player(ids[i])!.name}'s Crew at Home.`);
  checkCrewCap(g, ids[i], () => muster(g, ids, i + 1));
}

/** Over Crew Cap? Choose characters to send to The Locker. (Leader counts, Brutes don't.) */
export function checkCrewCap(g: Game, playerId: string, then: () => void) {
  const p = g.player(playerId)!;
  const cap = num(g.leaderOf(playerId)?.def.crewCap) || 99;
  const over = g.crewCount(playerId) - cap;
  if (over <= 0) return then();
  const crew = g.charactersOf(playerId).filter((c) => !isBrute(c));
  g.ask({
    player: playerId,
    title: `Crew Cap ${cap}: send ${over} character${over > 1 ? 's' : ''} to The Locker`,
    buttons: [{ id: 'ok', label: 'Send to The Locker', primary: true }],
    select: { uuids: crew.map((c) => c.uuid), min: over, max: over },
    waiting: `Waiting for ${p.name} to reduce their Crew`,
    handle: (_c, uuids) => {
      const chosen = crew.filter((c) => uuids.includes(c.uuid));
      if (chosen.length !== over) return `Choose exactly ${over}`;
      for (const c of chosen) { g.addLog(`${c.def.name} goes to The Locker (over Crew Cap).`); g.toLocker(c); }
      then();
      return null;
    },
  });
}

function resolveSchemes(g: Game, ids: string[], i: number) {
  if (i >= ids.length) return drawPanache(g);
  const p = g.player(ids[i])!;
  const scheme = g.today[p.id].scheme;
  if (!scheme) return resolveSchemes(g, ids, i + 1);
  g.ask({
    player: p.id,
    title: `Resolve your scheme: ${scheme.def.name}`,
    text: `${scheme.def.text ?? ''}<br><br><i>Apply the text above the bar now with the manual tools (e.g. tap a location's Renown +), then press Done.</i>`,
    buttons: [{ id: 'done', label: 'Done', primary: true }],
    waiting: `Waiting for ${p.name} to resolve ${scheme.def.name}`,
    handle: () => { g.addLog(`${p.name} resolved ${scheme.def.name}.`); resolveSchemes(g, ids, i + 1); return null; },
  });
}

function drawPanache(g: Game) {
  // 7. Draw: Leader's Panache, modified by today's scheme.
  for (const p of g.players) {
    const leader = g.leaderOf(p.id);
    const panache = Math.max(0, num(leader?.def.panache) + num(g.today[p.id].scheme?.def.panacheMod));
    p.panacheToday = panache;
    const n = g.draw(p, panache);
    g.addLog(`${p.name} draws ${n} (Panache ${panache}).`);
  }
  enterPhase(g, 'highDrama');
}

// ── High Drama ───────────────────────────────────────────────
function highDrama(g: Game) {
  g.priority = g.firstPlayer;
  g.passes = 0;
  g.addLog(`${g.player(g.priority)!.name} acts first. Take one action per turn; the phase ends when everyone passes in a row.`);
}

// ── Plunder ──────────────────────────────────────────────────
function plunder(g: Game) {
  g.priority = null;
  // a. Dominance: control all three core locations.
  for (const p of g.players) {
    if (CORE.every((id) => g.location(id)!.controller === p.id)) return declareWinner(g, p.id, 'Dominance Victory: controls The Docks, The Forums and The Grand Bazaar');
  }
  // b. Take the Renown from every location you control.
  for (const loc of g.locations) {
    if (!loc.controller || loc.renown === 0) continue;
    const p = g.player(loc.controller)!;
    p.renown += loc.renown;
    g.addLog(`${p.name} takes ${loc.renown} Renown from ${loc.name} (total ${p.renown}).`);
    loc.renown = 0;
  }
  // b.ii Conditional Renown from schemes and Leaders: players apply it, then continue.
  const waitingFor = new Set(g.players.map((p) => p.id));
  for (const p of g.players) {
    g.ask({
      player: p.id,
      title: 'Plunder: conditional Renown',
      text: 'Location Renown has been collected. If your scheme or Leader gives conditional Renown, add it now with the Renown + button, then continue.',
      buttons: [{ id: 'ok', label: 'Continue', primary: true }],
      waiting: `Waiting for ${p.name} to finish Plunder`,
      handle: () => { waitingFor.delete(p.id); if (waitingFor.size === 0) afterRenown(g); return null; },
    });
  }
}

function afterRenown(g: Game) {
  // c. Economic Victory: 7+ Renown. If several, most Renown; a tie plays on.
  const rich = g.players.filter((p) => p.renown >= 7).sort((a, b) => b.renown - a.renown);
  if (rich.length === 1 || (rich.length > 1 && rich[0].renown > rich[1].renown)) {
    return declareWinner(g, rich[0].id, `Economic Victory with ${rich[0].renown} Renown`);
  }
  // d. End of the fifth Day: most Renown, then tiebreakers.
  if (g.day >= 5) return fifthDay(g);
  enterPhase(g, 'dusk');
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
function dusk(g: Game) {
  for (const loc of g.locations) {
    loc.controller = null;                                            // a. uncontrolled
    for (const c of [...loc.cards]) {
      if (c.controller === null) { g.detach(c); c.attachments.forEach((a) => g.discard(a)); g.cityDiscard.push(c); } // c. leftover City cards
      else g.relocate(c, g.homeOf(c));                                // b. characters go Home
    }
  }
  for (const p of g.players) {
    for (const c of [...p.zones.home]) {
      c.engaged = false;                                              // b. en garde
      c.mods = {};                                                    // lasting effects end
      if (c.def.type === 'scheme') g.toLocker(c);                     // d. schemes to The Locker
      else if (isBrute(c)) { g.addLog(`${c.def.name} (Brute) is discarded at the end of the Day.`); g.discard(c); }
    }
    for (const c of [...p.zones.duelingLine]) g.discard(c);
  }
  g.addLog('Locations are uncontrolled, everyone returns Home en garde, leftover City cards are discarded and schemes go to The Locker. (Renown on locations stays.)');
  // e. Discard down to the Leader's UNMODIFIED Panache.
  const pending = new Set<string>();
  for (const p of g.players) {
    const limit = num(g.leaderOf(p.id)?.def.panache);
    const extra = p.zones.hand.length - limit;
    if (extra <= 0) continue;
    pending.add(p.id);
    g.ask({
      player: p.id,
      title: `Dusk: discard ${extra} card${extra > 1 ? 's' : ''} (hand limit ${limit})`,
      buttons: [{ id: 'ok', label: 'Discard', primary: true }],
      select: { uuids: p.zones.hand.map((c) => c.uuid), min: extra, max: extra },
      waiting: `Waiting for ${p.name} to discard down`,
      handle: (_c, uuids) => {
        const chosen = p.zones.hand.filter((c) => uuids.includes(c.uuid));
        if (chosen.length !== extra) return `Choose exactly ${extra}`;
        for (const c of chosen) g.discard(c);
        g.addLog(`${p.name} discards ${extra} card${extra > 1 ? 's' : ''} at Dusk.`);
        pending.delete(p.id);
        if (pending.size === 0) endDay(g);
        return null;
      },
    });
  }
  if (pending.size === 0) endDay(g);
}

export function endDay(g: Game) {
  if (g.winner) return;
  if (g.day >= 5) return fifthDay(g);
  g.day++;
  startDay(g);
}

// ── Victory ──────────────────────────────────────────────────
export function checkAssassination(g: Game) {
  const withLeader = g.players.filter((p) => g.leaderOf(p.id));
  if (withLeader.length === 1) declareWinner(g, withLeader[0].id, 'Assassination Victory: the only Leader left standing');
  else if (withLeader.length === 0) declareWinner(g, 'draw', 'Both Leaders have fallen');
}

export function declareWinner(g: Game, id: string, reason: string) {
  g.winner = id;
  g.phase = 'finished';
  g.prompts = []; g.priority = null; g.duel = null;
  g.addLog(id === 'draw' ? `🏁 The game is a draw. ${reason}.` : `🏆 ${g.player(id)!.name} wins! ${reason}.`);
}
