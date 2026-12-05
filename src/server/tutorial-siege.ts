// ─────────────────────────────────────────────────────────────
// The City Under Siege tutorial: a guided first Day of the solo mode.
//
// It reuses the guide of tutorial.ts (class Tutorial, kind 'siege'): a
// list of steps that explain something ("Next") or ask for one action.
// What's different from the first tutorial:
//
//  • NO BOT. The Raiders are driven by the Siege deck (siege.ts). To make
//    the lesson the same every time, the Siege deck is stacked: the three
//    cards Dawn deals and the card Reis's Forced flags are fixed here, and
//    each action step puts the Siege cards its Raid needs on top of the
//    deck when it begins (Step.stack). Below them the deck is shuffled.
//
//  • THE LEARNER plays Kaspar Dietrich with the first tutorial's deck,
//    at the easiest difficulty (Squall: Captain Reis, Scarlet Reaper).
//
// The script of Day 1:
//   Dawn      Reavers at The Docks (with Reis), Walk the Plank at The Forums,
//             Julius Caligari at The Grand Bazaar.
//   Planning  Suffer Not the Wicked + Terrell Brandt. Reis's Forced flags
//             The Forums (Kolbjorn Wyrm's flag): she moves there, and Renown
//             goes to The Forums and The Docks.
//   Action 1  Terrell → The Grand Bazaar. Raid: Reavers' Raid makes Julius
//             (the only Raider opposing you) challenge Terrell. Julius gambles
//             once (Finesse 1), then takes the threat and is destroyed.
//   Action 2  Terrell claims The Grand Bazaar. Raid: Jemy's Raid adds a Siege
//             card at Reis's location: Cutthroats.
//   Action 3  Kaspar → The Docks. Raid: Mary Galloway's Raid targets Kaspar:
//             engage or take a wound (the lesson: take the wound).
//   Action 4  Kaspar challenges Reavers. They accept and gamble twice
//             (Finesse 2), then are destroyed (Brute Squad: discard pile).
//             Raid: Blood Moon: you discard a card.
//   Pass      Raid: Dread: Cutthroats pressures The Forums and the Raiders
//             collect a Renown. Pass again: the Day ends.
//   Plunder, Dusk: explained, then the guide steps aside.
// ─────────────────────────────────────────────────────────────
import type { Game } from './Game.ts';
import type { Step, Tutorial } from './tutorial.ts';
import { at, n, prompted, roundText, tutorialSetup } from './tutorial.ts';
import { SIEGE, siegeCityDeck } from './cards.ts';
import type { DeckList, HDAction } from '../shared/types.ts';

