# Host-button connection (issue #41)

Sources: build bible 2.2 and 10, and `server/host.mjs`.

## Where ServerUrl comes from

At startup, the first match wins:

1. `Saved/Config/host.txt`, first line, trimmed. The gear screen writes this file.
2. `-server=<url>` on the command line, for testing two clients on one PC.
3. The baked default `ServerUrl` in `DefaultGame.ini` under `[/Script/Emberisle.EmberisleSettings]`. That is the named-tunnel hostname from #60.

Turn `https://` into `wss://` and `http://` into `ws://`. The socket path is `/`, and avatars are `<ServerUrl>/avatars/<id>.jpg`.

## First message

The first frame on a new socket is always `hello`:

| Screen | Sends | Server answers |
|---|---|---|
| Host → Open table | `{ "type": "hello", "name", "color", "avatarId" }`, no `code` | `welcome { code, you, host: true }`, then `seats` |
| Join → Sit down | `{ "type": "hello", "code", "name", "color", "avatarId" }` | `welcome { code, you, host: false }`, then `seats`. Or `error`: "No table with that code", "Table full.", "Color taken.", or "Game already started." |
| Title, a 4-character code typed | `{ "type": "peek", "code" }` | `seats { code, seats[] }` without sitting down (empty for no table or a started game); no reply for a bad code or over the rate limit. See [color-peek.md](color-peek.md). |

`create` and `join` still work as aliases for older test clients.

### Join links (?code=)

Opening a `?code=<code>` link displays the join card (#1505).
The card shows player name and colour choices.
The primary button reads `Join table <code>`.
The code box, practice bots, hotseat, and Wayfarer controls are omitted.
Clicking `Join table <code>` sends `{ "type": "hello", "code", "name", "color", "avatarId" }`.
In the lobby, healthy connection status is hidden.
The Ready button toggles between `Ready` and `Cancel ready`.
Tapping the lobby code copies the full join link to the clipboard (#1430).

## After hello

| Server → client | Client does |
|---|---|
| `seats { code, seats[] }` | Redraw the lobby seats. `host: true` marks the host's seat. |
| `log { text }` | Show it on the lobby line, or the game log after start. |
| `state { you, game, legal }` | `you` is your game player id (`p0`..`p3`). `game` is `GameState`. Others' fortunes are zeroed and counted in `fortunes`, `deck` is empty, and `deckLeft` is the count. `legal` is what you may do now (see [placement.md](placement.md)). |
| `rolled { dice, sum, gains[] }` | Dice animation ([dice.md](dice.md)). |
| `tradeOffer { tradeId, from, give, want, seconds }` / `tradeClosed { tradeId }` | Trade toast |
| `error { message }` | Show it for 2 s and play `ui_error`. State did not change. |

Before `start`, seat ids are `s0`, `s1`, and so on. After `start`, `state.you` is the id to use.

### Compressed updates

The host compresses `state` messages for a browser that offers `permessage-deflate` (#3089). Everything else goes out plain, `welcome` and the profile messages above all: a secret must never share a compressor with text other people choose. A new message type stays plain unless `ship` in `server/host.mjs` is told to pack it.

- Each socket keeps its compressor between states, because a state is nearly the last one again. That costs about 200 KB per player, so at most `DEFLATE_MAX` sockets (400) get it. The next one is served plain.
- A client message still may not pass 16 KB, counted after unpacking.
- The plain size of packed states a client has not read yet is counted with pings, so `SEND_BACKLOG_MAX` cuts a client that stops reading as soon as it did before.

Proof: `server/deflate-prove.mjs`.

### Connection limits

These cover all of the host's connections together (#3134). The code is `server/connection-limits.mjs`. None of them refuses a new connection, so a player can always come back to a seat.

- **Connections with no seat and no table to watch:** at most `LOOSE_MAX`. The default is 200 plus every seat and watcher of a full host, 1,096 in all, because everyone comes back at once after a restart. Past that, the host lets go the oldest one of the address that has the most. Seats and watchers never count here; `ROOM_MAX` and `SPECTATOR_MAX` limit those.
- **Incoming messages:** each connection has a pace of 16 KB a second (`SOCKET_RATE`) after a burst of 128 KB. A message counts as its size plus 256 bytes. The host reads a faster connection later and drops nothing.
- **One address:** its connections with no seat also share a pace of 256 KB a second after a burst of 1 MB. The first message of a connection never waits, so sitting down and coming back are never held up. This wait is at most 60 seconds.
- **Heartbeat:** a connection that is waiting to be read is not cut for a missing pong. Its heartbeat starts afresh when the host reads it again.
- **Unsent updates:** at most `UNSENT_MAX` (128 MB) for the whole host. Past that, the host lets go the connection with the most. A seat is held as after any other drop.

Proof: `server/connection-limits-prove.mjs`.

## Reconnect

Notes: [docs/research/rejoin.md](../research/rejoin.md). `welcome` carries a per-seat `secret` (32 hex characters).

| Client sends | Server answers |
|---|---|
| `{ "type": "hello", "code", "secret" }` | `welcome` with the same `you` and `host` flag and the chat history, then `seats`, then `state` if the game has started. Or `error`: "No table with that code", "Seat is taken." (that seat's socket is still open), or "Seat is gone." |

On the host, during a game:
- A dropped socket keeps its seat. The table hears "<name> lost connection." and `seats` marks it `away: true`.
- After the grace (`GRACE_MS`, 90 s) the practice bot plays the seat ("(bot)" on the name). If nobody at all is connected, the bots wait for the first rejoin.
- A rejoin inside the hold (`HOLD_MS`, 10 min) gives the seat back, as a human with the original name, even after the bot took over.
- After the hold the seat is dropped for good and the bot keeps playing it. The room is deleted when no live or held seats remain.

Host restarts: after each change the host writes the room to `server/rooms/<code>.json` (`ROOMS_DIR` overrides the folder). It saves seats with their secrets, the game, and the chat. Sockets, timers, avatars, and an open trade offer are not saved. On boot it reloads every file and drops any saved more than 24 hours ago. Every restored seat is held as if it had just dropped, so the grace and the hold start again, and players return through `hello {code, secret}`.

In the lobby, a dropped socket holds the seat for `LOBBY_HOLD_MS` (90 s by default), clears Ready and marks the seat away. If the host drops while another seat is connected, the host role passes to a connected seat. A deliberate lobby Leave releases the seat immediately.

The browser stores the table code and seat secret in `localStorage` when available, so it can attempt a rejoin after a reload. After a connection drop it retries with backoff using the saved seat credentials; retries stop before the hold announced by the host expires. If storage is blocked, play still works but a reload cannot restore the saved seat. See [rejoin research](../research/rejoin.md) for retry and error details.

## Test

Run `cd server && npm install && npm run host`, then `npm test`. `table-prove.mjs` is a text-only client that does hello, joins, readies, starts, places, and rolls.
