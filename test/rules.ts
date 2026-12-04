export {}; // makes this file a module (needed for top-level await)
// Rules engine tests: drive the Game directly (no network) and check
// each rule against the rulebook, with exact numbers.
//   npm test
process.env.CARDS_FILE = '/nonexistent/cards.json'; // use the placeholder cards
const { Game } = await import('../src/server/Game.ts');
const { SAMPLE_DECKS } = await import('../src/server/cards.ts');
type G = InstanceType<typeof Game>;

let failures = 0;
const check = (ok: boolean, msg: string) => { console.log(`${ok ? '✔' : '✘'} ${msg}`); if (!ok) failures++; };
const section = (t: string) => console.log(`\n— ${t}`);

const A = 'alice', B = 'bob';
function newGame(): G {
  const g = new Game('Alice');
  g.addPlayer(A, 'Alice', SAMPLE_DECKS[0]);
  g.addPlayer(B, 'Bob', SAMPLE_DECKS[1]);
  return g;
}
const respond = (g: G, pid: string, choice: string, uuids: string[] = []) => {
  const p = g.promptFor(pid);
  if (!p) return `no prompt for ${pid}`;
  return g.handleAction(pid, { type: 'respond', promptId: p.id, choice, uuids });
};
const act = (g: G, pid: string, action: any) => g.handleAction(pid, { type: 'act', action });
const P = (g: G, id: string) => g.player(id)!;
const leader = (g: G, id: string) => g.leaderOf(id)!;
/** Choose the scheme with the given initiative index and the first character. */
function chooseApproach(g: G, id: string, schemeIndex = 0) {
  const ad = P(g, id).zones.approachDeck;
  const scheme = ad.filter((c) => c.def.type === 'scheme')[schemeIndex];
  const char = ad.find((c) => c.def.type === 'character')!;
  return respond(g, id, 'choose', [scheme.uuid, char.uuid]);
}
/** Play through Planning: A picks a higher-Initiative scheme so A goes first. */
function planToHighDrama(g: G) {
  chooseApproach(g, A, 4); // Initiative 9, Panache +0
  chooseApproach(g, B, 0); // Initiative 1, Panache −1
  respond(g, A, 'done');   // A resolves scheme first
  respond(g, B, 'done');
}

// ─────────────────────────────────────────────────────────────
section('Setup and Dawn');
let g = newGame();
check(g.day === 1 && g.phase === 'planning', 'Dawn ran automatically; now Planning of Day 1');
check(g.locations.every((l) => l.cards.length === 1), 'Dawn put one City card on each location');
check(g.firstPlayer === null, 'Nobody holds the First Player Token before the first Planning');
check(!!g.promptFor(A)?.select && !!g.promptFor(B)?.select, 'Both players are asked to choose their approach at the same time');

section('Planning');
const ad = P(g, A).zones.approachDeck;
const twoSchemes = ad.filter((c) => c.def.type === 'scheme').slice(0, 2).map((c) => c.uuid);
check(respond(g, A, 'choose', twoSchemes) === 'Pick exactly one scheme and one character', 'Two schemes are refused');
chooseApproach(g, A, 4);
const bView = g.viewFor(B);
const aliceHome = bView.players.find((p) => p.id === A)!.zones.home;
check(aliceHome.filter((c) => !c.def).length === 2, "Bob sees Alice's choice only as two facedown cards");
check(g.phase === 'planning' && !!g.promptFor(B), 'Still waiting for Bob');
chooseApproach(g, B, 0);
check(g.firstPlayer === A, 'Higher Initiative (9 vs 1) takes the First Player Token');
check(g.promptFor(A)?.title.startsWith('Resolve your scheme') === true && !g.promptFor(B), 'First Player resolves their scheme first');
respond(g, A, 'done');
check(g.promptFor(B)?.title.startsWith('Resolve your scheme') === true, 'Then the next player');
respond(g, B, 'done');
check(P(g, A).zones.hand.length === 5, 'Alice draws Panache 5 (+0 from her scheme)');
check(P(g, B).zones.hand.length === 4, 'Bob draws Panache 5 −1 from his scheme = 4');
check(g.phase === 'highDrama' && g.priority === A, 'High Drama starts with the First Player');
check(g.charactersOf(A).length === 2, 'Alice mustered her character: Leader + 1 at Home');