function shuffled<T>(xs: T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** Everything a City Under Siege tutorial is created with (difficulty 1, Squall). */
export function siegeTutorialSetup(): { learner: DeckList; raiders: DeckList; cityDeck: string[] } {
  if (!SIEGE) throw new Error('The Siege cards are missing (data/siege.json)');
  const { learner } = tutorialSetup();
  // Dawn deals the first three (The Docks, The Forums, The Grand Bazaar); Reis's Forced flags the fourth.
  const top = ['siege-reavers', 'siege-walk-the-plank', 'siege-julius', 'siege-kolbjorn'];
  const rest = Object.values(SIEGE.crews).flat();
  for (const id of top) rest.splice(rest.indexOf(id), 1);
  const raiders: DeckList = { name: 'City Under Siege · tutorial', leader: SIEGE.reis['Scarlet Reaper'], approach: [], faction: [...top, ...shuffled(rest)] };
  return { learner: { ...learner, name: 'Kaspar Dietrich · City Under Siege tutorial' }, raiders, cityDeck: shuffled(siegeCityDeck()) };
}

// ── Small helpers ────────────────────────────────────────────

const R = (g: Game, t: Tutorial) => g.player(t.bot)!;
const reis = (g: Game, t: Tutorial) => g.leaderOf(t.bot);
const raidLine = (g: Game) => ([...g.log].reverse().find((l) => l.text.startsWith('⚔ Raid:'))?.text.replace('⚔ Raid: ', '') ?? '').replace(/\.$/, '');
/** A Raiders' card by name, the one on the table first (several Siege cards come in copies: Reavers ×3…). */
const raider = (g: Game, t: Tutorial, name: string) =>
  g.locations.flatMap((l) => l.cards).find((c) => c.def.name === name && c.owner === t.bot) ?? t.them(g, name);
const isAct = (a: HDAction, kind: string, performer?: string, extra: (a: any) => boolean = () => true) =>
  a.kind === kind && (!performer || (a as any).performer === performer) && extra(a);
const duelRound = (p: { title: string }) => p.title.startsWith('Duel round');

// ── The steps ────────────────────────────────────────────────

export const SIEGE_STEPS: Step[] = [
  {
    title: 'City Under Siege',
    next: "Let's go",
    text: 'This is the <b>solo mode</b> from <i>Blood &amp; Salt</i>. Captain Reis, the Scarlet Reaper, and her pirate crew are raiding Five Sails, '
      + 'and you must hold the City until they give up.<br><br>'
      + 'Nobody plays the Raiders: the <b>Siege deck</b> does. After each of your actions, its top card is turned over and the Raiders do what it says. '
      + 'This guide plays the first Day with you. It uses the easiest difficulty, <b>Squall</b>. You lead Kaspar Dietrich (Eisen), as in the first tutorial.',
    glow: () => ['ui:plaque-opp'],
  },
  {
    title: 'Who wins',
    next: 'Next',
    text: '<b>You</b> win as in a normal game: 7 Renown ★ at Plunder (Economic), all three locations at Plunder (Dominance), '
      + 'or <b>destroy Captain Reis</b> (Assassination).<br><br>'
      + '<b>The Raiders</b> win if, at Plunder, they have 7 Renown or more and at least as much as you (<b>Pillage</b>: ties go to them), '
      + 'or if <b>no location is controlled</b> (<b>Blockade</b>). They win at once if <b>your Leader is destroyed</b> (<b>Execution</b>), '
      + 'and if nobody has won at the end of Day 5 (<b>Undaunted</b>).<br><br>'
      + 'So each Day: control at least one location, keep Kaspar alive, and race them to 7.',
    glow: () => ['ui:plaque-me', 'ui:plaque-opp'],
  },
  {
    title: 'The Raiders',
    next: 'Next',
    text: (g, t) => {
      const r = reis(g, t);
      return 'The Raiders sit across from you. They have <b>no hand</b>, no Approach Deck and <b>no Home</b>: they live in the City. '
        + 'Their deck is the <b>Siege deck</b> (30 cards), and their discard pile is next to it.<br><br>'
        + `<b>Captain Reis</b> is their Leader. She starts at The Docks: Resolve ${r ? r.def.resolve : 12}, Combat 3, Finesse 4, Influence 3. `
        + 'Her last number, <b>Bearing 3</b> (the ship\'s wheel), is new: when a Raid needs a Raider, the one with the <b>highest Bearing</b> does it. '
        + 'Hover her card to read her text.';
    },
    glow: (g, t) => [reis(g, t)?.uuid, 'ui:home-opp'],
  },
  {
    title: 'Dawn: Siege cards',
    next: 'Next',
    text: 'At Dawn, <b>Siege cards</b> are dealt to the locations instead of City cards (your City Deck is set aside: only card effects use it).<br><br>'
      + '• <b>Reavers</b> joined Reis at The Docks: a Raider character. Their <b>Brute Squad</b> means they step in when someone challenges Reis there.<br>'
      + '• <b>Walk the Plank</b> at The Forums is a Siege <b>event</b>: anyone of yours who moves there is wounded unless you discard a card. Steer clear today.<br>'
      + '• <b>Julius Caligari</b> at The Grand Bazaar: a weak Raider (Combat 2, Resolve 4).<br><br>'
      + 'Each Siege card also has a <b>flag</b> (top left: a location) and a <b>Raid:</b> ability. Raids only happen when a card is turned over from the deck; '
      + 'cards in play ignore their own Raid.',
    glow: (g, t) => [raider(g, t, 'Reavers')?.uuid, raider(g, t, 'Walk the Plank')?.uuid, raider(g, t, 'Julius Caligari')?.uuid],
  },
  {
    title: 'Planning',
    text: 'The Raiders don\'t plan, and <b>you are always the First Player</b>. Pick a scheme and a character as usual.<br><br>'
      + 'Click <b>Suffer Not the Wicked</b> (it adds a Renown to The Grand Bazaar and The Forums) and <b>Terrell Brandt</b>, a duelist, '
      + 'then press <b>Confirm choice</b>.',
    glow: (g, t) => [t.me(g, 'Suffer Not the Wicked')?.uuid, t.me(g, 'Terrell Brandt')?.uuid, 'ui:panel'],
    allowRespond: (p, _choice, uuids, g, t) => {
      if (!p.title.startsWith('Planning')) return null;
      const want = [t.me(g, 'Suffer Not the Wicked')?.uuid, t.me(g, 'Terrell Brandt')?.uuid];
      return uuids.length === 2 && want.every((u) => u && uuids.includes(u)) ? null : 'For this lesson, pick Suffer Not the Wicked and Terrell Brandt.';
    },
    done: (g) => g.phase === 'highDrama' && g.awaitingTurn,
  },
  {
    title: 'Reis makes landfall',
    next: 'Next',
    text: 'At the end of Planning, Reis\'s Forced ability fired: "<b>Flag a location</b> and move Reis there. Then, add a Renown to Reis\'s location and a location with no Renown."<br><br>'
      + '<b>Flagging</b> means: discard the top Siege card and read its flag. It was Kolbjorn Wyrm, whose flag is The Forums, so Reis sailed over there. '
      + 'Then a Renown went to The Forums and one to The Docks (the only location with none).<br><br>'
      + 'Flags are how the Raiders pick a location at random. Watch the log: lines with ⚔ and 🏴 are the Raiders.',
    glow: (g, t) => [reis(g, t)?.uuid, 'forums', 'docks'],
  },
  {
    title: 'High Drama, solo',
    next: 'Next',
    text: 'Now you act, one action at a time, as usual. The difference: <b>after every action you take, the Raiders Raid</b>. '
      + 'The top Siege card is discarded and its <b>Raid:</b> ability happens.<br><br>'
      + 'A Raid that needs "a Raider" uses an <b>en garde</b> Raider (one that can do it) with the <b>highest Bearing</b>. '
      + 'If it targets one of yours, it picks a character that Raider <b>opposes</b> (same location), the one with the <b>most wounds</b>, then the <b>lowest Resolve</b>. '
      + 'If there\'s still a tie, the game asks <b>you</b> to choose ("Appeal to Drama").<br><br>'
      + 'High Drama ends when you <b>pass twice in a row</b>.',
    glow: () => ['ui:panel'],
  },
  {
    title: 'Go after Julius',
    stack: ['Reavers', 'Marauders'],
    text: 'Julius is alone at The Grand Bazaar, and there\'s a Renown there. Move <b>Terrell</b> from your Home to <b>The Grand Bazaar</b> '
      + '(click him, or drag him there). Moving from Home is free.',
    glow: (g, t) => [t.me(g, 'Terrell Brandt')?.uuid, 'bazaar'],
    allowAct: (a, g, t) => isAct(a, 'move', t.me(g, 'Terrell Brandt')?.uuid, (x) => x.to === 'bazaar'),
    done: (g, t) => at(g, t.me(g, 'Terrell Brandt'), 'bazaar') && !!g.duel,
  },
  {
    title: 'The Raiders strike back',
    text: (g) => `Your move was an action, so the Raiders Raided. The card turned over: <b>${raidLine(g)}</b>. `
      + 'Its text: "Engage an opposed Raider • They issue a [Com] challenge to target opposing character."<br><br>'
      + 'The only en garde Raider opposing one of your characters is Julius, so <b>Julius engaged and challenged Terrell</b>. '
      + 'Refusing would cost Terrell 2 wounds. Press <b>Accept</b>: Terrell starts with 2 threat, and plays first.',
    glow: () => ['ui:panel', 'ui:arena'],
    allowRespond: (p, choice) => (p.buttons.some((b) => b.id === 'refuse') && choice !== 'accept' ? 'For this lesson, accept the challenge.' : null),
    done: (g, t) => !!g.duel && g.duel.stage !== 'response' && prompted(t, g, 'Duel round'),
  },
  {
    title: 'Your round',
    text: 'A duel works as usual: play a combat card; Riposte sends your threat back, Parry removes it, Thrust adds threat to the adversary. '
      + 'Threat left on you at the end of your round becomes wounds.<br><br>'
      + 'Select <b>Langschwert</b> in your hand (Parry 2, Thrust 3) and press <b>Play selected card</b>. '
      + 'Then you may press <b>Technique: Terrell Brandt</b> (+1 Thrust), and <b>Resolve</b>.',
    glow: (g, t) => [t.me(g, 'Langschwert')?.uuid, 'ui:panel'],
    allowRespond: (p, choice, uuids, g, t) => (duelRound(p) && (choice !== 'play' || uuids[0] !== t.me(g, 'Langschwert')?.uuid) ? 'For this lesson, play Langschwert.' : null),
    done: (g) => (g.duel?.history.length ?? 0) >= 2,
  },
  {
    title: 'How Raiders duel',
    text: (g) => `${roundText(g, 0)}<br>${roundText(g, 1)}<br><br>`
      + '<b>Raiders never have a hand: they only gamble</b>, revealing exactly <b>one</b> Siege card and playing it (Siege cards have combat values on their left edge). '
      + 'They may gamble as many times per duel as their <b>Finesse</b>: Julius has 1, so that was his only one.<br><br>'
      + 'Your round again: select <b>Yield</b> (Parry 2, Thrust 4), press <b>Play selected card</b>, then <b>Resolve</b>.',
    glow: (g, t) => [t.me(g, 'Yield')?.uuid, 'ui:arena'],
    allowRespond: (p, choice, uuids, g, t) => (duelRound(p) && (choice !== 'play' || uuids[0] !== t.me(g, 'Yield')?.uuid) ? 'For this lesson, play Yield.' : null),
    done: (g) => !g.duel,
  },
  {
    title: 'Out of gambles',
    next: 'Next',
    text: (g, t) => {
      const j = raider(g, t, 'Julius Caligari');
      const dead = !!j && R(g, t).zones.locker.includes(j);
      return (dead
        ? 'Julius had used his one gamble, so he <b>couldn\'t play anything</b>: all his threat became wounds, and he was <b>destroyed</b>. '
        : 'Julius had used his one gamble, so he couldn\'t play anything and took his threat as wounds. ')
        + 'A Raider out of gambles is defenceless: duels against low-Finesse Raiders are good for you.<br><br>'
        + 'Terrell\'s own text returned Langschwert (an attachment he played) to your hand.';
    },
    glow: (g, t) => [t.me(g, 'Terrell Brandt')?.uuid, 'ui:hand'],
  },
  {
    title: 'Claim The Grand Bazaar',
    stack: ['Jemy', 'Cutthroats'],
    text: 'The Raiders <b>can\'t control locations</b>, but they can take control away from you. Every Day you need at least one location at Plunder, '
      + 'or the Raiders win by Blockade.<br><br>'
      + 'Claim The Grand Bazaar with <b>Terrell</b> (his menu: <b>Claim</b>). He has 1 Influence there against nobody.',
    glow: (g, t) => [t.me(g, 'Terrell Brandt')?.uuid, 'bazaar'],
    allowAct: (a, g, t) => isAct(a, 'claim', t.me(g, 'Terrell Brandt')?.uuid),
    done: (g, t) => g.location('bazaar')!.controller === t.learner && !g.prompts.length,
  },
  {
    title: 'Reinforcements',
    next: 'Next',
    text: (g) => `You control The Grand Bazaar. Then came the Raid: <b>${raidLine(g)}</b>. `
      + 'Jemy\'s Raid adds a Siege card at the Raider Leader\'s location: <b>Cutthroats</b> joined Reis at The Forums.<br><br>'
      + 'That\'s how the Raiders grow: Siege cards keep arriving (at Dawn, and from Raids like this one). '
      + 'Cutthroats have <b>Bearing 6</b>: from now on they act before Reis.',
    glow: (g, t) => [raider(g, t, 'Cutthroats')?.uuid, 'forums'],
  },
  {
    title: 'Kaspar to The Docks',
    stack: ['Mary Galloway'],
    text: 'The Reavers are alone at The Docks. Send <b>Kaspar</b> there: move him from your Home to <b>The Docks</b>.',
    glow: (g, t) => [t.kaspar(g)?.uuid, 'docks'],
    allowAct: (a, g, t) => isAct(a, 'move', t.kaspar(g)?.uuid, (x) => x.to === 'docks'),
    done: (g, t) => at(g, t.kaspar(g), 'docks') && prompted(t, g, "Mary Galloway's Raid"),
  },
  {
    title: 'Targeted',
    text: (g) => `Raid: <b>${raidLine(g)}</b>. Mary's Raid: "Target a character opposing an en garde Raider • They must engage or suffer a wound."<br><br>`
      + 'Only Kaspar opposes an en garde Raider (the Reavers), so he is the target. You choose: engage him, or take the wound. '
      + 'An engaged Kaspar couldn\'t challenge the Reavers next, so press <b>Suffer a wound</b>.<br><br>'
      + '<i>Careful with your Leader: if he is destroyed, the Raiders win on the spot (Execution).</i>',
    glow: (g, t) => [t.kaspar(g)?.uuid, 'ui:panel'],
    allowRespond: (p, choice) => (p.title.startsWith("Mary Galloway's Raid") && choice !== 'wound' ? 'For this lesson, take the wound.' : null),
    done: (g, t) => (t.kaspar(g)?.wounds ?? 0) >= 1,
  },
  {
    title: 'Challenge the Reavers',
    stack: ['Dread', 'Walk the Plank', 'Blood Moon'],
    text: '<b>Raiders always accept challenges</b>: no refusing, ever. Challenge the <b>Reavers</b> with Kaspar (his menu: <b>Challenge Reavers</b>). '
      + 'Combat 3 against Combat 3, but the Reavers have only 3 Resolve, and Finesse 2: two gambles.',
    glow: (g, t) => [t.kaspar(g)?.uuid, raider(g, t, 'Reavers')?.uuid],
    allowAct: (a, g, t) => isAct(a, 'challenge', t.kaspar(g)?.uuid, (x) => x.target === raider(g, t, 'Reavers')?.uuid),
    done: (g, t) => !!g.duel && prompted(t, g, 'Duel round'),
  },
  {
    title: 'Kaspar\'s round',
    text: (g) => `The Reavers accepted on their own, took 3 threat and played first. ${roundText(g, 0)}<br><br>`
      + 'Your round: select <b>Precision</b> (Parry 1, Thrust 4) and press <b>Play selected card</b>, then <b>Resolve</b>. '
      + '(Its Maneuver, Lethal, is optional: it costs a card.)',
    glow: (g, t) => [t.me(g, 'Precision')?.uuid, 'ui:panel'],
    allowRespond: (p, choice, uuids, g, t) => (duelRound(p) && (choice !== 'play' || uuids[0] !== t.me(g, 'Precision')?.uuid) ? 'For this lesson, play Precision.' : null),
    done: (g) => (g.duel?.history.length ?? 0) >= 3 || !g.duel,
  },
  {
    title: 'Their last gamble',
    text: (g) => `${roundText(g, 2)}<br><br>That was their second and last gamble. `
      + 'Finish them: select <b>Stratege</b> (Parry 2, Thrust 3), press <b>Play selected card</b>, then <b>Resolve</b>.',
    glow: (g, t) => [t.me(g, 'Stratege')?.uuid, 'ui:panel'],
    allowRespond: (p, choice, uuids, g, t) => (duelRound(p) && (choice !== 'play' || uuids[0] !== t.me(g, 'Stratege')?.uuid) ? 'For this lesson, play Stratege.' : null),
    done: (g, t) => !g.duel && (prompted(t, g, 'Discard') || !t.ask(g)),
  },
  {
    title: 'Blood Moon',
    text: (g, t) => {
      const gone = g.log.some((l) => l.text === '💀 Reavers is destroyed.');
      return (gone ? 'Out of gambles, the Reavers took their threat and were destroyed. Brute Squad characters go to the <b>discard pile</b>, not The Locker. ' : 'The duel is over. ')
        + `Then the Raid after your challenge: <b>${raidLine(g)}</b>. Its first line: "Each other player discards a card." That\'s you.<br><br>`
        + 'Pick a card to discard and press <b>Discard</b>.';
    },
    glow: () => ['ui:hand', 'ui:panel'],
    done: (g, t) => !prompted(t, g, 'Discard') && g.awaitingTurn,
  },
  {
    title: 'Pass',
    stack: ['Dread'],
    text: 'You\'ve done what you came for today. Press <b>Pass</b>. Your first pass is an action too, so they will Raid once more.',
    glow: () => ['ui:panel'],
    allowAct: (a) => a.kind === 'pass',
    done: (g) => g.passes >= 1 && g.awaitingTurn,
  },
  {
    title: 'They score too',
    next: 'Next',
    text: (g, t) => `Raid: <b>${raidLine(g)}</b>. "Engage a Raider • Pressure their location with [Com]. If successful, the location becomes uncontrolled. `
      + 'If it was already uncontrolled, they collect a Renown from it instead."<br><br>'
      + 'The en garde Raider with the highest Bearing was <b>Cutthroats</b> (6), at The Forums with Reis: 5 Combat against your 0. '
      + `The Forums was uncontrolled, so the Raiders <b>collected a Renown</b>. They have ${n(R(g, t).renown, 'Renown', 'Renown')} now.`,
    glow: (g, t) => [raider(g, t, 'Cutthroats')?.uuid, 'forums', 'ui:plaque-opp'],
  },
  {
    title: 'End the Day',
    text: 'Press <b>Pass</b> again. Two passes in a row end High Drama, with no Raid after the second one.',
    glow: () => ['ui:panel'],
    allowAct: (a) => a.kind === 'pass',
    done: (g) => g.phase !== 'highDrama',
  },
  {
    title: 'Plunder',
    next: 'Next',
    text: (g, t) => {
      const me = g.player(t.learner)!, them = R(g, t);
      return 'At Plunder, first the victory checks: you control a location, so no Blockade. '
        + 'You collected the Renown on The Grand Bazaar.<br><br>'
        + 'Then <b>the Raiders collect 1 Renown per Raider at each uncontrolled location</b>: Reis and Cutthroats at The Forums took 1 (all that was left). '
        + 'The Docks\' Renown stays: no Raider is there any more.<br><br>'
        + `Renown: <b>you ${me.renown}</b>, the Raiders ${them.renown}. Neither has 7.`;
    },
    glow: () => ['ui:plaque-me', 'ui:plaque-opp', 'docks'],
  },
  {
    title: 'Dusk',
    next: 'Next',
    text: 'At Dusk your characters went Home en garde, as usual. <b>The Raiders stay where they are</b> (they have no Home) and become en garde too. '
      + 'Siege events like Walk the Plank are discarded; Raider characters stay. '
      + 'Then a new Dawn dealt three more Siege cards, and it\'s Planning again: Reis will make landfall somewhere new.',
    glow: (g, t) => [reis(g, t)?.uuid, 'ui:home-me'],
  },
  {
    title: 'Hold the City',
    next: 'Finish the tutorial',
    text: 'That was a Day of City Under Siege. A few tips:<br>'
      + '• <b>Claim every Day.</b> No controlled location at Plunder is an instant loss, and Raids can take control away, so claim late, or claim twice.<br>'
      + '• <b>Mind the Raiders\' Renown.</b> They score 1 per Raider at each uncontrolled location: fewer Raiders, less Renown.<br>'
      + '• <b>Pick your fights.</b> Raiders gamble blind, one card at a time, and only up to their Finesse. Duel the low-Finesse ones.<br>'
      + '• <b>Protect your Leader</b>, and look for a chance at Reis: destroying her wins the game.<br><br>'
      + 'Harder difficulties flip Reis to her Penultimate Horror side and give her the Scythe. The guide steps aside now. Good luck, Captain!',
  },
];
