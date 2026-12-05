# Rulings used by the engine

Where the comprehensive rulebook is silent, the engine follows these, in order of authority:
1. Official answers from Pine Box designers (given on their Discord and archived in the
   [Rules Questions forum](https://forums.pineboxentertainment.com/c/7sfsrules/28)).
2. Our own working assumption, marked **(assumption)**, chosen to be easy to change in one place.

Each entry names the engine code that implements it.

## Timing

| Question | Ruling | Source | Code |
|---|---|---|---|
| Who reacts first when both players have a Reaction? | The First Player has the first chance to act or react in any phase; then clockwise. | Comprehensive rulebook, *First Player Token* | `engine/events.ts` window order |
| Several effects at the same time (including Forced)? | The First Player chooses the order. | Comprehensive rulebook | `engine/events.ts` |
| Can you react to a Reaction? | Yes: a Reaction's own effects are events like any other, and open their own windows. **(assumption)** | not covered | `engine/events.ts` |
| Reactions during a duel round? | Yes, when their trigger happens. Breastplate's "Forced: During a duel" works once the challenge is accepted, not on a refusal; a Forced on a combat card works during the round. | [Breastplate timing](https://forums.pineboxentertainment.com/t/breastplate-timing-when-does-the-1st-forced-ability-trigger-will-the-2nd-forced-trigger-during-a-duel-refusal/4731), [Porte Travel in a duel](https://forums.pineboxentertainment.com/t/casting-porte-travel-with-a-sorcerer-in-a-duel/4772) | `rules/duel.ts` |
| When do "After a duel ends" Reactions happen? | After the Round Ends step, once no player has threat left. | [After a Duel Ends](https://forums.pineboxentertainment.com/t/after-a-duel-ends-when-exactly-may-i-play-a-reaction-to-this-trigger/4652) | `rules/duel.ts` `duelEnded` event |
| When is the Challenge action finished? | Only after the duel is played out or refused. "After an action" Reactions wait until then. | [Challenge action resolves](https://forums.pineboxentertainment.com/t/at-what-step-does-the-challenge-action-resolve-solines-reaction/4635) | `rules/actions.ts` |
| Is a cancelled ability's cost still paid? | Yes. Costs are paid right after announcing; a cancel stops the effects only. | [Let the Sword Decide](https://forums.pineboxentertainment.com/t/let-the-sword-decide-and-paying-costs-for-the-cancelled-effect/4632) | `engine/abilities.ts` |
| A target becomes invalid mid-resolution? | Skip the effects on that target; do the rest ("as much as possible"). **(assumption)** | rulebook says resolve as much as possible | `engine/effects.ts` |
| A card leaves play mid-effect? | Use its last known information. | Comprehensive rulebook | `engine/effects.ts` snapshots |
| A cost can't be paid? | The ability can't be announced. | Comprehensive rulebook | `engine/abilities.ts` `canPay` |
| Does a Maneuver cost the card's wealth cost? | Yes. "To use a Maneuver, the player must pay any and all costs" (p. 20); "any and all costs must be paid to use a card" (Learn to Play). The combat values are always free (p. 18). Cost reductions printed on cards whose only ability is a Maneuver (Wily, Master of Valroux Style, Status Matters) confirm it. Techniques never pay (p. 21). | Comprehensive rulebook pp. 18, 20, 21 | `engine/abilities.ts` `wealthDue` |
| A cost depends on the target ("while this card is targeting a Hero")? | The card is offered if the cheapest legal target is affordable; the real cost is charged once targets are chosen. If it can't be paid then, nothing happens and the card goes back to hand. **(assumption)** | not covered | `engine/abilities.ts` `useAbility` |
| "They may perform another action. It must be performed" (Bloody Entrance)? | The same player takes another turn at once, and only that character may perform it. Pass is offered only if they have no legal action. **(assumption)** | card reminder text | `rules/flow.ts` `highDrama`, `rules/actions.ts` |
| Final Strike? | The effect happens only if the participant is destroyed during the round the card was played, as soon as they are. | Comprehensive rulebook p. 26 | `cards/dsl.ts` `finalStrike` |
| Copying an ability (I Know that Trick!)? | Its effects resolve as if printed on the copying card ("this card" means the copier). Costs are not copied. | Comprehensive rulebook p. 28 | `cards/dsl.ts` `copyEffects` |
| Repeatable? | After it resolves you may pay the costs again (new targets) and resolve it again, any number of times. The Risk's wealth cost is not paid again. | Comprehensive rulebook p. 30 | `engine/abilities.ts` `useAbility` |
| "These effects cannot be cancelled"? | Cancels of the ability and of the events it causes (the challenge) are ignored. Effects that *reduce* (Breastplate) still work. **(assumption)** | not covered | `engine/events.ts` `happen` |
| "Until the action resolves" (Fraternité)? | Until the High Drama action is over; a duel is part of the challenge action. Our 'ability' event happens after targets are chosen, slightly later than "announcing" on the card. **(assumption)** | card reminder text | `engine/modifiers.ts` `expire('action')` |
| Do attachments become en garde at Dusk? | No: the rulebook's clean-up only says "Each character becomes en garde and moves to their Home" (p. 15). So an attachment engaged as a cost ("Engage this card") stays engaged until a card en gardes it. **Open question**: worth asking Pine Box, since it makes those abilities once per game. | Comprehensive rulebook p. 15 | `rules/flow.ts` `dusk` |
| An equip restriction stops being true ("May only equip to your Duelist")? | Nothing happens, unless the card says so (Unsavory Salve). The rulebook only covers trait limits (one Weapon…), where the controller destroys attachments until the limit is met. | Comprehensive rulebook p. 19 | `engine/events.ts` `dropInvalidAttachments` |
| Equipping to an opponent's character? | Only when the card says so (Legion's Caress, Shackles): "An attachment may only equip to a card you control unless otherwise specified." | Comprehensive rulebook p. 19 | `rules/actions.ts` `hostsFor` |
| "Set to 0" (Corpse Speak) vs other modifiers? | The set value wins over every modifier. A dash can't be set or modified. **(assumption** for the order; p. 28 for the dash) | Comprehensive rulebook p. 28 | `rules/stats.ts` `stat` |
| "At the end of the day" (Devotion)? | Checked as Dusk begins, while locations are still controlled. **(assumption)** | not covered | `cards/risks.ts` Devotion |

## Terms

| Term | Reading | Source |
|---|---|---|
| Opposing / opposed | An enemy character at the same location. | Rulebook glossary |
| Enemy | A character an opponent controls, anywhere. **(assumption)** | not defined |
| Adjacent | Docks–Forums–Bazaar in a line; every Home is adjacent to all City locations. A player can never move a character into an enemy's Home. | Rulebook, *City* |
| Outermost locations | The Docks and The Grand Bazaar. **(assumption)** | not defined |
| Adjacent, for "your adjacent performer / Thugs" | A character at Home is adjacent to every City location (Heroic Intervention, Pack Tactics, Provoking the Pack). **(assumption)** | Rulebook, *City* |
| Spend a Renown | A Renown from your own pool goes back to the supply. **(assumption)** | not defined |
| Targeting | Intervening changes who is targeted, not who targeted: an intervener counts as targeted. | [Vittoria Anselmo](https://forums.pineboxentertainment.com/t/vittoria-anselmo-reaction-usable-if-vittoria-intervenes/4661) |
| Resolve | Always the full printed Resolve (plus modifiers), regardless of wounds. | [Collected rulings](https://forums.pineboxentertainment.com/t/7th-sea-collected-rulings-faq-pre-kickstarter-release-rewordings/4586) |
| Gambling limit | Counts gambles made in the duel so far, even if a new character swaps in. | [Bastien's trait](https://forums.pineboxentertainment.com/t/bastiens-trait-re-swapping-characters-into-the-duel/4630) |
| City Action effects | Stay at the location where the ability is used, unless the effect says otherwise. | Learn to Play |

## Card-specific

From the [collected rulings thread](https://forums.pineboxentertainment.com/t/7th-sea-collected-rulings-faq-pre-kickstarter-release-rewordings/4586) and the forum topics linked above:

- **Breastplate:** its trait only works while equipped. The "During a duel" Forced reduces the first wound each round; the other Forced also works on refusal wounds.
- **Daniella:** her Technique is once per Day (not reminder text).
- **Vladimir** must be targeted if able.
- **Sigurd** has Combat/Finesse 0, not a dash.
- **Status Matters:** its Action is not a City Action. **Sanjay's** Action counts as a City Action and requires opposition in the City.
- **Roll the Bones:** sink all unused cards. We read "Add its combat values to this instead, sink all gambled cards" as: all revealed cards sink, including the one whose values were added; the gamble is free (doesn't count against Finesse).
- **Porté Travel vs Predatory Pursuit:** the duel ends first, then the pursuit.
- **Rough 'Em Up:** the Thug can be destroyed during the fight to gain Lethal, after threat resolves and before the round ends.
- **Cesca del Rosso** reacts after a Sorcery action resolves (updated card), never mid-resolution.
- **Maryam's** Forced fires on the first Risk to target her each Day, whoever controls it.
- **Parley Gone Wrong** counts only Renown added or moved by schemes or card effects.

- **The Cat's Glass:** "the adversary" is the participant on the other side from the Glass's controller. **(assumption)**
- **Eager Blade:** "Add it to The Grand Bazaar" leaves it there uncontrolled, so any player with a character there can equip it (paying its cost). It still belongs to its owner, so it goes back to their discard pile (and then to the Bazaar again) when it leaves.
- **Grandfather's Hammer:** used at the start of your round, it replaces the choice of combat card for that round.

- **Sigurd Ulfsen and Vladislav Novikoff:** SailsDB gives each card the other one's text (the card named Vladislav says "Sigurd's [Com] cannot be increased…"). We script each SailsDB entry with the text it carries, applied to itself. If the names are fixed upstream, the two scripts should swap names.
- **Lorenzo de Zepeda:** "resolve it as if you are not the first player" sets a flag that effects check when they resolve (Patricia Moustakas). Conditions checked when an ability is announced (Adaptable's two Actions) are not affected. **(assumption)**
- **Tomas E Spielen** catches attachments discarded or destroyed by an effect. One that is discarded because its character left play goes straight to the discard pile (no event to react to). **(limitation)**
- **Uwe Zimmerman** "may be considered a Mercenary" only where a card asks with `hasTraitFor` (as with Daniella's Sorcerers). **(limitation)**
- **Joern Keitelsson:** his −3 Resolve during Dusk is checked as Dusk begins, so he is destroyed then if his wounds reach it.
- **Penya Shows the Way, Siren's Scream:** "if you control this location": any player may use an uncontrolled City event's Reaction; the card checks who controls the location.
- **Governor's Gardens and Ole's Inn** are location cards for a layout this app doesn't use (it has The Docks, The Forums and The Grand Bazaar), so they have no script.

- **Forged for Battle** (our assumption): the trigger isn't labelled Reaction, but it's optional and happens "when" something happens, so it's resolved in that event's after window like one. "Once per challenge or intervention" is tracked on the event, and "any number of times per day" means no Day limit. The bonus lasts "until the action resolves", like Fraternité. (`cards/schemes.ts`)
- **Devil Jonah's Bones** (our assumption): the gambler chooses top or bottom before revealing, even when an opponent picks the card to play (Proper Drama). Cards revealed from the bottom sink to the top. (`rules/duel.ts` `gamble()`)
- **Smuggling Run**: "a character opposing your Scoundrel" = an opponent's character at a City location where you control a Scoundrel (the same reading as Makepeace).

### Risks scripted from SailsDB shorthand (check against the printed cards)

SailsDB only has abbreviated text for nine Risks. They are scripted from that text and marked "partly automated" until checked:
- **Drinking Games:** pressure your performer's location with Resolve; if successful, engage a character there.
- **Improvising:** play a Risk's Action from an opponent's discard pile, paying its costs; it sinks afterwards, and Improvising goes to The Locker.
- **Taunt:** "enemy" read as any opponent's character not already at your performer's location.
- **Carnaval:** City Action (first player only): engage your en garde performer, their location becomes uncontrolled. Action (not first player): discard any available City card.
- **Robbery:** the Maneuver may also take an attachment from the adversary.
- **Research:** your opponent picks one of three differently named cards from your discard pile for your hand.
- **Nothing Personal:** wound the adversary; then, if your participant has 3+ Combat, the adversary's controller chooses another wound or losing control of the location (if they control it).
- **It's Personal:** only if your participant was wounded earlier in this duel.
- **Roll the Bones:** see above.
- **Elisabetta Bonora** (a character, not a Risk): her "Sorcerer Technique: -1[Thrust]" is read as "the adversary's next combat card has −1 Thrust".

## City Under Siege (the solo mode, Blood & Salt)

Source: Pine Box's 2-page rules insert *City Under Siege* (posted on the PBE Discord, 26 Mar 2026) and the Siege cards themselves (transcribed into `data/siege.json`). The insert says: "While most interactions are covered, there may sometimes be ambiguity… players should **Appeal To Drama**". Where the engine has to decide, these are our readings. Code: `src/server/siege.ts`, `src/server/cards/siege.ts`.

**From the insert (implemented as written):**
- The Raiders are a seat of their own: no hand, no Approach Deck, no Home. The Siege deck is their deck ("considered a player's deck for the purpose of any effects"); empty → shuffle the Siege discard pile.
- Dawn: a Siege card on each location, The Docks first. Raiders enter en garde. Your City Deck is set aside and only used by card effects.
- Planning: the Raiders choose nothing; you are always the First Player. Reis's Forced resolves at the end of Planning.
- High Drama: after every action you take, Raid (discard the top Siege card, resolve its Raid). Two passes in a row end the Day, with no Raid after the second.
- Performer: en garde Raiders, highest Bearing, then Appeal to Drama; a Raider that can't perform the Raid is skipped. Target: characters the Raider opposes, most wounds, then lowest Resolve, then Appeal to Drama. A moving Raider must change location; otherwise the next eligible Raider moves.
- Duels: Raiders always accept, play only by gambling, reveal exactly one card, and gamble at most their Finesse times.
- Plunder: Raiders take 1 Renown per Raider at each uncontrolled location (capped by the Renown there).
- Victory: Pillage (7+ and the most; Raiders win ties), Blockade (no location controlled at Plunder), Execution (your Leader is destroyed), Undaunted (no winner at the end of Plunder on Day 5).
- Raiders' Code: moving a Raider Home is cancelled; they stay in the City at Dusk (but go en garde); they can't control locations; discards reveal the top Siege card, which you sink or return.

**Our readings (assumptions):**
1. **Appeal to Drama = you choose.** "If the Raider player would ever be required to make a choice, choose for them." Every tie, and every question the rules would put to the Raiders, is asked to you; Raider questions are marked "⚔ For the Raiders" (`Game.ask`).
2. **Who is a Raider:** every character the Raiders control. Deargh Kilgore is printed without the Raider trait (Villain - Mercenary - Highland Marches), but he plainly fights for Reis: without this, Bombardment would wound him and he could never perform a Raid.
3. **Out of gambles:** "they can no longer gamble and take all threat as wounds" is read as playing no card that round: the threat becomes wounds the normal way, Restricted Hostilities included.
4. **The Raid card is discarded first, then resolves.** So "Flag a location" in a Raid discards and reads the *next* card.
5. **Extra actions** your cards grant ("take two more actions") are actions you take: the Raiders Raid after each of them.
6. **Alec Mercer** ("After a player claims this location • Raid"): one extra Raid after the claiming action, before the usual one.
7. **Moves by Raid abilities don't engage** (they are effects, not the Move action).
8. **Raid choices the insert doesn't cover:**
   - **Marauders** ("to an adjacent location with target character"): the character is chosen by the targeting rule among your characters at locations adjacent to the Raider, and the Raider moves there.
   - **Deargh Kilgore** ("a location with more Renown"): if several qualify, the one with the most Renown, then Appeal to Drama.
   - **Julius Caligari** ("the location with the most Renown"): ties are an Appeal to Drama.
   - **Riant Gaucher:** if no Raider can move to the flagged location, nobody is wounded (the wound is for characters opposing the Raider that moved).
   - **Mary Galloway:** an engaged target can't engage, so it suffers the wound.
   - **Walk the Plank:** the target is moved to the flagged location, without engaging.
9. **Reis's "a location with no Renown"** is chosen after she adds a Renown to her own location; if several have none, you choose; if none, nothing.
10. **Reis's Scythe:** the "+2"/"+4" in the seal is a Resolve bonus (the other numbers are stat bonuses, as on other attachments). "Cannot be moved, destroyed, or sent to The Locker" is applied through the engine's `cannot` rules.
11. **Raiders' discards:** if you choose to *return* a revealed card, the next discard would reveal the same card, so it stops there.
12. **Blockade and Dominance** are checked at the start of Plunder (where the rulebook checks Dominance), Pillage and your Economic Victory after the Renown is collected.
13. **The default City Deck** for a solo game is today's City Deck without its events and without Julius Caligari (20 cards with the 2026 City Update), as the insert allows.
