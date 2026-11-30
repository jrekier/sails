# How Five Sails Online works

A guided tour of the code, in the order you'd want to read it.

## Run it

```bash
npm install
npm run dev        # open http://localhost:5173 in two browser windows (one private) to play yourself
npm run import-cards   # download the real cards from SailsDB (needs internet)
npm test           # ~110 automated checks across 3 test files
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
| `test/rules.ts` | 70 checks of the rules engine with exact numbers (planning, moves, claims, duels, costs, victory). |
| `test/two-players.ts` | Starts a real server, plays as Alice and Bob over the network, and checks prompts and hidden information. |
| `test/sailsdb.ts` | Runs a fake SailsDB and checks the importer, the City Deck and deck links. |

## Key concepts, explained once

**Card definition vs card instance.** `CardDef` is the printed card ("Castille Duelist, Combat 1"), and there's one per card in the database. `CardInstance` is one physical copy on the table, with its own wounds, engaged state and facedown state. Two copies of the same card are two instances sharing one definition.

**Owner vs controller.** The owner is whose deck the card came from (`null` for City Deck cards). The controller is who commands it right now. Recruiting a Mercenary sets its controller to you, while its owner stays the city. At Dusk, uncontrolled City cards get discarded and controlled ones go to their controller's Home.

**Random ids per card.** Every card instance gets a random `uuid`. If ids were card names, a hidden card's id would give away what it is.

**Socket.IO.** A normal web page asks the server for things. Socket.IO keeps a live two-way line open, so the server can *push* "here's the new state" to both players the instant anything changes.

**React's one-way flow.** The browser never edits the game state. It sends an action and waits. When the new state arrives, React redraws whatever changed.

## The table layout

The board follows the official Learn to Play layout, styled after Jigoku's online table:
- **Your mat** (stitched leather with printed slots): Approach Deck on the **left** of your Home, then the Faction Deck, discard pile and The Locker on the **right**. Your opponent sits across from you, so their mat is mirrored.
- **The City** runs between you: City Deck, The Docks, The Forums, The Grand Bazaar, City discard. Each location is a mat washed in its card's art, with a banner showing who controls it and its Renown coins. Your opponent's characters sit above the banner, the City card in the middle, yours below.
- **Sidebar**: a plaque per player (Renown, cards in hand, Crew vs Crew Cap, the ⚓ First Player token), plus the Day 1–5 and phase tracker.
- **Phase panel** (top right): whatever the server is asking you, your action prompt, or the duel scoreboard. Chat and the log are below it.
- **Hand**: fanned at the bottom; hover to lift it. The **Approach Deck** opens as a drawer when you tap its slot, and opens by itself during Planning.
- Card size follows your window height (`--ch` in `styles.css`). On phones, the layout stacks vertically and the phase panel docks at the bottom.

## Real cards: SailsDB

SailsDB (sailsdb.onrender.com) is the official card database. Its backend has a public JSON API, which we found by reading the site's own JavaScript: `sailsdb-backend.onrender.com/api/cards`, `/api/cards/<id>` and `/api/decks/<id>`.

- **At build time**, `scripts/import-sailsdb.ts` downloads all cards (423 as of Nov 2026) and saves them as `data/cards.json` in our own format. If SailsDB is down, the build keeps the old file or falls back to placeholders. It never fails.
- **Card art is linked, not copied.** Each card stores the URL of its image on Pine Box's image host, and players' browsers load it from there, the same as SailsDB does.
- **Decks**: paste a SailsDB deck link in the lobby. The server fetches that deck from the API when you create or join a game.
- **Rules text is HTML**, so the adapter keeps only `<b>`, `<i>`, `<br>` and `<hr>` and escapes everything else. Never put text from another site into your page without cleaning it.
- **The City Deck** has 30 numbered slots. The base set fills them, then the 2024 and 2026 City Updates replace some slots, applied in that order. Set the `CITY_UPDATES` environment variable to change which updates count.

## The rules engine

The game now runs the rulebook's structure itself. The card **texts** are still resolved by the players, as at a real table.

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
  - **Play a Risk** for its Action, or **use a card's Action**: this spends your turn, and you resolve the text yourself.
  - **Pass.**
- **Paying costs**: pick cards from your hand to discard. Each is worth 1; Wealth cards are worth 2 and go to The Locker. Negotiable cards offer **Parley** buttons: engage one of your en garde non-Mercenary characters there to lower the cost by their Influence. You can always Cancel.
- **Duels**: the target Accepts, Refuses (taking wounds equal to the challenger's Combat) or Intervenes. Each round, play a combat card from hand or **gamble** (top 2 of your Faction Deck: play one, sink the other; at most your Finesse per duel). Values resolve Riposte → Parry → Thrust, leftover threat becomes wounds capped by the adversary's stat (Restricted Hostilities), and the duel ends when no threat is left. Before resolving, you can adjust the values and mark **Lethal**; that's where Techniques and Maneuvers go.
- **Plunder**: Dominance check first, then each player takes the Renown tokens on locations they control. Players add conditional Renown by hand and press Continue. Then the Economic check (7+) and the Day 5 check with its tiebreakers.
- **Dusk**: locations become uncontrolled, everyone returns Home en garde, leftover City cards and Brutes are discarded, schemes go to The Locker, Day-long modifiers end, and everyone discards down to the Leader's printed Panache. Renown left on locations stays.
- **Destruction**: wounds ≥ Resolve sends the character to The Locker (Brutes go to the discard pile), and its attachments are discarded. If only one Leader is left in play, that player wins by Assassination.

**How a decision works: prompts.** When the rules need a choice, the server calls `g.ask({...})` with a title, buttons, maybe cards to select, and a `handle` function. The browser shows that in the bar at the bottom, and the cards you may pick glow. When you answer, `handle` runs and the game continues. The other player sees "Waiting for…".

**How actions work: the list is the rule.** `actions.available()` computes every legal action for the player whose turn it is. The browser shows them in the card menus, and `perform()` refuses anything not in that list. The rules check is written once, in one place.

**Manual tools still work.** For card effects, tap a card and open **Manual tools**: wounds, stat modifiers until Dusk, engage/ready, move anywhere, destroy, Renown on locations (★ − / +), and Skip phase if the game ever gets stuck.

### Rulebook gaps: how we read them
These are spots where the rulebook isn't explicit. If they're wrong, each one is a small change:
1. **Adjacency**: The Docks and The Grand Bazaar are *not* adjacent (only through The Forums). Every Home touches all three.
2. **Accepting a challenge**: the target starts with threat equal to the challenger's stat.
3. **Refusing** ends the challenge, with no duel.
4. **A second Armor, Attire or Weapon** destroys the old one, not the new one.
5. **Recruiting** doesn't need an en garde character, only one of yours at that location.
6. **The Challenge action uses Combat.** Card effects that issue Finesse or Influence challenges are handled with the manual tools for now.
7. **Initiative tie with a token holder**: the token passes to the next player clockwise (in 2 players, the other player).
8. **Round 1 of a duel** requires a card; if you have none and can't gamble, you may play nothing.

## Bugs found while building## Bugs found while building (and what they teach)

- **Express 5 changed its wildcard route** from `'*'` to `'/{*any}'`, so the production server crashed at startup. Lesson: major version upgrades break things, so run the real build, not just dev mode.
- **The deck dropdown was empty.** The server sent the deck list the moment the socket connected, before React was listening for it. The fix is a `hello` handshake: the page asks for data once it's ready.
- **A UI test that clicked the wrong thing.** The scripted browser looked for the word "Done" and also matched it inside the instructions text. Lesson: in tests, target the *button*, not any text.
- **A test that froze forever.** The test hosted a fake SailsDB and then ran the importer with a *blocking* call, which froze the very process that had to answer the importer. Lesson: a process can't block while waiting on itself, so use the async version.
- **Blank page in the game.** A `useEffect` written as `() => el.scrollIntoView()` returned a value, and new Chrome versions make that a Promise. React expects an effect to return nothing or a cleanup function, so it crashed. Adding braces, `() => { ... }`, fixed it.

## Hosting on Railway

Railway builds the app automatically from GitHub. It sees a Node project, runs `npm run build` (import the cards from SailsDB, then Vite bundles the React client into `dist/`) and then `npm start` (the Node server, which also serves `dist/`). No config file is needed.

1. Push this code to a GitHub repo.
2. In Railway: **New Project → Deploy from GitHub repo**, then pick the repo.
3. In the service's **Settings → Networking**, click **Generate Domain**. That URL is your site.
4. Optional: set the healthcheck path to `/health`.

Two things to know:
- **Games live in memory.** A redeploy or restart wipes the games in progress. That's fine for now; saving games in a database comes later.
- **Run one instance only.** Both players must be connected to the same server process, so don't scale the service to several replicas.
- Railway sets `PORT` for you, and the server reads it.
