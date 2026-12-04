// Card automation tests: real cards, exact scenarios.
//
// Each section sets up a small board by hand, plays the card through
// the same door as a browser (handleAction), and checks the outcome
// against the card text and the rulings in docs/rulings.md.
//   npm test
export {};
process.env.CARDS_FILE = new URL('./fixtures/cards.json', import.meta.url).pathname;
const { Game } = await import('../src/server/Game.ts');
const { ALL_CARDS, SAMPLE_DECKS, CITY_DECK } = await import('../src/server/cards.ts');
const flow = await import('../src/server/rules/flow.ts');
const { happen } = await import('../src/server/engine/events.ts');
const { destroy } = await import('../src/server/engine/effects.ts');
const { costOf, abilitiesOf: abilitiesOfE, canUse, newCtx } = await import('../src/server/engine/abilities.ts');
const { scriptFor } = await import('../src/server/engine/registry.ts');
const { hasTrait } = await import('../src/server/engine/modifiers.ts');
const { stat } = await import('../src/server/rules/stats.ts');
type G = InstanceType<typeof Game>;
type Card = ReturnType<G['make']>;
type Where = 'docks' | 'forums' | 'bazaar' | 'home';

let failures = 0;
const check = (ok: boolean, msg: string) => { console.log(`${ok ? '✔' : '✘'} ${msg}`); if (!ok) failures++; };
const section = (t: string) => console.log(`\n— ${t}`);
const A = 'alice', B = 'bob';

// ── Card lookup ──────────────────────────────────────────────
const all = [...ALL_CARDS.values()];
const idOf = (name: string) => {
  const ids = all.filter((d) => d.name.trim() === name).map((d) => d.id);
  if (!ids.length) throw new Error(`No card named ${name}`);
  return ids.find((id) => CITY_DECK.includes(id)) ?? ids[0];
};
/** Unscripted cards to fill hands and the City Deck, so nothing fires by surprise. */
// Every real Risk now has a script, so hands are filled with an invented blank one (no text, no combat values).
const plainRisk = 'test-plain-risk';
ALL_CARDS.set(plainRisk, { id: plainRisk, name: 'Plain Risk (test)', type: 'risk', deck: 'faction', cost: 0, text: '' });
// Every Mercenary and character now has a script too: invented blank ones fill the City Deck and play the extras.
const plainMerc = 'test-plain-merc';
ALL_CARDS.set(plainMerc, { id: plainMerc, name: 'Plain Mercenary (test)', type: 'mercenary', deck: 'city', cost: 3, text: '', traits: ['Mercenary'], resolve: 3, combat: 1, finesse: 1, influence: 1 });
const plainChar = (st: { combat?: number } = {}) => {
  const id = `test-plain-char-${st.combat ?? 'x'}`;
  if (!ALL_CARDS.has(id)) ALL_CARDS.set(id, { id, name: `Plain Character (test, Combat ${st.combat ?? 2})`, type: 'character', deck: 'approach', text: '', traits: [], resolve: 5, combat: st.combat ?? 2, finesse: 2, influence: 2 });
  return id;
};
/** An invented blank character with one trait (no script, so nothing fires by surprise). */
const traitChar = (trait: string) => {
  const id = `test-trait-char-${trait}`;
  if (!ALL_CARDS.has(id)) ALL_CARDS.set(id, { id, name: `Plain ${trait} (test)`, type: 'character', deck: 'approach', text: '', traits: [trait], resolve: 5, combat: 2, finesse: 2, influence: 2 });
  return ALL_CARDS.get(id)!;
};
CITY_DECK.splice(0, CITY_DECK.length, ...Array(30).fill(plainMerc));

// ── Setting up a board ───────────────────────────────────────
/** The quick deck of a given Leader. */
const deckOf = (leaderName: string) => SAMPLE_DECKS.find((d) => ALL_CARDS.get(d.leader)!.name === leaderName)!;
/** A game in High Drama, Alice to act, empty City, empty hands. Optionally: who leads each side. */
function arena(leaders: [string?, string?] = []): G {
  const g = new Game('A');
  g.addPlayer(A, 'Alice', leaders[0] ? deckOf(leaders[0]) : SAMPLE_DECKS[0]);
  g.addPlayer(B, 'Bob', leaders[1] ? deckOf(leaders[1]) : SAMPLE_DECKS[1]);
  for (const l of g.locations) { for (const c of [...l.cards]) g.detach(c); l.renown = 0; l.controller = null; }
  for (const p of g.players) p.zones.hand = [];
  g.firstPlayer = A;
  g.start(flow.game(g, 'highDrama'));
  return g;
}
const place = (g: G, c: Card, where: Where, controller: string | null) => {
  c.controller = controller;
  if (where === 'home') g.player(controller)!.zones.home.push(c); else g.location(where)!.cards.push(c);
  return c;
};
/** A card from its owner's deck, in play. City cards: owner null. */
const put = (g: G, name: string, where: Where, controller: string | null, owner: string | null = controller) => place(g, g.make(idOf(name), owner), where, controller);
const putId = (g: G, id: string, where: Where, controller: string) => place(g, g.make(id, controller), where, controller);
const attach = (g: G, name: string, host: Card) => { const a = g.make(idOf(name), host.controller); a.controller = host.controller; host.attachments.push(a); return a; };
const inHand = (g: G, name: string, pid: string) => { const c = g.make(idOf(name), pid); g.player(pid)!.zones.hand.push(c); return c; };
const cash = (g: G, pid: string, n: number) => { for (let i = 0; i < n; i++) g.player(pid)!.zones.hand.push(g.make(plainRisk, pid)); };
const leader = (g: G, pid: string) => g.leaderOf(pid)!;
const moveTo = (g: G, c: Card, where: Where) => g.relocate(c, where === 'home' ? g.homeOf(c) : g.location(where)!.cards);
const setStat = (c: Card, s: 'combat' | 'finesse' | 'influence' | 'resolve', v: number) => { c.mods[s] = 0; c.mods[s] = v - stat(c, s); };

// ── Playing ──────────────────────────────────────────────────
const prompt = (g: G, pid: string) => g.promptFor(pid);
const respond = (g: G, pid: string, choice: string, uuids: string[] = []) => {
  const p = g.promptFor(pid);
  if (!p) return `no prompt for ${pid}`;
  return g.handleAction(pid, { type: 'respond', promptId: p.id, choice, uuids });
};
const act = (g: G, pid: string, action: any) => g.handleAction(pid, { type: 'act', action });
/** Use a scripted card Action from the available list. */
const useAction = (g: G, pid: string, cardName: string, labelPart = '') => {
  const a = g.viewFor(pid).actions.find((x) => x.label.startsWith(`${cardName}:`) && x.label.includes(labelPart));
  return a ? act(g, pid, a.action) : `no action "${cardName}: ${labelPart}"`;
};
const hasAction = (g: G, pid: string, cardName: string) => g.viewFor(pid).actions.some((x) => x.label.startsWith(`${cardName}:`));
/** Answer a Reaction window with the named card (or pass). */
const react = (g: G, pid: string, cardName: string | null) => {
  const p = g.promptFor(pid);
  if (!p?.title.startsWith('Reaction?')) return `no reaction window for ${pid} (prompt: ${p?.title})`;
  const b = cardName ? p.buttons.find((x) => x.label.startsWith(`${cardName}:`)) : p.buttons.find((x) => x.id === 'pass');
  return b ? respond(g, pid, b.id) : `no reaction button for ${cardName}`;
};
const isReaction = (g: G, pid: string) => !!g.promptFor(pid)?.title.startsWith('Reaction?');
/** Run a custom process (for events that need a precise setup, like a card being revealed). */
const run = (g: G, f: () => Generator<any, any, any>) => g.start(f());

// ─────────────────────────────────────────────────────────────
section('Blood in the Water: Forced on reveal, Forced after a character engages');
{
  const g = arena();
  const bitw = put(g, 'Blood in the Water', 'docks', null);
  run(g, function* () { yield* happen(g, { type: 'reveal', card: bitw, location: 'docks' }, () => {}); });
  check(g.location('docks')!.renown === 1, 'When revealed: a Renown is added to its location');
}
{
  const g = arena();
  put(g, 'Blood in the Water', 'docks', null);
  const la = leader(g, A); moveTo(g, la, 'docks');
  act(g, A, { kind: 'move', performer: la.uuid, to: 'forums' });
  check(la.wounds === 1 && g.whereIs(la) === 'forums', 'Moving away engages first (while still there): wounded, then moves');
  const lb = leader(g, B); moveTo(g, lb, 'docks');
  check(lb.wounds === 0, 'Arriving or standing there does nothing');
}

section('Eko Sorridi: a City Reaction BEFORE an opposing character moves');
{
  const g = arena();
  put(g, 'Eko Sorridi', 'docks', B, null);
  const la = leader(g, A); moveTo(g, la, 'docks');
  act(g, A, { kind: 'move', performer: la.uuid, to: 'forums' });
  check(!isReaction(g, A) && isReaction(g, B), 'Only Bob is offered a Reaction (Alice has none)');
  check(g.whereIs(la) === 'docks', 'The move waits for the Reaction window');
  react(g, B, 'Eko Sorridi');
  check(la.wounds === 1 && g.whereIs(la) === 'forums', 'Wounded before leaving, then the move happens');
  check(g.priority === B && g.awaitingTurn, "Then it's Bob's turn as normal");
}

section('Reaction order: the First Player is asked first; a cancel closes the window');
{
  const g = arena();
  put(g, 'Eko Sorridi', 'docks', B, null);
  inHand(g, 'Stubborn', A);
  const la = leader(g, A); moveTo(g, la, 'docks');
  act(g, A, { kind: 'move', performer: la.uuid, to: 'forums' });
  check(isReaction(g, A) && !isReaction(g, B), 'Alice (First Player) gets the first chance to react');
  react(g, A, 'Stubborn');
  check(g.whereIs(la) === 'docks' && la.wounds === 0, 'Stubborn cancels the movement…');
  check(!isReaction(g, B), '…so Eko never gets to react to a move that did not happen');
  check(g.player(A)!.zones.discard.some((c) => c.def.name === 'Stubborn'), 'The Risk goes to the discard pile');
}

section('Knives Out: characters here cannot refuse challenges');
{
  const g = arena();
  put(g, 'Knives Out', 'forums', null);
  const la = leader(g, A), lb = leader(g, B);
  moveTo(g, la, 'forums'); moveTo(g, lb, 'forums');
  act(g, A, { kind: 'challenge', performer: la.uuid, target: lb.uuid });
  check(!prompt(g, B)!.buttons.some((b) => b.id === 'refuse'), 'No Refuse button');
  check(respond(g, B, 'refuse') !== null, 'Refusing anyway is rejected by the server');
}