section('High Drama: turns, move, claim');
check(act(g, B, { kind: 'pass' }) === "It's not your turn", "Bob can't act on Alice's turn");
const la = leader(g, A), lb = leader(g, B);
check(act(g, A, { kind: 'move', performer: la.uuid, to: 'forums' }) === null && !la.engaged, 'Moving from Home does not engage');
check(g.priority === B, 'Priority passes to Bob after one action');
check(g.viewFor(A).actions.length === 0, 'Alice has no actions on Bob\'s turn');
act(g, B, { kind: 'move', performer: lb.uuid, to: 'forums' });
check(act(g, A, { kind: 'move', performer: la.uuid, to: 'bazaar' }) === null && la.engaged, 'Moving between City locations engages (Forums → Bazaar)');
check(act(g, B, { kind: 'move', performer: lb.uuid, to: 'docks' }) === null && lb.engaged, 'Forums → Docks is adjacent');
// Alice's engaged leader can't move; her other character can go Home → Bazaar.
const aChar = g.charactersOf(A).find((c) => c.def.type === 'character')!;
check(!g.viewFor(A).actions.some((x) => x.action.kind === 'move' && (x.action as any).performer === la.uuid), 'Engaged characters cannot Move');
act(g, A, { kind: 'move', performer: aChar.uuid, to: 'bazaar' });
const bazaar = g.location('bazaar')!;
// Bob: Docks and Bazaar are not adjacent
check(act(g, B, { kind: 'move', performer: lb.uuid, to: 'bazaar' }) !== null, 'Docks → Bazaar is not adjacent (and engaged anyway): refused');
act(g, B, { kind: 'pass' });
const infA = 2 + Number(aChar.def.influence);
check(act(g, A, { kind: 'claim', performer: aChar.uuid }) === null && bazaar.controller === A, `Claim succeeds: Influence ${infA} vs 0`);
check(aChar.engaged, 'Claiming engages the performer');

section('Claim ties fail');
const g2 = newGame(); planToHighDrama(g2);
const l2a = leader(g2, A), l2b = leader(g2, B);
act(g2, A, { kind: 'move', performer: l2a.uuid, to: 'forums' });
act(g2, B, { kind: 'move', performer: l2b.uuid, to: 'forums' });
act(g2, A, { kind: 'claim', performer: l2a.uuid });
check(g2.location('forums')!.controller === null && l2a.engaged, 'Influence 2 vs 2: the claim fails, performer stays engaged');

section('Challenge: refuse');
const before = l2a.wounds;
check(act(g2, B, { kind: 'challenge', performer: l2b.uuid, target: l2a.uuid }) === null && l2b.engaged, 'Challenge engages the challenger');
check(g2.promptFor(A)?.buttons.some((b) => b.id === 'refuse') === true, 'The target\'s controller is asked to accept or refuse');
check(g2.viewFor(B).waitingOn?.includes('answer the challenge') === true, 'Bob sees he is waiting for Alice');
respond(g2, A, 'refuse');
check(l2a.wounds === before + 3, 'Refusing: wounds equal to the challenger\'s Combat (3)');
check(g2.duel === null && g2.priority === A, 'No duel; priority passes to Alice');

