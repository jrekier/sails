# Five Sails Online: handover brief

Read this first in a new session. Then read `HOW_IT_WORKS.md` (the full guide) and `docs/rulings.md` before changing the engine.

## What this is

A web app for playing **7th Sea: City of Five Sails** online, modelled on Jigoku (L5R) and the throneteki family. Pine Box approved the project. Card data comes from SailsDB.

- **Owner:** Jeremy Rekier. He wants to **learn how it works along the way**, so:
  - comment the code heavily;
  - keep `HOW_IT_WORKS.md` up to date after every change, including a "Bugs found while building" entry when there's a lesson in it.
- **Source of truth:** the folder `/Users/jrekier/code/sails` on Jeremy's Mac.
- **Hosting:** Railway, from a GitHub repo. Both are deferred until Jeremy asks. Saved games need a Railway Volume and `SAVE_DIR` (HOW_IT_WORKS.md, *Hosting on Railway*).

## Stack and commands

- **Stack:** a TypeScript monorepo. The server is Node with Express 5 and Socket.IO; the client is React and Vite. Everything runs with `tsx`.
- `npm run dev` runs the server and client.
- `npm test` runs eight suites: rules, two-players, sailsdb, practice, engine, real-cards, save and tutorial. All of them pass at handover. If two-players hangs, a server from an earlier interrupted run still holds port 3999: kill it.
- `npx tsc --noEmit` is the type check.
- `npm run build && npm start` runs production mode on port 3001. Set `PORT=…` to change the port.
- **Where tests can run:** the Mac's `node_modules` is built for macOS, so tests don't run in a Linux shell on the Mac. To run tests, copy the folder into the cloud workspace and run `npm install` there (Linux). Then sync the changed files back to the Mac. Before overwriting a file on the Mac, check it hasn't changed there since you staged it.
- **Browser checks:**
  - Use Playwright with `/usr/bin/google-chrome`, against a local production server.
  - Create a practice game over socket.io, using the same `playerId` the page keeps in localStorage. Then open the page so it rejoins that game.
  - Look at the screenshots. Several layout bugs were only caught that way.

## Architecture in one breath

The server is the authoritative referee. Each player gets a filtered view (`viewFor`), so hidden cards never reach their browser.

Games are **saved** as a journal of actions and replayed after a restart (`store.ts`, seeded randomness in `rng.ts`).

The whole game is **one generator process** (`rules/flow.ts`). It `yield`s whenever it needs a player decision (`engine/proc.ts`: `ask`, `choose`, `pickCards`, `confirm`), and `Game.resume` drives it. If a script throws, `Game.crash` falls back to manual play.

**Engine** (`src/server/engine/`):
- `events.ts`: `happen(g, ev, apply)` opens a before window, applies the change, then opens an after window. In each window, Forced abilities resolve first (the First Player orders simultaneous ones). Then Reactions go round in turn order until everyone passes in a row. Windows nest. A "before" listener cancels with `ev.cancelled` or changes `ev.amount`.
- `abilities.ts`, the ability pipeline: choose the performer, choose targets, mark the ability used, log it with ⚙, pay a Risk's printed cost, pay the ability's costs, then the `target` and `ability` events (where cancels happen), then the effects, then finish, then `abilityResolved`.
  - Usage limits: Actions and Reactions once per Day per card; Techniques once per duel; Forced and Maneuvers unlimited.
  - Actions can't be used during a duel.
  - A Risk's Action defaults to the hand zone. Set `ctx.data.afterwards = 'locker'` for "Send this card to The Locker", and `ctx.data.keepRisk` when the Risk stays somewhere.
- `modifiers.ts`: always-on rules are **recomputed, never stored**. `allMods` reads the constants of active cards plus lasting effects. The Mod kinds are listed in `types.ts`.
- `effects.ts`: move, engage, enGarde, wound, heal, destroy, sendToLocker, discardFromPlay, draw, discardFromHand, sink, search, add/move/gain/collect Renown, claim, makeUncontrolled, pressure (with `PressureData`: bonus, force, then), equip, recruit, muster, lasting, boost, addCityCard.
- `registry.ts`: scripts are keyed by normalized card name. Leaders are registered as `register(name, script, 'leader')`. `automationOf(def)` returns full, partial or none, which drives the badge on each card.