section('Inauguration Day: pressures count only the performer and en garde characters');
for (const withCard of [false, true]) {
  const g = arena();
  if (withCard) put(g, 'Inauguration Day', 'bazaar', null);
  const la = leader(g, A); moveTo(g, la, 'bazaar'); setStat(la, 'influence', 1);
  const helper = putId(g, plainChar(), 'bazaar', A); setStat(helper, 'influence', 5); helper.engaged = true;
  const foe = putId(g, plainChar(), 'bazaar', B); setStat(foe, 'influence', 2);
  act(g, A, { kind: 'claim', performer: la.uuid });
  check(g.location('bazaar')!.controller === (withCard ? null : A),
    withCard ? 'With Inauguration Day: 1 (performer) vs 2, the engaged helper does not count: claim fails' : 'Without it: 1 + 5 vs 2, claim succeeds');
}

section('Astrid de Martinez: +1 Influence during pressures by an opponent (while en garde)');
{
  const g = arena();
  const astrid = put(g, 'Astrid de Martinez', 'forums', B, null);
  const la = leader(g, A); moveTo(g, la, 'forums');
  const label = g.viewFor(A).actions.find((a) => a.action.kind === 'claim')!.label;
  check(label.endsWith(`vs ${stat(astrid, 'influence') + 1})`), `The claim preview counts her at +1 (${label})`);
  astrid.engaged = true;
  const label2 = g.viewFor(A).actions.find((a) => a.action.kind === 'claim')!.label;
  check(label2.endsWith(`vs ${stat(astrid, 'influence')})`), 'Engaged: no bonus');
}

section('Guild Triskelion: a Finesse challenge that only Leaders can refuse');
{
  const g = arena();
  const la = leader(g, A); moveTo(g, la, 'forums');
  const trisk = attach(g, 'Guild Triskelion', la);
  check(hasTrait(la, 'Duelist'), 'The equipped character gains Duelist');
  const foe = putId(g, plainChar(), 'forums', B);
  check(useAction(g, A, 'Guild Triskelion') === null, 'The City Action is offered and used');
  respond(g, A, 'ok', [foe.uuid]); // target
  check(la.engaged && g.duel?.stat === 'finesse', 'Cost: the performer engages; a Finesse challenge is issued');
  check(!prompt(g, B)!.buttons.some((b) => b.id === 'refuse'), 'A non-Leader cannot refuse');
  void trisk;
}
{
  const g = arena();
  const la = leader(g, A), lb = leader(g, B); moveTo(g, la, 'forums'); moveTo(g, lb, 'forums');
  attach(g, 'Guild Triskelion', la);
  useAction(g, A, 'Guild Triskelion'); respond(g, A, 'ok', [lb.uuid]);
  check(prompt(g, B)!.buttons.some((b) => b.id === 'refuse'), 'A Leader can refuse');
}

section('Millstone Rhud: Forced after you recruit him');
{
  const g = arena();
  const mill = put(g, 'Millstone Rhud', 'docks', null);
  const la = leader(g, A); moveTo(g, la, 'docks');
  const foe = putId(g, plainChar(), 'docks', B);
  cash(g, A, 6);
  const rec = g.viewFor(A).actions.find((a) => a.action.kind === 'recruit')!;
  act(g, A, rec.action);
  respond(g, A, 'pay', g.player(A)!.zones.hand.map((c) => c.uuid));
  check(mill.controller === A, 'Recruited after paying 6');
  check(prompt(g, A)?.title.includes('target an opposing character') === true, 'The Forced ability asks for its target');
  respond(g, A, 'ok', [foe.uuid]);
  check(mill.wounds === 1 && foe.wounds === 1, 'Millstone and the target are both wounded');
}

section('Burnished Cuirass: a Technique that weakens the adversary\'s NEXT card');
{
  const g = arena();
  const la = leader(g, A), lb = leader(g, B); moveTo(g, la, 'forums'); moveTo(g, lb, 'forums');
  attach(g, 'Burnished Cuirass', la);
  const [a1] = [inHand(g, 'Come Hither', A)];
  const [b1, b2] = [inHand(g, 'Come Hither', B), inHand(g, 'Come Hither', B)];
  act(g, A, { kind: 'challenge', performer: la.uuid, target: lb.uuid });
  respond(g, B, 'accept');
  respond(g, B, 'play', [b1.uuid]);
  check(!prompt(g, B)!.buttons.some((b) => b.id.startsWith('ab:')), "Bob's resolve prompt offers no Technique (the Cuirass isn't his)");
  respond(g, B, 'resolve');
  respond(g, A, 'play', [a1.uuid]);
  const tech = prompt(g, A)!.buttons.find((b) => b.label.includes('Burnished Cuirass'));
  check(!!tech, "Alice's resolve prompt offers the Cuirass Technique");
  respond(g, A, tech!.id);
  check(!prompt(g, A)!.buttons.some((b) => b.label.includes('Burnished Cuirass')), 'Used once: no longer offered this duel');
  respond(g, A, 'resolve');
  if (g.duel) {
    respond(g, B, 'play', [b2.uuid]);
    check(g.duel?.played?.thrust === 2, "Bob's next Come Hither has Thrust 3 − 1 = 2");
  } else check(false, 'The duel should still be going');
}

section('Object of Wonder: always equips to the Leader; saves a character from The Locker');
{
  const g = arena();
  const la = leader(g, A);
  const ally = putId(g, plainChar(), 'home', A);
  const oow = inHand(g, 'Object of Wonder', A);
  cash(g, A, 2);
  act(g, A, { kind: 'equip', performer: ally.uuid, target: oow.uuid });
  respond(g, A, 'pay', g.player(A)!.zones.hand.filter((c) => c !== oow).map((c) => c.uuid));
  check(la.attachments.includes(oow) && !ally.attachments.includes(oow), 'Equipped to the Leader, not the chosen character');
  run(g, function* () { yield* destroy(g, ally, null); });
  check(isReaction(g, A), 'Alice may react when her character would go to The Locker');
  react(g, A, 'Object of Wonder');
  check(g.player(A)!.zones.approachDeck.includes(ally), 'The character goes back to the Approach Deck…');
  check(g.player(A)!.zones.locker.includes(oow) && !g.player(A)!.zones.locker.includes(ally), '…and Object of Wonder goes to The Locker instead');
}

section('Ravenna Destine: Sorcerer City Action, once per Day');
{
  const g = arena();
  const rav = put(g, 'Ravenna Destine', 'forums', A, null);
  const hand = g.player(A)!.zones.hand.length;
  check(useAction(g, A, 'Ravenna Destine') === null, 'Available at a City location');
  check(rav.wounds === 1 && g.player(A)!.zones.hand.length === hand + 1, 'Cost: wound Ravenna; effect: draw a card');
  act(g, B, { kind: 'pass' });
  check(!hasAction(g, A, 'Ravenna Destine'), 'Not available again the same Day');
}

section('Let Bygones Be Bygones: chosen characters heal and stay out at Dusk');
{
  const g = arena();
  put(g, 'Let Bygones Be Bygones', 'forums', null);
  const a = putId(g, plainChar(), 'forums', A); a.wounds = 1;
  const b = putId(g, plainChar(), 'forums', B); b.wounds = 1;
  const la = leader(g, A); moveTo(g, la, 'docks');
  run(g, function* () { yield* flow.game(g, 'dusk'); });
  check(a.wounds === 0 && b.wounds === 0, 'Each player\'s only character here heals a wound');
  check(g.whereIs(a) === 'forums' && g.whereIs(b) === 'forums', 'They stay at The Forums through Dusk');
  check(g.whereIs(la) === 'home', 'Everyone else goes Home');
  check(!g.location('forums')!.cards.some((c) => c.def.name === 'Let Bygones Be Bygones'), 'The event itself is discarded at Dusk');
}

section('Equal Claim and Festival of Fools: simultaneous Forced abilities, ordered by the First Player');
for (const first of ['Equal Claim', 'Festival of Fools']) {
  const g = arena();
  put(g, 'Equal Claim', 'docks', null);
  put(g, 'Festival of Fools', 'docks', null);
  g.location('docks')!.controller = A;
  putId(g, plainChar(), 'docks', A); putId(g, plainChar(), 'docks', B);
  act(g, A, { kind: 'pass' }); act(g, B, { kind: 'pass' });
  const p = prompt(g, A);
  check(!!p?.title.startsWith('Several Forced abilities'), 'Both trigger at the end of High Drama: Alice (First Player) orders them');
  const from = g.log.length;
  respond(g, A, p!.buttons.find((b) => b.label.startsWith(first))!.id);
  // The game then runs on (Plunder, Dusk… Leaders draw at Dawn), so read Festival's draws from the log.
  const fest = g.log.slice(from).map((l) => l.text);
  const end = fest.findIndex((t) => t.startsWith('── '));
  const drew = (name: string) => fest.slice(0, end).filter((t) => t === `${name} draws 1 card.`).length;
  check(fest.some((t) => t.startsWith('Equal Claim') || t.includes('becomes uncontrolled')), 'Equal Claim: one character each, The Docks becomes uncontrolled');
  check(drew('Bob') === 1, 'Festival: Bob (not in control) draws');
  check(drew('Alice') === (first === 'Equal Claim' ? 1 : 0),
    first === 'Equal Claim' ? 'Equal Claim first: Alice lost control, so she draws too' : 'Festival first: Alice still controlled it, so she does not draw');
}
{
  const g = arena();
  const fof = put(g, 'Festival of Fools', 'bazaar', null);
  const [ha, hb] = [g.player(A)!.zones.hand.length, g.player(B)!.zones.hand.length];
  run(g, function* () { yield* happen(g, { type: 'reveal', card: fof, location: 'bazaar' }, () => {}); });
  check(g.player(A)!.zones.hand.length === ha + 1 && g.player(B)!.zones.hand.length === hb + 1, 'When revealed: each player draws a card');
}