section('Duel arithmetic (Riposte → Parry → Thrust, Restricted Hostilities)');
const g3 = newGame(); planToHighDrama(g3);
const c = leader(g3, A), t = leader(g3, B); // Combat 3 each, Resolve 5
const forums = g3.location('forums')!;
g3.relocate(c, forums.cards); g3.relocate(t, forums.cards);
// Give both players known hands.
const mk = (id: string, r: number, p: number, th: number, owner: string) => {
  const card = g3.make(`${owner === A ? 'cas' : 'vod'}-fc-1`, owner);
  card.def = { ...card.def, id, name: id, riposte: r, parry: p, thrust: th };
  return card;
};
P(g3, A).zones.hand = [mk('A-card', 0, 3, 1, A)];
P(g3, B).zones.hand = [mk('B-card', 1, 1, 2, B)];
act(g3, A, { kind: 'challenge', performer: c.uuid, target: t.uuid });
respond(g3, B, 'accept');
check(g3.duel!.pools[t.uuid] === 3 && g3.duel!.active === t, 'Accepting: target starts with threat 3 and goes first');
check(respond(g3, B, 'skip') !== null, 'Round 1 requires a card');
respond(g3, B, 'play', [P(g3, B).zones.hand[0].uuid]);
check(g3.duel!.stage === 'resolve', 'Bob sees the card values and may adjust them');
respond(g3, B, 'resolve');
// Bob: pool 3 → riposte 1 (→ Alice 1), parry 1 (pool 1), thrust 2 (Alice 3). Bob takes 1 wound.
check(t.wounds === 1, 'Bob: riposte 1, parry 1 → 1 threat left → 1 wound');
check(g3.duel!.pools[c.uuid] === 3, 'Alice now has 1 (riposte) + 2 (thrust) = 3 threat');
respond(g3, A, 'play', [P(g3, A).zones.hand[0].uuid]);
respond(g3, A, 'resolve');
check(c.wounds === 0 && g3.duel!.pools[t.uuid] === 1, 'Alice parries 3 (no wounds), thrusts 1 at Bob');
// Round 3: Bob has 1 threat; give him nothing playable and lower Alice's Combat to test the cap.
c.mods.combat = -2; // Combat 1
g3.duel!.pools[t.uuid] = 3;
respond(g3, B, 'skip');
check(t.wounds === 2, 'Restricted Hostilities: 3 threat but Alice has Combat 1 → only 1 wound');
check(g3.duel === null, 'No threat left: the duel ends');
check(P(g3, A).zones.duelingLine.length === 0 && P(g3, A).zones.discard.some((x) => x.def.name === 'A-card'), 'Dueling line goes to the discard pile');
check(g3.priority === B, 'After the duel, priority passes to the next player');

section('Gambling');
const g4 = newGame(); planToHighDrama(g4);
const c4 = leader(g4, A), t4 = leader(g4, B);
g4.relocate(c4, g4.location('docks')!.cards); g4.relocate(t4, g4.location('docks')!.cards);
P(g4, B).zones.hand = [];
act(g4, A, { kind: 'challenge', performer: c4.uuid, target: t4.uuid });
respond(g4, B, 'accept');
const deck = P(g4, B).zones.factionDeck;
const [top1, top2] = [deck[0], deck[1]];
respond(g4, B, 'gamble');
const gp = g4.promptFor(B)!;
check(gp.reveal?.length === 2 && gp.reveal[0].uuid === top1.uuid, 'Gamble reveals the top two cards');
respond(g4, B, 'ok', [top1.uuid]);
check(deck[deck.length - 1] === top2, 'The other card sinks to the bottom of the deck');
check(top1.engaged && P(g4, B).zones.duelingLine.includes(top1), 'The gambled card enters the dueling line engaged');
check(g4.duel!.gambles[t4.uuid] === 1, 'Gambles are counted (limit = Finesse 2)');

section('Paying costs, Wealth, Parley, Recruit');
const g5 = newGame(); planToHighDrama(g5);
const l5 = leader(g5, A);
const docks = g5.location('docks')!;
const merc = g5.make('city-merc-3', null); // cost 4, Negotiable
docks.cards = [merc];
act(g5, A, { kind: 'move', performer: l5.uuid, to: 'docks' });
act(g5, B, { kind: 'pass' });
const hand = P(g5, A).zones.hand;
const wealthCard = g5.make('cas-fc-0', A); // has the Wealth keyword
hand.splice(0, hand.length, wealthCard, g5.make('cas-fc-1', A), g5.make('cas-fc-2', A), g5.make('cas-fc-3', A));
check(act(g5, A, { kind: 'recruit', target: merc.uuid }) === null && g5.promptFor(A)?.title.startsWith('Pay 4') === true, 'Recruiting asks for payment (cost 4)');
check(g5.promptFor(A)!.buttons.some((b) => b.id.startsWith('parley:')), 'Negotiable: a Parley option appears');
respond(g5, A, `parley:${l5.uuid}`);
check(l5.engaged && g5.promptFor(A)?.title.startsWith('Pay 2') === true, 'Parley engages the Leader and reduces the cost by Influence 2');
check(respond(g5, A, 'pay', [hand[1].uuid]) !== null, 'Paying 1 for a cost of 2 is refused');
check(respond(g5, A, 'pay', [wealthCard.uuid, hand[1].uuid]) !== null, 'Selecting more cards than needed is refused');
respond(g5, A, 'pay', [wealthCard.uuid]);
check(merc.controller === A && !merc.engaged && docks.cards.includes(merc), 'Mercenary joins Alice, en garde, at The Docks');
check(P(g5, A).zones.locker.includes(wealthCard), 'A Wealth card counts 2 and goes to The Locker');
check(g5.priority === B, 'Recruiting used Alice\'s action');

