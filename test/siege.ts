// City Under Siege (the solo mode): exact scenarios, then bot games.
//
// The scenarios set up a small board by hand (the same way test/engine.ts
// does), play through the same door as a browser (handleAction), and
// check the outcome against the rules insert and the Siege cards.
//   npx tsx test/siege.ts        (part of npm test)
export {};
process.env.CARDS_FILE = new URL('./fixtures/cards.json', import.meta.url).pathname;
const { Game } = await import('../src/server/Game.ts');
const { SAMPLE_DECKS, SIEGE, siegeCityDeck } = await import('../src/server/cards.ts');
const flow = await import('../src/server/rules/flow.ts');
const { discardFromHand, move } = await import('../src/server/engine/effects.ts');
const { raidersDeck, raidersIdFor, RAIDERS_NAME } = await import('../src/server/siege.ts');
const { botStep } = await import('../src/server/bot.ts');
const { restore } = await import('../src/server/store.ts');
const { stat } = await import('../src/server/rules/stats.ts');
type G = InstanceType<typeof Game>;
type Card = ReturnType<G['make']>;
type Loc = 'docks' | 'forums' | 'bazaar';

let failures = 0;
const check = (ok: boolean, msg: string) => { console.log(`${ok ? '✔' : '✘'} ${msg}`); if (!ok) failures++; };
const section = (t: string) => console.log(`\n— ${t}`);
const A = 'alice';

// ── Setting up ───────────────────────────────────────────────
/** A new City Under Siege game: Alice against the Raiders (it starts at Dawn of Day 1). */
function newSiege(tier = 1, seed?: string): G {
  const g = new Game('Alice', { cityDeck: siegeCityDeck(), siege: { difficulty: tier }, seed });
  g.addPlayer(A, 'Alice', SAMPLE_DECKS[0]);
  g.addPlayer(raidersIdFor(g.id), RAIDERS_NAME, raidersDeck(tier));
  return g;
}
/** A game in High Drama with an empty City except Captain Reis (at The Docks), empty hands, no Renown. */
function arena(tier = 1): G {
  const g = newSiege(tier);
  for (const l of g.locations) { for (const c of [...l.cards]) if (c.def.type !== 'leader') g.detach(c); l.renown = 0; l.controller = null; }
  for (const p of g.players) p.zones.hand = [];
  g.start(flow.game(g, 'highDrama'));
  return g;
}
const R = (g: G) => g.siege!.raiders;
const reis = (g: G) => g.leaderOf(R(g))!;
const yours = (g: G) => g.leaderOf(A)!;
/** A Siege card in play at a location (Raiders' characters en garde; events uncontrolled). */
function raider(g: G, id: string, where: Loc): Card {
  const c = g.make(id, R(g));
  c.controller = c.def.type === 'event' ? null : R(g);
  g.location(where)!.cards.push(c);
  return c;
}
/** Put Siege cards on top of the Siege deck (first = top). */
function stack(g: G, ...ids: string[]) { g.player(R(g))!.zones.factionDeck.unshift(...ids.map((id) => g.make(id, R(g)))); }
/** One of Alice's characters (a plain one: no text, so nothing fires by surprise). */
let n = 0;
function mine(g: G, where: Loc | 'home', st: { resolve?: number; combat?: number; finesse?: number; influence?: number } = {}): Card {
  const id = `test-plain-${n++}`;
  const c = g.make(SAMPLE_DECKS[0].leader, A); // borrow an instance, then give it a blank definition
  c.def = { id, name: `Plain ${n}`, type: 'character', deck: 'approach', text: '', traits: [], resolve: st.resolve ?? 5, combat: st.combat ?? 2, finesse: st.finesse ?? 2, influence: st.influence ?? 2 };
  c.controller = A;
  if (where === 'home') g.player(A)!.zones.home.push(c); else g.location(where)!.cards.push(c);
  return c;
}
const prompt = (g: G) => g.promptFor(A);
const respond = (g: G, choice: string, uuids: string[] = []) => {
  const p = prompt(g);
  if (!p) return 'no prompt';
  return g.handleAction(A, { type: 'respond', promptId: p.id, choice, uuids });
};
const act = (g: G, action: any) => g.handleAction(A, { type: 'act', action });
const raids = (g: G) => g.log.filter((l) => l.text.startsWith('⚔ Raid:')).length;
const logHas = (g: G, part: string) => g.log.some((l) => l.text.includes(part));
const run = (g: G, f: () => Generator<any, any, any>) => g.start(f());
/** Answer duel prompts for Alice until the duel ends: accept, then play nothing (take the threat), or gamble if `gamble`. */
function finishDuel(g: G, opts: { gamble?: boolean } = {}) {
  for (let i = 0; i < 40 && g.duel; i++) {
    const p = prompt(g);
    if (!p) break;
    const ids = p.buttons.map((b) => b.id);
    const canGamble = p.buttons.some((b) => b.id === 'gamble' && !b.disabled);
    if (ids.includes('accept')) respond(g, 'accept');
    else if (opts.gamble && canGamble) respond(g, 'gamble');
    else if (ids.includes('skip')) respond(g, 'skip');
    else if (canGamble) respond(g, 'gamble');
    else respond(g, p.buttons.find((b) => b.primary)?.id ?? p.buttons[0].id, p.select ? p.select.uuids.slice(0, Math.max(1, p.select.min)) : []);
  }
}