section('Leja Juska: a Reaction at the beginning of the first round');
{
  const g = arena();
  put(g, 'Leja Juska', 'forums', B, null);
  const la = leader(g, A), lb = leader(g, B); moveTo(g, la, 'forums'); moveTo(g, lb, 'forums');
  inHand(g, 'Come Hither', B);
  act(g, A, { kind: 'challenge', performer: la.uuid, target: lb.uuid });
  respond(g, B, 'accept');
  check(isReaction(g, B), 'Bob is offered Leja\'s Reaction as round 1 begins');
  react(g, B, 'Leja Juska');
  respond(g, B, 'ok', [la.uuid]);
  respond(g, B, 'add');
  check(g.duel!.pools[la.uuid] === 1, 'One threat added to Alice\'s participant');
  check(prompt(g, B)?.title.startsWith('Duel round 1') === true, 'Then the round continues');
}

section('Silver Spine cancels an opponent\'s Risk; the cost stays paid (ruling)');
{
  const g = arena();
  const la = leader(g, A); moveTo(g, la, 'forums');
  attach(g, 'Silver Spine', la);
  g.firstPlayer = B; g.start(flow.game(g, 'highDrama')); // Bob acts first this time
  const ch = inHand(g, 'Come Hither', B); cash(g, B, 2);
  check(useAction(g, B, 'Come Hither') === null, 'Bob plays Come Hither');
  if (prompt(g, B)?.title.includes('performer')) respond(g, B, 'ok', [leader(g, B).uuid]);
  respond(g, B, 'ok', [la.uuid]);            // target Alice's Leader
  respond(g, B, 'pay', g.player(B)!.zones.hand.map((c) => c.uuid));
  check(g.whereIs(la) === 'forums' && !prompt(g, B)?.title.includes('move'), 'Silver Spine cancels the effects: no move');
  check(g.player(B)!.zones.hand.length === 0 && g.player(B)!.zones.discard.includes(ch), 'The cost was paid and the Risk is discarded anyway');
}

section('Night of Drinking: a Reaction from hand cancels a Risk as it is announced');
{
  const g = arena();
  const ch = inHand(g, 'Come Hither', A); cash(g, A, 2);
  const lb = leader(g, B);
  inHand(g, 'Night of Drinking', B); cash(g, B, 1);
  useAction(g, A, 'Come Hither');
  if (prompt(g, A)?.title.includes('performer')) respond(g, A, 'ok', [leader(g, A).uuid]);
  respond(g, A, 'ok', [lb.uuid]);
  respond(g, A, 'pay', g.player(A)!.zones.hand.map((c) => c.uuid));
  check(isReaction(g, B), 'Bob may react to the announcement');
  react(g, B, 'Night of Drinking');
  respond(g, B, 'pay', g.player(B)!.zones.hand.filter((c) => c.def.name !== 'Night of Drinking').map((c) => c.uuid));
  check(g.whereIs(lb) === 'home' && g.player(A)!.zones.discard.includes(ch), 'Come Hither is cancelled (Bob\'s Leader stays Home) and discarded');
  check(g.priority === B, 'Alice\'s action is spent');
}

section('Quick Reflexes: ignore a wound from an opponent\'s ability (not from threat)');
{
  const g = arena();
  const victim = putId(g, plainChar(), 'docks', B); victim.wounds = 1;
  inHand(g, 'Bleed Out', A); cash(g, A, 1);
  inHand(g, 'Quick Reflexes', B);
  useAction(g, A, 'Bleed Out');
  if (prompt(g, A)?.title.includes('performer')) respond(g, A, 'ok', [leader(g, A).uuid]);
  respond(g, A, 'ok', [victim.uuid]);
  if (prompt(g, A)?.title.startsWith('Pay')) respond(g, A, 'pay', g.player(A)!.zones.hand.filter((c) => c.def.name !== 'Bleed Out').map((c) => c.uuid));
  check(isReaction(g, B), 'Bob may react before the wound');
  react(g, B, 'Quick Reflexes');
  check(victim.wounds === 1, 'The wound is ignored');
}

section('Breastplate: −1 to the first wounds in a duel (not on a refusal); then it is destroyed');
{
  const g = arena();
  const la = leader(g, A), lb = leader(g, B); moveTo(g, la, 'forums'); moveTo(g, lb, 'forums');
  const bp = attach(g, 'Breastplate', la);
  setStat(lb, 'combat', 3);
  act(g, A, { kind: 'pass' }); // Bob challenges Alice
  act(g, B, { kind: 'challenge', performer: lb.uuid, target: la.uuid });
  respond(g, A, 'refuse');
  check(la.wounds === 3 && la.attachments.includes(bp) === false, 'Refusing: all 3 wounds (no reduction, ruling); being wounded destroys it');
}
{
  const g = arena();
  const la = leader(g, A), lb = leader(g, B); moveTo(g, la, 'forums'); moveTo(g, lb, 'forums');
  const bp = attach(g, 'Breastplate', la);
  setStat(la, 'combat', 3); setStat(lb, 'combat', 3); // so Restricted Hostilities doesn't cap the 3 threat
  inHand(g, 'Come Hither', B);
  act(g, A, { kind: 'challenge', performer: la.uuid, target: lb.uuid });
  respond(g, B, 'accept');
  respond(g, B, 'play', [g.player(B)!.zones.hand[0].uuid]); respond(g, B, 'resolve'); // parry 2 of 3, thrust 3 at Alice
  respond(g, A, 'skip');
  check(la.wounds === 2, 'Alice takes 3 threat as 3 − 1 = 2 wounds');
  check(!la.attachments.includes(bp) && g.player(A)!.zones.discard.includes(bp), 'Breastplate is destroyed (wounded)');
}

section('Relentless and Censure: reacting to a refusal; acting on the result of a challenge');
{
  const g = arena();
  const la = leader(g, A), lb = leader(g, B); moveTo(g, la, 'forums'); moveTo(g, lb, 'forums');
  inHand(g, 'Relentless', A);
  const before = lb.wounds;
  act(g, A, { kind: 'challenge', performer: la.uuid, target: lb.uuid });
  respond(g, B, 'refuse');
  check(isReaction(g, A), 'Alice may use Relentless after the refusal');
  react(g, A, 'Relentless');
  check(la.wounds === 1 && lb.wounds === before + stat(la, 'combat') + 1, 'Cost: her challenger is wounded; effect: one more wound on the refuser');
}
{
  const g = arena();
  const la = leader(g, A), lb = leader(g, B); moveTo(g, la, 'bazaar'); moveTo(g, lb, 'bazaar');
  inHand(g, 'Censure', A);
  useAction(g, A, 'Censure');
  if (prompt(g, A)?.title.includes('performer')) respond(g, A, 'ok', [la.uuid]);
  respond(g, A, 'ok', [lb.uuid]);
  check(g.duel?.stat === 'influence', 'An Influence challenge');
  respond(g, B, 'refuse');
  check(g.location('bazaar')!.controller === A, 'Refused: Alice claims the location');
}

section('Not Today: Forced when your round ends');
{
  const g = arena();
  const la = leader(g, A), lb = leader(g, B); moveTo(g, la, 'forums'); moveTo(g, lb, 'forums');
  const nt = inHand(g, 'Not Today', B);
  act(g, A, { kind: 'challenge', performer: la.uuid, target: lb.uuid });
  respond(g, B, 'accept');
  respond(g, B, 'play', [nt.uuid]); respond(g, B, 'resolve');
  check(g.whereIs(lb) === 'home' && lb.engaged && lb.wounds === 1, 'Bob parries everything, then is wounded and goes Home engaged');
  check(g.duel === null, 'No threat left: the duel ends');
}

section('Costs that change: "this card has −1 cost if…"');
{
  const g = arena();
  const bleed = inHand(g, 'Bleed Out', A);
  const villain = all.find((d) => d.type === 'leader' && d.traits?.includes('Villain'))!;
  const hero = all.find((d) => d.type === 'leader' && !d.traits?.includes('Villain'))!;
  const la = leader(g, A);
  la.def = hero; check(costOf(g, bleed, A) === 1, `Bleed Out costs 1 with ${hero.name}`);
  la.def = villain; check(costOf(g, bleed, A) === 0, `…and 0 with a Villain Leader (${villain.name})`);
}

section('Jack Trades and Syrneth Puzzle Box: traits that come and go');
{
  const g = arena();
  const jack = put(g, 'Jack Trades', 'forums', A, null);
  const duelist = traitChar('Duelist');
  const buddy = putId(g, duelist.id, 'forums', A);
  check(hasTrait(jack, 'Duelist'), 'Jack gains Duelist while you control a Duelist at his location');
  moveTo(g, buddy, 'docks');
  check(!hasTrait(jack, 'Duelist'), 'He loses it when they leave');
  const la = leader(g, A);
  attach(g, 'Syrneth Puzzle Box', la);
  check(hasTrait(la, 'Sorcerer'), 'Syrneth Puzzle Box: the equipped character gains Sorcerer');
}

section('Crabs in a Bucket: a City Action for the player behind on Renown');
{
  const g = arena();
  put(g, 'Crabs in a Bucket', 'docks', null);
  const la = leader(g, A); moveTo(g, la, 'docks');
  check(!hasAction(g, A, 'Crabs in a Bucket'), 'Not available when Alice is not behind');
  g.player(B)!.renown = 2;
  act(g, A, { kind: 'pass' }); act(g, B, { kind: 'pass' }); // (High Drama ends; check on a fresh turn instead)
}
{
  const g = arena();
  put(g, 'Crabs in a Bucket', 'docks', null);
  g.player(B)!.renown = 2;
  const la = leader(g, A); moveTo(g, la, 'docks');
  check(useAction(g, A, 'Crabs in a Bucket') === null, 'Behind on Renown: available');
  check(la.engaged && g.location('docks')!.controller === A, 'Engage the performer: claim the location');
}


section('Leaders: Yevgeni makes a non-character card cost 1 less, while paying');
{
  const g = arena(['Yevgeni']);
  const coat = inHand(g, 'Uppman\'s Jacket', A); cash(g, A, 3);
  const cost = costOf(g, coat, A);
  act(g, A, { kind: 'equip', performer: leader(g, A).uuid, target: coat.uuid });
  check(isReaction(g, A), 'Paying is an event: Alice is offered Yevgeni\'s Reaction');
  react(g, A, 'Yevgeni');
  if (cost > 1) check(prompt(g, A)?.title === `Pay ${cost - 1} wealth for Uppman's Jacket`, `The cost drops from ${cost} to ${cost - 1}`);
  else check(leader(g, A).attachments.includes(coat) && g.player(A)!.zones.hand.length === 3, `The cost drops from ${cost} to 0: equipped without paying`);
}