**Duels** (`rules/duel.ts`): `challenge(g, challenger, target, stat, ctx, opts)` returns refused, fought or fizzled.
- `ChallengeOpts`: unrefusable, onlyLeadersRefuse, canRefuse, noIntervene, canIntervene, refuseByDiscard, onAccept, onIntervene.
- Each round allows one Technique and one Maneuver, both belonging to the **active participant**. Maneuvers come from the played card.
- Helpers: `d.played` (current values), `nextRoundMod`, `swapParticipant`, the `d.atRoundEnd` queue, `d.gambled`, `adversaryOf`.
- The `duelEnd` before window means "when the duel would end".

**Cards** (`src/server/cards/`): `dsl.ts` holds the toolkit:
- costs: engageSelf, engagePerformer, woundPerformer, discardCards, sinkSelf, either, doAsCost;
- targets: target, opposingCharacter;
- choices: pickLocation, pickOne, pickOption;
- places and characters: charactersAt, opposing, adjacentCity, available;
- Renown and decks: addAnywhere, lookSinkReorder.
- characters and costs: allCharacters, enemiesOf, isA, equippedWith, isUnique, cheaperIfPerformer, spendRenown, mayEngage;
- duels and timing: adversary, addThreat, finalStrike, copyEffects, grantActions (extra actions), later (delayed effects);
- attachments: destroySelf, and on a script: canEquip, equipsOpponents, mustStay, whenDiscarded, payRule.

