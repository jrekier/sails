# How Five Sails Online works

A guided tour of the code, in the order you'd want to read it.

## Run it

```bash
npm install
npm run dev        # open http://localhost:5173 in two browser windows (one private) to play yourself
npm run import-cards   # download the real cards from SailsDB (needs internet)
npm test           # 46 automated checks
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
| `src/server/Game.ts` | **The referee.** It holds the state, applies actions, runs phase automation and builds each player's filtered view. |
| `src/server/index.ts` | The lobby and the connections (Socket.IO). It receives actions and broadcasts the new state. |
| `src/server/cards.ts` | The card database: loads `data/cards.json` (real cards from SailsDB), or invented placeholders if it's missing. Also builds a quick test deck per Leader. |
| `src/server/sailsdb.ts` | **Adapter** that translates SailsDB's data format into ours, and loads decks from SailsDB links. |
| `scripts/import-sailsdb.ts` | Downloads every card from SailsDB into `data/cards.json`. Runs on every build. |
| `src/client/App.tsx` | Keeps the latest state from the server and shows either the lobby or the board. |
| `src/client/components/Board.tsx` | Draws the table and the card menus. |
| `src/client/components/Card.tsx` | Draws one card (text and stats for now; artwork later). |
| `test/two-players.ts` | Starts a real server, plays as Alice and Bob, and checks that the rules and the hidden information hold. |
| `test/sailsdb.ts` | Runs a fake SailsDB and checks the importer, the City Deck and deck links. |

## Key concepts, explained once

**Card definition vs card instance.** `CardDef` is the printed card ("Castille Duelist, Combat 1"), and there's one per card in the database. `CardInstance` is one physical copy on the table, with its own wounds, engaged state and facedown state. Two copies of the same card are two instances sharing one definition.

**Owner vs controller.** The owner is whose deck the card came from (`null` for City Deck cards). The controller is who commands it right now. Recruiting a Mercenary sets its controller to you, while its owner stays the city. At Dusk, uncontrolled City cards get discarded and controlled ones go to their controller's Home.

**Random ids per card.** Every card instance gets a random `uuid`. If ids were card names, a hidden card's id would give away what it is.

**Socket.IO.** A normal web page asks the server for things. Socket.IO keeps a live two-way line open, so the server can *push* "here's the new state" to both players the instant anything changes.

**React's one-way flow.** The browser never edits the game state. It sends an action and waits. When the new state arrives, React redraws whatever changed.

## Real cards: SailsDB

SailsDB (sailsdb.onrender.com) is the official card database. Its backend has a public JSON API, which we found by reading the site's own JavaScript: `sailsdb-backend.onrender.com/api/cards`, `/api/cards/<id>` and `/api/decks/<id>`.

- **At build time**, `scripts/import-sailsdb.ts` downloads all cards (423 as of Nov 2026) and saves them as `data/cards.json` in our own format. If SailsDB is down, the build keeps the old file or falls back to placeholders. It never fails.
- **Card art is linked, not copied.** Each card stores the URL of its image on Pine Box's image host, and players' browsers load it from there, the same as SailsDB does.
- **Decks**: paste a SailsDB deck link in the lobby. The server fetches that deck from the API when you create or join a game.
- **Rules text is HTML**, so the adapter keeps only `<b>`, `<i>`, `<br>` and `<hr>` and escapes everything else. Never put text from another site into your page without cleaning it.
- **The City Deck** has 30 numbered slots. The base set fills them, then the 2024 and 2026 City Updates replace some slots, applied in that order. Set the `CITY_UPDATES` environment variable to change which updates count.

## Manual mode now, automation later

Right now the game is like playing at a real table: the app tracks everything and hides what should be hidden, but **you** apply the rules. You move cards, add wounds and claim locations yourself.

A few rules are already automated, so you can see what automation looks like (`Game.enterPhase`):

- **Dawn** deals one City card to each location.
- **Dusk** clears control, sends everyone Home en garde, discards leftover City cards and sends schemes to The Locker.
- **Wounds ≥ Resolve** puts a warning in the log.

Making the game smarter means moving more rules into that kind of code, one at a time. Good next candidates:

1. **Planning**: auto-draw Panache, compare scheme Initiative and hand out the First Player Token.
2. **Plunder**: auto-award Renown for controlled locations and check the three victory conditions.
3. **Turn order in High Drama**: whose action it is, and passing.
4. **Duels**: threat pools and Riposte, Parry and Thrust resolution. This is the big one.
5. **Card abilities**: one by one, like Jigoku's `server/game/cards/` folder.

## Bugs found while building (and what they teach)

- **Express 5 changed its wildcard route** from `'*'` to `'/{*any}'`, so the production server crashed at startup. Lesson: major version upgrades break things, so run the real build, not just dev mode.
- **The deck dropdown was empty.** The server sent the deck list the moment the socket connected, before React was listening for it. The fix is a `hello` handshake: the page asks for data once it's ready.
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