section('Cancel a payment');
const r = g5.make('vod-fc-4', B); // attachment, cost 1
P(g5, B).zones.hand.push(r);
act(g5, B, { kind: 'equip', performer: leader(g5, B).uuid, target: r.uuid });
respond(g5, B, 'cancel');
check(g5.priority === B && P(g5, B).zones.hand.includes(r) && leader(g5, B).attachments.length === 0, 'Cancel: nothing happens, still Bob\'s turn');

section('Equip and slots');
const g6 = newGame(); planToHighDrama(g6);
const l6 = leader(g6, A);
const blade1 = g6.make('cas-fc-4', A), blade2 = g6.make('cas-fc-8', A); // Weapons, cost 1 and 2
P(g6, A).zones.hand = [blade1, blade2, g6.make('cas-fc-1', A), g6.make('cas-fc-2', A), g6.make('cas-fc-3', A)];
act(g6, A, { kind: 'equip', performer: l6.uuid, target: blade1.uuid });
respond(g6, A, 'pay', [P(g6, A).zones.hand[2].uuid]);
check(l6.attachments.includes(blade1), 'Attachment equipped');
check(g6.viewFor(A).players[0].zones.home.find((x) => x.uuid === l6.uuid)!.stats!.combat === 4, 'Its +1 Combat counts: Combat 4');
act(g6, B, { kind: 'pass' });
act(g6, A, { kind: 'equip', performer: l6.uuid, target: blade2.uuid });
respond(g6, A, 'pay', P(g6, A).zones.hand.filter((x) => x !== blade2).slice(0, 2).map((x) => x.uuid));
check(l6.attachments.length === 1 && l6.attachments[0] === blade2, 'Only one Weapon: the old one is destroyed');

section('Offhand and printed modifiers (Croc de Lion bug)');
const { num, slotOf } = await import('../src/server/rules/stats.ts');
check(num('*+1') === 1 && num('+1') === 1 && num('-') === 0 && num('-1') === -1 && num(3) === 3, 'Stats: "*+1" counts as +1, "-" as 0');
const gO = newGame(); planToHighDrama(gO);
const lO = leader(gO, A);
const sword = gO.make('cas-fc-4', A); // a Weapon
const croc = gO.make('cas-fc-8', A);
croc.def = { ...croc.def, name: 'Croc de Lion', cost: 0, traits: ['Weapon', 'Melee', 'Dagger', 'Unique'], finesse: '+1', combat: '-',
  text: 'Offhand <i>(Offhand attachments do not count against the limit of one Armor and one Weapon per character.)</i>' };
const dagger2 = gO.make('cas-fc-12', A);
dagger2.def = { ...croc.def, id: 'x2', name: 'Second Offhand', cost: 0 };
check(slotOf(croc.def) === 'Offhand' && slotOf(sword.def) === 'Weapon', 'Offhand weapons use their own slot');
P(gO, A).zones.hand = [sword, croc, dagger2, gO.make('cas-fc-1', A), gO.make('cas-fc-2', A)];
act(gO, A, { kind: 'equip', performer: lO.uuid, target: sword.uuid });
if (gO.promptFor(A)) respond(gO, A, 'pay', [P(gO, A).zones.hand.find((c) => c !== croc && c !== dagger2 && c !== sword)!.uuid]);
act(gO, B, { kind: 'pass' });
act(gO, A, { kind: 'equip', performer: lO.uuid, target: croc.uuid });
check(lO.attachments.includes(sword) && lO.attachments.includes(croc), 'A Weapon and an Offhand Weapon coexist');
check(gO.viewFor(A).players[0].zones.home.find((x) => x.uuid === lO.uuid)!.stats!.finesse === 3, 'Croc de Lion\'s +1 Finesse counts (2 → 3): one more gamble');
act(gO, B, { kind: 'pass' });
act(gO, A, { kind: 'equip', performer: lO.uuid, target: dagger2.uuid });
check(lO.attachments.includes(sword) && lO.attachments.includes(dagger2) && !lO.attachments.includes(croc), 'Only one Offhand: the old one is destroyed, the Weapon stays');