`neutral.ts` exports `boostPlayed` (a Maneuver's "+N Riposte" and similar) and `moveAtRoundEnd`. Each script quotes the card text in a comment above it.

## How Jeremy wants card work done

1. **Mechanics first.** Before scripting a batch, read the language of every card in it. List the engine pieces it needs, build them generally, and test the rare wordings too. No one-off hacks.
2. Then write the scripts, most-played first (`decks_using_it` in `docs/card-survey.csv`).
3. Add a scenario to `test/engine.ts` for each new mechanic or tricky card. `test/real-cards.ts` fuzzes them with bots.
4. Put new timing questions in `docs/rulings.md`, either with an official Pine Box ruling (forum: Rules Questions) or marked as our assumption.
5. Check in a real browser, update `HOW_IT_WORKS.md` and the Project's copy of it, and add a progress note to the roadmap doc.

## Status at handover (1 Dec 2026, end of the day)

**Every card that can be in a game is automated: 418 of 423** (404 full, 14 partial). The 5 without a script are location cards: the three City locations have no text, and Governor's Gardens and Ole's Inn belong to a layout this app doesn't use.

**Partly automated (14):** 4 schemes (Castillian Caper, Rumours of the Crimson Roger, Shifting Blame, The Cat's Embargo), 9 Risks and Elisabetta Bonora's Technique only have shorthand text on SailsDB. Jeremy chose to leave them as they are for now (2 Dec 2026). `docs/rulings.md` lists how each shorthand was read. Compare them with the printed cards (the card images are on Pine Box's image host, which the cloud workspace can't reach).

**Open rules questions** (in `docs/rulings.md`): attachments never become en garde at Dusk (the rulebook only readies characters), so "Engage this card" abilities work once per game; and SailsDB swaps Sigurd Ulfsen's and Vladislav Novikoff's texts.

**This session:** the Risks, the attachments and the last characters, Mercenaries and events, with their engine pieces (HOW_IT_WORKS.md, "Engine pieces added for…"). Maneuvers now pay the card's wealth cost, which also changes earlier cards. `test/engine.ts` has about 50 new scenarios; `test/real-cards.ts` now mixes random Risks, attachments, characters and old City cards into every bot game.

## Saving games (done, 1 Dec 2026)

Every game is saved as a journal (header with a secret seed, then every join and action) in `SAVE_DIR` (default `./saves`), and replayed when the server starts. Randomness is seeded per game (`rng.ts`), so replays are exact. See HOW_IT_WORKS.md, *Saving games*. `test/save.ts` checks it, including a real server restart.

## Spectators (done, 2 Dec 2026)

The lobby's **👁 Watch** button lets anyone watch a game in progress: they get the "nobody" view (no hands, nothing facedown), can chat, and can flip which side is at the bottom. Players see who's watching. See HOW_IT_WORKS.md, *Watching a game*.

## Last full-text cards (done, 2 Dec 2026)

Devil Jonah's Bones (gamble from the bottom), Forged for Battle, Smuggling Run and Suffer Not the Wicked are now fully automated, with scenarios in `test/engine.ts`. Every card with full text on SailsDB is automated.

## Tutorial (done, 4 Dec 2026)

The lobby's **🎓 Learn to play** plays a guided first Day: Kaspar (Eisen) against a scripted Odette bot (Montaigne), with stacked decks, built from the Learn to Play book's examples (Pine Box has no scripted tutorial). 34 steps: Planning, Move, Recruit with Parley, Claim, a duel with a Technique and a gamble, Plunder, Dusk. Then the game continues as a normal bot game. Code: `src/server/tutorial.ts`, `src/client/components/Coach.tsx`; tests: `test/tutorial.ts`. See HOW_IT_WORKS.md, *The tutorial*. It also fixed two UI bugs: scripted Technique/Maneuver buttons were never shown in the duel's resolve panel, and the Approach drawer stayed open after Planning.

## Phone layout (done, 4 Dec 2026, not yet committed)

Phones and upright tablets get their own table (`src/client/phone.ts` decides; `PhoneTop`, `PhoneMat`, `PhoneLocation` in `Board.tsx`; the `PHONE LAYOUT` block at the end of `styles.css`). Cards become chips (art strip, name, current numbers), the City is three columns, and the question + hand sit in a dock at the bottom (on the right in landscape). Tapping a chip always opens the full card; a card the question asks for is picked there with **Select this card**. The tutorial guide folds on phones. Desktop is unchanged. Checked with Playwright at 390×844, 844×390 and 820×1180 (play a duel card, Planning, tutorial). See HOW_IT_WORKS.md, *Playing on a phone*. Not tried on a real phone yet, and card art couldn't load in the checks (image host blocked), so look at it with real art.

## City Under Siege, the solo mode (done, 4 Dec 2026, not yet committed)

*Blood & Salt*'s solo mode: you against Captain Reis and the Siege deck. The lobby's **⚔ City Under Siege** panel has six difficulties.
- **Card data.** The 30 Siege cards, both sides of Reis and both sides of her Scythe aren't on SailsDB. Jeremy found the card images in a shared Google folder (`~/Downloads/City Under Siege` on his Mac). They were transcribed into `data/siege.json`, and the art, shrunk, is in `src/client/public/siege/`.
- **The engine.** The Raiders are the second seat, and their questions are asked to the player.
  - `src/server/siege.ts` has the rules: Raids, flagging, priorities, Plunder and victory.
  - `src/server/cards/siege.ts` has the 21 scripts, keyed by id (`registerSiege`).
  - The branches are in `flow.ts`, `duel.ts` and `effects.ts`.
- **Rulings.** Our readings of the insert's gaps are in `docs/rulings.md`, *City Under Siege*.
- **Tests.** `test/siege.ts` (new, in `npm test`) and a network check in `test/practice.ts`. All 9 suites pass.
- **Checked in a real browser.** Screenshots of desktop (High Drama, a Raider duel, an Appeal to Drama question, the lobby) and of a phone.
- **Tutorial.** 🎓 Learn City Under Siege, a guided first Day: `src/server/tutorial-siege.ts`, with the guide of `tutorial.ts` (`Tutorial.kind = 'siege'`, `Step.stack` stacks the Siege deck before each Raid). Tested in `test/tutorial-siege.ts`.
- **Not done.** The practice bot is a poor defender (it ignores Blockade and Pillage). The cards Pine Box says are useless in solo aren't flagged in the deck picker.

## Next task

The GitHub repo and Railway deploy, when Jeremy says so (with a Volume for the saves). Card work left: checking the 14 shorthand cards against the printed cards (the image host is blocked from the cloud workspace and the Mac's shell; the built-in browser or photos would work), and Pine Box's answers to the open questions. Small idea: the location card images don't load (the image host isn't reachable from here); check them on the Mac.

## Links

- **Roadmap doc:** https://claude.ai/artifact/EHo64vQToNiX9GA9gYciyf (tabs: the main roadmap, and "Engine spec").
- **SailsDB API:** `https://sailsdb-backend.onrender.com/api/cards`, `/api/cards/<id>` and `/api/decks/<id>`. `npm run import-cards` refreshes `data/cards.json`.
- **Rulebook:** https://pineboxentertainment.com/wp-content/uploads/7S5S-Comprehensive-Rulebook.pdf
- **ringteki** (the engine behind Jigoku): https://github.com/ringteki/ringteki
