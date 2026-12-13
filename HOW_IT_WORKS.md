# How Five Sails Online works

A guided tour of the code, in the order you'd want to read it.

## Run it

```bash
npm install
npm run dev        # open http://localhost:5173 in two browser windows (one private) to play yourself
npm run import-cards   # download the real cards from SailsDB (needs internet)
npm test           # about 500 checks across 10 test files, including 80 bot-vs-bot games and 30 solo games
```

For production: `npm run build && npm start`, then open http://localhost:3001.

## The big idea: the server is the referee

```
 Alice's browser                 SERVER                     Bob's browser
 ───────────────          ─────────────────────          ───────────────
 click "Draw 1"  ──action──▶  Game.handleAction()
                              (checks it's legal,
                               changes the state)
                 ◀──state───  viewFor(alice)  ──state───▶  viewFor(bob)
 sees her 5 cards              (filtered per person)        sees 5 card BACKS
```

Three rules hold the whole design together:

1. **Only the server has the real game state.** Browsers can't change anything directly, so nobody can cheat by editing the page.
2. **Browsers send *intentions*** ("move card X to The Docks"). The server can refuse them. Try moving your opponent's card: you'll get an error.
3. **Each player gets their own filtered copy.** Your opponent's hand, the deck order and facedown schemes are never sent to your browser at all. Hiding them on screen wouldn't be enough, because a curious player could open the dev tools.

This is the same design as Jigoku and Doomtown Online (the "throneteki" family). It's just much smaller.

## Tour of the files