// ═════════════════════════════════════════════════════════════
section('Setup: difficulty, Captain Reis, the Siege deck, the City Deck set aside');
{
  check(!!SIEGE && Object.values(SIEGE.crews).every((c) => c.length === 10), 'three crews of 10 Siege cards (data/siege.json)');
  const g = newSiege(6);
  const r = reis(g);
  check(r.def.title === 'Penultimate Horror' && g.whereIs(r) === 'docks', 'Cataclysm: Captain Reis, Penultimate Horror, at The Docks');
  check(r.attachments[0]?.def.title === 'Waxing' && stat(r, 'resolve') === 22, "…with her Scythe (Waxing): Resolve 18 + 4 = 22");
  check(g.firstPlayer === A, 'you are the First Player');
  check(g.cityDeck.length === 20 && g.cityDeck.every((c) => c.def.type !== 'event' && c.def.name !== 'Julius Caligari'), 'the City Deck is set aside: 20 characters and attachments, no events, no Julius Caligari');
  const siegeCards = g.locations.flatMap((l) => l.cards).filter((c) => c.def.deck === 'siege' && c.def.type !== 'leader');
  check(g.locations.every((l) => l.cards.some((c) => c.def.deck === 'siege' && c.def.type !== 'leader')), 'Dawn: a Siege card at each location (not City cards)');
  check(siegeCards.filter((c) => c.def.type === 'character').every((c) => c.controller === R(g) && !c.engaged), '…Raiders enter play en garde, controlled by the Raiders');
  check(g.player(R(g))!.zones.factionDeck.length + g.player(R(g))!.zones.discard.length + siegeCards.length === 30, 'the Siege deck holds the other Siege cards');
  check(prompt(g)?.title.startsWith('Planning') ?? false, 'Planning: only you choose an approach');
  check(!g.promptFor(R(g)), '…the Raiders are asked nothing');
  const g1 = newSiege(1);
  check(reis(g1).def.title === 'Scarlet Reaper' && reis(g1).attachments.length === 0 && stat(reis(g1), 'resolve') === 12, 'Squall: Scarlet Reaper, no Scythe');
}

section('High Drama: a Raid after each of your actions; two passes in a row end it');
{
  const g = arena();
  stack(g, 'siege-kolbjorn', 'siege-kolbjorn', 'siege-kolbjorn', 'siege-kolbjorn', 'siege-kolbjorn');
  const c = mine(g, 'home');
  const r0 = raids(g);
  check(act(g, { kind: 'move', performer: c.uuid, to: 'forums' }) === null, 'you act (Move)');
  check(raids(g) === r0 + 1, '…the Raiders Raid once');
  check(g.priority === A && g.awaitingTurn, '…and it is your turn again');
  act(g, { kind: 'pass' });
  check(raids(g) === r0 + 2, 'first pass: they Raid');
  act(g, { kind: 'pass' });
  check(raids(g) === r0 + 2, 'second pass in a row: the Day ends, no Raid');
  check(g.phase !== 'highDrama', '…High Drama is over');
}