section('Leaders: Kaspar Dietrich parleys for +2');
{
  const g = arena(['Kaspar Dietrich']);
  const k = leader(g, A); moveTo(g, k, 'docks');
  put(g, 'Millstone Rhud', 'docks', null);
  cash(g, A, 6);
  const rec = g.viewFor(A).actions.find((a) => a.action.kind === 'recruit')!;
  act(g, A, rec.action);
  const parley = prompt(g, A)!.buttons.find((b) => b.id.startsWith('parley:'))!;
  check(parley.label.includes(`−${stat(k, 'influence') + 2}`), `Parley takes off his Influence + 2 (${parley.label})`);
}

section('Leaders: Odette\'s Musketeers intervene without engaging');
{
  const g = arena([undefined, "Odette Dubois d'Arrent"]);
  const la = leader(g, A), od = leader(g, B); moveTo(g, la, 'forums'); moveTo(g, od, 'forums');
  const musk = all.find((d) => d.type === 'character' && d.traits?.includes('Musketeer'))!;
  const m = putId(g, musk.id, 'forums', B);
  act(g, A, { kind: 'challenge', performer: la.uuid, target: od.uuid });
  respond(g, B, 'intervene', [m.uuid]);
  check(g.duel?.target === m && !m.engaged, `${m.def.name} intervenes and stays en garde`);
}

section('Leaders: Ekaterina makes opponents collect one fewer Renown from her location');
{
  const g = arena([undefined, 'Ekaterina Ilyanava']);
  const ek = leader(g, B); moveTo(g, ek, 'bazaar');
  g.location('bazaar')!.renown = 3; g.location('bazaar')!.controller = A;
  const before = g.player(A)!.renown;
  act(g, A, { kind: 'pass' }); act(g, B, { kind: 'pass' });
  check(g.player(A)!.renown === before + 2 && g.location('bazaar')!.renown === 1, 'Alice collects 2 of the 3; one stays');
}

section('Leaders: Soline el Gato reacts after ANY action resolves (including rulebook actions)');
{
  const g = arena([undefined, 'Soline el Gato']);
  const sol = leader(g, B); moveTo(g, sol, 'forums');
  const la = leader(g, A);
  act(g, A, { kind: 'move', performer: la.uuid, to: 'docks' });
  check(isReaction(g, B), "After Alice's Move, Bob may move Soline");
  react(g, B, 'Soline el Gato');
  respond(g, B, 'docks');
  check(g.whereIs(sol) === 'docks', 'Soline moves to an adjacent City location');
}

section('Leaders: Don Constanzo reveals a Red Hand Thug during setup');
{
  const g = new Game('A');
  g.addPlayer(A, 'Alice', deckOf('Don Constanzo Scarpa'));
  g.addPlayer(B, 'Bob', SAMPLE_DECKS[1]);
  const p = prompt(g, A);
  check(!!p?.title.includes('Red Hand Thug') || g.player(A)!.zones.hand.some((c) => hasTrait(c, 'Thug')), 'Setup: Alice is asked to reveal a Red Hand Thug from her deck');
  if (p?.title.includes('Red Hand Thug') && p.select?.uuids.length) {
    respond(g, A, 'ok', [p.select.uuids[0]]);
    check(g.player(A)!.zones.hand.some((c) => hasTrait(c, 'Thug') && hasTrait(c, 'Red Hand')), 'It goes into her hand');
  }
}

section('Schemes resolve themselves during Planning');
{
  const g = new Game('A');
  const deck = { ...SAMPLE_DECKS[0], approach: [...SAMPLE_DECKS[0].approach.filter((id) => ALL_CARDS.get(id)!.type === 'character'), idOf('Marooned')] };
  g.addPlayer(A, 'Alice', deck);
  g.addPlayer(B, 'Bob', { ...SAMPLE_DECKS[1], approach: [...SAMPLE_DECKS[1].approach.filter((id) => ALL_CARDS.get(id)!.type === 'character'), idOf('Midnight Shipment')] });
  for (const pid of [A, B]) {
    const p = prompt(g, pid)!;
    const ap = g.player(pid)!.zones.approachDeck;
    respond(g, pid, 'choose', [ap.find((c) => c.def.type === 'scheme')!.uuid, ap.find((c) => c.def.type === 'character')!.uuid]);
    void p;
  }
  // Risks in an opening hand may react to the musters (Manipulative): decline them.
  for (let i = 0; i < 10; i++) for (const pid of [A, B]) if (isReaction(g, pid)) react(g, pid, null);
  check(!g.prompts.some((p) => p.title.startsWith('Resolve your scheme')), 'No "Resolve your scheme" prompt for automated schemes');
  check(g.location('docks')!.renown === 2 && g.location('bazaar')!.renown === 2, 'Marooned and Midnight Shipment each add a Renown to The Docks and The Grand Bazaar');
  check(g.log.some((l) => /is added to The Docks\.$/.test(l.text)), 'Midnight Shipment adds a City Card to The Docks');
}

section('Schemes: Contempt and Hatred (Mercenaries −1 Influence; a pressure that wins ties)');
{
  const g = arena();
  const scheme = put(g, 'Contempt and Hatred', 'home', A);
  const astrid = put(g, 'Astrid de Martinez', 'docks', B, null);
  check(stat(astrid, 'influence') === Number(astrid.def.influence) - 1, 'All Mercenaries have −1 Influence');
  const la = leader(g, A); moveTo(g, la, 'docks'); setStat(la, 'influence', stat(astrid, 'influence') + 1);
  astrid.engaged = true; // (no Astrid bonus)
  const tie = putId(g, plainChar(), 'docks', B); setStat(tie, 'influence', 1);
  check(useAction(g, A, 'Contempt and Hatred') === null, 'Its City Action is available while the scheme is in your Home');
  check(g.location('docks')!.controller === A, 'Tied pressure still succeeds: Alice claims');
  void scheme;
}

section('Schemes: Parley Gone Wrong and Teeth of the Drachen restrict intervening');
{
  const g = arena();
  put(g, 'Teeth of the Drachen', 'home', B);
  const la = leader(g, A), lb = leader(g, B); moveTo(g, la, 'bazaar'); moveTo(g, lb, 'bazaar');
  putId(g, plainChar(), 'bazaar', B);
  act(g, A, { kind: 'challenge', performer: la.uuid, target: lb.uuid });
  check(!prompt(g, B)!.buttons.some((b) => b.id === 'intervene'), 'At an uncontrolled location: no Intervene');
}

section('Schemes: Meeting of the Minds adds +1 per Academic to a pressure');
{
  const g = arena();
  put(g, 'Meeting of the Minds', 'home', B);
  const acad = traitChar('Academic');
  const b1 = putId(g, acad.id, 'forums', B); setStat(b1, 'influence', 1);
  const la = leader(g, A); moveTo(g, la, 'forums'); setStat(la, 'influence', 2);
  act(g, A, { kind: 'claim', performer: la.uuid });
  check(isReaction(g, B), 'Bob may react when the pressure occurs');
  react(g, B, 'Meeting of the Minds');
  check(g.location('forums')!.controller === null, '1 + 1 (Academic) ties Alice\'s 2: the claim fails');
}


section('Characters: Red Hand Thugs pay with their own life (Buratino)');
{
  const g = arena();
  const bur = put(g, 'Buratino', 'docks', A);
  const foe = putId(g, plainChar(), 'docks', B);
  useAction(g, A, 'Buratino');
  respond(g, A, 'ok', [foe.uuid]);
  check(!g.whereIs(bur) && g.player(A)!.zones.discard.includes(bur), 'Cost: Buratino is destroyed (a Brute goes to the discard pile)');
  check(foe.wounds === 1, 'Effect: the target at his location is wounded');
}

section('Characters: granted abilities (Jean Urbain gives other Musketeers a Technique)');
{
  const g = arena();
  const jean = put(g, 'Jean Urbain', 'forums', A);
  const musk = traitChar('Musketeer');
  const m = putId(g, musk.id, 'forums', A);
  const { abilitiesOf } = await import('../src/server/engine/abilities.ts');
  check(abilitiesOf(m).some((a) => a.label.includes('Jean Urbain')), `${m.def.name} gains "Technique: +1 Riposte" while with Jean`);
  moveTo(g, m, 'docks');
  check(!abilitiesOf(m).some((a) => a.label.includes('Jean Urbain')), 'and loses it when apart');
  void jean;
}

section('Characters: Mourad cannot be targeted by Sorcerer abilities');
{
  const g = arena();
  const sib = put(g, 'Sibella Scarpa', 'bazaar', A);
  const mourad = put(g, 'Mourad', 'bazaar', B);
  check(!hasAction(g, A, 'Sibella Scarpa'), 'Sibella has no legal target: her Sorcerer Action is not offered');
  const other = putId(g, plainChar(), 'bazaar', B);
  useAction(g, A, 'Sibella Scarpa');
  check(!!prompt(g, A)?.select && !prompt(g, A)!.select!.uuids.includes(mourad.uuid) && prompt(g, A)!.select!.uuids.includes(other.uuid), 'With another target there, Mourad is not among the choices');
  void sib;
}

section('Characters: Henri Michelet protects his Musketeers from opponents\' moves');
{
  const g = arena();
  put(g, 'Henri Michelet', 'forums', B);
  const musk = traitChar('Musketeer');
  const m = putId(g, musk.id, 'forums', B);
  inHand(g, 'Come Hither', A); cash(g, A, 2);
  useAction(g, A, 'Come Hither');
  if (prompt(g, A)?.title.includes('performer')) respond(g, A, 'ok', [leader(g, A).uuid]);
  respond(g, A, 'ok', [m.uuid]);
  respond(g, A, 'pay', g.player(A)!.zones.hand.filter((c) => c.def.name !== 'Come Hither').map((c) => c.uuid));
  if (prompt(g, A)?.title.startsWith('Come Hither: move')) respond(g, A, prompt(g, A)!.buttons[0].id);
  check(g.whereIs(m) === 'forums', `${m.def.name} cannot be moved by Alice's Come Hither`);
}

section('Characters: Cirilo Naucriparos makes your Mercenaries Brutes');
{
  const g = arena();
  put(g, 'Cirilo Naucriparos', 'docks', A);
  const merc = put(g, 'Gustavo', 'docks', A, null);
  const { isBrute } = await import('../src/server/rules/stats.ts');
  check(isBrute(merc), 'Gustavo (recruited by Alice) gains Brute');
  merc.controller = B;
  check(!isBrute(merc), "Bob's Mercenaries don't");
}