section('Crew Cap');
const g7 = newGame(); planToHighDrama(g7);
for (let i = 0; i < 3; i++) P(g7, A).zones.home.push(g7.make(`cas-char-${i}`, A)); // Crew now 5
const l7 = leader(g7, A);
const free = g7.make('city-merc-0', null); // cost 1
g7.location('docks')!.cards = [free];
act(g7, A, { kind: 'move', performer: l7.uuid, to: 'docks' });
act(g7, B, { kind: 'pass' });
act(g7, A, { kind: 'recruit', target: free.uuid });
respond(g7, A, 'pay', [P(g7, A).zones.hand[0].uuid]);
check(g7.promptFor(A)?.title.startsWith('Crew Cap 5: send 1') === true, 'Crew of 6 > Crew Cap 5: asked to send one to The Locker');
respond(g7, A, 'ok', [free.uuid]);
check(P(g7, A).zones.locker.includes(free) || g7.cityDiscard.includes(free), 'Chosen character leaves play');

section('Passing, Plunder, Dusk');
const g8 = newGame(); planToHighDrama(g8);
const l8 = leader(g8, A);
act(g8, A, { kind: 'move', performer: l8.uuid, to: 'forums' });
act(g8, B, { kind: 'pass' });
act(g8, A, { kind: 'claim', performer: l8.uuid });
g8.location('forums')!.renown = 2;
act(g8, B, { kind: 'pass' });
check(g8.phase === 'highDrama', 'One pass is not enough');
act(g8, A, { kind: 'pass' });
check(g8.phase === 'plunder', 'Both pass in a row: Plunder');
check(P(g8, A).renown === 2 && g8.location('forums')!.renown === 0, 'Alice takes the 2 Renown from The Forums she controls');
respond(g8, A, 'ok'); respond(g8, B, 'ok');
check(g8.phase === 'dusk' || g8.day === 2, 'Then Dusk');
const handA = P(g8, A).zones.hand.length;
if (g8.promptFor(A)) { respond(g8, A, 'ok', P(g8, A).zones.hand.slice(0, handA - 5).map((x) => x.uuid)); }
if (g8.promptFor(B)) { const h = P(g8, B).zones.hand; respond(g8, B, 'ok', h.slice(0, h.length - 5).map((x) => x.uuid)); }
check(g8.day === 2 && g8.phase === 'planning', 'Day 2 begins (Dawn ran, now Planning)');
check(g8.locations.every((l) => l.controller === null), 'Locations are uncontrolled again');
check(P(g8, A).zones.home.some((x) => x === l8) && !l8.engaged, 'Leader back Home en garde');
check(P(g8, A).zones.locker.some((x) => x.def.type === 'scheme'), "Yesterday's scheme is in The Locker");
check(P(g8, A).zones.hand.length <= 5, 'Hand discarded down to Panache 5');

section('Victory conditions');
const g9 = newGame(); planToHighDrama(g9);
for (const l of g9.locations) l.controller = A;
act(g9, A, { kind: 'pass' }); act(g9, B, { kind: 'pass' });
check(g9.winner === A && g9.phase === 'finished', 'Dominance: control all three core locations at Plunder');

const g10 = newGame(); planToHighDrama(g10);
P(g10, B).renown = 7;
act(g10, A, { kind: 'pass' }); act(g10, B, { kind: 'pass' });
respond(g10, A, 'ok'); respond(g10, B, 'ok');
check(g10.winner === B, 'Economic: 7 Renown at Plunder');

const g11 = newGame(); planToHighDrama(g11);
g11.wound(leader(g11, B), 5, 'test');
check(g11.winner === A, 'Assassination: the only Leader left standing');

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll rules checks passed');
process.exit(failures ? 1 : 0);