section('Which Raider performs: en garde, highest Bearing, then Appeal to Drama');
{
  const g = arena();
  const you = mine(g, 'forums');
  const cut = raider(g, 'siege-cutthroats', 'forums');   // Bearing 6
  raider(g, 'siege-reavers', 'forums');                   // Bearing 4
  stack(g, 'siege-reavers'); // its Raid: "Engage an opposed Raider • They issue a [Com] challenge to target opposing character."
  act(g, { kind: 'pass' });
  check(g.duel?.challenger === cut && g.duel?.target === you && g.duel?.stat === 'combat', 'Reavers Raid: Cutthroats (Bearing 6) issues the [Com] challenge, to your character');
  check(cut.engaged, '…and engaged to do it');
  check(prompt(g)?.title === `Cutthroats challenges ${you.def.name}`, 'you answer the challenge');

  const h = arena();
  mine(h, 'forums');
  const r1 = raider(h, 'siege-reavers', 'forums'), r2 = raider(h, 'siege-reavers', 'forums');
  stack(h, 'siege-cutthroats');
  act(h, { kind: 'pass' });
  const p = prompt(h);
  check(!!p?.title.startsWith('⚔ Appeal to Drama') && p.select?.uuids.length === 2 && [r1, r2].every((r) => p.select!.uuids.includes(r.uuid)), 'two Reavers tied at Bearing 4: you choose (Appeal to Drama)');
  respond(h, 'ok', [r2.uuid]);
  check(h.duel?.challenger === r2 && h.duel.stat === 'finesse', '…the one you chose issues the Cutthroats [Fin] challenge');

  const k = arena();
  mine(k, 'forums');
  const eng = raider(k, 'siege-cutthroats', 'forums'); eng.engaged = true;
  stack(k, 'siege-reavers');
  act(k, { kind: 'pass' });
  check(!k.duel && logHas(k, 'the Raid does nothing'), 'only engaged Raiders: a performing Raid does nothing');
}

section('Which character is targeted: most wounds, then lowest Resolve');
{
  const g = arena();
  const healthy = mine(g, 'forums', { resolve: 3 }), hurt = mine(g, 'forums', { resolve: 6 });
  hurt.wounds = 1;
  raider(g, 'siege-reavers', 'forums');
  stack(g, 'siege-reavers');
  act(g, { kind: 'pass' });
  check(g.duel?.target === hurt, 'the character with the most wounds is targeted');
  void healthy;
  const h = arena();
  const strong = mine(h, 'forums', { resolve: 6 }), weak = mine(h, 'forums', { resolve: 3 });
  raider(h, 'siege-reavers', 'forums');
  stack(h, 'siege-reavers');
  act(h, { kind: 'pass' });
  check(h.duel?.target === weak, 'same wounds: the lowest Resolve is targeted');
  void strong;
}

section('Moving Raiders: the Raider should move to a new location if able');
{
  const g = arena();
  // Reis is at The Docks. Elena's Raid: "Move an en garde Raider to the location with a Raider Leader."
  const atDocks = raider(g, 'siege-deargh', 'docks');      // Bearing 5, already with Reis
  const elsewhere = raider(g, 'siege-marauders', 'bazaar'); // Bearing 2
  stack(g, 'siege-elena');
  act(g, { kind: 'pass' });
  check(g.whereIs(elsewhere) === 'docks' && g.whereIs(atDocks) === 'docks', 'Elena Raid: Deargh (higher Bearing) is already there, so Marauders moves to Reis');
}

section('Raiders in duels: they always accept, and only gamble one card');
{
  const g = arena();
  const you = mine(g, 'forums', { combat: 3 });
  const merc = raider(g, 'siege-marauders', 'forums');  // Finesse 2
  stack(g, 'siege-reavers', 'siege-cutthroats', 'siege-dread');
  const deckBefore = g.player(R(g))!.zones.factionDeck.length;
  check(act(g, { kind: 'challenge', performer: you.uuid, target: merc.uuid }) === null, 'you challenge Marauders');
  check(!g.promptFor(R(g)) && logHas(g, 'The Raiders always accept challenges') && g.duel?.target === merc, '…the Raiders accept without being asked');
  check(logHas(g, 'Marauders gambles: ⚔') && g.log.some((l) => /Marauders gambles: .* reveals Reavers\.$/.test(l.text)), '…round 1: Marauders gambles and reveals exactly one card (Reavers)');
  check(g.player(R(g))!.zones.factionDeck.length === deckBefore - 1, '…one card left the Siege deck');
  finishDuel(g);
  check(!g.duel, 'the duel ends');
  check(g.player(R(g))!.zones.discard.some((c) => c.def.name === 'Reavers'), 'the gambled Siege card goes to the Siege discard pile');
}