// ─────────────────────────────────────────────────────────────
// Risks (December 2026): the engine pieces they needed, one scenario each.
// Invented vanilla characters keep the scenarios free of other card text.
let fakeN = 0;
const fake = (traits: string[], st: { r?: number; c?: number; f?: number; i?: number } = {}) => {
  const id = `test-char-${++fakeN}`;
  ALL_CARDS.set(id, { id, name: `Tester ${fakeN} (${traits.join(' ') || 'plain'})`, type: 'character', deck: 'approach', traits, text: '', resolve: st.r ?? 5, combat: st.c ?? 2, finesse: st.f ?? 2, influence: st.i ?? 2 });
  return id;
};
const pickPerformer = (g: G, pid: string, c: Card) => { if (prompt(g, pid)?.title.includes('choose your performer')) respond(g, pid, 'ok', [c.uuid]); };
const payAll = (g: G, pid: string, except: Card[] = []) => respond(g, pid, 'pay', g.player(pid)!.zones.hand.filter((c) => !except.includes(c)).map((c) => c.uuid));
const button = (g: G, pid: string, part: string) => prompt(g, pid)?.buttons.find((b) => b.label.includes(part));
const press = (g: G, pid: string, part: string) => { const b = button(g, pid, part); return b ? respond(g, pid, b.id) : `no button "${part}" (prompt: ${prompt(g, pid)?.title})`; };
/** Alice's x challenges Bob's y at a location; Bob accepts and plays `bobCard` (or gambles), then Alice is to play. */
const duelAt = (g: G, x: Card, y: Card, where: Where = 'forums') => {
  moveTo(g, x, where); moveTo(g, y, where);
  act(g, A, { kind: 'challenge', performer: x.uuid, target: y.uuid });
  respond(g, B, 'accept');
};

section('Maneuvers cost the card\'s wealth cost (rulebook p. 20); combat values stay free');
{
  const g = arena();
  const x = putId(g, fake([], { c: 2, r: 9 }), 'home', A), y = putId(g, fake([], { c: 2, r: 9 }), 'home', B);
  const pta = inHand(g, 'Press the Advantage', A);   // cost 2
  inHand(g, 'Come Hither', B);
  duelAt(g, x, y);
  respond(g, B, 'play', [g.player(B)!.zones.hand[0].uuid]); respond(g, B, 'resolve');
  respond(g, A, 'play', [pta.uuid]);
  check(!button(g, A, 'Maneuver: Press the Advantage'), 'With an empty hand the Maneuver is not offered (it costs 2)');
  check(g.duel?.played?.uuid === pta.uuid, 'But the card is played for its values all the same');
}
{
  const g = arena();
  const x = putId(g, fake([], { c: 2, r: 9 }), 'home', A), y = putId(g, fake([], { c: 2, r: 9 }), 'home', B);
  const pta = inHand(g, 'Press the Advantage', A); cash(g, A, 2);
  inHand(g, 'Come Hither', B);
  duelAt(g, x, y);
  respond(g, B, 'play', [g.player(B)!.zones.hand[0].uuid]); respond(g, B, 'resolve');
  respond(g, A, 'play', [pta.uuid]);
  check(press(g, A, 'Maneuver: Press the Advantage') === null, 'With two cards in hand it is offered');
  check(prompt(g, A)?.title.startsWith('Pay 2') === true, 'Using it asks Alice to pay 2');
  payAll(g, A);
  check(g.duel?.played?.thrust === 2 && y.engaged, '+1 Thrust and the adversary engages');
}

section('Ambitious: a Leader City Action with a choice of stat; then The Locker');
{
  const g = arena();
  const la = leader(g, A); moveTo(g, la, 'docks');
  g.location('forums')!.controller = B;
  const amb = inHand(g, 'Ambitious', A); cash(g, A, 1);
  check(useAction(g, A, 'Ambitious') === null, 'Offered: Alice controls fewer locations than Bob');
  payAll(g, A, [amb]);
  press(g, A, 'Influence');
  check(la.wounds === 1, 'Cost: her Leader is wounded');
  check(g.location('docks')!.controller === A, 'The pressure succeeds (nobody else there): she claims The Docks');
  check(g.player(A)!.zones.locker.includes(amb), 'Ambitious goes to The Locker');
}

section('Unsanctioned Duel: unrefusable, a threat to both at the start of round 1, cannot be cancelled');
{
  const g = arena();
  const x = putId(g, fake(['Duelist'], { c: 1, r: 9 }), 'forums', A), y = putId(g, fake([], { c: 1, r: 9 }), 'forums', B);
  const ud = inHand(g, 'Unsanctioned Duel', A);
  inHand(g, 'Night of Drinking', B); cash(g, B, 1);
  useAction(g, A, 'Unsanctioned Duel'); pickPerformer(g, A, x); respond(g, A, 'ok', [y.uuid]);
  if (isReaction(g, B)) react(g, B, 'Night of Drinking');
  if (prompt(g, B)?.title.startsWith('Pay')) payAll(g, B, []);
  check(x.engaged, 'Cost: the Duelist engages');
  const p = prompt(g, B);
  check(!!p && p.buttons.some((b) => b.id === 'accept') && !p.buttons.some((b) => b.id === 'refuse'), 'Bob cannot refuse, even after Night of Drinking');
  respond(g, B, 'accept');
  check(g.duel?.pools[y.uuid] === 2 && g.duel?.pools[x.uuid] === 1, 'Round 1 starts: 1 threat from the challenge + 1 on Bob\'s character, 1 on Alice\'s');
  check(g.limbo.includes(ud), 'Unsanctioned Duel stays aside until its challenge (and the duel) is over');
}

section('Strength of Ten: take two more actions');
{
  const g = arena();
  inHand(g, 'Strength of Ten', A);
  g.player(A)!.renown = 1;
  useAction(g, A, 'Strength of Ten');
  check(g.player(A)!.renown === 0, 'Spends a Renown');
  check(g.priority === A && g.awaitingTurn, 'Alice acts again');
  act(g, A, { kind: 'move', performer: leader(g, A).uuid, to: 'docks' });
  check(g.priority === A, '… and once more');
  act(g, A, { kind: 'move', performer: leader(g, A).uuid, to: 'forums' });
  check(g.priority === B, 'Then it is Bob\'s turn');
}

section('Bloody Entrance: another action, which the performer must perform');
{
  const g = arena();
  const sorc = putId(g, fake(['Sorcerer'], { r: 9 }), 'home', A);
  inHand(g, 'Bloody Entrance', A); cash(g, A, 1);
  useAction(g, A, 'Bloody Entrance'); pickPerformer(g, A, sorc); payAll(g, A);
  press(g, A, 'The Docks');
  check(g.whereIs(sorc) === 'docks' && sorc.wounds === 1, 'Wounded, moved to The Docks');
  const acts = g.viewFor(A).actions;
  check(g.priority === A && acts.length > 0 && acts.every((a) => !('performer' in a.action) || (a.action as { performer: string }).performer === sorc.uuid), 'Alice acts again, and only the Sorcerer may perform');
  check(!acts.some((a) => a.action.kind === 'pass'), 'Passing is not offered (the action must be performed)');
}

section('You Cheated!: the duel becomes a duel of Finesse (Restricted Hostilities follows)');
{
  const g = arena();
  const x = putId(g, fake(['Scoundrel'], { c: 1, f: 4, r: 9 }), 'home', A), y = putId(g, fake([], { c: 3, f: 1, r: 9 }), 'home', B);
  const yc = inHand(g, 'You Cheated!', A);
  inHand(g, 'Come Hither', B);
  duelAt(g, x, y);
  respond(g, B, 'play', [g.player(B)!.zones.hand[0].uuid]); respond(g, B, 'resolve'); // thrust 3 at Alice
  respond(g, A, 'play', [yc.uuid]);
  press(g, A, "Maneuver: You Cheated!");
  check(g.duel?.stat === 'finesse', 'Now a Finesse duel');
  respond(g, A, 'resolve');
  check(x.wounds === 1, "Alice's leftover threat is capped by Bob's Finesse (1), not his Combat (3)");
}

section("Mireli's Revision: replace the adversary's card with a free gamble");
{
  const g = arena();
  const x = putId(g, fake([], { r: 9 }), 'home', A), y = putId(g, fake([], { r: 9, f: 0 }), 'home', B);
  inHand(g, "Mireli's Revision", A); cash(g, A, 1);
  const ch = inHand(g, 'Come Hither', B);
  duelAt(g, x, y);
  respond(g, B, 'play', [ch.uuid]);
  check(isReaction(g, A), 'Alice may react to the announcement');
  react(g, A, "Mireli's Revision");
  if (prompt(g, A)?.title.startsWith('Pay')) payAll(g, A);
  check(g.player(B)!.zones.discard.includes(ch), 'Come Hither is discarded');
  if (prompt(g, B)?.title.startsWith('Gamble')) respond(g, B, 'ok', [prompt(g, B)!.select!.uuids[0]]);
  check(g.duel?.gambles[y.uuid] === 0 && g.duel?.gambled.length === 1, 'Bob gambled for free (Finesse 0, and the count stays 0)');
  check(!!g.duel?.played && g.duel.played.uuid !== ch.uuid, 'The gambled card is the one played');
}

section("I'm Done with You: +1 Parry for each other card in your dueling line");
{
  const g = arena();
  const x = putId(g, fake([], { r: 9 }), 'home', A), y = putId(g, fake([], { r: 9 }), 'home', B);
  const done = inHand(g, "I'm Done with You", A);
  inHand(g, 'Come Hither', B);
  g.player(A)!.zones.duelingLine.push(g.make(plainRisk, A), g.make(plainRisk, A));
  duelAt(g, x, y);
  respond(g, B, 'play', [g.player(B)!.zones.hand[0].uuid]); respond(g, B, 'resolve');
  respond(g, A, 'play', [done.uuid]);
  press(g, A, "Maneuver: I'm Done with You");
  check(g.duel?.played?.parry === 3, 'Parry 1 + 2 other cards = 3');
}

section('Heroic Intervention: an adjacent character moves in and intervenes');
{
  const g = arena();
  const x = putId(g, fake([], { r: 9 }), 'forums', A), y = putId(g, fake([], { r: 9 }), 'forums', B);
  const hero = putId(g, fake(['Hero'], { r: 9 }), 'docks', B);
  inHand(g, 'Heroic Intervention', B);  // cost 1, −1 for a Hero: free
  act(g, A, { kind: 'challenge', performer: x.uuid, target: y.uuid });
  check(isReaction(g, B), 'Bob may react to the challenge');
  react(g, B, 'Heroic Intervention'); pickPerformer(g, B, hero);
  check(g.whereIs(hero) === 'forums' && hero.engaged, 'His Hero engages (cost) and moves to The Forums (free for a Hero)');
  check(g.duel?.target === hero && g.duel.intervened, 'The Hero intervenes and accepts, with no question asked');
}