| File | What it is |
|---|---|
| `src/shared/types.ts` | **Start here.** The contract between server and browser: what a card looks like, what zones exist, what actions you can send. Both sides import it, so TypeScript catches mismatches. |
| `src/server/Game.ts` | **The referee.** It holds the state, the prompts and the manual tools, and builds each player's filtered view. |
| `src/server/rules/flow.ts` | **The Day**: Dawn → Planning → High Drama → Plunder → Dusk, step by step, plus the victory checks. |
| `src/server/rules/actions.ts` | **High Drama actions**: works out what you may do (Move, Claim, Challenge, Recruit, Equip…) and carries it out, including paying costs. |
| `src/server/rules/duel.ts` | **Duels**: accept/refuse/intervene, rounds, gambling, Riposte → Parry → Thrust, threat and wounds. |
| `src/server/rules/stats.ts` | Small helpers: current stats (printed + attachments + modifiers), keywords, combat values. |
| `src/server/index.ts` | The lobby and the connections (Socket.IO). It receives actions and broadcasts the new state. |
| `src/server/cards.ts` | The card database: loads `data/cards.json` (real cards from SailsDB), or invented placeholders if it's missing. Also builds a quick test deck per Leader. |
| `src/server/sailsdb.ts` | **Adapter** that translates SailsDB's data format into ours, and loads decks from SailsDB links. |
| `scripts/import-sailsdb.ts` | Downloads every card from SailsDB into `data/cards.json`. Runs on every build. |
| `src/client/App.tsx` | Keeps the latest state from the server and shows either the lobby or the board. |
| `src/client/components/Board.tsx` | Draws the table and the card menus. |
| `src/client/components/Card.tsx` | Draws one card (text and stats for now; artwork later). |
| `test/rules.ts` | 70 checks of the rulebook structure with exact numbers (planning, moves, claims, duels, costs, victory). |
| `test/two-players.ts` | Starts a real server, plays as Alice and Bob over the network, and checks prompts and hidden information. |
| `src/server/bot.ts` | **The practice bot**: the smart opponent, and the random "chaos" bot the fuzz test uses (see *Playing alone*). |
| `test/practice.ts` | Bot vs bot stress test (40 full games) and the practice modes over the network. |
| `test/sailsdb.ts` | Runs a fake SailsDB and checks the importer, the City Deck and deck links. |
| `src/server/engine/` | **The card automation engine**: processes that pause (`proc.ts`), events and Reaction windows (`events.ts`), the ability pipeline (`abilities.ts`), effects (`effects.ts`), always-on modifiers (`modifiers.ts`), and the vocabulary (`types.ts`). |
| `src/server/cards/` | **Card scripts**, one file per group (`city.ts`, `neutral.ts`, `factions.ts`, `leaders.ts`, `schemes.ts`, `characters.ts`, `characters-more.ts`, `risks.ts`, `attachments.ts`), plus `dsl.ts`, the small toolkit they're written with. |
| `src/server/store.ts` | **Saving games**: each game's journal on disk, and bringing games back after a restart (see *Saving games* below). |
| `src/server/rng.ts` | Seeded randomness, so a saved game replays exactly. |
| `test/save.ts` | Replays saved games and checks they come back identical; restarts a real server mid-game. |
| `src/server/tutorial.ts` | **The tutorial**: the guide, the stacked decks, the steps and the scripted bot, plus the building blocks for both (see *The tutorial* below). |
| `test/play-tutorial.ts` | A tool: plays the tutorial with its demos and prints every step and log line (`npx tsx test/play-tutorial.ts basic`). |
| `src/client/components/Coach.tsx` | The tutorial's guide panel, and the glow on what it points at. |
| `src/client/components/Log.tsx` | The log: phase headings, one header per action with its lines under it, red/green, chips, hoverable card names (see *The table layout*). |
| `src/client/phone.ts` | Is the screen phone-sized? Switches the Board to the phone layout (see *Playing on a phone*). |
| `test/tutorial.ts` | Plays the tutorial as a learner would, checks the guide holds you to each lesson, and restores it from a save. |
| `src/server/siege.ts` | **City Under Siege**, the solo mode: the Raiders' seat, the Siege deck, Raids, who performs and who is targeted, and the solo Dawn, High Drama and Plunder (see *City Under Siege* below). |
| `src/server/cards/siege.ts` | The scripts of Captain Reis, her Scythe and the Siege cards. |
| `data/siege.json` | The Siege cards, transcribed by hand from the card images (they aren't on SailsDB). Their art is in `src/client/public/siege/`. |
| `test/siege.ts` | Exact solo-mode scenarios (Raids, priorities, victory conditions, Siege cards), a save replay, and 30 bot games. |
| `src/server/tutorial-siege.ts` | **The City Under Siege tutorial**: a guided first Day of the solo mode (see *The tutorial*). |
| `test/tutorial-siege.ts` | Plays the City Under Siege tutorial as a learner would, and restores it from a save. |
| `docs/rulings.md` | Official rulings and our assumptions where the rulebook is silent, each pointing to the code that implements it. |
| `test/engine.ts` | Exact scenarios for scripted cards and timing rules. |
| `test/real-cards.ts` | Bots play complete games with every scripted card (a fuzz test). |
| `scripts/bot-match.ts` | The practice bot against the old random bot, many games: is a change to `bot.ts` an improvement? |

## Key concepts, explained once

**Card definition vs card instance.** `CardDef` is the printed card ("Castille Duelist, Combat 1"), and there's one per card in the database. `CardInstance` is one physical copy on the table, with its own wounds, engaged state and facedown state. Two copies of the same card are two instances sharing one definition.

**Owner vs controller.** The owner is whose deck the card came from (`null` for City Deck cards). The controller is who commands it right now. Recruiting a Mercenary sets its controller to you, while its owner stays the city. At Dusk, uncontrolled City cards get discarded and controlled ones go to their controller's Home.

**Random ids per card.** Every card instance gets a random `uuid`. If ids were card names, a hidden card's id would give away what it is.

**Socket.IO.** A normal web page asks the server for things. Socket.IO keeps a live two-way line open, so the server can *push* "here's the new state" to both players the instant anything changes.

**React's one-way flow.** The browser never edits the game state. It sends an action and waits. When the new state arrives, React redraws whatever changed.

## Playing alone: practice modes

The lobby has two ways to play without a friend (plus the solo mode, *City Under Siege*, below):
- **🤖 Practice vs bot**: a computer opponent (`src/server/bot.ts`). It is just another player: it reads the same prompts and the same list of legal actions a browser gets, and answers through `game.handleAction`. So it can't cheat, and it follows any rule change automatically. It has no lookahead: for each decision it gives every option a score with simple rules of thumb, and takes the best one.
  - **Planning**: the character that fits its crew best (Influence and Combat, plus a bonus for each character in play it shares a trait with, e.g. Musketeers), and a scheme with good Initiative and Panache.
  - **High Drama**, in order of preference: claim where it wins the pressure (most Renown first); challenge when the odds are good (more Combat, a target that can't afford to refuse, never risking its Leader, enough combat cards in hand); equip, recruit or use card Actions when it can spare the cards; move a character from Home to where it can win a claim, next to its friends and away from strong enemies; otherwise pass.
  - **Challenged**: it compares the target with every character that may intervene, and knows when intervening is free (Odette's Musketeers). It refuses only when the wounds are cheap.
  - **Duels**: it plays the card that leaves it the fewest wounds and puts the most threat on the adversary, gambles when its hand has nothing useful, and uses a Technique or Maneuver when its effect helps this round (read from the ability's label, "+1 Riposte", "wound the adversary"…) and its cost is bearable.
  - **Reactions**: it uses them unless the cost is too high.
- **The chaos bot**: `botStep(g, id, { chaos: true })` is the original simple bot, which uses card abilities at random. Nobody plays against it; `test/real-cards.ts` uses it for one seat (the other is the smart bot), because random play reaches odd corners of the card scripts that sensible play never would.
- **Is the bot getting better?** `npx tsx scripts/bot-match.ts 100` plays the smart bot against the chaos bot, swapping seats and decks every game. In December 2026 the smart bot won 80 of 100, with twice as many challenges.
- **⇄ Play both sides**: one browser controls both seats. The view switches by itself to whichever side has to act, and the **⇄ Play as…** button in the sidebar swaps by hand. Each side only sees its own hand, so look away if you want to be fair to yourself.

Because the bot plays legal moves on its own, `test/practice.ts` uses it as a **stress test** (the smart bot): two bots play 40 complete games, and the test checks that every game finishes with a winner and never crashes or gets stuck.

## City Under Siege (the solo mode)

*Blood & Salt* (2026) came with a solo mode: you defend the City against Captain Reis and her Raiders. The lobby's **⚔ City Under Siege** panel starts one, with your deck and a difficulty from 1 (Squall) to 6 (Cataclysm). The difficulty picks which side of Reis's card is used (Scarlet Reaper or Penultimate Horror) and whether she carries her Scythe, Waning or Waxing (`SIEGE_DIFFICULTIES` in `types.ts`).

**Where the rules come from.** Pine Box's 2-page rules insert, and the cards. The Siege cards aren't on SailsDB, so their text and stats were transcribed by hand from the card images into `data/siege.json` (December 2026). The images, shrunk to 500 px, are served by the app itself from `src/client/public/siege/`. That's why their art shows even where Pine Box's image host is blocked. Our readings of the gaps in the insert are in `docs/rulings.md`, *City Under Siege*.

**The big idea: the Raiders are just the second player.** A solo game is a normal `Game` with `g.siege` set (`{ raiders, difficulty, pendingRaids }`). The Raiders sit in the second seat (`raiders:<game id>`, a name no browser can claim, see *Security*):
- Their "deck" is Captain Reis plus the 30 Siege cards (three crews: Corsairs, No Quarter, Powder Keg).
- At setup, Reis goes to The Docks instead of Home, with her Scythe if the difficulty says so (`siegeSetup`).
- Because they are an ordinary opponent, every card that says "an opponent", "opposing", "enemy" already works against them.
- What differs is a handful of branches, each marked in the code with "City Under Siege":
  - `flow.ts` calls `siegeDawn`, `siegeHighDrama` and `siegePlunder`, and skips the Raiders in Planning and Dusk.
  - `duel.ts`: the Raiders accept on their own and gamble exactly one card; Brute Squad and Jemy step in.
  - `effects.ts`: no Home for Raiders, they can't claim, Brute Squad goes to the discard pile, and their "discards" come off the Siege deck.

**Nobody plays the Raiders: the rules do, and you choose for them.** There is no bot. After each of your actions, `siegeHighDrama` makes the Raiders **Raid**: the top Siege card is discarded and its `raid` effect runs (a new field on `CardScript`, used only by Siege cards). The insert's priority rules are small functions in `siege.ts`:
- `performingRaider`: en garde Raiders that can do it, then the highest Bearing.
- `raiderTarget`: the characters they oppose, then most wounds, then the lowest Resolve.
- `moveARaider` (in `cards/siege.ts`): the Raider must actually change location.

When there's still a tie, the insert says to "Appeal to Drama", and "if the Raider player would ever be required to make a choice, choose for them". So `drama()` asks **you**, marked "⚔ Appeal to Drama". `Game.ask` also redirects any other question the engine addresses to the Raiders (ordering two Forced abilities…) to you, marked "⚔ For the Raiders".

**Flagging.** "Flag a location" discards the top Siege card and reads the flag in its corner (`flag` in the card data): that's how Raids pick a location at random. "Add a Siege card" puts the top card at a location as if it were a City card, so "When this card is revealed" (Blood Moon's Portent) works.

**Scripts are keyed by id.** The two sides of Reis share a name, and so do Julius Caligari the Raider and Julius Caligari the City Mercenary. Siege scripts are registered with `registerSiege(id, …)`, and `scriptFor` looks them up by id for cards whose `deck` is `'siege'`.

**Saving** works as for any game: the header records the difficulty, and both joins (yours and the Raiders') are in the journal.

**The board.** The Raiders' mat shows the Siege deck and discard pile (no Approach Deck, and "no Home" instead of a Home). Their plaque shows the difficulty, with no hand. The City Deck slot reads "City (aside)".

**Tests** (`test/siege.ts`):
- setup and difficulty;
- one Raid per action, and none after the second pass;
- Bearing and targeting priorities, with Appeal to Drama;
- moving Raiders;
- Raider duels (one card per gamble, out of gambles);
- Brute Squad;
- Reis's Forced abilities;
- Plunder and all seven victory conditions;
- the Raiders' Code;
- several Siege cards;
- an exact save replay;
- 30 games with the practice bot defending.

`test/practice.ts` also starts one over the network.

**Learning it.** The siege panel's **🎓 Learn City Under Siege** button starts a guided first Day (see *The tutorial*, below).

**What's left.** The practice bot is not a good defender: it doesn't know about Blockade or Pillage, so it loses almost every solo game. That only matters for the fuzz tests. Pine Box's article lists cards that do nothing in solo (Robbery, Borets, Objection!…); the deck picker doesn't flag them yet.

## The table layout

The board follows the official Learn to Play layout, styled after Jigoku's online table:
- **Your mat** (stitched leather with printed slots): Approach Deck on the **left** of your Home, then the Faction Deck, discard pile and The Locker on the **right**. Your opponent sits across from you, so their mat is mirrored.
- **The City** runs between you: City Deck, The Docks, The Forums, The Grand Bazaar, City discard. Each location is laid out like the real table: the **location card** lies in the middle, and each Dawn's **City card is dealt on top of it**, offset and askew, so the location peeks out underneath. Renown coins sit on the location card, and a flag in the controller's color hangs on it. **Characters are pushed in from each player's side**: your opponent's above the stack on a red base, yours below on a teal base. That's how you tell a character from a City card.
- **Sidebar**: a plaque per player (Renown, cards in hand, Crew vs Crew Cap, the ⚓ First Player token), plus the Day 1–5 and phase tracker.
- **Phase panel** (top right): whatever the server is asking you, your action prompt, or the duel scoreboard. Chat and the log are below it.
- **Hand**: fanned at the bottom; hover to lift it. The **Approach Deck** opens as a drawer when you tap its slot, and opens by itself during Planning.
- **With a mouse**: hovering any card shows it large in a fixed spot on the left, with its current stats, wounds and attachments. Clicking a card opens a small menu next to it, with only the legal actions; manual tools are folded under "More". Escape closes menus.
- **Dragging** (mouse or finger, see *Drag and drop* below): drag a card where you want it to go, and the game does the matching action.
- **On touch screens** (no hover), tapping a card opens a full sheet with the art and text instead.
- **Attachments** are tucked behind their character with their top strip peeking out above it, like on a real table. Hover one for the close-up, click it for its own menu (its Actions, manual tools). Home and each side of a location always keep one thin strip of room on top for them, so attaching a card never makes a row taller. A character with several attachments squeezes them all into that same strip, each a little higher and to the left; hovering one lifts it clear so its name shows. (CSS: `--peek` is the strip, `--step` = `--peek` / number of attachments.)
- **Crowded locations**: when a player's characters at a location don't fit side by side, they overlap like a fanned hand (just enough to fit, never more than 60% of a card), and the one under the mouse comes to the front. The row never scrolls. How: the row is a CSS *size container*, so `100cqi` is its width; `LocationMat` sets `--n` (cards) and `--units` (card widths, an engaged card counting 1.4); the gap between cards is (row width − cards' width) / (n − 1), capped at 6px. Look for "Crowded rows" in `styles.css`.
- **The log** (`components/Log.tsx`) reads like a match report, on parchment like the guide. Each phase gets a heading ("⚓ Day 1 · High Drama"). Each High Drama action is a header, a dot in the player's color (teal you, red them), who acts, a colored badge (Move, Claim, Challenge, Recruit, Equip, Risk, Action, Brute, Pass; Raid in the solo mode) and where or whom, with everything that happened during it indented underneath: costs, Reactions, the whole duel with its rounds. Losses are red (wounds, destroyed, a failed claim), gains green (control, Renown, a recruit). A played combat card shows its values as chips (↩ 2 ⛨ 0 ➹ 1), a pressure its totals (♛ 5 vs 3 ✓). The end of High Drama and the end of the game are banners.
  - **How.** The server still writes plain sentences, so a line always reads on its own, and adds hints (`LogEntry` in `shared/types.ts`). `Game.beginAct` / `endAct`, called around `perform` in `highDrama` (flow.ts) and the solo loop (siege.ts), write the header (`act`: player, kind, actor, detail; built by `actOf` in actions.ts) and give every line written until the action is over its `grp`. A Raid does the same in `raid()`. `addLog` sets `tone` from the wording (`toneOf` at the end of Game.ts: only unmistakable phrases, so an unlisted line stays neutral) and marks phase dividers, banners and the end of High Drama. A few call sites add more: the duel's `Round N` (`style: 'round'`), a played card's values (`combat`, with `cut` = how much of the sentence to show before the chips), a pressure's totals (`pressure`), and lines the header already says (`quiet`: "Learner passes.", a move from Home). `Log.tsx` cuts the log into blocks (headings, action groups, banners, loose lines) and draws them.
  - **Card names** are underlined: hover one to see the card in the same spot on the left (tap it without a mouse; on a phone, tapping one closes the log and opens the card). That's how you read a Risk the opponent just played, which goes straight to their discard pile. When the server writes a line, it looks for the names of this game's cards in it (every card `make` created, longest names first, whole words only) and stores where they stand as `refs: [{ at, len, card }]`. The view sends the faces of the cards named in the last 200 lines as `logCards`. Matching against this game's cards only keeps a short name like "Greed" from turning up where it isn't a card, and a line only names a card once it's public, so nothing hidden leaks.
- **Pile captions** are short ("Faction", "Approach", "Locker"); hover a pile for its full name.
- **Choices about cards that aren't on the table** (searching your deck, "draw two of these and sink the rest", a gamble, a long list of options) open in an **overlay** over the table, with the cards at full size. "👁 Show table" tucks it away into a small bar at the top so you can study the board, then click the bar to come back.
- **Duels** open an **arena** over the City, in the City's own place and size (`.city-wrap`), so the rest of the table doesn't move and your mat stays on screen: the two duelists face to face as large cards, threat shown as red tokens piled on each (also on their card at the location), stats, wounds and gamble pips (used / Finesse), and under each the cards they've played this duel (gambled ones marked). In the middle, the last exchange: Riposte ↩, Parry ⛨, Thrust ➹ and the wounds that followed. Minimize it with "–" and bring it back with "Show" in the phase panel. Before a card resolves, its values appear as three **dials** plus a Lethal toggle, for Techniques and Maneuvers. The server records each round in `duel.history`, and the arena (`components/Duel.tsx`) just draws it.
- Card size follows your window height (`--ch` in `styles.css`). Phones get their own layout (see *Playing on a phone*), and tablets a rearranged one (see *Playing on a tablet*), both below.
- **Layout tweak (Dec 2026, trial):** bigger cards (15% of the window height instead of 12.5%), smaller deck/pile slots, no "Home" caption or "uncontrolled" text, the City card dealt beside its location card instead of below it, the manual Renown ± shown only on hover, and the hand tucked down to a strip of card names (hover to raise it). It's all one block at the end of `styles.css`, marked `LAYOUT TWEAK`: delete that block to get the old layout back. Phones and tablets keep the old card size.

## Playing on a phone

The table above needs roughly 1000 × 650 pixels: three locations side by side, each wide enough for cards you can read. A phone is 390 × 844 held upright, so shrinking that table only made unreadable slivers, with the question panel covering the middle of the City. So phones get **a different table**, built from the same pieces.

**When.** `phone.ts` watches one media query: narrower than 720 px, *or* a short touch screen (a phone on its side). Until Dec 2026 a tablet held upright counted too; now tablets get the real table (*Playing on a tablet*). `usePhone()` follows rotation live. Above that, nothing changes: the desktop table is drawn exactly as before.

**Chips instead of cards.** A card on a phone is a *chip*: a strip of art, the name, and one line of numbers: a character's **current** stats (⚔ ✦ ♛ ♥), a combat card's ↩ ⛨ ➹ and cost, a scheme's Initiative and Panache. Wounds are a red badge, threat a red ◆ counter, attachments hang underneath as tappable tags (+ Croc de Lion). An **engaged** card is dimmed with a ⟳ over its art, instead of turned sideways (a turned chip would need twice the room). Your characters at a location have a teal edge underneath; your opponent's a red edge on top; City cards have none, and sit just under the location.

How every card becomes a chip without changing every component: the Board wraps the phone table in a React **context**, `PhoneMode` (phone.ts). `Card` reads it (`useChips()`) and draws a `Chip` instead of the full card. So the hand, the duel arena, the Approach drawer and the choice overlay all switched by themselves. A card that must stay full size passes `full` (the text card in the card sheet).

**Layout** (`PhoneTop`, `PhoneMat`, `PhoneLocation` in Board.tsx):
```
 Bot ★1 🂠3 ⚔3/6 ⚓ │ Jeremy ★2 🂠2 ⚔3/5      ← both players, one line each
 Day 2/5 · High Drama   Your turn   Log  ⋯      ← ⋯: Leave, manual Renown, seat switch
 Approach 6 · Deck 23 · Discard 13 · Locker 2   ← opponent's piles (tap a pile to see it)
 [chip] [chip] →                                ← opponent's Home, scrolls sideways
 ┌ Docks ──┬ Forums ─┬ Bazaar ─┐                ← the City, one column per location:
 │ their   │ their   │         │                  their characters, the location (tap it
 │ DOCKS ★1│FORUMS ★3│ BAZAAR  │                  for its card and manual Renown),
 │ city    │ city    │ city    │                  the City card(s), your characters
 │ mine    │ mine    │ mine    │
 [chip] [chip] →   your Home, then your piles
 ═══ the dock, at the bottom of the screen ═══
 the guide (tutorial), the question and its buttons, the Approach drawer, your hand
```
Turned sideways, the dock becomes a column on the right and the table scrolls on the left.

**Tapping.** A chip is too small to read, so tapping one **always** opens the full card in a sheet (art, text, its actions). When the current question asks for that card (a combat card in a duel, your scheme in Planning, a card shown for a choice), the sheet starts with **Select this card**; you then confirm in the dock as usual. That's one more tap than on a computer, but you always see what you're picking.

**The tutorial** on a phone: the guide sits at the top of the dock. Its button stays in view while the text scrolls, and ▾ folds it down to its title to see the table (each new step unfolds it).

**A notice for phones.** On a real phone (not an upright tablet), the lobby and the table show "Five Sails plays best on a computer or tablet…" with tips (tap a card to read it, turn the phone sideways). ✕ closes it for good in that browser (`phoneNoticeDismissed` in localStorage). It's `components/PhoneNotice.tsx`.

**What a phone can't do:** drag to move (use the card's Move actions) and hover previews (tap instead). Card art comes from Pine Box's image host, like on the desktop.

## Playing on a tablet

A tablet has room for real cards, so it gets the real table, rearranged. It's all CSS: the `TABLET LAYOUT` block at the end of `styles.css`. Board.tsx draws the same table as on a computer.

**Landscape** (721–1279 px wide, e.g. an iPad Air at 1112 × ~750): the desktop table, with slimmer side columns (156 px and 276 px instead of 224 px and 320 px). The City gets about 190 px per location instead of 150. Card size follows the height, but is capped by the width (`min(14.5dvh, 9.6vw)`) so three locations always fit across. The Approach Deck opens in two rows of five instead of a row that runs off the edge.

**Portrait** (721–1100 px wide, e.g. 834 × ~1010):
```
 [Odette ★0 🂠6 ⚔2/6] [① ② ③ ④ ⑤ High Drama] [Captain ★0 🂠6 ⚔2/6]  Log · Lobby · End game
 their Home and piles
 City Deck │ Docks │ Forums │ Bazaar             ← the City takes the free height
 your Home and piles
      ╭hand╮╭hand╮╭hand╮                         ← the top of each card peeks out; it
 ═══ dock ═══════════════════════════════         rises when the question asks for one
 the guide (tutorial)   │  the question
```
The sidebar becomes the top bar (only the current phase is shown). The right column becomes the dock, with the guide and the question side by side; the log opens from the Log button. The hand is the last row of the table, `position: sticky` at its bottom, cut along its bottom edge only (`clip-path: inset(-100vh -100vw 0 -100vw)`), so a raised card can overlap your Home but never the dock.

**Heights in `dvh`, not `vh`.** On an iPad, Safari's toolbars collapse when you scroll, and `100vh` is the height *without* them: taller than what you see while they're there. A table sized in `vh` lost its bottom edge. `100dvh` is the height you actually see now.

**Same pixels for phones and desktops.** The old `@media (max-width: 1100px)` blocks (written for phones and small tablets) now only apply to phones and narrow upright windows, so a landscape tablet doesn't pick them up. Screenshots of phones before and after are pixel-identical.

## Drag and drop

Every main action can be done by dragging a card, with a mouse or a finger. Tapping a card and choosing from its menu still works as before.

| Drag… | …onto | does |
|---|---|---|
| your character | another location, or your Home | Move |
| your character | the location card it stands at | Claim |
| your character | an opposing character | Challenge |
| an attachment (hand or City) | a character | Equip |
| a City Mercenary | your side of its location | Recruit |
| a Brute from your hand | your Home | bring it into play |
| a Risk from your hand | anywhere on the table | play it (several Actions: its menu opens) |
| the card a question asks for (a duel's combat card…) | the duel arena, the question or the table | answer with it |

While you drag, every place the card may go is outlined, the one under your finger lights up, and a label under the card says what the drop will do ("Challenge Jean Urbain (Combat 3 vs 4)"). Drop it anywhere else, or back on your hand, and nothing happens.

**Why not the browser's own drag and drop?** `draggable="true"` and the `dragstart`/`drop` events only work with a mouse: on an iPad nothing happens. `drag.tsx` builds it from *pointer events*, which a mouse, a finger and a pen all send. A press becomes a drag once it has moved 8 px; a shorter press stays a tap. A card that can be dragged has `touch-action: none`, so a finger drags it instead of scrolling the page.

**Dragging can't do anything a tap can't.** For the card you pick up, the Board builds a *drop plan* (`planFor` in Board.tsx) from the actions the server lists as legal right now, plus the current question: key → what to do. The page marks its places with `data-drop` keys (`loc:docks`, `claim:docks`, `side:docks`, `home`, `answer`, `table`, `hand`) and cards are found by `data-uuid`. On a drop, `document.elementsFromPoint` lists everything under the finger, topmost first, and the first key that's in the plan wins. The server then checks the action like any other. The tutorial's limits work the same way: a drop the step doesn't allow simply isn't in the plan.

Phones keep tap-to-open: a chip is too small to aim with.

## Real cards: SailsDB

SailsDB (sailsdb.onrender.com) is the official card database. Its backend has a public JSON API, which we found by reading the site's own JavaScript: `sailsdb-backend.onrender.com/api/cards`, `/api/cards/<id>` and `/api/decks/<id>`.

- **At build time**, `scripts/import-sailsdb.ts` downloads all cards (423 as of Nov 2026) and saves them as `data/cards.json` in our own format. If SailsDB is down, the build keeps the old file or falls back to placeholders. It never fails.
- **Card art is linked, not copied.** Each card stores the URL of its image on Pine Box's image host, and players' browsers load it from there, the same as SailsDB does.
- **Decks**: paste a SailsDB deck link in the lobby. The server fetches that deck from the API when you create or join a game.
- **Rules text is HTML**, so the adapter keeps only `<b>`, `<i>`, `<br>` and `<hr>` and escapes everything else. Never put text from another site into your page without cleaning it.
- **The City Deck** has 30 numbered slots. The base set fills them, then the 2024 and 2026 City Updates replace some slots, applied in that order. Set the `CITY_UPDATES` environment variable to change which updates count.

## The rules engine

The game runs the rulebook's structure itself, and card texts are being automated card by card (see *Card automation* below). Cards without a script are still resolved by the players, as at a real table.

**What's automated**
- **Dawn**: one City card on each location.
- **Planning**: both players secretly pick a scheme and a character. Both are revealed, Initiative decides the First Player (ties pass the token; on Day 1 a tie is random), characters muster, the Crew Cap is checked, and each player in turn resolves their scheme (by hand) and presses Done. Then everyone draws their Leader's Panache plus the scheme's modifier.
- **High Drama**: one action per turn, clockwise, starting with the First Player. The phase ends when everyone passes in a row, and you may act again after passing. Actions:
  - **Move**: from Home it's free; between City locations, or back Home, it engages. Engaged characters can't use Move.
  - **Claim**: engages. Sums the Influence of everyone's characters there; you need strictly more, so a tie fails.
  - **Challenge**: engages, then starts a duel (see below).
  - **Recruit** a Mercenary: pay its cost. It joins you en garde at that location, and the Crew Cap is checked.
  - **Equip** an attachment from hand or from the City: pay its cost. A character can have only one Armor, one Attire and one Weapon.
  - **Bring a Brute into play** from hand.
  - **Play a Risk** for its Action, or **use a card's Action**: this spends your turn. Scripted cards resolve themselves; for the others you resolve the text yourself.
  - **Pass.**
- **Paying costs**: pick cards from your hand to discard. Each is worth 1; Wealth cards are worth 2 and go to The Locker. Negotiable cards offer **Parley** buttons: engage one of your en garde non-Mercenary characters there to lower the cost by their Influence. You can always Cancel.
- **Duels**: the target Accepts, Refuses (taking wounds equal to the challenger's Combat) or Intervenes (another en garde character there engages and accepts in their place). Each round, play a combat card from hand or **gamble** (top 2 of your Faction Deck: play one, sink the other; at most your Finesse per duel). Values resolve Riposte → Parry → Thrust, leftover threat becomes wounds capped by the adversary's stat (Restricted Hostilities), and the duel ends when no threat is left. Before resolving, you may use one Technique (from your participant or their attachments) and one Maneuver (on the card you played); scripted ones appear as buttons. For cards that aren't automated yet, adjust the values by hand and mark **Lethal**.
- **Plunder**: Dominance check first, then each player takes the Renown tokens on locations they control. Players add conditional Renown by hand and press Continue. Then the Economic check (7+) and the Day 5 check with its tiebreakers.
- **Dusk**: locations become uncontrolled, everyone returns Home en garde, leftover City cards and Brutes are discarded, schemes go to The Locker, Day-long modifiers end, and everyone discards down to the Leader's printed Panache. Renown left on locations stays.
- **Destruction**: wounds ≥ Resolve sends the character to The Locker (Brutes go to the discard pile), and its attachments are discarded. If only one Leader is left in play, that player wins by Assassination.

**How a decision works: prompts.** When the rules need a choice, the server calls `g.ask({...})` with a title, buttons, maybe cards to select, and a `handle` function. The browser shows that in the bar at the bottom, and the cards you may pick glow. When you answer, `handle` runs and the game continues. The other player sees "Waiting for…".

**How actions work: the list is the rule.** `actions.available()` computes every legal action for the player whose turn it is. The browser shows them in the card menus, and `perform()` refuses anything not in that list. The rules check is written once, in one place.

**Manual tools still work.** For card effects, tap a card and open **Manual tools**: wounds, stat modifiers until Dusk, engage/ready, move anywhere, destroy, Renown on locations (★ − / +), and Skip phase if the game ever gets stuck.

### Rulebook gaps and card quirks: how we read them
These are spots where the rulebook isn't explicit. If they're wrong, each one is a small change:
1. **Adjacency**: The Docks and The Grand Bazaar are *not* adjacent (only through The Forums). Every Home touches all three.
2. **Accepting a challenge**: the target starts with threat equal to the challenger's stat.
3. **Refusing** ends the challenge, with no duel.
4. **A second Armor, Attire or Weapon** destroys the old one, not the new one. **Offhand** attachments (e.g. Croc de Lion, Sturdy Shield) have their own slot: they don't count against the Armor/Weapon limit, but a character can have only one Offhand attachment.
9. **Printed "*+1"** (Leather Spaulders, Pompon, Through Thick and Thin) counts as +1; the asterisk's condition is in the card text, for the players to apply.
5. **Recruiting** doesn't need an en garde character, only one of yours at that location.
6. **The Challenge action uses Combat.** Card effects that issue Finesse or Influence challenges are handled with the manual tools for now.
7. **Initiative tie with a token holder**: the token passes to the next player clockwise (in 2 players, the other player).
8. **Round 1 of a duel** requires a card; if you have none and can't gamble, you may play nothing.

## Card automation: the engine

Cards are automated by small **scripts** (`src/server/cards/`), run by the **engine** (`src/server/engine/`). Five ideas make it work:

**1. The game is one process that can pause.** `flow.ts` is a *generator function*: a function that can stop halfway (`yield`) and be resumed later exactly where it left off. Whenever a player must decide, the code says `const answer = yield* ask({...})`. The game (`Game.resume`) shows the prompt and stops; when the player answers, it continues on the next line with all its local variables intact. Nested card effects are then just nested function calls (`yield*`), however deep they go. (`engine/proc.ts` explains this in more detail.)

**2. Everything that happens is an event, with a window before and after.** Moving, engaging, wounding, revealing, claiming, challenging, a round starting… all go through `happen()` (`engine/events.ts`):

```
before window  →  the change itself  →  after window
```

In each window, Forced abilities resolve first, then each player in turn (First Player first) may use a Reaction, round and round until everyone passes. A "before" listener can cancel the event (Stubborn: "cancel their movement") or change it (Breastplate: "reduce the number by one"). A Reaction's own effects are events too, so Reactions to Reactions just work. The card language survey found 26 event types; each card trigger maps to one of them plus a moment.

**3. Abilities follow the rulebook's pipeline** (`engine/abilities.ts`): choose the performer, choose targets, pay costs, then "targeted" and "announced" events (where Silver Spine and Night of Drinking cancel things), then the effects, then a Risk goes to the discard pile. Usage limits are tracked per card: Actions and Reactions once per Day, Techniques once per duel.

**4. Always-on text is recomputed, never stored** (`engine/modifiers.ts`). "Characters at this location cannot refuse challenges", "+1 Influence during pressures", "gains Sorcerer"… Each time the game asks for a stat or a trait, it adds up the printed value, the attachments, every active card's constant text, and lasting effects ("until the end of the Day"). Slower than caching, but it can never go stale: a card leaving play simply stops counting.

**5. A script reads like the card.** Here is Guild Triskelion:

```ts
// The equipped character gains Duelist.
// City Action: Engage the equipped performer • Issue a [Fin] challenge to target opposing character.
//   Only Leaders can refuse the challenge.
register('Guild Triskelion', {
  constant: (g, self) => [{ kind: 'trait', trait: 'Duelist', applies: (c) => c === hostOf(g, self) }],
  abilities: [{
    type: 'action', city: true, label: 'issue a Finesse challenge (only Leaders can refuse)',
    costs: [engagePerformer],
    targets: { foe: opposingCharacter() },
    *effect(ctx) { yield* challenge(ctx.g, ctx.performer!, ctx.targets.foe, 'finesse', ctx, { onlyLeadersRefuse: true }); },
  }],
});
```

**Where the engine reads the rules from.** Some timing questions aren't in the rulebook (Can you react to a Reaction? Is a cancelled Risk's cost still paid?). `docs/rulings.md` lists each answer: official Pine Box rulings first (archived on their forums), our own assumptions marked as such, and the code that implements each one.

**What's automated: every card that can be in a game** (418 of 423: 404 fully, 14 partly). The other five are location cards: the three City locations have no text, and Governor's Gardens and Ole's Inn belong to a layout this app doesn't use. The order they were done in followed how often their text comes up in a game:
- **All 10 Leaders**: in play in every game, all game long. Leaders share their name with a character card, so their scripts are registered separately (`register(name, script, 'leader')`).
- **All 57 schemes**: one per player every Day. The text above the bar resolves itself during Planning (no more "Resolve your scheme" prompt), the abilities below the bar work all Day. Four are flagged "partly": SailsDB only has shorthand text for them, to check against the printed card.
- **All 30 City Deck cards**, plus the old City Mercenaries and events that the City Updates replaced (in `characters-more.ts`).
- **Every character** (90): the 39 most-played first, then the other 51 in `characters-more.ts`. Several share their name with a Leader (Kaspar, Odette, Cesca…); those approach-deck versions have different text and their own scripts.
- **Every Risk** (162), in `cards/risks.ts` for the 146 added in December 2026, most-played first. Nine of them (Drinking Games, Improvising, Taunt, Carnaval, Roll the Bones, Robbery, Research, Nothing Personal, It's Personal) only have shorthand text on SailsDB: they are scripted from it and flagged "check the printed wording" until someone compares them with the real card.
- **Every attachment** (60), in `cards/attachments.ts` for the 47 added in December 2026.

The 14 partly automated cards are marked on their badge: 4 schemes (Castillian Caper, Rumours of the Crimson Roger, Shifting Blame, The Cat's Embargo), 9 Risks and Elisabetta Bonora's Technique only have shorthand text on SailsDB. They are scripted from that shorthand; the badge stays "partly" until someone compares them with the printed cards (the images are on Pine Box's image host, which the build machines here can't reach). `docs/rulings.md` lists how each shorthand was read.

Hover a card: the badge under it says whether the engine resolves it (⚙ Automated), partly (and what's left), or you do (✋ Resolve by hand). In the log, lines starting with ⚙ (in gold) are the engine using a card. The practice decks prefer automated cards, so a practice game shows the engine at work.

**Engine pieces added for the approach cards** (found by reading their text first): a *setup* event (Don Constanzo), paying a cost as an event ("While paying for a non-character card • It has −1 cost": Yevgeni), parley bonuses (Kaspar), intervening without engaging or while engaged (Odette, Mourad), "after an Action resolves" for every High Drama action (Soline), always-on changes to a duelist's combat cards (Yevgeni, Sanjay, Ren), granted abilities ("Your other Musketeers here gain 'Technique: +1 Riposte'": Jean Urbain), granted keywords (Cirilo: "Your Mercenaries gain Brute"), untargetable and protected characters (Mourad, Henri), collecting Renown as an event (Ekaterina), pressures that win ties or count only some characters, and location rules ("cannot be controlled": Leshiye, Motion to Delay).

**Engine pieces added for the Risks** (December 2026, again found by reading every card's wording first):

- **Maneuvers cost the card's wealth cost.** The rulebook (p. 20): "To use a Maneuver, the player must pay any and all costs." The combat values stay free. That's why Wily ("If this card was gambled, it has −1 cost") or Master of Valroux Style only make sense on cards whose only ability is a Maneuver. `engine/abilities.ts` `wealthDue()` decides when a wealth cost is paid: a Risk played (from hand or from elsewhere) and any Maneuver. The resolve prompt only offers a Maneuver you can afford.
- **Costs that depend on the performer or the target.** `Ability.costMod(ctx)`: "If your performer is a Hero or Knight, this card has −1 cost" (Heroic Intervention), "While this card is targeting a Hero…" (Triage). The engine checks affordability with the cheapest legal choice, then charges the real price once performer and targets are chosen. If that turns out unaffordable, the card goes back to your hand as if nothing happened.
- **"Ignore all costs"**: `Ability.waiver` (Matushka's Efficiency, Matushka's Song): "You may engage your performer. If you do, ignore all costs."
- **Pay rules**: `CardScript.payRule`, for "While paying for this card, Thugs cannot be spent" (Bravos) and "Alquimia and Discovery cards gain Wealth" (Panacea). `payWealth` and `canAfford` both follow it.
- **Extra actions.** "Take two more actions" (Strength of Ten), "then they may perform another action… they must be the performer" (Bloody Entrance, Cats in Every Corner). `grantActions()` queues them in `g.extraTurns`; `flow.ts highDrama()` gives the same player another turn straight away. For a required performer, `g.turnPerformer` filters the action list (`actions.ts available()`) and the card Actions (`abilities.ts performers()`), and Pass is only offered if that character has nothing to do.
- **Delayed effects** (`g.delayed`, type `Delayed`): "When that character is destroyed, put that risk into your hand" (Fate's Kiss), "At the end of the day, if you control that location…" (Devotion), "Until your next round, your Mercenary takes your wounds" (Answering the Call). A delayed effect is like a Forced ability that isn't printed on any card in play: `emit()` resolves it right after the Forced abilities. It can expire with a round, duel, action, phase or Day, like a lasting effect.
- **Final Strike** (A Heroic End, Overzealous) is a delayed effect: "if your participant is destroyed the round this card is played" = wait for their `destroy` event until the round ends.
- **Changing the duel's stat**: `setDuelStat()` (You Cheated!, Subtle). Restricted Hostilities reads `d.stat` every time, so threat already in play follows the new stat.
- **Replacing an announced combat card**: the `combatCard` event carries `data.card`, and a Reaction may swap it (Mireli's Revision discards it and gambles one for free). `gamble(g, d, me, { free: true })` doesn't count against Finesse.
- **An additional combat card**: `additionalCombatCard()` (Broken-time) adds a card's values to this round's card, and offers a Maneuver on it.
- **"During their next round" for gambling**: `d.noGamble` ("cannot gamble", Proper Drama) and `d.gambleChooser` ("you choose their combat card").
- **Threat that stays**: `d.holdThreat` (Second Wind) skips the conversion of threat into wounds for one round.
- **No more abilities**: `d.noAbilities` (Borets: "other Maneuvers and Techniques cannot be used").
- **A card makes someone intervene**: `d.forcedIntervener` (Heroic Intervention moves your adjacent character in, and they intervene without being asked). `d.blockIntervene` is "Other characters cannot intervene" (Ambush). `ChallengeOpts.beforeResponse` lets the target dodge first (Move Along: "They may move Home engaged. If they do, cancel the challenge").
- **What happened in the duel**: `d.wounded` and `d.destroyed` ("was wounded this duel", "after a duel where your adversary was destroyed").
- **Copying a Technique**: `copyEffects()` (I Know that Trick!) runs another ability's effects as if printed on the copying card (rulebook p. 28: self-references mean the copying card). Costs aren't copied.
- **A blank text box**: the `blank` Mod (Fate's Silence). `allMods()` drops the constant text of a blanked card, and `abilitiesOf()` returns nothing for it.
- **"You cannot lose control of it"**: the `keepControl` Mod (Indomitable Will). `claim()` and `makeUncontrolled()` both check it.
- **Uncancellable**: `Ability.uncancellable` and `GameEvent.uncancellable` (Unsanctioned Duel, Celerity). `happen()` ignores a cancel of such an event, and `useAbility()` ignores a cancel of such an ability.
- **Repeatable**: `Ability.repeatable` (Porté Travel). After the effects, you may choose new targets, pay the costs again and resolve it again (rulebook p. 30).
- **Pressure changes**: `PressureData` now records the final totals (`mine`, `best`) so Objection! can turn "succeeds by 1 or less" into a failure. `PressureOpts.bonus` (Pack Tactics: "+1 for each Thug moved") and `countFor` (Pull the Strand: "target opposing character adds to your total instead").
- **Redirecting Renown**: a 'before' Reaction to `renownAdded`/`renownMoved` may set `data.redirect` (Ussuran Intrigue: "move one of that Renown to their location instead"). `removeRenown()` is "Remove a Renown" (Arson).
- **Putting a card into play** that isn't mustered or recruited: `putIntoPlay()` (Bravos brings a Thug back from the discard pile).
- **"Until the action resolves"**: lasting effects can now last `'action'` (Fraternité). They end when the High Drama action is over; a duel is part of the action that started it.
- **Trait-gated Maneuvers** ("Scoundrel Maneuver", "Duelist Maneuver") now check the participant's trait.

**Engine pieces added for the attachments** (December 2026):

- **Equip restrictions**: `CardScript.canEquip(g, self, host, player)` ("May only equip to your Duelist", "Cannot equip to Sorcerers", Sturdy Shield's "2 Combat or more"). The Equip action only lists allowed characters (`actions.ts hostsFor`), and the `equip()` effect refuses the rest. The rulebook says an attachment goes on a card you control "unless otherwise specified"; `equipsOpponents` is that exception (Legion's Caress, Shackles).
- **Attachments that must stay valid**: `CardScript.mustStay` (Unsavory Salve: "If they lose their Weapon, destroy this card"). `happen()` checks it after every change. Other restrictions are only checked when equipping, as the rulebook only covers trait limits.
- **Setting a stat**: the `setStat` Mod (Corpse Speak: "[Inf] is set to 0") replaces the value after all other modifiers. A dash can't be set (rulebook p. 28).
- **Going to the discard pile**: `CardScript.whenDiscarded` replaces or follows it (Mysta sinks instead; Eager Blade goes to The Grand Bazaar). `Game.discard()` asks every card. At Dusk, a player's own card left at a location now goes to its owner's discard pile, not the City's.
- **Gambling**: `d.revealMod` ("reveal one less card next round", Gallegos Blade); a gamble always reveals at least one card. The existing `gambleExtra` Mod now also takes negative numbers (The Cat's Glass).
- **A chosen combat card**: `d.forcedCard` (Grandfather's Hammer: "Unequip this card and play it as your combat card. Gain Lethal"). The round skips the question and plays that card.
- **No Techniques next round**: `d.noTechniques` (Panzerhand). **Can't be swapped**: the `swap` restriction (Harpoon), checked by `swapParticipant()`.
- **Opponents can't move it Home**: the `protect` Mod now has `moveHome` (Lodestone).
- **Retargeting**: a Reaction to the `target` event may replace the target in the ability's `ctx.targets` (Cross of the Martyrs: "That opponent targets your performer instead").
- `destroySelf` joins the costs in `dsl.ts` ("Destroy this card • …").
- **Gambling from the bottom**: the `gambleFromBottom` Mod (Devil Jonah's Bones). `gamble()` asks the gambler "from the top or the bottom?"; from the bottom, the cards not played sink to the *top* instead.

**The last four cards with full text** (December 2026), which had waited for an engine piece:

- **Devil Jonah's Bones**: gambling from the bottom (above).
- **Forged for Battle** (scheme): "When your character issues a challenge or intervenes, you may engage a Weapon or Armor equipped to them. If you do, they gain +1 Finesse for the duration of the action. (Any number of times per day, once per challenge or intervention.)" It's written as a Reaction to the `challenge` and `intervene` events with `limit: 'unlimited'`; the event remembers it was used (`data.forged`), which is the "once per challenge" part. The bonus is a lasting effect `until: 'action'`.
- **Smuggling Run** (scheme): a `cost` Mod that knows the host, like Makepeace: +1 when an opponent equips a character at a City location where you have a Scoundrel.
- **Suffer Not the Wicked** (scheme): a `grant` Mod, like Jean Urbain: each wounded character of yours has "Technique: If your adversary is a Sorcerer • +1 Thrust". In a duel, Techniques are checked before a performer is chosen, so the condition reads `ctx.performer ?? ctx.self`.

**Engine pieces added for the last characters** (December 2026):

- **Who you may challenge** with the Challenge action (`actions.ts challengeTargets`): `challengeReach` widens it (Servo Scarpa challenges next door and moves there), `challengeLimit` narrows it (Wilhelm: only Villains, Sorcerers, Monsters), `mustTarget` forces it (Vladislav while en garde). The `issueChallenge` restriction stops a character challenging at all.
- **Refusing and intervening**: the `noRefuse` Mod (Mōri Daichi, Jesse Nkansa), `whileEngaged` for "may issue a challenge or intervene even while engaged" (Carmella, once per Day), and `engageInstead` on the intervene Mod (Rena engages her Weapon). `d.over` ends a duel on the spot (Sigurd: "Take the threat as wounds. The duel ends.").
- **Costs that know the host**: the `cost` Mod now receives the character an attachment is being equipped to (Makepeace: +1 for characters opposing him; Kalla: −1 for herself). `costOf(g, card, player, host)`.
- **Paying with a borrowed Wealth**: a Reaction to `payCost` can set `data.wealth` (Grand Merchant Anghos: "One of your attachments discarded this way gains Wealth").
- **Pressures**: `PressureData.counts` (a Reaction can restrict who counts: Claude de la Roche), the `pressureTotal` Mod ("+1 to your total": Solomonia), and `pressureAlso` ("Pressures at this location also add [Com]": So It Begins).
- **What an ability did**: `engage()` records what each ability engaged (`ctx.data.engaged`) and the pipeline marks abilities played from hand (`ctx.data.fromHand`), for "a Sorcery from your hand that engaged Ved'ma".
- **Copies that pay**: `performCopy()` (Cesca: "performs a copy of it, paying all costs") chooses new targets and pays the ability's costs; `copyEffects()` stays the free copy. `d.lastManeuver` lets Miyato and Ota copy the Maneuver they just used.
- **Set a stat from another stat**: `setStat` can take a function (Térence: "set his [Com] as equal to his [Inf]"), guarded against asking for itself.
- **Engaging from moving**: the Move action's engage carries `reason: 'move'` (Angeline Demone may discard a card instead).
- **Shared City events**: a Reaction on an uncontrolled City event ("if you control this location", Penya Shows the Way) is offered to every player, not just the First Player. `staysAtDusk` keeps a card at its location (Siren's Scream while it holds Renown).
- **Two cards with the same name**: the old City Mercenary "Angeline Demone" and the character "Angeline Dèmone" are the same name once accents go, so a script can be registered with its card type (`register(name, script, 'mercenary')`).

**Adding a card:**
1. Find its file in `src/server/cards/` (City Deck, Neutral, factions) and copy a similar card.
2. Quote the card text in a comment above the script.
3. Add a scenario to `test/engine.ts` that plays it and checks the outcome.
4. `npm test`. `test/real-cards.ts` then has bots play dozens of games with every scripted card, to catch crashes and dead ends.

**Safety net:** if a script ever throws an error, the game doesn't stop: the log says so, the manual tools still work, and "Skip phase" restarts the automation at the next phase.

### Testing the engine

- `test/engine.ts`: exact scenarios with real cards (from `test/fixtures/cards.json`, a copy of the SailsDB data), e.g. "Eko Sorridi wounds a character *before* it leaves", "two Forced abilities at once: the First Player orders them, and the order changes the outcome".
- `test/real-cards.ts`: bots (one chaos, one smart) play 40 complete games, each with a deck of 15 scripted Risks and attachments picked at random (×3), 5 random characters in each Approach Deck, and the old City Mercenaries and events shuffled into the City Deck. The chaos bot uses Actions, Reactions, Techniques and Maneuvers at random; the smart bot uses them when they look worthwhile. Every run tests a different mix, so run it a few times after a big change (`npx tsx test/real-cards.ts 200`). It can't tell whether a card did the *right* thing, but it finds crashes and stuck games quickly.

## Card automation roadmap

`scripts/survey/` reads every card and works out which engine pieces it needs; `docs/card-survey.csv` is the result, one row per card, with a `status` column to track progress. The plan built from it, seven milestones in the order that unlocks real play fastest, is in the roadmap doc: https://claude.ai/artifact/EHo64vQToNiX9GA9gYciyf

A second pass reads the *language* of every card rather than the cards one by one, so the engine can cover every wording before cards get scripted (otherwise a rare phrasing turns into a one-off hack later). It runs in five steps:

```
python3 scripts/survey/language.py   # cut each card into ability pieces, normalise icons and names
python3 scripts/survey/inventory.py  # pull out triggers, conditions, durations, targets, costs…
python3 scripts/survey/events.py     # group the triggers into 26 game events and their moments
python3 scripts/survey/effects.py    # list the ~45 effect operations, with the cards using each
python3 scripts/survey/export_language.py  # → docs/card-language.csv
```

`docs/card-language.csv` has one row per event or effect with every card that uses it, so when you build, say, the "would be moved" moment, you know exactly which cards to test it with. The *Engine spec* tab of the roadmap doc turns this into the list of engine pieces, the terms the rulebook leaves undefined, and the interactions most likely to cause bugs.

## Bugs found while building (and what they teach)

- **A tablet that got the phone layout.** Upright tablets were sent to the phone table, so an iPad showed small chips stretched across 834 px, with the guide, the question and the Approach Deck stacked over half the screen. Turned sideways, it got the desktop table squeezed by its two side columns, with the guide's text cut off. Found by Jeremy on a 2018 iPad Air. Lesson: a phone layout and a desktop layout don't cover the middle; test the sizes in between.
- **A class name already taken.** The log's chips were first called `.chip`, which is also the phone layout's card chip, so each combat value came out as a stacked little card. Seen only in a screenshot. Lesson: in one global stylesheet, prefix a new component's classes (`lg-…` for the log).

- **A tutorial opponent that never played.** The five-lesson series checked that every lesson *reached its end*, and it did, because the bot's script returned "pass" on every turn it had no line for. The tests were green; the lessons were dull. Jeremy found it in one play. The new test also counts the bot's turns and its passes (6 turns, 1 pass). Lesson: a test checks what you ask it to; "it finishes" isn't "it's good".
- **A question about a card nobody could see.** Greed asks who performs it, in the middle of a duel, and the duel arena covers the City, Kaspar included. The server tests answered it directly, so only the browser run showed it. Now the board folds the arena away when a question during a duel asks you to tap a card in the City, and opens it again afterwards (`arenaAuto` in `Board.tsx`). Lesson, again: look at the page.

- **A stacked deck that got shuffled.** Lesson 4 stacks the learner's Faction Deck, but Don Constanzo's setup text searches it for a Thug, and a search shuffles the deck afterwards. The lesson's hand came out random, one run in three. The fix puts the hand back on top when the lesson sets up (`dayTwo(… top)`). Lesson: "stacked" only holds until something shuffles.
- **The wrong copy of a card.** The guide finds cards by name. With a second copy of Arrogant in the deck, it sometimes picked that one instead of the one in hand, and the payment was refused. It now looks in play, then in hand, then the discard pile and The Locker, and only last in the decks.
- **A scheme that protected its own bait.** Lesson 2 first used Diplomatic Envoy to put Odette at The Forums, but its text says en garde Diplomats there can't be issued Combat challenges, so Terrell couldn't challenge her and the bot got stuck. Found by playing the lesson through (`test/play-lesson.ts`) before writing its text.
- **A name with a space at the end.** SailsDB's "When Least Expected " ends with a space, so looking it up by name failed. Card names are compared trimmed.

- **Cards nobody could scroll to.** With three characters at one location (the tutorial does this: Terrell, Kaspar and Angeline at The Forums), the row overflowed. It scrolled, with raw white browser scrollbars, and because the row was *centred*, the part that spilled past the left edge could never be scrolled back into view: Angeline was cut off. That's a known flexbox trap (`justify-content: center` + overflow). The fix doesn't scroll at all: the cards overlap to fit (*Crowded locations* above), and the row uses `safe center`. Lesson: test with the most cards a place can really hold, not the one or two of a quiet game.
- **An arena that pushed the table off the screen.** The duel arena was inserted above the City, so during a duel your own mat dropped below the window, and the hand, raised to pick a card, covered the City instead. It now lies over the City in the same space. Its background had to become opaque, and the City its own layer (`isolation: isolate`), or the City's coins and flags (high z-indexes) showed through it.
- **A log full of refreshes.** Each page refresh logged "X disconnected." then "X reconnected.". Now a reconnect right after a disconnect just takes the first line back (`Game.setConnected`).

- **A phone layout that was the desktop layout, squeezed.** Below 1100 px the old CSS only stacked the columns and shrank the cards, so on a phone the three locations became slivers and the question panel, docked at the bottom, covered the City. No amount of CSS on the same markup fixes that: there isn't room for three columns of real cards. The fix was a second layout with a different unit (chips), chosen in React (`phone.ts`), not just restyled. Lesson: when the screen is a third of the size, change what you draw, not just its size. (Seen only in screenshots at 390 × 844, again.)

- **Technique buttons nobody could see.** Scripted Techniques and Maneuvers were offered by the server (buttons `ab:0`, `ab:1`…), but the duel's resolve panel drew only the Riposte/Parry/Thrust dials and Resolve, so a player in the browser could never use them. The bots and the tests used them through the server, so everything passed. Found while writing the tutorial, whose step says "press Technique: Terrell Brandt". Lesson: tests that talk to the server don't test what the page shows; look at the page.
- **An Approach drawer that never closed.** It opens by itself in Planning, and closed only when the next question arrived. After Planning comes High Drama, with no question, so it stayed open over your Home. Found by the tutorial's browser run (it couldn't click Terrell).
- **Lost among your own tables.** Refreshing the page reconnected you to every game you had ever sat at, so the screen showed whichever game's update arrived last, and "Leave" didn't really leave: the next refresh pulled you back in. Found on the first day the site was live. Lesson: "reconnect after a refresh" needs to know *what* to reconnect to; the page now says which table it was at.
- **Your opponent could take over your seat** (security review, 4 Dec 2026). Your browser's random id was both your *password* (send it, and the server gives you your seat back) and your *name tag* (it was in the game state that opponents and spectators receive). Copy it into another browser, and you could see that player's hand and play for them. The same trick worked on the practice bot, whose id was just `bot:` plus the game id. The fix is a public id: a one-way hash of the secret (`identity.ts`). Lesson: never let the thing that proves who you are double as the thing that names you.
- **One bad message crashed the whole server.** `lobby:create` sent with no data threw an error, and Node stops the process on an uncaught error, ending every game for everyone. Now every socket handler runs inside try/catch (the `on` helper in `index.ts`) and checks the shape of what it receives. Lesson: the server must treat everything a browser sends as possibly hostile, since anyone can send messages by hand, without our page.
- **A test that failed one time in eight.** The save test's "carry on" game let bots play 100 decisions, and sometimes a bot won by then; a finished game isn't kept, so the restore returned nothing. It now tries again until it has a game still running.

- **Siege cards leaking into normal games.** The Siege cards were added to the card list like any other, and two things built decks from "every card we know": the quick test decks (so Captain Reis became a Leader you could pick, and practice games crashed when her Forced looked for a Siege deck), and the fuzz test's "old City cards" (it shuffled Siege events into a normal City Deck). Now the quick decks skip `deck: 'siege'` cards, and the fuzz test only takes City cards. Lesson: a new kind of card needs its own deck tag, and every "all the cards" list should say which decks it wants.
- **A server that wouldn't die.** The save test starts a server, kills it, and starts it again. Started with `npx tsx …`, `kill()` only stopped `npx`; the real server kept running, kept the port, and the second start never came up. Starting `node --import tsx …` directly fixes it. Lesson: know which process you are actually holding.

- **A test helper that answered the wrong question.** `pickPerformer` answered any prompt whose title contained "performer", including "target an engaged character at your performer's location", so a test picked Ved'ma as the target. Lesson (again): match the exact question, not a word that may appear in others.
- **No blank cards left to test with.** Once every Mercenary and character had a script, the scenario tests could no longer borrow "an unscripted Mercenary" to fill the City Deck. They now invent blank ones (`plainMerc`, `traitChar('Duelist')`).

- **Two Dames of Swords copying each other.** Dame of Swords copies a Technique on your participant's attachments, including another Dame of Swords, whose copy then copied the first one… The same lesson as the two Improvisings: a card that uses other cards' abilities must not reach copies of itself. Found by the bot games again.
- **A dagger that took a Weapon slot.** Main Gauche's text on SailsDB starts with a quotation mark (`"Offhand …`), so the Offhand check (a pattern that wanted the word at the very start) missed it, and equipping it would have destroyed the character's Weapon. Lesson: data from another site has stray characters; patterns that read it should allow for them.
- **A player's card thrown in the City's discard pile.** At Dusk, every uncontrolled card at a location went to the City discard. That was fine while only City cards could be there, but Eager Blade and Devotion leave a player's own card at a location. Now it goes to its owner's discard pile.

- **Two Improvisings asking each other forever.** Improvising offers "a risk in an opponent's discard pile that you could play". With an Improvising in *each* discard pile, checking whether one can be played asked whether the other could, which asked about the first… until the stack overflowed. Lesson: a card that looks at what other cards could do must not look at copies of itself. The bot fuzz test found it within a few hundred games.
- **A participant destroyed by their own Technique.** Syrneth Hand's cost wounded Tijani to death in the middle of choosing Techniques, and the duel then asked "what else can the dead character do?". The old code never asked that question with a cost attached; making Maneuvers cost wealth did. Now the duel checks the participant is still in play after each Technique, and their card does nothing if they're gone.
- **The bot couldn't pay for Panacea.** Panacea makes some cards count as Wealth while paying for it, but the bot counted every card the normal way, picked too many, and the server refused. The bot now tries small combinations until one is accepted. Lesson: when a rule changes how something is counted, every place that counts must know (the server did, the bot didn't).
- **A test that failed one time in six.** Practice decks now contain Manipulative, a Reaction to a character being mustered. When Bob's opening hand had it, the scheme test stopped at a Reaction prompt nobody answered. Lesson: tests built on random decks must answer (or decline) every question the game might ask.
- **Every Risk is scripted, so the tests lost their blank card.** The scenario tests filled hands with "an unscripted Risk" so that nothing would fire by surprise; there are none left. They now use an invented blank card (`test-plain-risk`).

- **A setup prompt nobody could answer.** Don Constanzo's "During setup" asks you to pick a Thug, but the server refused answers with "Waiting for an opponent": a game counted as *started* only once the phase left `setup`. Lesson: a status flag defined by one thing ("the phase") breaks when something new happens earlier. The fix defines it by what it means (the game process is running).
- **"Connecting to server…" that never went away.** The same race as the empty deck dropdown: the socket connected before the page started listening, so the page never heard "connect". Seen only by watching a real browser (Playwright) play a game.
- **The bot treated every card reveal as a gamble.** Fine when gambling was the only reveal; once schemes revealed cards ("draw two of these"), it answered wrong and the game stalled. The fuzz test caught it.

- **Risk Actions that never appeared.** An ability "must be in play" by default, but a Risk is used *from your hand*, so no Risk Action was ever offered. The bot fuzz test passed anyway, because bots just didn't play them; the exact scenario tests caught it. Lesson: random testing finds crashes, not missing features. You need both kinds.
- **"When equipping this card" never fired.** Object of Wonder's Forced ability triggers while the card is still in hand (or at a location), not yet equipped, so "only cards in play can react" missed it. The fix: abilities can say where the card must be (`zone: 'any'`), and the card an event is about is always checked.

- **Express 5 changed its wildcard route** from `'*'` to `'/{*any}'`, so the production server crashed at startup. Lesson: major version upgrades break things, so run the real build, not just dev mode.
- **The deck dropdown was empty.** The server sent the deck list the moment the socket connected, before React was listening for it. The fix is a `hello` handshake: the page asks for data once it's ready.
- **A UI test that clicked the wrong thing.** The scripted browser looked for the word "Done" and also matched it inside the instructions text. Lesson: in tests, target the *button*, not any text.
- **A test that froze forever.** The test hosted a fake SailsDB and then ran the importer with a *blocking* call, which froze the very process that had to answer the importer. Lesson: a process can't block while waiting on itself, so use the async version.
- **Blank page in the game.** A `useEffect` written as `() => el.scrollIntoView()` returned a value, and new Chrome versions make that a Promise. React expects an effect to return nothing or a cleanup function, so it crashed. Adding braces, `() => { ... }`, fixed it.

## Saving games

Games used to live only in memory, so a restart or a redeploy wiped them. Now every game is saved as it goes, and comes back when the server starts again.

**Why not just save the state?** The rules run as one paused process (the generator in `flow.ts`, see *Card automation*). A paused function can't be written to a file: where it is, and all its local variables, only exist inside the running program. So instead of saving *where* the game is, we save *how to get there*.

**The journal** (`store.ts`). Each game has a file `saves/<game id>.jsonl`, one JSON object per line:

```
{"v":1,"id":"0f36cb01","host":"Jeremy","seed":"…","cityDeck":[…],"botId":"bot:0f36cb01",…}   ← the header
{"t":"join","id":"…","name":"Jeremy","deck":{…},"cards":[…]}                               ← a player sits down
{"t":"act","player":"…","action":{"type":"respond","promptId":"…","choice":"choose",…}}    ← every action, as sent
```

Every successful join and action goes through `Game.recorder`, which appends one line. Appending is cheap, and a crash can lose at most the line being written. Bot moves are saved too: the bot plays through `handleAction` like a browser.

**Restoring** = replaying. On start-up the server reads every file, creates the game again from its header, and feeds the journal back through `addPlayer` and `handleAction`, as if the players clicked very fast. Players rejoin by refreshing the page: their browser still has the same player id.

**Same randomness, every time** (`rng.ts`). For the replay to end in the same place, every random thing must come out the same: shuffles, "discard at random", a tied Initiative, and even card ids and prompt ids (answers refer to them). So each game has a secret **seed** and its own random generator. While a game runs, `Game` swaps `Math.random` for its own generator and puts the real one back afterwards, so the rules and card scripts didn't need changing. Card ids come from the same generator: they still look random (an id must never give away which card it is), but they are the same on a replay. The seed never leaves the server; with it, a player could predict the shuffles. The City Deck is saved in the header too, in case the City Updates setting changes.

**When the code changed in between.** A replay runs the new code over old actions. Usually they still fit. If a new card script or a rules fix makes an old action impossible, the replay stops there: the game keeps the state it reached, its log says what happened, and the file is cut back to what replayed (so new actions follow the real state). The manual tools and "Skip phase" are there to fix anything.

**Housekeeping.** A finished game's file is deleted. Files untouched for 14 days are not restored (`SAVE_MAX_AGE_DAYS`). The folder is `SAVE_DIR` (default `./saves`, ignored by git).

**Tests** (`test/save.ts`): bots play games of different lengths, then each is restored from its file and compared with the original, for both players' views, prompts included (some stop mid-duel). It also checks a journal that no longer fits stops cleanly, and restarts a real server in the middle of a practice game.

## The tutorial

The lobby's **🎓 Learn to play** button starts one guided game against the bot: all of Day 1, up to Day 2's Planning, where you pick your next scheme and character yourself and the guide steps aside. Pine Box has no scripted first game: their Learn to Play book only has short examples (Terrell challenges Jean, Kaspar parleys to recruit Angeline…). So `src/server/tutorial.ts` turns those into one real Day, played by the real rules engine. You lead **Kaspar Dietrich** (Eisen); the bot plays **Odette Dubois d'Arrent** (Montaigne), and **she acts on every turn**.

**What happens, in order** (38 steps):
- Read about the table, your Leader and Dawn; pick Suffer Not the Wicked and Terrell Brandt in Planning. Odette's Épée Sanglante puts her Renown on The Forums too: that's where the fight will be.
- Move Terrell to The Forums. *Odette sends Jean there.* Move Kaspar there. *Odette comes herself:* 5 Influence against your 3.
- Recruit Angeline Demone by parleying with Kaspar (5 − 4 = 1 card). It's 5 against 5, a tie.
- *Jean challenges Terrell.* You accept. *Odette's Reaction tries to move The Grand Bazaar's Renown to The Forums;* you cancel it with **Greed** (your Reaction), performed by Kaspar.
- The duel: Yield with Terrell's Technique; *Jean plays Valiant Spirit with his Technique;* you gamble and pick Iron Reply; *Jean has no card left* and is destroyed.
- Angeline claims The Forums (5 against 3). *Odette plays A Costly Accord* (engage Terrell, or she claims): you engage him.
- Equip Breastplate on Kaspar. *Odette equips Éventail* (+1 Influence).
- Play Commanding: Odette goes Home. *Odette passes;* you pass.
- Read about Plunder (you collect The Forums' 2 Renown) and Dusk (The Grand Bazaar keeps its Renown, thanks to Greed).
- Day 2: pick any scheme and character you like. Then the guide ends and the game goes on as a normal game against the bot. **Skip** in the guide leaves it at any time.

Three pieces make it work:

1. **Stacked decks.** `new Game(host, { stacked: true })` deals the decks in the order given instead of shuffling them. `basicSetup()` puts the cards the tutorial needs on top (your Day 1 hand, the two cards your gamble reveals, Odette's hand, Angeline on The Forums at Dawn), then shuffles the rest once. (`tutorialSetup()`, the first version's decks, is still used by the siege tutorial.) The journal saves the decks, so a restored game deals the same.
2. **The guide** (class `Tutorial`, kept in `game.tutorial`). A list of steps. A step either **explains** something and waits for its button (`next`), or asks you to **do** one thing and waits until it is done (`done`, checked by `Game.handleAction` after every action, the bot's included). While a step is current, the Game asks the guide before accepting anything from the learner:
   - `checkAct` / `filter`: the High Drama actions the step allows. The card menus only show those.
   - `checkRespond`: answers to questions ("For this lesson, play Yield").
   - The manual tools are refused; the client hides them (no "More" in card menus, no Renown ± buttons).
   The rules engine still runs every rule: the guide only narrows your choices. Its texts are functions of the game state where numbers matter (the duel rounds are described from `duel.history`).
3. **The scripted bot** (`Tutorial.botMove`, written with `scripted()`). During the tutorial the bot follows a script instead of thinking. Its turns look at the game, not at the step number: Jean at Home → move him to The Forums; Odette at Home → follow him; you recruited Angeline → Jean challenges Terrell; you control The Forums → A Costly Accord on Terrell; Éventail in hand → equip it; otherwise pass. The script also says which Reaction to use (Odette's), where to put things (The Grand Bazaar's Renown, Épée Sanglante's Renown), which card Jean plays in each duel round and with which Technique, which cards pay its costs, and which target its Risk picks. Anything else falls back to the normal bot. `bot.ts` asks the guide first, and `holdsBot()` keeps the bot waiting while the guide is explaining, so it moves right after you've read about it.

**Demos.** Every action step has a `demo`: what a learner following the guide does at that point. `test/tutorial.ts` plays the tutorial through with them and checks its point (the bot acted on every turn but its last, Greed cancelled the Reaction, Jean was destroyed, The Forums was kept against A Costly Accord, 2–0 after Plunder), that a restored game comes back at the same step, and that the guide refuses other answers.

**Changing it.** Edit `STEPS` and `basicBot` in `tutorial.ts`. Then `npx tsx test/play-tutorial.ts basic` plays it and prints every step and log line, and `VERBOSE=1 npx tsx test/tutorial.ts` runs the checks with the step texts.

**History.** The first version (4 Dec 2026) had a bot that mostly passed. A five-lesson series, one per faction, followed (5 Dec), with each lesson's bot scripted for two or three moves and passing otherwise; Jeremy found the passive opponent made them pointless. On 11 Dec they were replaced by this single tutorial, where the bot plays a real opponent's game.

**Glowing.** Each step lists what to point at: card uuids, location ids, or parts of the screen (`ui:hand`, `ui:panel`, `ui:arena`, `ui:plaque-me`…). Cards carry `data-uuid` and places carry `data-tut`; `Coach.tsx` sets a `data-tutglow` attribute on the matches after every render, and `styles.css` makes them pulse. (React doesn't manage that attribute, so it never wipes it.)

**Saving.** The header records `stacked` and `tutorial: { learner, bot }`. The guide's progress isn't saved: every "Next" is a game action (`{ type: 'tutorial', cmd: 'next' }`) in the journal, and every `done` is re-checked after each replayed action, so a restored tutorial comes back at the same step.

**The City Under Siege tutorial** (`tutorial-siege.ts`, December 2026). The same guide teaches the solo mode: `new Tutorial(learner, raiders, 'siege')` uses the siege lesson's steps (`Tutorial.kind`, saved in the header). It's 26 steps, a first Day at Squall difficulty, with you leading Kaspar again:
- the Raiders, the win conditions, Siege cards and their flags;
- Reis making landfall;
- a Raid after every action;
- Julius challenging Terrell (Raiders only gamble, one card at a time, up to their Finesse);
- claiming against Blockade;
- Jemy bringing Cutthroats;
- Mary Galloway targeting Kaspar;
- Kaspar duelling the Reavers (Brute Squad);
- Blood Moon and Dread;
- the solo Plunder and Dusk.

There's no bot to script. Instead, the Siege deck is stacked, in two places:
- `siegeTutorialSetup` fixes the three Dawn cards and Reis's flag.
- Each action step lists the Siege cards its Raid needs (`Step.stack`), and the guide puts them on top of the deck when that step begins. Raiders' gambles come from the same deck, so a duel step stacks its gamble cards too (with a spare, so the Raid after the duel is right whether they gamble once or twice).

The step changes happen inside `handleAction`, so a replay stacks the same way. `VERBOSE=1 npx tsx test/tutorial-siege.ts` prints every step.

## Watching a game (spectators)

Anyone in the lobby can click **👁 Watch** on a game in progress. A spectator is just a socket that is in the game's room but isn't one of its players.

**What they see.** The server sends them `viewFor(null)`: the view of "nobody in particular". It's the same filter that hides your opponent's hand from you, applied to both players at once: no hands, no deck order, nothing facedown, no prompts and no actions. So a spectator can't learn anything a player couldn't, and can't tell one player the other's hand. (Hiding it on screen wouldn't be enough; see *The big idea*.)

**What they can do.** Nothing to the game: `game:action` from a spectator is refused like any other illegal action. They can chat, through their own message `game:chat` (players chat through a game action, which a spectator can't send); their lines show in the log as `👁 Carol: …`. In the sidebar, **⇄ View from …'s side** flips which player sits at the bottom. That's only on their screen (a `pov` state in `Board.tsx`), so the server doesn't care.

**Who's watching.** `Game.spectators` maps player id → name. In `broadcast` (index.ts), the server works out who is actually connected and watching, stores the names in `game.watchers`, and sends them to everyone in `GameView.watchers` (the sidebar shows "👁 1 watching: Carol") and to the lobby (`LobbyGame.watching`, shown on the Watch button). A refresh brings a spectator back to the game, like a player. **Leave** stops watching.

**Not saved.** Spectators aren't in the journal (they don't change the game), so after a server restart a spectator lands in the lobby and clicks Watch again.

**Tests:** the end of `test/two-players.ts` (Carol watches: sees no hands, gets no actions, can't act, can chat, is listed, comes back after a refresh, leaves).

## Leaving, resuming and ending a game

Games are kept until someone ends them (and saved across restarts), so a player can have several going at once. Three rules keep that easy to find your way around:

- **A refresh puts you back where you were, and only there.** The page remembers the table it's at in localStorage (`table`, set by every `game:state`, cleared by `game:left`) and sends it with `hello`. The server reopens that one table (`openTable` in `index.ts`). In the lobby there's nothing to remember, so a refresh stays in the lobby. (It used to rejoin *every* game you were in, and whichever answered last took over the screen.)
- **⟵ Lobby keeps the game.** `game:leave` takes you back to the lobby; your opponent sees you as away. The lobby lists the game under **Your games** with **Resume** (`game:open`). One browser sits at one table at a time: opening a table leaves the others (`leaveTables`).
- **Ending is explicit**, with one button whose meaning depends on the game (`game:end` on the server, `client/ending.ts` for the label):
  - **End game**: a practice game (bot, both sides, tutorial, City Under Siege) is deleted.
  - **Cancel game**: a game nobody has joined yet is deleted.
  - **Concede**: against a friend, the other player wins. It's a game action (`{ type: 'concede' }`), so the journal records it and a restored game ends the same way.
  - **Remove** (or **Clear the table** on the game-over panel): a finished game leaves your list. When every player has removed it, it's deleted. Finished games are also cleared away 2 hours after they end.

The lobby list (`LobbyGame`) now carries each game's player ids, mode, Day, phase and result. The page learns its own public id from `lobby:me`, so it can split the list into *Your games* and *Open tables* (finished games are never open tables). Only a player can end a game. Tests: the end of `test/two-players.ts`.

## Security: what a player can and can't do

Anyone on the internet can open the site, and anyone can send the server messages by hand, without our page. So the server trusts nothing a browser says. Checked in a security review on 4 Dec 2026, by attacking a running server with a script.

- **Who you are.** Your browser keeps a random secret in localStorage. The server never shows it to anyone. Everywhere in the game you are a *public id*, a one-way hash of that secret (`identity.ts`). Opponents and spectators see the hash, and they can't work back from it to the secret. Bot ids (`bot:…`), hotseat seats (`…:2`) and the Raiders' seat (`raiders:…`) can't be claimed, because every public id starts with `p_`.
- **What you see.** `viewFor` filters the state for each viewer: no opponent's hand, no deck order, nothing facedown. The random seed never leaves the server.
- **What you do.** Every action goes through the rules (`handleAction`), which check that it's yours and legal. Practice and tutorial games can only be watched, never joined.
- **Malformed messages.** Every socket handler runs inside try/catch and checks what it receives, so a bug or a junk message gives that player an error message and never stops the server. Messages over 100 kB are refused.
- **Spam limits.** One browser can have at most 5 unfinished games, and the server at most 300 (`MAX_GAMES`). Names are cut to 30 characters and chat to 300.
- **HTML.** Rules text from SailsDB is sanitized on the server (only `b`, `i`, `br`, `hr` survive) before the page shows it as HTML. Player names and chat are always shown as plain text.
- **Secrets.** The app has none: no API keys or passwords. `.env` is in `.gitignore` in case one is ever added; on Railway, secrets go in the service's Variables tab, never in the code.
- **Dependencies.** `npm audit` reports 0 vulnerabilities. `package.json` pins `ws` to a patched version through `overrides`, because `socket.io-client` pulled in an old one.
- **Not protected:** anyone can create an account-free game or watch any public game, by design. There is no login, so if someone copies your browser's localStorage, they are you.

## Hosting on Railway

Railway builds the app automatically from GitHub. It sees a Node project, runs `npm run build` (import the cards from SailsDB, then Vite bundles the React client into `dist/`) and then `npm start` (the Node server, which also serves `dist/`). No config file is needed.

1. Push this code to a GitHub repo.
2. In Railway: **New Project → Deploy from GitHub repo**, then pick the repo.
3. In the service's **Settings → Networking**, click **Generate Domain**. That URL is your site.
4. Optional: set the healthcheck path to `/health`.

Things to know:
- **Saved games need a Volume.** A Railway container's disk is wiped on every deploy. In the service, add a **Volume** (for example mounted at `/data`) and set the variable `SAVE_DIR=/data/saves`. Without it, games still survive a crash or restart, but not a deploy.
- **Run one instance only.** Both players must be connected to the same server process, so don't scale the service to several replicas.
- Railway sets `PORT` for you, and the server reads it.
- **`data/cards.json` is committed on purpose.** The build tries to refresh it from SailsDB, but if SailsDB is down (it's on Render's free tier and can be slow to wake), the import gives up without failing the build and the committed copy is used. Run `npm run import-cards` and commit the file now and then to keep that copy fresh.
- The code lives at https://github.com/jrekier/sails (branch `main`). Railway redeploys on every push to `main`.