section('Out of gambles: the Raider takes the threat');
{
  const g = arena();
  const you = mine(g, 'forums', { combat: 2, resolve: 20, finesse: 9 });
  const julius = raider(g, 'siege-julius', 'forums');   // Finesse 1: one gamble per duel
  // His one gamble: Walk the Plank (Riposte 1, Parry 1, Thrust 1) leaves threat on you, so the duel goes on.
  stack(g, 'siege-walk-the-plank', 'siege-dread', 'siege-dread');
  act(g, { kind: 'challenge', performer: you.uuid, target: julius.uuid });
  // Julius's own text: "When Julius is issued a challenge • The challenger's controller discards a card." (no cards: nothing)
  finishDuel(g, { gamble: true });
  check(g.log.filter((l) => l.text.startsWith('Julius Caligari gambles')).length === 1, 'Julius (Finesse 1) gambles once in the duel');
  check(logHas(g, 'Julius Caligari cannot gamble any more and takes the threat'), '…then cannot gamble any more and takes the threat');
}

section('Brute Squad: intervenes for the Raider Leader, goes to the discard pile when destroyed');
{
  const g = arena();
  const you = mine(g, 'docks', { combat: 9, resolve: 20 });
  const cut = raider(g, 'siege-cutthroats', 'docks');
  stack(g, 'siege-reavers', 'siege-reavers', 'siege-reavers', 'siege-reavers');
  act(g, { kind: 'challenge', performer: you.uuid, target: reis(g).uuid });
  check(logHas(g, 'Cutthroats intervenes and accepts') && reis(g).wounds === 0, 'you challenge Reis: Cutthroats (Brute Squad) intervenes in her place');
  finishDuel(g);
  if (!g.whereIs(cut)) check(g.player(R(g))!.zones.discard.includes(cut) && !g.player(R(g))!.zones.locker.includes(cut), 'Cutthroats destroyed: discard pile, not The Locker');
  else check(false, 'Cutthroats should have been destroyed (9 Combat against 3 Resolve)');
}

section("Reis: +1 Riposte, and a Siege card after she issues or accepts a challenge");
{
  const g = arena(4); // Penultimate Horror: her challenges are unrefusable
  const you = mine(g, 'docks');
  stack(g, 'siege-pinchot', 'siege-dread', 'siege-dread', 'siege-dread', 'siege-dread');
  const before = g.location('docks')!.cards.length;
  act(g, { kind: 'pass' }); // Pinchot's Raid: "The Raider Leader issues a [Com] challenge to target opposing character."
  check(g.duel?.challenger === reis(g) && g.duel.target === you, "Pinchot's Raid: Reis challenges your character");
  check(g.location('docks')!.cards.length === before + 1, '…Forced: a Siege card is added to her location');
  check(!!prompt(g) && !prompt(g)!.buttons.some((b) => b.id === 'refuse'), 'Penultimate Horror: the challenge cannot be refused');
}

section('Plunder: the Raiders take 1 Renown per Raider at uncontrolled locations');
{
  const g = arena();
  raider(g, 'siege-reavers', 'forums'); raider(g, 'siege-reavers', 'forums');
  g.location('forums')!.renown = 3;
  g.location('bazaar')!.renown = 2; g.location('bazaar')!.controller = A;
  g.location('docks')!.renown = 1; // Reis is there
  run(g, () => flow.game(g, 'plunder'));
  check(g.player(R(g))!.renown === 3 && g.location('forums')!.renown === 1, 'two Raiders at an uncontrolled location with 3 Renown: they take 2, 1 stays');
  check(g.location('docks')!.renown === 0, 'Reis alone at The Docks: 1 Renown');
  check(g.player(A)!.renown === 2, 'you collect the location you control');
}