section('Objection!: a pressure that succeeds by 1 or less fails instead');
{
  const g = arena();
  const x = putId(g, fake([], { i: 3 }), 'docks', A); putId(g, fake([], { i: 2 }), 'docks', B);
  inHand(g, 'Objection!', B);
  act(g, A, { kind: 'claim', performer: x.uuid });
  check(isReaction(g, B), 'Bob may object (3 vs 2)');
  react(g, B, 'Objection!');
  check(g.location('docks')!.controller === null, 'The claim fails');
}

section('Indomitable Will: Alice cannot lose control while her performer stays; leaving makes it uncontrolled');
{
  const g = arena();
  const x = putId(g, fake([], { i: 1 }), 'docks', A); const y = putId(g, fake([], { i: 5 }), 'docks', B);
  inHand(g, 'Indomitable Will', A);
  useAction(g, A, 'Indomitable Will'); pickPerformer(g, A, x);
  check(g.location('docks')!.controller === A, 'Alice claims The Docks');
  act(g, B, { kind: 'claim', performer: y.uuid });
  check(g.location('docks')!.controller === A, "Bob's successful pressure cannot take it");
  act(g, A, { kind: 'move', performer: x.uuid, to: 'forums' });
  check(g.location('docks')!.controller === null, 'Her performer leaves: The Docks becomes uncontrolled');
}

section('A Heroic End: Final Strike only if the participant is destroyed that round');
{
  const g = arena();
  const x = putId(g, fake([], { r: 1, c: 1 }), 'home', A), y = putId(g, fake([], { r: 9, c: 3 }), 'home', B);
  const he = inHand(g, 'A Heroic End', A);
  inHand(g, 'Come Hither', B);
  duelAt(g, x, y);
  respond(g, B, 'play', [g.player(B)!.zones.hand[0].uuid]); respond(g, B, 'resolve'); // 3 threat at Alice's 1-Resolve character
  respond(g, A, 'play', [he.uuid]);
  press(g, A, 'Maneuver: A Heroic End');
  respond(g, A, 'resolve');
  check(!g.whereIs(x), "Alice's participant is destroyed");
  check((g.duel?.pools[y.uuid] ?? 0) >= 2 && g.duel?.lethal[x.uuid] === true, 'Final Strike: two threat on the adversary, with Lethal');
}

section("Fate's Silence: the equipped character's text box is blank");
{
  const g = arena(['Cesca del Rosso']);
  const la = leader(g, A); moveTo(g, la, 'bazaar');
  const odette = put(g, 'Ravenna Destine', 'bazaar', B);
  inHand(g, "Fate's Silence", A);
  useAction(g, A, "Fate's Silence"); pickPerformer(g, A, la); respond(g, A, 'ok', [odette.uuid]);
  check(odette.attachments.some((a) => a.def.name === "Fate's Silence"), 'Equipped to the opposing non-Leader');
  const { abilitiesOf } = await import('../src/server/engine/abilities.ts');
  check(abilitiesOf(odette).length === 0, 'She has no abilities while it is attached');
}

section('Unfortunate: equips itself to the adversary when your round ends');
{
  const g = arena();
  const x = putId(g, fake([], { r: 9 }), 'home', A), y = putId(g, fake([], { r: 9, f: 3 }), 'home', B);
  const un = inHand(g, 'Unfortunate', A);
  inHand(g, 'Come Hither', B);
  duelAt(g, x, y);
  respond(g, B, 'play', [g.player(B)!.zones.hand[0].uuid]); respond(g, B, 'resolve');
  respond(g, A, 'play', [un.uuid]); respond(g, A, 'resolve');
  check(y.attachments.includes(un) && stat(y, 'finesse') === 2, "Bob's character now carries Unfortunate: −1 Finesse");
}

section('Improvising: play a Risk from the opponent\'s discard pile, sink it; Improvising goes to The Locker');
{
  const g = arena();
  const imp = inHand(g, 'Improvising', A); cash(g, A, 2);
  const ch = g.make(idOf('Come Hither'), B); g.player(B)!.zones.discard.push(ch);
  const lb = leader(g, B);
  useAction(g, A, 'Improvising'); respond(g, A, 'ok', [ch.uuid]);
  pickPerformer(g, A, leader(g, A)); respond(g, A, 'ok', [lb.uuid]);
  payAll(g, A, [imp]);
  press(g, A, 'The');
  check(g.whereIs(lb) !== 'home', "Come Hither (Bob's card) moved Bob's Leader");
  check(g.player(B)!.zones.factionDeck.at(-1) === ch, 'It sinks to the bottom of Bob\'s deck');
  check(g.player(A)!.zones.locker.includes(imp), 'Improvising goes to The Locker');
}

section('Triage: cheaper when it targets a Hero or a Scoundrel');
{
  const g = arena();
  const hero = putId(g, fake(['Hero'], { r: 9 }), 'home', A); hero.wounds = 2;
  const plain = putId(g, fake([], { r: 9 }), 'home', A); plain.wounds = 2;
  const tri = inHand(g, 'Triage', A);
  check(useAction(g, A, 'Triage') === null, 'Offered with an empty hand (a Hero is a legal target: cost 0)');
  respond(g, A, 'ok', [plain.uuid]);
  check(plain.wounds === 2 && g.player(A)!.zones.hand.includes(tri), "Targeting a non-Hero costs 1, which Alice can't pay: nothing happens");
  useAction(g, A, 'Triage'); respond(g, A, 'ok', [hero.uuid]);
  check(hero.wounds === 1, 'Targeting the Hero is free: one wound healed');
}

section('Ussuran Intrigue: take one of the Renown being added elsewhere');
{
  const g = arena();
  const x = putId(g, fake([], { i: 3 }), 'docks', A);
  inHand(g, 'Ussuran Intrigue', A);
  const { addRenown } = await import('../src/server/engine/effects.ts');
  run(g, function* () { yield* addRenown(g, 'bazaar', 2, null); });
  check(isReaction(g, A), 'Alice may react to the Renown being added');
  react(g, A, 'Ussuran Intrigue'); pickPerformer(g, A, x);
  check(g.location('bazaar')!.renown === 1 && g.location('docks')!.renown === 1, 'One of the two goes to The Docks instead');
}

section('Porté Travel: Repeatable');
{
  const g = arena();
  const sorc = putId(g, fake(['Sorcerer'], { r: 9 }), 'docks', A);
  const a1 = putId(g, fake([], {}), 'home', A), a2 = putId(g, fake([], {}), 'forums', A);
  inHand(g, 'Porté Travel', A);
  useAction(g, A, 'Porté Travel'); pickPerformer(g, A, sorc); respond(g, A, 'ok', [a1.uuid]);
  check(g.whereIs(a1) === 'docks' && sorc.wounds === 1, 'First: wound the Sorcerer, bring a character');
  check(prompt(g, A)?.title.includes('repeat') === true, 'Alice may repeat it');
  respond(g, A, 'yes'); respond(g, A, 'ok', [a2.uuid]);
  check(g.whereIs(a2) === 'docks' && sorc.wounds === 2, 'Second time: costs paid again');
}

section('Broken-time: an additional combat card');
{
  const g = arena();
  const x = putId(g, fake(['Duelist'], { r: 9, f: 2 }), 'home', A), y = putId(g, fake([], { r: 9 }), 'home', B);
  const bt = inHand(g, 'Broken-time', A);
  inHand(g, 'Come Hither', B);
  const deck = g.player(A)!.zones.factionDeck;
  const top = g.make(idOf('Come Hither'), A); deck.unshift(top, g.make(plainRisk, A));
  duelAt(g, x, y);
  respond(g, B, 'play', [g.player(B)!.zones.hand[0].uuid]); respond(g, B, 'resolve');
  respond(g, A, 'play', [bt.uuid]);
  press(g, A, 'Maneuver: Broken-time');
  respond(g, A, 'ok', [top.uuid]);
  if (prompt(g, A)?.title.includes('use a Maneuver')) respond(g, A, 'no');
  check(g.player(A)!.zones.duelingLine.includes(top), 'Come Hither joins the dueling line');
  check(g.duel?.played?.thrust === 3, 'Its values are added (Thrust 0 + 3)');
}

section('Bravos: Thugs cannot be spent to pay for it');
{
  const g = arena(['Don Constanzo Scarpa']);
  const thugId = fake(['Thug'], {});
  g.player(A)!.zones.hand.push(g.make(thugId, A));
  inHand(g, 'Bravos', A);
  g.player(A)!.zones.discard.push(g.make(thugId, A));
  check(!hasAction(g, A, 'Bravos'), 'With only a Thug in hand, Bravos (cost 1) cannot be paid');
  cash(g, A, 1);
  check(hasAction(g, A, 'Bravos'), 'With another card, it can');
}


// ─────────────────────────────────────────────────────────────
// Attachments (December 2026).
section('Equip restrictions: "May only equip to your Duelist"');
{
  const g = arena();
  const duelist = putId(g, fake(['Duelist']), 'home', A), plain = putId(g, fake([]), 'home', A);
  const rap = inHand(g, 'Mastercrafted Rapier', A);
  const labels = g.viewFor(A).actions.filter((a) => a.card === rap.uuid).map((a) => a.label);
  check(labels.some((l) => l.includes(duelist.def.name)) && !labels.some((l) => l.includes(plain.def.name)), 'The Rapier is offered for the Duelist only');
}

section('Shackles: equipped to an opposing character with less Finesse; they cannot move');
{
  const g = arena();
  const mine = putId(g, fake([], { f: 3 }), 'docks', A), foe = putId(g, fake([], { f: 1 }), 'docks', B);
  const sh = inHand(g, 'Shackles', A);
  const eq = g.viewFor(A).actions.find((a) => a.card === sh.uuid && a.label.includes(foe.def.name));
  check(!!eq, "Shackles can be equipped to Bob's character");
  act(g, A, eq!.action);
  check(foe.attachments.includes(sh), 'Equipped');
  act(g, B, { kind: 'move', performer: foe.uuid, to: 'forums' });
  check(g.whereIs(foe) === 'docks', 'They cannot move');
  void mine;
}

