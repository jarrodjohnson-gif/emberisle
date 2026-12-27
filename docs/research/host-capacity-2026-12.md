# #3046: how many tables one host can carry, and what fails first

- gate worked: research
- date: 2026-12-27
- agent: Claude Opus 5.6
- host code measured: main at `31983a9`, unchanged
- machine: a cloud build machine, Intel Xeon 2.1 GHz, 4 cores, 16 GB, Linux, Node v22.24.0

**These are not numbers for Jarrod's PC.** They come from the machine above, with the players on the same machine as the host.
[Measure Jarrod's PC](#measure-jarrods-pc) says how to get his.

## Answer

- **The build machine carried 1,400 tables in all three runs, and 1,500 in one of three.** Past that, more than 5% of moves took over 100 ms to reach every player.
  Read this as roughly 1,300 to 1,400: the reviewer's one repeat, on another machine of the same model, carried 1,300 and not 1,400.
- **The processor gives out first.** The host does its work on one thread, and that thread is full at 1,500 to 1,600 tables. Memory and saving still had room.
- **At home the upload line should give out long before that.** One table sends about 35 KB a second, or 0.28 Mbit/s. This is arithmetic from the measured bytes. No test here had a slow line.
- **Players can still finish games past the limit.** At 1,700 tables no turn timed out and no player was dropped. Every move slows down: the median at 1,700 tables was 49 to 286 ms here, and 425 to 452 ms at 1,600 and 1,700 in the reviewer's repeat. Winning moves are slowest, up to 7.8 s.
- **The host allows 64 tables by default (`ROOM_MAX`).** On this machine that limit is far below what the processor can do.

## How it was measured

`server/host-load.mjs` starts the real host on a temporary folder and an unused port, then plays against it. It takes no address, so it cannot reach a live game.

- **Tables:** four kinds in turn. Four people; three people and a bot; the same with a watcher; five people, a bot and a watcher on the six-seat island. Four tables hold 15 people, 3 bots and 2 watchers.
- **Pace:** a person thinks 3 s on average before a move. A table chats or reacts every 20 s. In 30% of turns a person asks for a trade.
- **Stage:** each new table first plays up to 160 quick moves, so the tables are at mixed stages.
- **"To players":** from the moment a player sends a move until the last player at the table has the new state. This includes any wait before the host reads the move. `/metrics` starts its clock later, so it stays near 2 to 4 ms even when the host is overloaded.
- **Raised limits:** `ROOM_MAX`, `OPEN_CAP`, `OPEN_REFILL_MS`, `ACT_CAP` and `ACT_RATE`, through the test host's environment only.
- **Runs:** three of each. A range is the lowest and highest of the three.

## What is true

### Tables that fit

`node server/host-load.mjs --tables 1700 --from 1400 --steps 4 --seconds 20`, three runs. One run takes 10 to 25 minutes, because each new table first plays its quick moves:

| Tables | Sockets | Moves a second | 95% of moves reach players within (runs 1, 2, 3) | Host thread busy | Host memory (RSS) | Sent |
|---:|---:|---:|---:|---:|---:|---:|
| 1,400 | 5,950 | 440 to 445 | 33, 28, 72 ms | 91 to 96% | 781 to 816 MB | 48 to 49 MB/s |
| 1,500 | 6,375 | 473 to 478 | 41, 131, 130 ms | 95 to 98% | 811 to 838 MB | 53 MB/s |
| 1,600 | 6,800 | 487 to 504 | 156, 363, 259 ms | 99 to 100% | 818 to 845 MB | 55 to 57 MB/s |
| 1,700 | 7,225 | 503 to 537 | 301, 442, 195 ms | 99 to 100% | 820 to 824 MB | 55 to 59 MB/s |

What matters is moves a second, more than tables. At a 0.4 s pace (`--pace 0.4`), 230 tables made 540 to 542 moves a second and kept 90 to 91% of the thread busy.
A group that thinks longer than 3 s leaves room for more tables.

### Past the limit

- The host slows down evenly. It reached 503 to 537 moves a second at 1,700 tables, because players wait for the state before they move.
- No turn timed out, no socket dropped and no host error was logged in any of the three runs.
- 33 to 43 games finished in each 20 s step at 1,700 tables, and the next games started.
- Saves get slow. The `/metrics` p95 was 233 to 2,415 ms, against 70 to 154 ms at 1,400 tables.
- The winning move waits for two synced writes before anyone sees it (`settle` in `server/host.mjs`). The slowest move in each run at 1,700 tables took 3.1 to 7.8 s.
- One extra run at 300 tables and a 0.4 s pace logged each move over 500 ms. All 53 were winning moves.

### Ten minutes at half the limit

`node server/host-load.mjs --tables 750 --steps 1 --seconds 600 --restart`, three runs, first minute against tenth:

| | Run 1 | Run 2 | Run 3 |
|---|---:|---:|---:|
| 95% of moves reach players within | 7.2 → 5.7 ms | 4.5 → 5.8 ms | 4.9 → 5.2 ms |
| Host thread busy | 57 → 51% | 46 → 51% | 48 → 49% |
| Lowest heap in the minute | 87 → 93 MB | 89 → 95 MB | 85 → 98 MB |
| Host memory (RSS) | 500 → 555 MB | 490 → 543 MB | 518 → 560 MB |

- Delay does not creep up.
- Heap moves between 84 and 106 MB with no steady climb.
- RSS climbs 42 to 55 MB, and most of that comes in the first minutes. The last five minutes add 8 to 18 MB. Ten minutes is too short to rule out a slow leak.

### Rejoining after a restart

The host was killed without a last save, then started again. Every player dialled at once.

| Players | Runs | Host listens again after | Half the players back within | 95% back within | All back within | Not back |
|---:|---:|---:|---:|---:|---:|---:|
| 30 (8 tables) | 3 | 206 to 232 ms | 28 to 29 ms | 39 to 45 ms | 40 to 47 ms | 0 |
| 2,812 (750 tables) | 3 | 753 to 801 ms | 956 to 1,464 ms | 2,548 to 2,970 ms | 2,660 to 3,181 ms | 0 |

Times to come back count from the dial. A real page waits 1 s before its first redial. Play went on at the normal pace afterwards.

30-player command: `node server/host-load.mjs --tables 8 --steps 1 --seconds 10 --restart`.

### Size of one move

Every change sends each player the whole game as text.

| | 4 seats | 6 seats |
|---|---:|---:|
| One state, average at 1,400 tables | 22.0 to 22.4 KB | 29.8 to 30.2 KB |
| Largest seen at 1,400 tables | 25.5 KB | 32.9 KB |
| Corners of the board (`game.vertices`) | 6.5 KB | 9.7 KB |
| Edges of the board (`game.edges`) | 5.5 KB | 8.3 KB |
| Last 200 log lines (`game.log`) | 6.2 to 6.6 KB | 7.3 to 7.7 KB |
| Hexes | 1.3 KB | 2.1 KB |
| Players | 1.2 KB | 1.8 KB |

- The board is about 60% of a 4-seat state. Almost all of it stays the same from move to move.
- One move costs 109 to 112 KB across the whole table: every player, any watcher, and the log and chat lines.

### Busiest functions

`node server/host-load.mjs --tables 160 --steps 1 --seconds 20 --pace 0.4 --profile <file>`, three runs, share of the host's busy time:

| Function | Own time | With what it calls |
|---|---:|---:|
| `play` (`server/host.mjs:2166`): one move, start to finish | under 1% | 71.6 to 72.5% |
| `pushState` (`:1069`): the new state to every seat | 6.2 to 6.3% | 42.0 to 42.7% |
| `send` (`:225`): turns the state into text once per seat | 21.1 to 21.3% | 30.8 to 31.4% |
| `writev` (Node): hands bytes to the network | 11.2 to 11.3% | |
| `clone` (`src/lib/game/rules.ts:3`): copies the whole game for each action | | 14.3 to 14.5% |
| the save in `flush` (`:444`) | | 13.0 to 13.4% |
| `snapshot` (`:403`): turns a room into text for its file | 6.9 to 7.4% | 7.0 to 7.7% |
| garbage collection | 5.8 to 6.0% | |
| `runBots` (`:911`) | | 5.4 to 5.5% |
| `cue` (`server/cue.mjs:29`): reads a sound file and throws it away | | 2.8 to 3.2% |

## Fixes, ranked by gain and risk

| # | Fix | Evidence | Gain | Risk | Files | Done when |
|---|---|---|---|---|---|---|
| 1 | Compress the state updates. Already in work: #3089, PR #3117. | 109 to 112 KB a move | About 90% fewer bytes in the trial below. It costs processor time. | Medium | `server/host.mjs` | #3089's own test |
| 2 | Turn the board and the log into text once per move, not once per seat. | `send` own time, 21% | About 10% less thread time, about 9% more moves at full load (trial below) | Low: the message stays the same | `server/host.mjs` (`pushState`, `send`) | A proof compares the text of each state with `JSON.stringify` of the same message, at 4 and 6 seats, with fog and a watcher. The 160-table run's thread time falls by 5% or more. |
| 3 | Stop reading sound files on the host. `hear` drops what `cue` returns. | `cue`, 2.8 to 3.2% | Up to 3% | Low | `server/host.mjs` (`hear`) | `cue` is gone from the profile. `sound-prove` still passes. |
| 4 | Copy only what an action changes, not the fixed parts of the board. | `clone`, 14.3 to 14.5% | Up to 14%, not tried | Medium: a missed copy would change an earlier state | `src/lib/game/rules.ts` | `rules-prove` passes. A new check freezes the old state and plays full games. The profile shows `clone` under 7%. |
| 5 | Send the board and the log only when they change. | Board 60% and log about 29% of a 4-seat state | Most of the bytes, not tried. Smaller once fix 1 is in. | High: a new message shape, on host and page together | `server/host.mjs`, `src/lib/net/table.ts`, `src/lib/net/proto.ts` | Full games end in the same state on an old and a new page. Bytes a move fall by 70% with compression off. |

Do 2 and 3 first if the processor ever matters. For a home host, fix 1 matters most.

### Before and after, in a scratch copy

`node server/host-load.mjs --tables 160 --steps 1 --seconds 20 --pace 0.4`, three runs each, taken in turn:

| Host | Moves a second | Thread busy | Processor, all threads | 95% of moves reach players within | On the wire | Memory (RSS) |
|---|---:|---:|---:|---:|---:|---:|
| Before | 376 to 379 | 67 to 71% | 82 to 86% | 6.8 to 8.0 ms | 41.1 to 41.5 MB/s | 258 to 265 MB |
| Fix 2 | 378 to 380 | 61 to 64% | 76 to 79% | 5.2 to 5.8 ms | 41.0 to 41.3 MB/s | 277 to 287 MB |
| Fix 1, rough trial | 352 to 356 | 87 to 88% | 120% | 89 to 95 ms | 4.0 MB/s | 499 to 500 MB |
| Both | 350 to 365 | 83 to 87% | 115 to 121% | 62 to 115 ms | 4.0 to 4.1 MB/s | 501 to 513 MB |

Fix 2 was the one to try for the processor. At full load (`--from 180 --tables 330 --steps 4 --seconds 15 --pace 0.4`, last step) it went from 669 to 675 moves a second to 718 to 739.
Ten host proofs passed on that copy: metrics, views, fog-frames, feed, watch, net, persist, finish, play-again and steal-loss.

Compression trades processor time for bytes. The trial compressed all 680 sockets. PR #3117 has its own settings and stops at the first 400 connections, so these are not its numbers.
The test players also unpack on this machine, which makes the delay look worse than separate phones would.

<details><summary>Fix 2 as tried (not in this PR)</summary>

```diff
@@ -227,6 +227,21 @@
   if (ws && ws.readyState === ws.OPEN) ship(ws, JSON.stringify(msg));
 }
 
+// The board and the log are the same for every seat, so one push turns each into text once and drops it into every seat's state.
+// The result is byte for byte what JSON.stringify(msg) gives.
+const SPLICE = randomBytes(8).toString("hex");
+const SHARED = ["hexes", "vertices", "edges", "log"];
+function stateJson(msg, texts) {
+  const game = { ...msg.game };
+  for (const key of SHARED) {
+    if (!texts.has(game[key])) texts.set(game[key], JSON.stringify(game[key]));
+    game[key] = SPLICE + key;
+  }
+  let raw = JSON.stringify({ ...msg, game });
+  for (const key of SHARED) raw = raw.replace(`"${SPLICE}${key}"`, () => texts.get(msg.game[key]));
+  return raw;
+}
+
 function broadcast(room, msg) {
   const raw = JSON.stringify(msg);
   for (const seat of room.seats) if (seat.ws && seat.ws.readyState === seat.ws.OPEN) ship(seat.ws, raw);
@@ -1091,9 +1106,10 @@
     settle(room).catch((err) => console.error("result settle failed:", err));
     return;
   }
+  const texts = new Map();
   for (const seat of room.seats) {
-    if (!seat.ws) continue;
-    send(seat.ws, withFeed(room, seat.ws, seat.caps, {
+    if (!seat.ws || seat.ws.readyState !== seat.ws.OPEN) continue;
+    ship(seat.ws, stateJson(withFeed(room, seat.ws, seat.caps, {
       type: "state",
       you: seat.pid,
       game: viewFor(room.game, seat.pid, revealedFor(room)),
@@ -1105,7 +1121,7 @@
       serverNow: Date.now(),
       result,
       outcome,
-    }));
+    }), texts));
   }
   // Every seat has the state an accepted action led to. A win waits for its durable save above, and that wait counts (#2399).
   if (room.actedAt !== undefined) {
@@ -1114,7 +1130,7 @@
   }
   if (!room.watchers.size) return;
   const watched = { type: "state", you: null, game: watchView(room.game, revealedFor(room)), legal: legalFor(room.game, null), turnExtension: extensions(room).state(), turnDeadline, turnPlayer: soonest?.pid ?? null, serverNow: Date.now(), result, outcome };
-  const raw = JSON.stringify(watched);
+  const raw = stateJson(watched, texts);
   // Watchers with the feed share one string per mark: every watcher at the same mark gets the same envelope (#725).
   const byMark = new Map();
   for (const ws of room.watchers) {
@@ -1125,7 +1141,7 @@
     }
     const m = ws.feedMark;
     const key = m ? `${m.game}:${m.seq}:${m.n}` : "";
-    if (!byMark.has(key)) byMark.set(key, JSON.stringify(withFeed(room, ws, ws.caps, { ...watched })));
+    if (!byMark.has(key)) byMark.set(key, stateJson(withFeed(room, ws, ws.caps, { ...watched }), texts));
     else ws.feedMark = markAfter(feedOf(room), watched.game.seq);
     ship(ws, byMark.get(key));
   }
```

</details>

The compression trial changed one line: `perMessageDeflate: { threshold: 1024, clientNoContextTakeover: true, zlibDeflateOptions: { level: 1 } }`.

## Measure Jarrod's PC

1. Finish any game first, so nobody is playing while the PC is busy.
2. In the game folder, run `node server/host-load.mjs --tables 64 --steps 4 --seconds 30`. It takes a few minutes and cleans up after itself.
3. Read the last lines. They say how many tables kept 95% of moves under 100 ms.
4. If that is "the most tried", run it again with `--tables 400`, then higher.
5. Find the upload speed with any speed test. Divide the Mbit/s by 0.28. That is about how many tables the line can carry with today's uncompressed messages. Work it out again once #3117 merges.

The smaller of steps 3 and 5 is the limit. For example, 20 Mbit/s of upload is about 70 tables, and 10 Mbit/s is about 35.

A slow line also adds delay to each move. One six-seat move sends about 180 KB to five players and a watcher, which takes about 145 ms at 10 Mbit/s.
So the 100 ms goal can fail on a slow line with a single table.

## What I am not sure about

- **Windows.** The tool uses nothing that needs Linux, but it was only run on Linux.
- **The internet and the tunnel.** Every number is over the machine's own loopback. Distance, phones and the Cloudflare tunnel add delay that is not here.
- **The shared machine.** The host and the players share four cores. The players' own delay stayed under 6 ms, but a host with the machine to itself may do a little better.
- **People.** The players use the practice bot's choices at a steady pace. Real groups pause more, which is lighter on the host.
- **Memory a table.** RSS rose by about 0.4 MB a table between 160 and 1,700 tables, sockets included. The runs do not split table from socket.

## Prove output

`node server/host-load.mjs --tables 5 --seconds 30` ends by itself in 2 min 17 s with exit code 0. No process or folder is left. Ctrl-C leaves none either. `--url` and a bare address are refused with exit code 2.

```
Intel(R) Xeon(R) Processor @ 2.10GHz, 4 cores, Node v22.24.0, linux. The clients share this machine with the host.
A person thinks 3 s before a move. 30 s a step.

| tables | sockets | moves/s | to players p50 | p95 | max ms | /metrics p95 | lag p95 | save p50 | save p95 | thread % | cpu % | rss MB | heap MB | out MB/s | wire MB/s | KB/move | turnOut | dropped | won | client lag |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2 | 7 | 0.6 | 2.1 | 5.3 | 5.3 | 3.2 | 3.0 | 1.8 | 2.7 | 0 | 1 | 104 | 13 | 0.04 | 0.04 | 65 | 0 | 0 | 0 | 0.3 |
| 3 | 11 | 0.9 | 2.2 | 4.0 | 5.0 | 3.0 | 2.9 | 1.7 | 2.5 | 0 | 1 | 107 | 14 | 0.07 | 0.07 | 73 | 0 | 0 | 0 | 0.3 |
| 4 | 17 | 1.2 | 2.2 | 3.7 | 4.9 | 2.9 | 2.7 | 1.7 | 2.4 | 1 | 1 | 109 | 15 | 0.11 | 0.11 | 91 | 0 | 0 | 0 | 0.3 |
| 5 | 21 | 1.5 | 2.3 | 4.7 | 5.5 | 3.0 | 2.7 | 1.7 | 2.4 | 1 | 1 | 113 | 18 | 0.14 | 0.14 | 94 | 0 | 0 | 0 | 0.3 |

GET /metrics after the last step: {"uptimeSec":137,"gauges":{"rooms":5,"seated":19,"watchers":2,"sockets":21},"counters":{"messagesIn":578,"messagesOut":5395,"actionsAccepted":452,"actionsRefused":0,"turnOut":0,"takeOver":0,"rejoins":0,"letGo":0},"actionToBroadcastMs":{"p50":1.21,"p95":2.96,"max":4.99,"samples":439},"saveMs":{"p50":1.74,"p95":2.37,"max":6.08,"samples":175},"eventLoopLagMs":{"p50":0.71,"p95":2.68,"max":5.58,"samples":136}}
Most tables with 95% of moves at every player under 100 ms: 5 (the most tried)
One state message, 4 seats, bytes by field: game.vertices 6468, game.edges 5529, game.log 4952, game.hexes 1300, game.players 1173, turnExtension 99, feed 98, legal 90
One state message, 6 seats, bytes by field: game.vertices 9621, game.edges 8298, game.log 2094, game.hexes 2051, game.players 1794, game.lastProduction 285, game.variant 133, turnExtension 99
```

## Handoff

```
done: load tool, report, scratch trials of fixes 1 and 2
left: fixes 2 to 5 need issues; the numbers for Jarrod's PC need a run there
broke: nothing; no host code changed
next agent: re-run the 160-table line before and after any change to pushState, send or save
```