section('Victory: Pillage (ties too), Blockade, Dominance, Undaunted, Execution, Assassination');
{
  const pillage = arena();
  pillage.player(A)!.renown = 7; pillage.player(R(pillage))!.renown = 6;
  pillage.location('docks')!.renown = 1; pillage.location('bazaar')!.controller = A;
  run(pillage, () => flow.game(pillage, 'plunder'));
  check(pillage.winner === R(pillage) && logHas(pillage, 'Pillage'), 'you 7, Raiders 7: the Raiders break the tie and win (Pillage)');

  const econ = arena();
  econ.player(A)!.renown = 6; econ.location('bazaar')!.controller = A; econ.location('bazaar')!.renown = 1;
  run(econ, () => flow.game(econ, 'plunder'));
  check(econ.winner === A && logHas(econ, 'Economic Victory'), 'you reach 7, the Raiders have fewer: Economic Victory');

  const block = arena();
  run(block, () => flow.game(block, 'plunder'));
  check(block.winner === R(block) && logHas(block, 'Blockade'), 'no location controlled at Plunder: Blockade');

  const dom = arena();
  for (const l of dom.locations) l.controller = A;
  run(dom, () => flow.game(dom, 'plunder'));
  check(dom.winner === A && logHas(dom, 'Dominance'), 'you control all three: Dominance Victory');

  const und = arena();
  und.day = 5; und.location('bazaar')!.controller = A;
  run(und, () => flow.game(und, 'plunder'));
  check(und.winner === R(und) && logHas(und, 'Undaunted'), 'end of Plunder on Day 5, no winner: Undaunted');

  const exe = arena();
  exe.destroy(yours(exe));
  check(exe.winner === R(exe) && logHas(exe, 'Execution'), 'your Leader is destroyed: Execution');

  const ass = arena();
  ass.destroy(reis(ass));
  check(ass.winner === A && logHas(ass, 'Assassination'), 'Captain Reis is destroyed: Assassination Victory');
}

section("Raiders' Code: no Home, can't control locations, no hand, choices are yours");
{
  const g = arena();
  const r = raider(g, 'siege-reavers', 'forums');
  run(g, function* () { yield* move(g, r, 'home', null); });
  check(g.whereIs(r) === 'forums' && logHas(g, 'no Home'), 'moving a Raider Home is cancelled');

  const d = arena();
  const r2 = raider(d, 'siege-reavers', 'forums'); r2.engaged = true;
  run(d, () => flow.game(d, 'dusk'));
  check(d.whereIs(r2) === 'forums' && !r2.engaged, 'Dusk: Raiders stay at their location, en garde');

  const x = arena();
  stack(x, 'siege-dread', 'siege-blood-moon');
  const top = x.player(R(x))!.zones.factionDeck[0];
  run(x, function* () { yield* discardFromHand(x, R(x), 1, null); });
  check(!!prompt(x)?.title.startsWith('⚔ The Raiders discard: Dread'), 'the Raiders discard: the top Siege card is revealed to you');
  respond(x, 'sink');
  const deck = x.player(R(x))!.zones.factionDeck;
  check(deck[deck.length - 1] === top && deck[0].def.name === 'Blood Moon', '…sink it: it goes to the bottom');

  const q = arena();
  q.ask({ player: R(q), title: 'Choose', buttons: [{ id: 'ok', label: 'OK' }], waiting: '', handle: () => null });
  check(!!q.promptFor(A)?.title.startsWith('⚔ For the Raiders'), 'a question for the Raiders is asked to you ("For the Raiders")');
}