section('Corpse Speak: Influence is set to 0');
{
  const g = arena();
  const s = putId(g, fake(['Sorcerer'], { i: 3 }), 'home', A);
  attach(g, 'Corpse Speak', s);
  check(stat(s, 'influence') === 0, 'Influence 3 becomes 0');
}

section('Unsavory Salve: destroyed when its character loses their Weapon');
{
  const g = arena();
  const c = putId(g, fake([]), 'docks', A);
  const knife = attach(g, 'Throwing Knife', c); const salve = attach(g, 'Unsavory Salve', c);
  const { destroy } = await import('../src/server/engine/effects.ts');
  run(g, function* () { yield* destroy(g, knife, null); });
  check(!c.attachments.includes(salve), 'No more Weapon: the Salve is destroyed too');
}

section('Mysta sinks instead of going to the discard pile; Eager Blade returns to The Grand Bazaar');
{
  const g = arena();
  const m = inHand(g, 'Mysta', A); g.discard(m);
  check(g.player(A)!.zones.factionDeck.at(-1) === m && !g.player(A)!.zones.discard.includes(m), 'Mysta is at the bottom of the deck');
  const e = inHand(g, 'Eager Blade', A); g.discard(e);
  check(g.location('bazaar')!.cards.includes(e) && e.controller === null, 'Eager Blade lies at The Grand Bazaar, available to equip');
}

section("Grandfather's Hammer: unequip it and play it as your combat card, with Lethal");
{
  const g = arena();
  const x = putId(g, fake([], { r: 9 }), 'home', A), y = putId(g, fake([], { r: 9, c: 1 }), 'home', B);
  const hammer = attach(g, "Grandfather's Hammer", x);
  inHand(g, 'Come Hither', B);
  duelAt(g, x, y);
  respond(g, B, 'play', [g.player(B)!.zones.hand[0].uuid]); respond(g, B, 'resolve');
  check(isReaction(g, A), 'Alice may react as her round begins');
  react(g, A, "Grandfather's Hammer");
  check(g.duel?.played?.uuid === hammer.uuid && g.duel.played.thrust === 5 && g.duel.played.lethal, 'The Hammer is her combat card: Thrust 5, Lethal');
  check(!x.attachments.includes(hammer), 'It is no longer equipped');
}

section('Gallegos Blade: reveal an additional card when gambling');
{
  const g = arena();
  const x = putId(g, fake([], { r: 9 }), 'home', A), y = putId(g, fake([], { r: 9, f: 2 }), 'home', B);
  attach(g, 'Gallegos Blade', y);
  duelAt(g, x, y);
  respond(g, B, 'gamble');
  check(prompt(g, B)?.title.startsWith('Gamble') === true && prompt(g, B)!.select!.uuids.length === 3, 'Bob reveals three cards');
}

section('Lodestone: opponents cannot move its character Home');
{
  const g = arena();
  const x = putId(g, fake([], { c: 3 }), 'forums', A), y = putId(g, fake([], { c: 1 }), 'forums', B);
  attach(g, 'Lodestone', y);
  inHand(g, 'Press the Advantage', A); cash(g, A, 2);
  useAction(g, A, 'Press the Advantage'); pickPerformer(g, A, x); respond(g, A, 'ok', [y.uuid]); payAll(g, A);
  check(y.engaged && g.whereIs(y) === 'forums', 'Engaged, but still at The Forums');
}

section('Cross of the Martyrs: an opponent targets the equipped character instead');
{
  const g = arena();
  const holder = putId(g, fake([], { r: 9 }), 'docks', B), friend = putId(g, fake([], {}), 'docks', B);
  attach(g, 'Cross of the Martyrs', holder);
  const ch = inHand(g, 'Come Hither', A); cash(g, A, 2);
  useAction(g, A, 'Come Hither'); pickPerformer(g, A, leader(g, A)); respond(g, A, 'ok', [friend.uuid]); payAll(g, A, [ch]);
  check(isReaction(g, B), 'Bob may react to the targeting');
  react(g, B, 'Cross of the Martyrs');
  press(g, A, 'The');
  check(g.whereIs(friend) === 'docks' && g.whereIs(holder) !== 'docks' && holder.wounds === 1, 'The Cross bearer is wounded and moved instead');
}

section("Harpoon: the adversary can't move for the rest of the duel");
{
  const g = arena();
  const x = putId(g, fake([], { r: 9, f: 3 }), 'home', A), y = putId(g, fake([], { r: 9 }), 'home', B);
  attach(g, 'Harpoon', x);
  inHand(g, 'Come Hither', B);
  const deck = g.player(A)!.zones.factionDeck; deck.unshift(g.make(idOf('Come Hither'), A), g.make(idOf('Come Hither'), A));
  duelAt(g, x, y);
  respond(g, B, 'play', [g.player(B)!.zones.hand[0].uuid]); respond(g, B, 'resolve');
  respond(g, A, 'gamble'); respond(g, A, 'ok', [prompt(g, A)!.select!.uuids[0]]);
  check(press(g, A, 'Technique: Harpoon') === null, 'The Gambling Technique is offered on a gambled card');
  const { cannot } = await import('../src/server/engine/modifiers.ts');
  check(cannot(g, 'move', y) && stat(y, 'finesse') === 1, 'Bob\'s character: −1 Finesse and cannot move');
}

section("Kaspar's Panzerhand cancels the adversary's Technique");
{
  const g = arena();
  const x = putId(g, fake([], { r: 9 }), 'home', A), y = putId(g, fake([], { r: 9 }), 'home', B);
  attach(g, "Kaspar's Panzerhand", x);
  attach(g, 'Langschwert', y);
  inHand(g, 'Come Hither', B);
  duelAt(g, x, y);
  respond(g, B, 'play', [g.player(B)!.zones.hand[0].uuid]);
  press(g, B, 'Technique: Langschwert');
  check(isReaction(g, A), 'Alice may react to the Technique');
  react(g, A, "Kaspar's Panzerhand");
  check(g.duel?.played?.thrust === 3, 'Cancelled: Come Hither keeps Thrust 3');
}


// ─────────────────────────────────────────────────────────────
// The rest of the cast (December 2026).
section('Makepeace Botwighte: attachments cost +1 for characters opposing him');
{
  const g = arena();
  put(g, 'Makepeace Botwighte', 'docks', B);
  const foe = putId(g, fake([]), 'docks', A), away = putId(g, fake([]), 'forums', A);
  const knife = inHand(g, 'Throwing Knife', A); // cost 0
  const labels = g.viewFor(A).actions.filter((a) => a.card === knife.uuid).map((a) => a.label);
  check(labels.some((l) => l.includes(foe.def.name) && l.includes('cost 1')) && labels.some((l) => l.includes(away.def.name) && l.includes('cost 0')), 'Cost 1 next to Makepeace, 0 elsewhere');
}

section('Servo Scarpa: challenges a character opposing your Red Hand next door, and moves there');
{
  const g = arena();
  const servo = put(g, 'Servo Scarpa', 'docks', A);
  putId(g, fake(['Red Hand']), 'forums', A);
  const foe = putId(g, fake([], { r: 9 }), 'forums', B);
  const ch = g.viewFor(A).actions.find((a) => a.action.kind === 'challenge' && (a.action as { target: string }).target === foe.uuid);
  check(!!ch, 'The Challenge action reaches The Forums');
  act(g, A, ch!.action);
  check(g.whereIs(servo) === 'forums' && g.duel?.challenger === servo, 'Servo moves there and challenges');
}

section('Wilhelm Dünst: Combat challenges only to Villains, Sorcerers and Monsters');
{
  const g = arena();
  put(g, 'Wilhelm Dünst', 'docks', A);
  const plain = putId(g, fake([]), 'docks', B), villain = putId(g, fake(['Villain']), 'docks', B);
  const targets = g.viewFor(A).actions.filter((a) => a.action.kind === 'challenge').map((a) => (a.action as { target: string }).target);
  check(targets.includes(villain.uuid) && !targets.includes(plain.uuid), 'The Villain may be challenged, the other character not');
}

section("Ved'ma: en garde again after a Sorcery from hand engaged her");
{
  const g = arena();
  const ved = put(g, "Ved'ma", 'docks', A);
  const tired = putId(g, fake([]), 'docks', A); tired.engaged = true;
  inHand(g, 'Voice of the Gods', A);
  useAction(g, A, 'Voice of the Gods'); pickPerformer(g, A, ved); respond(g, A, 'ok', [tired.uuid]);
  check(isReaction(g, A), "Ved'ma's Reaction is offered");
  react(g, A, "Ved'ma");
  check(!ved.engaged && !tired.engaged, 'Both are en garde');
}

section('Mōri Daichi: characters with greater Combat cannot refuse his challenges');
{
  const g = arena();
  const daichi = put(g, 'Mōri Daichi', 'docks', A);
  const big = putId(g, fake([], { c: 4, r: 9 }), 'docks', B);
  act(g, A, { kind: 'challenge', performer: daichi.uuid, target: big.uuid });
  check(!prompt(g, B)!.buttons.some((b) => b.id === 'refuse'), 'No Refuse button');
}

section('Vladislav Novikoff (SailsDB entry): must be the target while en garde; cannot challenge');
{
  const g = arena();
  const x = putId(g, fake([], { c: 3 }), 'docks', A);
  const v = put(g, 'Vladislav Novikoff', 'docks', B, null); const other = putId(g, fake([]), 'docks', B);
  const targets = g.viewFor(A).actions.filter((a) => a.action.kind === 'challenge').map((a) => (a.action as { target: string }).target);
  check(targets.includes(v.uuid) && !targets.includes(other.uuid), 'Only he may be challenged');
  v.engaged = true;
  const t2 = g.viewFor(A).actions.filter((a) => a.action.kind === 'challenge').map((a) => (a.action as { target: string }).target);
  check(t2.includes(other.uuid), 'Engaged: the others can be challenged again');
  void x;
}

section('Sigurd Ulfsen (SailsDB entry): intervenes even while engaged, takes the threat as wounds, the duel ends');
{
  const g = arena();
  const x = putId(g, fake([], { c: 2, r: 9 }), 'docks', A), y = putId(g, fake([], { r: 9 }), 'docks', B);
  const sig = put(g, 'Sigurd Ulfsen', 'docks', B, null); sig.engaged = true;
  act(g, A, { kind: 'challenge', performer: x.uuid, target: y.uuid });
  respond(g, B, 'intervene', [sig.uuid]);
  check(sig.wounds === 2 && g.duel === null, 'He takes 2 wounds and the duel is over');
}

