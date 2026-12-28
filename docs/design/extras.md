# Table extras

Five optional extras, each with its own switch in Game options. All five start off.
A table with every extra off plays, looks and saves exactly as before.

Asked for by Mason on 2026-12-26 in the agent 2 project: build all five ideas and make each one toggleable, for fun.

## The five

| Extra | Name in code | What it does |
| --- | --- | --- |
| Volcano | `volcano` | The wastes are a volcano. Every fifth 7 it erupts. The lands around it pay nothing for 4 rolls. Then each pays one extra the next time its number comes up. Nothing is destroyed. |
| Two against two | `teams` | Four players. Partners sit across from each other and add their points together. On your turn you can pass goods to your partner. The wayfarer never steals from a partner. |
| Message in a bottle | `bottle` | After 5 rolls that pay you nothing, a bottle washes up on your shore. Open it for one good from the bank. |
| Champion's flag | `flag` | In a rematch, the last winner's first piece flies a gold flag. It changes nothing in play. |
| Rivalries | `rivals` | Online, a friend's card in the lobby shows your record against them. A win that ends a run of two or more says so. |

## Rules that need spelling out

- **Rich soil lasts for one roll of its number**, even when that roll pays less or nothing because the wayfarer is there or the bank is short.
- **One volcano.** The five and six seat island has two wastes, and only one of them is the volcano.
- **7s and bottles.** A 7 neither counts as a dry roll nor starts the count again.
- **Opening a bottle.** You can open it on anyone's turn, except while hands are being discarded. Bots open theirs at once.
- **Pairs need four players.** With three, five or six seats the other extras still work and there are no pairs.
- **The pair's win line** is 17 points, or 12 in a game to 7. Those lines make a game of pairs last about as many rolls as a normal game, measured on bot games.
- **Monopoly takes from your partner too**, as from every other player.
- **Bots leave a partner's land alone.** They move the wayfarer onto it only when no other hex would do. The host does the same when it moves for a person who ran out of time.
- **Only the player whose turn it is can win**, as in the normal game. The win counts for both partners' profiles.
- **Rematch.** Partners stay together when the same four play again.
- **Rivalries** need both players to have a profile. The host counts finished games that both played, from its own records. It keeps no new data.
- **Fog.** A hidden hex never gives away the volcano, ash or rich soil.

## Where it lives

- `src/lib/game/extras.ts` holds the rules. It loads only when an extra is on, and registers `turnRules.extras`, as `expanded.ts` does for paired turns.
- `src/components/game/GameExtras.tsx` holds the switches, the lobby line, How to play and the rival's record. `ExtrasRow.tsx` holds the tray line, in its own chunk.
- The tray keeps one height all game (`extras-row.css`). A table where a button can come has 44 px for the line; a table with only the volcano has 20 px. On an upright phone a picker takes the place of the line and the hand together, and each good shows how many you hold. On a computer it takes the place of the line.
- `src/lib/scene/extras-scene.ts` draws the volcano, the flag, the bottles and the ring round rich soil.
- `server/extras.mjs` holds the host's part. A page from before extras is told to reload when it tries to join a table that has them.
- `GameState.extras` is the only saved field. It is absent when every extra is off.

## Proofs

- `npm run extras-prove`: the rules on real games, and a whole online game with all five on.
- `npm run extras-ui-prove`: the switches, tray, lobby, rival's card and win screen, in a browser at five sizes.