section('Siege cards in play');
{
  // Dread: "Non-Raiders at this location have -1 [Inf]."
  const g = arena();
  const you = mine(g, 'forums', { influence: 3 });
  raider(g, 'siege-dread', 'forums');
  check(stat(you, 'influence') === 2, 'Dread: your characters there have -1 [Inf]');
  // Bombardment: "After a non-Raider at this location engages • Wound them."
  const b = arena();
  const c = mine(b, 'bazaar');
  raider(b, 'siege-bombardment', 'bazaar');
  stack(b, 'siege-kolbjorn', 'siege-kolbjorn');
  act(b, { kind: 'move', performer: c.uuid, to: 'forums' }); // moving from a City location engages
  check(c.wounds === 1, 'Bombardment: your character engages there (moving away) and is wounded');
  // Mary Galloway: "After a non-Raider with lower [Com] than Mary moves to this location • Wound them."
  const m = arena();
  const weak = mine(m, 'home', { combat: 1 }), strong = mine(m, 'home', { combat: 5 });
  raider(m, 'siege-mary-galloway', 'forums');
  stack(m, 'siege-kolbjorn', 'siege-kolbjorn', 'siege-kolbjorn');
  act(m, { kind: 'move', performer: weak.uuid, to: 'forums' });
  act(m, { kind: 'move', performer: strong.uuid, to: 'forums' });
  check(weak.wounds === 1 && strong.wounds === 0, 'Mary Galloway wounds the weaker character who moves in, not the stronger one');
  // Alec Mercer: "After a player claims this location • Raid."
  const a = arena();
  const claimer = mine(a, 'bazaar', { influence: 9 });
  raider(a, 'siege-alec', 'bazaar');
  stack(a, 'siege-kolbjorn', 'siege-kolbjorn', 'siege-kolbjorn', 'siege-kolbjorn');
  const r0 = raids(a);
  act(a, { kind: 'claim', performer: claimer.uuid });
  check(raids(a) === r0 + 2, 'Alec Mercer: claiming his location costs you an extra Raid');
  // Blood Moon: Portent ("When this card is revealed, add a Siege card to this location.")
  const p = arena();
  stack(p, 'siege-reavers');
  p.player(R(p))!.zones.factionDeck.unshift(p.make('siege-blood-moon', R(p)));
  run(p, () => flow.game(p, 'dawn'));
  const docks = p.location('docks')!.cards.map((c) => c.def.name);
  check(docks.includes('Blood Moon') && docks.includes('Reavers'), 'Blood Moon arrives at Dawn and brings another Siege card with it (Portent)');
}

section('Saving: a City Under Siege game replays exactly');
{
  const lines: any[] = [];
  const g = new Game('Alice', { cityDeck: siegeCityDeck(), siege: { difficulty: 5 }, seed: 'replay-seed' });
  g.recorder = (e) => lines.push(e);
  g.addPlayer(A, 'Alice', SAMPLE_DECKS[1]);
  g.addPlayer(raidersIdFor(g.id), RAIDERS_NAME, raidersDeck(5));
  for (let i = 0; i < 120 && !g.winner; i++) if (!botStep(g, A)) break;
  const header = { v: 1 as const, id: g.id, host: g.host, seed: g.seed, cityDeck: g.cityDeckIds, botId: null, hotseatOwner: null, created: Date.now(), siege: { difficulty: 5 } };
  const { game: h, complete } = restore(header, lines);
  const strip = (v: any) => JSON.stringify({ ...v, log: v.log.filter((l: any) => !l.text.startsWith('↻')).map((l: any) => l.text) });
  check(complete && strip(h.viewFor(A)) === strip(g.viewFor(A)), `restored after ${lines.length} journal lines: the same game (your view)`);
  check(!!h.siege && h.siege.difficulty === 5, '…with its difficulty');
}

section('Bot games: the practice bot defends the City (smart and chaos), 30 games');
{
  const results: Record<string, number> = {};
  let problems = 0;
  for (let i = 0; i < Number(process.argv[2] ?? 30); i++) {
    const g = new Game('Bot', { cityDeck: siegeCityDeck(), siege: { difficulty: 1 + (i % 6) } });
    g.addPlayer(A, 'Bot', SAMPLE_DECKS[i % SAMPLE_DECKS.length]);
    g.addPlayer(raidersIdFor(g.id), RAIDERS_NAME, raidersDeck(1 + (i % 6)));
    let steps = 0, stuck = 0;
    while (!g.winner && steps++ < 5000) { if (!botStep(g, A, { chaos: i % 2 === 1 })) { if (++stuck > 5) break; } else stuck = 0; }
    const crash = g.log.find((l) => l.text.startsWith('⚠'));
    const reason = crash ? 'crash' : !g.winner ? 'stuck' : (g.log.filter((l) => l.text.startsWith('🏆')).pop()?.text.match(/wins! (\w+)/)?.[1] ?? '?');
    results[reason] = (results[reason] ?? 0) + 1;
    if (crash || !g.winner) { problems++; console.log(`  game ${i}: ${crash?.text ?? 'stuck'}\n  ${g.log.slice(-8).map((l) => l.text).join('\n  ')}`); }
  }
  console.log(`  results: ${JSON.stringify(results)}`);
  check(problems === 0, 'every game finishes with a winner, without an engine error');
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll City Under Siege checks passed.');
process.exit(failures ? 1 : 0);