section('Rena Klingenhalter: intervenes by engaging her Weapon, even while engaged');
{
  const g = arena();
  const x = putId(g, fake([], { r: 9 }), 'docks', A), y = putId(g, fake([], { r: 9 }), 'docks', B);
  const rena = put(g, 'Rena Klingenhalter', 'docks', B); rena.engaged = true;
  const sword = attach(g, 'Sabre', rena);
  act(g, A, { kind: 'challenge', performer: x.uuid, target: y.uuid });
  respond(g, B, 'intervene', [rena.uuid]);
  check(g.duel?.target === rena && sword.engaged, 'Rena intervenes; her Sabre engages');
  check(stat(rena, 'combat') === 3, '+1 Combat with a Weapon (2 + 1)');
}

section('Solomonia Saboruvya: +1 to Influence pressures next to The Forums');
{
  const g = arena();
  put(g, 'Solomonia Saboruvya', 'forums', A);
  const x = putId(g, fake([], { i: 2 }), 'docks', A); putId(g, fake([], { i: 3 }), 'docks', B);
  act(g, A, { kind: 'claim', performer: x.uuid });
  check(g.location('docks')!.controller === null, '2 + 1 = 3 vs 3: a tie still fails');
  const g2 = arena();
  put(g2, 'Solomonia Saboruvya', 'forums', A);
  const x2 = putId(g2, fake([], { i: 3 }), 'docks', A); putId(g2, fake([], { i: 3 }), 'docks', B);
  act(g2, A, { kind: 'claim', performer: x2.uuid });
  check(g2.location('docks')!.controller === A, '3 + 1 vs 3: the claim succeeds');
}

section('Térence Rois: Combat equal to Influence in a duel at The Grand Bazaar');
{
  const g = arena();
  const t = put(g, 'Térence Rois', 'bazaar', B);
  const x = putId(g, fake([], { r: 9 }), 'bazaar', A);
  check(stat(t, 'combat') === 0, 'Combat 0 outside a duel');
  act(g, A, { kind: 'challenge', performer: x.uuid, target: t.uuid });
  respond(g, B, 'accept');
  check(stat(t, 'combat') === stat(t, 'influence'), 'In the duel his Combat equals his Influence');
}

section("Siren's Scream: each player spends a Renown to it; it stays at Dusk while it holds Renown");
{
  const g = arena();
  g.player(A)!.renown = 2; g.player(B)!.renown = 1;
  const siren = put(g, "Siren's Scream", 'docks', null);
  run(g, function* () { yield* happen(g, { type: 'reveal', card: siren, location: 'docks' }, () => {}); });
  check(g.player(A)!.renown === 1 && g.player(B)!.renown === 0 && g.note(siren).renown === 2, 'Two Renown on the card');
  run(g, flow.game.bind(null, g, 'dusk') as never);
  for (let i = 0; i < 6; i++) for (const pid of [A, B]) { const p = prompt(g, pid); if (p) respond(g, pid, p.buttons.find((b) => b.primary)?.id ?? p.buttons[0].id, p.select ? p.select.uuids.slice(0, p.select.min) : []); }
  check(g.location('docks')!.cards.includes(siren), 'Still at The Docks after Dusk');
}

section('So It Begins: pressures here also add Combat');
{
  const g = arena();
  put(g, 'So It Begins', 'docks', null);
  const x = putId(g, fake([], { i: 1, c: 3 }), 'docks', A); putId(g, fake([], { i: 2, c: 0 }), 'docks', B);
  act(g, A, { kind: 'claim', performer: x.uuid });
  check(g.location('docks')!.controller === A, '1 + 3 vs 2 + 0: Alice claims');
}

section('Carmella Vanessa Salvaggi: once per Day, a challenge while engaged');
{
  const g = arena();
  const c = put(g, 'Carmella Vanessa Salvaggi', 'docks', A, null); c.engaged = true;
  const foe = putId(g, fake([], { r: 9 }), 'docks', B);
  const ch = () => g.viewFor(A).actions.find((a) => a.action.kind === 'challenge' && (a.action as { performer: string }).performer === c.uuid);
  check(!!ch(), 'Engaged, she may still challenge');
  act(g, A, ch()!.action);
  respond(g, B, 'refuse');
  check(!ch(), 'Not a second time today');
  void foe;
}

section('Lucas Martinez: "Doomed" goes to The Locker, "Damned" rises in his place');
{
  const g = arena();
  const doomed = g.make(idOf('Lucas Martinez - Doomed'), A);
  const { muster, destroy } = await import('../src/server/engine/effects.ts');
  run(g, function* () { yield* muster(g, doomed, A, 'docks', null); });
  check(g.player(A)!.zones.locker.some((c) => c.def.name === 'Lucas Martinez - Damned'), '"Damned" waits in The Locker');
  run(g, function* () { yield* destroy(g, doomed, null); });
  const damned = g.location('docks')!.cards.find((c) => c.def.name === 'Lucas Martinez - Damned');
  check(!!damned && damned.controller === A, '"Doomed" falls; "Damned" musters at The Docks');
}

section('Grand Merchant Anghos: one discarded attachment counts as Wealth');
{
  const g = arena();
  put(g, 'Grand Merchant Anghos', 'docks', A);
  const pta = inHand(g, 'Press the Advantage', A); // cost 2
  const knife = inHand(g, 'Throwing Knife', A);
  const x = putId(g, fake([], { c: 3 }), 'docks', A), foe = putId(g, fake([], { c: 1 }), 'docks', B);
  cash(g, A, 1);
  useAction(g, A, 'Press the Advantage'); pickPerformer(g, A, x); respond(g, A, 'ok', [foe.uuid]);
  check(isReaction(g, A), 'Anghos may react while Alice pays');
  react(g, A, 'Grand Merchant Anghos');
  check(respond(g, A, 'pay', [knife.uuid]) === null, 'The Throwing Knife alone pays the 2');
  check(g.player(A)!.zones.locker.includes(knife), 'It goes to The Locker, like a Wealth card');
  void pta;
}


section("Devil Jonah's Bones: gamble from the bottom of the deck; the rest sink to the top");
{
  const g = arena();
  const x = putId(g, fake([], { r: 9 }), 'home', A), y = putId(g, fake([], { r: 9, f: 2 }), 'home', B);
  attach(g, "Devil Jonah's Bones", y);
  duelAt(g, x, y);
  const deck = g.player(B)!.zones.factionDeck, bottom = deck.slice(-3).map((c) => c.uuid);
  respond(g, B, 'gamble');
  check(prompt(g, B)?.title.includes('reveal from the bottom') === true, 'Bob is asked: from the top or the bottom?');
  press(g, B, 'From the bottom');
  const shown = prompt(g, B)?.select?.uuids ?? [];
  check(shown.length === 3 && shown.every((u) => bottom.includes(u)), 'He reveals three cards, all from the bottom');
  respond(g, B, 'ok', [shown[0]]);
  check(deck.slice(0, 2).every((c) => shown.slice(1).includes(c.uuid)), 'The two he did not play sink to the top');
}

section('Forged for Battle: engage a Weapon or Armor when challenging or intervening, +1 Finesse for the action');
{
  const g = arena();
  put(g, 'Forged for Battle', 'home', A);
  const x = putId(g, fake([], { r: 9, f: 1 }), 'forums', A), y = putId(g, fake([], { r: 9 }), 'forums', B);
  const harpoon = attach(g, 'Harpoon', x);
  act(g, A, { kind: 'challenge', performer: x.uuid, target: y.uuid });
  check(react(g, A, 'Forged for Battle') === null, 'When Alice\'s character issues a challenge, she may use it');
  check(harpoon.engaged && stat(x, 'finesse') === 2, 'The Harpoon is engaged and the challenger has +1 Finesse');
  check(!isReaction(g, A) || !button(g, A, 'Forged for Battle'), 'Only once for this challenge');
  while (isReaction(g, A) || isReaction(g, B)) react(g, isReaction(g, A) ? A : B, null);
  respond(g, B, 'refuse');
  while (isReaction(g, A) || isReaction(g, B)) react(g, isReaction(g, A) ? A : B, null);
  check(stat(x, 'finesse') === 1, 'The bonus ends with the action');
}

section('Smuggling Run: opponents pay +1 to equip characters opposing your Scoundrel');
{
  const g = arena();
  put(g, 'Smuggling Run', 'home', B);
  putId(g, fake(['Scoundrel']), 'docks', B);
  const foe = putId(g, fake([]), 'docks', A), away = putId(g, fake([]), 'forums', A);
  const knife = inHand(g, 'Throwing Knife', A); // cost 0
  const labels = g.viewFor(A).actions.filter((a) => a.card === knife.uuid).map((a) => a.label);
  check(labels.some((l) => l.includes(foe.def.name) && l.includes('cost 1')) && labels.some((l) => l.includes(away.def.name) && l.includes('cost 0')), 'Cost 1 next to the Scoundrel, 0 elsewhere');
}

section('Suffer Not the Wicked: your wounded characters gain a Technique against Sorcerers');
{
  // Bob's scheme and characters: in round 1 the challenged character is the active participant.
  const g = arena();
  put(g, 'Suffer Not the Wicked', 'home', B);
  const hurt = putId(g, fake([], { r: 9 }), 'home', B), fine = putId(g, fake([], { r: 9 }), 'home', B);
  hurt.wounds = 1;
  const has = (c: Card) => abilitiesOfE(c).some((a) => a.label.includes('Suffer Not the Wicked'));
  check(has(hurt) && !has(fine), 'Only the wounded character has it');
  const ab = abilitiesOfE(hurt).find((a) => a.label.includes('Suffer Not the Wicked'))!;
  const witch = putId(g, fake(['Sorcerer'], { r: 9 }), 'home', A);
  duelAt(g, witch, hurt);
  check(canUse(g, newCtx(g, hurt, ab, B)), 'Usable against a Sorcerer');
  const g2 = arena();
  put(g2, 'Suffer Not the Wicked', 'home', B);
  const hurt2 = putId(g2, fake([], { r: 9 }), 'home', B); hurt2.wounds = 1;
  duelAt(g2, putId(g2, fake([], { r: 9 }), 'home', A), hurt2);
  check(!canUse(g2, newCtx(g2, hurt2, ab, B)), 'but not against anyone else');
}

console.log(failures ? `\n${failures} engine check(s) FAILED` : '\nAll engine checks passed');
process.exit(failures ? 1 : 0);
