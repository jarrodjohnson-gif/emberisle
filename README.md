# Emberisle

A private island settler game for Jarrod and friends. One person hosts a table on their PC, and the others join with a four-character code. It is 3 or 4 players, first to 10 points (or 7 if set), on one island of 19 hexes. The full rules are in [Rule set](#rule-set) below.

**Play in the browser: <https://jarrodjohnson-gif.github.io/emberisle/>** (GitHub Pages: `main` is published nightly, or on demand from Actions → Pages → Run workflow). The old Netlify site is frozen until 2026-10-26 and is no longer updated.

**The task list is the [GitHub issues and milestones](https://github.com/jarrodjohnson-gif/emberisle/milestones), not this repo.** This file says what the game is and how the code works. How work is organized, and how any AI picks up the next step, is in **[docs/FRAMEWORK.md](docs/FRAMEWORK.md)** (the Fractal Build).

---

## Contents

1. [Rule set](#rule-set)
2. [What exists](#what-exists)
3. [Run it](#run-it)
4. [How work is done](#how-work-is-done)
5. [What an AI can and cannot do here](#what-an-ai-can-and-cannot-do-here)
6. [Architecture](#architecture)
7. [Repo map](#repo-map)
8. [Messages between client and host](#messages-between-client-and-host)
9. [Tests and proofs](#tests-and-proofs)
10. [Done: what 100% means](#done-what-100-means)
11. [Names and words](#names)
12. [Do not](#do-not)

---

## Rule set

Three or four players. First to 10 points wins (7 if the table picks it, see Table options). One island of 19 hexes.

### Land

Each hex is forest, hills, pasture, fields, mountains, or the wastes. A token from 2 to 12 sits on every hex except the wastes. There is no 7 token. The wastes produce nothing. New boards place the tokens in the official spiral order, starting at a seeded corner and skipping the wastes. The generator also supports a random deal that keeps 6 and 8 apart.

### Pieces

| Piece | Cost | You start with |
|---|---|---|
| Path | 1 wood, 1 brick | 15 |
| Outpost | 1 wood, 1 brick, 1 sheep, 1 wheat | 5 |
| Stronghold | 2 stone, 3 wheat, on an outpost you own | 4 |
| Fortune | 1 sheep, 1 wheat, 1 stone | a shared deck of 25 |

The deck is 14 knights, 2 path-building, 2 plenty, 2 monopoly, and 5 hidden points. A fortune bought this turn cannot be played this turn. A knight may be played before the roll. A plenty takes two cards from the bank, and can name only cards the bank still has.

### Points

An outpost is 1. A stronghold is 2. The longest path is 2, and it takes at least 5 segments in one unbroken line to hold it. If two players tie for it and nobody holds it yet, nobody gets it until one is strictly longer. The largest army is 2, and it takes at least 3 knights to hold it. A tie does not take either award away. Hidden points stay hidden until the end.

### Setup

Before anyone places, each player rolls one die. The server rolls. The highest roll places first. If two or more tie for the highest, only they roll again, until one is strictly ahead. The others follow in order of their dice, highest first, and the order they sat down breaks a tie between them. That is the seat order for setup and for every turn after. In a rematch at the same table, the last game's winner places first; the others roll off for the remaining order.

Seat order, then the reverse. Each turn in setup is one outpost and one path from it. Only the second outpost pays starting goods: one card for each hex it touches.

An outpost must not touch another building, including your own. After setup, a new outpost must also touch one of your paths. A path must touch your own path or building. A path cannot continue past a corner where an opponent has a building.

### A turn

Roll two dice. The server rolls. Sums that match a token pay every building on that hex, unless the wayfarer is standing there. An outpost takes 1. A stronghold takes 2. If the bank cannot pay everyone for a resource, nobody gets that resource, unless only one player is owed it: then they take whatever is left.

Then you may trade, build, buy fortunes, and play fortunes bought on an earlier turn. Pass ends the turn.

### A seven

Anyone with more than 7 cards discards half, rounded down. Unless the table is Wayfarer Off, the roller moves the wayfarer onto a different hex. They may steal one random card from a player with a building there. In Wayfarer Off, no wayfarer moves and nobody steals.

### Docks

There are 9 docks, on the coast, spaced around the island. You do not get one for sitting down.

- 5 are 2-for-1, one for each resource: wood, brick, sheep, wheat, stone.
- 4 are 3-for-1, and those take any resource.

You get a dock's rate only when a building of yours sits on one of that dock's two corners. Otherwise the bank is 4 of one resource for 1 of another. A specific dock beats a 3-for-1, and a 3-for-1 beats the bank. The bank pays only if it still has the card.

The picture in [docs/harbors-example.png](docs/harbors-example.png) is one legal coast. A new game uses the same nine docks and may rotate which type sits where. It does not add docks, and it does not give a player their own 2-for-1.

### Bank

The bank starts with 19 of each resource.

### Table options

A lobby host can set the win line to 7 or 10 points. The default is 10.
Tables choose Wayfarer On or Off before creation across practice, online, and hotseat. The default is On.
With Off there is no wayfarer move after a seven and no theft.
A targetless "Muster" replaces the wayfarer fortune.
See [docs/design/wayfarer-modes.md](docs/design/wayfarer-modes.md).

Game options also has five extras, each with its own switch and all off by default: a volcano, two against two, a message in a bottle, a champion's flag and rivalries.
See [docs/design/extras.md](docs/design/extras.md).

## Names

<a id="names"></a>

Say wood, brick, sheep, wheat, stone, outpost, stronghold, path, fortune, and wayfarer. The window title is Emberisle.

---

## What exists

| Piece | State | Where |
|---|---|---|
| Rules engine (setup, dice, production, 7s, wayfarer, trades, fortunes, longest path, largest army, win) | Works. Proven by scripts. | `src/lib/game/` |
| Rules host: one Node process holding the tables, codes, seats, and pictures, speaking WebSocket | Works. Proven by a 3-socket table test. | `server/host.mjs` |
| Browser client: Three.js island, HUD, bots, practice vs the isle, hotseat | Works from a fresh clone. Proven in headless Chromium. | `src/`, `index.html` |
| Browser client playing online through the host: host or join with a code, lobby, chat and reactions, a full game | Works. Proven by 3 and 4 headless tabs against the host, from Vite and from the host's own `dist/`. | `src/lib/net/table.ts`, `scripts/tabs-prove.mjs`, `scripts/chat-prove.mjs` |
| Reconnect and rejoin: a dropped player gets the same seat back, by backoff or on reload | Works. Proven against a fake socket and against the host. The redials stop 1 s before the hold the host announced, never after it. | `server/rejoin-prove.mjs`, `server/reconnect-prove.mjs`, `server/hold-prove.mjs` |
| Room persistence: tables are saved to disk and reloaded when the host restarts | Works. Saves are coalesced: at most one write per table every `SAVE_MS` (default 250 ms). A lone chat or move is written at once, and one that comes sooner after a write waits out the rest. Everything is flushed on SIGTERM, SIGINT and exit. A kill -9 can lose changes from the last `SAVE_MS` plus the time of the write; a power cut can lose more, because these writes are not synced to the disk (#3050). A waited-on seat's turn deadline and budget start are saved too, so a restart does not give it a fresh window (G9). Proven by killing and restarting the host mid-game. Room files carry `ROOM_SHAPE` (`server/host.mjs`): bump it whenever `GameState`, the seat record or the chat record changes shape, and the saved rooms are dropped on the next restart. | `server/persist-prove.mjs`, `server/restart-prove.mjs` |
| Keepalive: the host pings every socket and cuts one that stops answering | Works. Proven in the rejoin proof. | `server/rejoin-prove.mjs` |
| Table sounds: dice, pieces, cards, trades, errors, the win, and a your-turn chime, with a speaker toggle on the Title card and a Sound panel in the table menu (All sound, a volume and mute for each kind of sound, Sea sounds, muted players; #669) | Works. Proven in headless Chromium: the right files play, nothing before the first click, and mute is remembered. Everyone at the table hears every piece, fortune, wayfarer move, trade and chat line, paced 150 ms apart (`docs/design/sound.md`). | `src/lib/sound.ts`, `public/audio/` |
| Friends joining over the internet: `npm run night` builds, starts the host, and prints the join line for a Cloudflare tunnel | Works. The host serves the page and the socket on one address, so one tunnel carries both. The tunnel itself is Jarrod's step. | `scripts/night.mjs`, `server/serve-prove.mjs`, `npm run served-prove` |
| Phone layout: one phone and portrait test, a camera fit and touch picking for small screens, a compact HUD (#175, #177, #178) | Works. Proven by the touch-place proof and in headless Chromium. | `src/lib/viewport.ts`, `src/lib/scene/mobile-fit.ts`, `scripts/touch-place-prove.mjs` |
| Trade panel and toast: ask the table, answer an offer (#163) | Works. | `src/components/game/TradePanel.tsx`, `src/components/game/TradeToast.tsx` |
| Win screen (#220) | Works. | `src/components/game/WinScreen.tsx` |
| Player action menu (#161) | Works. | `src/components/game/PlayerMenu.tsx` |
| Unreal client, the "photoreal" version from the 3.6 GB art pack | Specs only. Needs the gaming PC. | `docs/BUILD_BIBLE.md`, `docs/design/` |

There are two clients on purpose:

- **Browser client (this repo, runs anywhere).** This is what friends can play first. Any AI can build it.
- **Unreal client (Jarrod's gaming PC).** This is the pretty version. It speaks the same messages to the same host, so nothing in the rules is written twice.

---

## Run it

You need Node **22.18 or newer**. Check with `node --version`.

```bash
git clone https://github.com/jarrodjohnson-gif/emberisle.git
cd emberisle

# 1. Browser client (practice vs 3 bots, or 4 seats hotseat)
npm install
npm run dev              # open http://localhost:8080

# 2. Rules host (tables with room codes)
npm --prefix server install
npm run host             # socket, avatars and the built client (dist/) on http://localhost:8787 (set PORT to change)
                         # tables are saved in server/rooms/ and survive a restart

# 3. Checks: run all of these before you push
npm run typecheck        # TypeScript, no errors
npm run build            # production client in dist/
npm test                 # every server/*-prove.mjs: rules, bots, sounds, sockets, chat, rejoin, restart (see Tests and proofs)
npm run client-prove     # headless Chromium plays setup + a roll, zero console errors
npm run hotseat-prove    # headless Chromium: a 7 in hotseat shows the discard bar for the seat that owes cards
npm run tabs-prove       # 3 headless tabs host, join, play setup + 5 rolls on the rules host, boards match
npm run countdown-prove  # 3 headless tabs on a 25 s turn timer: the countdown chip names the waited-on seat on every tab, survives a seat dropping and rejoining, runs to the deadline, re-arms after the host moves on
npm run takeover-prove   # real host: a disconnected human seat uses forced free moves only, declines trades, and rejoins as human
npm run tabs-prove-4     # the same proof with 4 tabs at 1280x720: setup 1-2-3-4-4-3-2-1, four rail cards unclipped on every tab
npm run trade-prove      # 3 headless tabs: one asks the table through the trade panel, one says No, one says Yes, goods move; a second person’s ask holds past 20 s until the asker cancels
npm run practice-trade-prove  # headless Chromium, practice: a bot takes the person's ask; a bot asks on its turn and the toast's Yes and No both let it play on
npm run served-prove     # same 3 tabs, but the page comes from the rules host itself with no ?host= (after build)
npm run chunk-fail-prove # the built page with a lazy chunk refused: the title reloads itself once, Play still renders the table, How to play loads once the route recovers, Host shows "Couldn't load" with Reload instead of a blank page (after build)
npm run night-prove      # npm run night from a clean start: builds, prints the join lines, serves the page, answers a socket, survives kill -9 on the host, SIGINT leaves no host
npm run contrast-prove   # headless Chromium: title buttons and small labels meet 4.5:1 contrast
npm run title-prove      # headless Chromium at 6 sizes incl. 667x375 and 1280x500: one primary (Play with bots), no uppercase, nothing clipped on the title card
npm run first-minute-prove # headless Chromium at 390x844, 844x390, 1280x720: the front page (wordmark, Play), the Play page, Back, two taps to a bot game
npm run column-before-roll-prove # sideways phone: goods and Roll keep their first-roll places, greyed and not pressable, through the roll-off and setup
npm run reflow-prove     # headless Chromium at 640x360 (200 % zoom) and 320x568: title fits, HUD leaves the header and some island uncovered
npm run turn-said-once-prove # your first roll with tips on: the tray's news line does not repeat that it is your turn
npm run polish-tokens-prove # headless Chromium at 3 sizes: the docs/design/polish.md tokens on :root, Button reads them, 0 console errors
npm run table-menu-prove # headless Chromium at 3 sizes: one 44 px menu button tops the table; How to play, sounds, the code and Leave work from it; Escape closes and refocuses
npm run event-line-prove # upright phone before the first roll: the tray's newest-event line is whole or not seen, and it moves nothing
npm run build-ready-prove # headless Chromium at 3 sizes with insets: each build chip reads ready (green paper, corner check), missing goods (lacking goods ringed with their -N) or no spot (data-build-state) as rules.ts says for crafted hands, only Ready arms on tap, the pulse fires once and never under reduced motion, the Costs card opens from the menu with the COST and POINTS values, traps focus, fits the safe area and closes on Escape
npm run board-look-prove # headless Chromium: one warm key lamp with soft shadows, a calm teal sea, the title orbit; in play the default view (the diorama on a landscape canvas 900 px wide or more, overhead otherwise; View in the table menu switches) inside the hole the HUD leaves at 1280x720 and 390x844, a drag orbits and places nothing, a wheel zooms, Home and a double click or tap snap back
npm run jelly-ocean-prove # headless Chromium at desktop, portrait and landscape: bounded wildlife visits and island workers, game/RNG isolation, hidden/reduced-motion pause
npm run waves-prove      # the crystal sea's CPU wave twin: irregular arrivals, ~54 s sets, no short-period energy, gentle open-sea slope, crests slowing in, bigger waves breaking further out; then the foam alone on SwiftShader lives 1.5-2.5 s, has no straight cut in its outline and is gone under reduced motion
npm run splash-prove     # headless Chromium at 390x844 (touch) and 1280x720: a press on open water splashes on pointerdown (the CPU twin dips and lifts, rings run out, the drawn ring shows), fish within 1.5 dart away and return, a press inside a coast corner's pick in build mode is the corner's, a tile tap wobbles it, at most 8 live splashes, reduced motion foam only, the simple sea a ring only
npm run install-prove    # after build: manifest, icons and home-screen meta tags from the host and vite preview; Play, Ready and the HUD inside an iPhone's safe area; ?code= and ?watch= links
npm run chat-prove       # 3 headless tabs chat in the lobby and the game: presets, reactions, unread badge, minimized dock covers no target, the game log in the dock with Chat/All and Copy log
npm run watch-ui-prove   # 2 headless tabs and a client seat play; a third tab watches after the start: board, no glow, no controls, read-only dock, eye count on the seats, "Watching only." for an injected intent, the full reveal at the win
npm run wake-lock-prove   # a seat in a running online game keeps the phone screen on; the title, waiting room, practice, pass and play and watchers do not
npm run banner-stable-prove  # turn banner does not move when the status line appears or clears; at 4 sizes every edge within 1 px, no overlap with hand
npm run cap-prove            # a seat acting repeatedly cannot keep the clock alive forever; host bot passes for it at the turn total cap
npm run dpr-prove            # renderer's pixel ratio is capped at 2, and at 1.5 on coarse pointer with simple sea; a resize keeps the cap
npm run first-game-coach-prove  # fresh practice profile: real setup/roll and legal canvas placements; fixtures supply main-phase hands and a 7
npm run flash-prove          # after a roll the hexes that paid glow and nothing else does; hotseat rolls verify paying hexes, unblocked by wayfarer
npm run fortune-count-prove  # public draw-deck count: every real host purchase, empty deck, four seat views + watcher, rejoin/restart
npm run fortune-tray-prove   # hotseat at 3 sizes: fortune tray lists held fortunes, arming picks, plenty and monopoly play, same-turn purchase blocked
npm run goods-log-prove      # canonical public goods narration: real rule/store actions, all fortune kinds, privacy, persistent dock rows, newest HUD line
npm run hand-cards-prove     # readable chalk faces, stable counts, bounded movement on game actions, quiet reconnect baselines and static reduced motion
npm run hand-hidden-prove    # hand bar is not on table until seat holds a good; second outpost paying mounts hand rising over 220 ms, stays once held
npm run goods-one-color-prove # tray goods are the colour of their Build list cost chips, edges at least 3:1, and the Build tick is inside the button
npm run hole-prove           # declared hole covers HUD persistent footprint; live hole never exceeds declared hole across width sweep on phone
npm run howto-prove          # title's How to play is a dialog over the whole screen at 3 sizes, Close button takes tap and closes; sounds play
npm run translate-prove      # with every text swapped the way a page translator does it, points, hands, turn line and lobby still match the game; the rules and the invite stay translatable
npm run help-sheets-prove    # How to play and Costs share one sheet chrome on the mist wash at 7 sizes; Costs body scrolls under a fixed Close
npm run sheet-motion-prove   # every sheet rises and fades in over 220 ms, sinks out over 150 ms, and stands still with reduced motion (--engine webkit for Safari's engine)
npm run hud-safe-area-prove  # in-game HUD keeps every control and island hole out of the notch and home bar on 3 phones held upright and sideways
npm run idle-prove           # with nothing moving the board renders at about 12 fps; a drag or a state push brings back full rate
npm run keyboard-place-prove # keyboard alone places setup pieces, path, outpost, stronghold and wayfarer through PlaceList; escape restores turn banner
npm run lobby-prove          # lobby names and bots in real tabs through server/host.mjs (the host-side rules are in server/lobby-prove.mjs)
npm run my-numbers-prove     # at 440x956 and 956x440, on a hotseat table with the seat's outposts and a stronghold placed, the strip lists numbers on hexes touching buildings, lights on roll, never moves map
npm run pages-prove          # GitHub Pages serves the build under /emberisle/: build with that base, serve dist only under that prefix, title screen loads with no console errors
npm run pan-prove            # two-finger pan and map/HUD isolation on landscape and upright phone, look-at point moves within PAN_RADIUS, single finger orbits
npm run pieces-land-prove    # pieces land in practice at 640x400: outpost drops 0.2 and settles, knock plays on land; path grows to 1; stronghold swaps in larger and settles
npm run pieces-prove         # pieces read in every seat colour: the five checks in docs/design/pieces.md; no browser
npm run preseat-prove        # opening a table is metered host-wide (OPEN_CAP) against real host; burst of fresh sockets refused past cap while joining and peeking stay open
npm run proto-prove          # wire protocol version against real host: welcome carries proto, unknown or newer version refused before opening or taking a seat
npm run public-score-prove   # four real host seat views + watcher: live public components, constant hidden-point reminder, own-private totals, no opponent disclosures
npm run react-prove          # phone tap sends board reaction to every seat within 300 ms without opening chat or moving board; reaction controls at least 44 px
npm run render-recovery-prove # table recovery boundary intercepts render error after online join; Rejoin restores seat and persisted game
npm run restart-prove        # a waited-on seat's window survives a host restart, and its total-turn budget survives a drop and rejoin
npm run metrics-prove        # the host's /metrics counts the actions, drops and rejoins of a scripted table, holds numbers only, and is a 404 to everyone but the host PC
npm run room-backup-prove    # each boot copies the saved rooms to a ring of 3 backups first; a failed copy costs no backup and never stops the host
npm run data-lock-prove      # a second host on a running host's folders stops with one plain line and changes no file; nothing a killed host leaves keeps the next one from starting
npm run restore-prove        # reload restores table in about three seconds median under 4x CPU slowdown and Fast 3G; board and hand on screen inside 3000 ms
npm run roll-moment-prove    # each roll shown once, big and centred, then dice settle into HUD; 220 ms flight to resting row, practice at 1280x720 and 390x844
npm run rotate-overlays-prove # simultaneous phone overlays through rotation: chat sheet, trade toast and prompt inside safe area with no overlap at 3 and 4 seats
npm run rotate-prove         # rotating phone or resizing window refits island to HUD hole within 3 frames; camera glides to fit and corners stay inside hole
npm run save-prove           # room saves are coalesced and asynchronous against real host; valid JSON at every instant, flush on SIGTERM/SIGINT
npm run setup-sentence-prove # who places first is said once: while the banner says it, the tray line below keeps its room and stays quiet
npm run seat-rail-prove      # each seat is one line with the points as the number; box ≤ 44 px tall, points largest text, responsive strip and rail
npm run bot-reactions-prove  # a bot's two-word line under its own seat for 1.5 s, clear of the island and tray; a bot's turn is no longer with it
npm run seat-names-column-prove # sideways tablet and opened Duo: four whole seat names in two rows over the column, the menu button and island where they were; online, nothing moves as the chat button loads or the chat opens
npm run size-prove           # built JS chunks stay inside a gzip size budget (run after npm run build)
npm run size-delta-prove     # the growth check on fixture sizes (no build)
npm run music-prove          # gameplay background music (docs/design/sound.md): silent before the first gesture, loops, ducks under stings, mute, win screen and title stop it
npm run sounds-prove         # table sounds (docs/design/sound.md): 150 ms spacing burst rule, volumes, practice placements and turns, online chat and mute
npm run audio-level-prove  # every file in public/audio is within 1 LU of its type's target (reactions -16 LUFS, music -18, table effects -18) and peaks at or below -1 dBTP (#1073); needs ffmpeg
npm run stale-prove          # raw wire replays against the real host, independent of the client's queue-clearing behavior
npm run tokens-prove         # number tokens are rimmed and legible, and nothing is placed or wanders within 0.31 of a hex centre
npm run touch-place-prove    # phone camera fit and touch picking from docs/design/mobile-camera-touch.md, checked on pure math in src/lib/scene/mobile-fit.ts (no browser)
npm run turn-copy-prove      # action-first setup, roll, builds, discard and wayfarer; 15 px, at most two lines; waiting ownership preserved
npm run turn-gain-prove      # practice at 4 sizes: "Your turn" notice when turn passes to person, floating "+N Good" gain lines after roll
npm run upgrade-prove        # one touch tap or click upgrades a starter outpost to a stronghold with no Place chip; button and alert report shortfalls
npm run victory-target-prove # real lobby controls and hosted rules: default 10, public 7/10 selection, host-only updates, restart persistence, target win condition
npm run visual-direction-prove # geometry, AA colour pairs, offer placement/refit, touch targets and truly static reduced motion
npm run wayfarer-modes-prove # creation defaults, seven/discard completion, blocking/theft, useful fortunes and bot termination in every mode
npm run wayfarer-prove       # wayfarer stands beside token (on waste, centre), hops (not slides), and target hexes wear a band (docs/design/wayfarer.md)
npm run wayfarer-setup-prove # wayfarer mode at table setup through real lobby controls and hosted rules: default On, On/Off choice, persistence, rematch
npm run placement-glow-prove  # placement rings and stronghold halos: visible contrast and reduced motion at desktop and phone sizes
npm run ssao-prove            # free and play view SSAO pass sizes after load, resize and view switch
npm run extras-prove          # the five table extras: rules on real games, off changes nothing, and a whole online game with all five on (docs/design/extras.md)
npm run extras-ui-prove       # the extras' switches, tray line, lobby, rival's card and win screen in a browser at five sizes
npm run win-action-prove     # real hosted winning actions -> private pre-win views -> saved/restarted rooms -> browser win screens and reload
```

For ready pull requests, CI splits `browser-a` into `a1`, `a2`, `a3`, `a4`, `a5`, `a6`, `a7` and `a8`. It splits `browser-b` into `flows-a`, `flows-b`, `flows-c`, `flows-d`, `flows-e`, `presentation`, `presentation-2`, `presentation-3`, `presentation-4`, `presentation-5`, `presentation-6`, `presentation-7`, `presentation-8`, `presentation-9`, `presentation-10`, `presentation-11`, `presentation-12`, `presentation-13`, `presentation-14`, `presentation-15`, `presentation-16`, `presentation-17`, `presentation-18`, `scene-life`, `scene-water` and `scene-land`. The required `checks` gate covers both matrices, the build and server checks. A pull request that would run every leg gets a short run instead, which ends in `checks-short` and cannot merge; its full run happens on a `claude/group-<number>` branch ([docs/flow/merging.md](docs/flow/merging.md#short-run-then-a-group)). Docs-only PRs skip heavy steps. A PR that changes only `scripts/*-prove.mjs` files (and docs) runs only the browser legs those proofs are in (`scripts/ci-legs.mjs`); the other legs report success without running. Main pushes skip the browser jobs. CI installs root and server dependencies and uses `npx playwright install --with-deps chromium` for browser jobs. `client-prove` uses `/opt/pw-browsers/chromium` if present, or Playwright’s browser otherwise. On your own PC, run `npx playwright install chromium` once first. It saves a screenshot to `test-results/client-prove.png`.

### Game night

On the PC that hosts, after the two installs above:

```bash
npm run night
```

That builds the client, starts the host, and prints the join line:

- **On this PC** — open it, then Host a table. Tap the table code in the lobby to copy the join link. Paste that link in your group chat. Friends open it, pick a name and colour, and press Join table. Anyone who already has the page open can type the 4-character code instead.
- **On your network** — same Wi-Fi. No tunnel.
- **Friends on the internet** — the script does not start the tunnel. In a second terminal, run the printed `cloudflared tunnel` command. Leave both terminals open. `cloudflared` prints an `https://….trycloudflare.com` link. Open that link yourself before hosting. The copied join link uses the address the lobby page is on. Host a table and tap the table code to copy the join link. Paste that link in your group chat. Friends open it, pick a name and colour, and press Join table. They never type a port or a code. The cinematic invite is also at `<that link>/invite.html`.

Host env knobs: `PORT` (default 8787), `ROOMS_DIR` (where tables are saved, default `server/rooms/`), `GRACE_MS` (how long the table waits before a bot plays a dropped seat, default 90 s), `HOLD_MS` (how long a dropped seat is held in a game, default 10 min), `LOBBY_HOLD_MS` (how long a dropped seat is held in the lobby, default 90 s; both ride on `welcome` so the client's redials stop 1 s before the hold ends, never after it), `SAVE_MS` (the shortest gap between two writes of one table, default 250 ms; a change after a longer quiet spell is written at once), `OPEN_CAP` and `OPEN_REFILL_MS` (how many tables the whole host opens in a burst, default 8, and how long until it opens one more, default 30 s, floored at 1 ms; G10), `OPEN_IP_CAP` and `OPEN_IP_MS` (the same per client address, in front of the shared cap: a burst of 3 tables, one more per 60 s. A direct client is keyed on its socket address, a tunnelled player on the `cf-connecting-ip` header, trusted only on a loopback connection; IPv6 counts by its /64 and `::ffff:` addresses as plain IPv4. Loopback without that header (local dev) is not metered by address, and `OPEN_IP_CAP=0` refuses every metered client; #581), `TURN_MS` (how long a connected seat may sit on its move before the host's bot makes that one move for it, default 120 s; every `state` carries the earliest `turnDeadline` as epoch ms, or null) and `TURN_TOTAL_MS` (the most one seat's turn may last however often it acts, default 6x `TURN_MS`; each action restarts the `TURN_MS` window but never past this cap, where the bot moves for the seat as on idle). Both survive a drop and rejoin within the turn, and a host restart: room files carry each seat's optional `turnDeadline` and `turnStartedAt` (additive, so older files load without a `ROOM_SHAPE` bump), a rejoining seat resumes the remaining window, and one that ran out while the host was down, or has under `min(5 s, TURN_MS/10)` left, is moved by the bot on its rejoin.

If the host process dies, night restarts it and the saved tables come back; players reconnect on their own. (More than five deaths in a minute and night gives up with `host keeps dying`, so a real bug still shows.) Ctrl-C in the night terminal stops the host. Install cloudflared once if it is not already there (`winget install --id Cloudflare.cloudflared` on Windows). A quick tunnel needs no account. If it refuses to start because `~/.cloudflared/config.yml` exists, move that file aside for the night, or use the named tunnel in the build bible.

Restore a saved table: each start of the host first copies the room files to a new numbered folder in `server/rooms.bak/` (`<ROOMS_DIR>.bak/`) and keeps the newest 3. It makes no new copy when nothing changed since the newest one, so a host that keeps restarting does not push out the older ones. The host never reads them back. To restore one, stop the host, copy `server/rooms.bak/<n>/<code>.json` over `server/rooms/<code>.json`, and start the host within a day of that save, because it drops an older room.

Health numbers: on the host PC, `curl http://127.0.0.1:8787/metrics` returns JSON with the open rooms, seated players (held seats count), watchers and sockets now, `unsaved` (tables whose newest change is not on disk yet; a table stays in it while its saves fail), counters since the start (messages, actions accepted and refused, `turnOut`, `takeOver`, rejoins, `letGo`, and `saveFailures`, the tries to save a table that failed), and p50, p95 and max in ms for action to broadcast and for room saves (newest 1,000 each) and for event-loop lag (the worst of each second, last 10 minutes). It holds numbers only, never a table code or a name. Anyone else, tunnelled players included, gets 404.

Host limits to know about: `ROOM_MAX` (default 64) counts every open lobby room. Opening a table is also metered host-wide (`OPEN_CAP` 8 in a burst, one more every `OPEN_REFILL_MS` 30 s), so a loop of fresh sockets each opening one is told "Too many new tables right now. Try again in a minute." long before the slots run out, and each client address (direct clients by socket address, tunnelled players by `cf-connecting-ip`; bare loopback is exempt) is held to `OPEN_IP_CAP` 3 tables, one more per `OPEN_IP_MS` 60 s, so one address cannot keep that cap empty for others (#581); joining and peeking are not metered by it (G10, #530). The address limit trusts `cf-connecting-ip` only on a loopback connection. A finished game whose players stay connected keeps its slot. The per-seat non-chat limit (`ACT_CAP` 20, `ACT_RATE` 4 a second) is read from env like `HOLD_MS` and `GRACE_MS`; the table and net proofs raise it, `harden-prove` keeps the defaults.

### Install on your phone

Emberisle installs from the browser, with no App Store. Open the game at the address you play on (the host's link), then:

- **iPhone or iPad (Safari):** Share → Add to Home Screen → Add.
- **Android (Chrome):** the ⋮ menu → Install app (or Add to Home screen).

The icon opens the game full-screen, with nothing under the notch or home bar.
It always opens the address it was added from.
Add it from a link that stays the same.
A quick `trycloudflare.com` tunnel changes address every night.
Re-add the icon each night, or configure a named tunnel.
A join link (`?code=K7QP`) or a watch link (`?watch=K7QP`) still works.
Android opens the link in the installed app.
iPhone opens the link in Safari.
You can also type the four characters into the app's code field.
The icons are drawn from `public/icons/icon.svg`.
After editing the icon, run `npm run make-icons` and commit the PNGs.

If any command here fails on a fresh clone, that is a bug. File it (label `bug`) before doing anything else.

---

## How work is done

Full rules: **[docs/FRAMEWORK.md](docs/FRAMEWORK.md)**. In short:

- **Fractal Build.** Every piece of work runs **1 Research → 2 Design → 3 Implementation → 4 Testing**. Research files the child pieces it finds, and each child runs the same four steps, down to pieces small enough for one session and one PR.
- **The tracker is the task list.** Milestones are stages (`1. Documents`, `2. ...`). Issues are the steps, with sub-issues for children. Status: Backlog → Todo → In Progress → In Review → Done.
- **Lanes.** Several AIs can work in the same code area when their claimed files do not overlap. Re-check immediately before and after claiming; first active claim wins ([docs/LANES.md](docs/LANES.md)).
- **Any AI, any budget.** Each issue has a size (`XS` or `S`). With little limit left, do one step and leave a pause comment. With no limit, loop through Todo in the earliest milestone.
- **Every change is a pull request.** CI runs the checks below. Builders never merge. A reviewer on a different model reviews each PR, and the auto-merge workflow merges it when CI is green and the review is clean ([docs/flow/merging.md](docs/flow/merging.md)).
- **Ideas** go in [docs/IDEAS.md](docs/IDEAS.md) until Jarrod decides to build them.

---

## What an AI can and cannot do here

| Can (cloud session, or any machine with Node) | Cannot (needs Jarrod) |
|---|---|
| All of `src/`, `server/`, and `docs/` | Open the 3.6 GB `CATAN_PACKED.zip` (Drive), run Unreal, or cook a Windows `.exe` |
| Run the client in headless Chromium and take screenshots | Run the Cloudflare tunnel on his PC |
| Write specs for Unreal work | Decide open `Decide:` issues |
| Create, edit, and close issues and sub-issues; open PRs | Create milestones, labels, or the Project board (the cloud connector cannot; Jarrod or an agent with `gh` can) |

---

## Architecture

```
 ┌──────────────── browser client (src/) ────────────────┐      ┌──── Unreal client (gaming PC) ────┐
 │ React HUD + Three.js island (isle-renderer.ts)        │      │ art pack island, UMG menus        │
 │ zustand store (store.ts)                              │      │ follows docs/design/*.md          │
 │   practice / hotseat: calls rules.ts directly + ai.ts │      └──────────────┬────────────────────┘
 │   online: sends intents over WebSocket (net/table.ts) ┼──┐                 │ same JSON
 └───────────────────────────────────────────────────────┘  │                 │
                                                             ▼                 ▼
                                      ┌──────── rules host (server/host.mjs, port 8787) ────────┐
                                      │ rooms by 4-char code · seats · ready · start           │
                                      │ applyAction() from src/lib/game/rules.ts (the only rules)│
                                      │ per-seat state + legal ids · rolled · log · avatars     │
                                      └──────────────────────────────────────────────────────────┘
```

- The rules exist once, in `src/lib/game/rules.ts` (`applyAction(state, playerId, action)` → `{ state, error? }`). It is pure and deterministic except for the dice. The host and the browser both import it.
- The server rolls the dice (`crypto`). Clients only animate the numbers they are given.
- The host sends each seat only what it may see. Other players' fortunes and the deck order stay hidden.

---

## Repo map

| Path | What it is |
|---|---|
| `README.md` | This file, the front door |
| `docs/FRAMEWORK.md` | The Fractal Build: how work is organized and picked up |
| `docs/BUILD_BIBLE.md` | Full product spec for the Unreal client: UX, sounds, messages, and the rules it must not re-decide |
| `docs/design/` | Step-2 specs: hex-id map, menus, connection, placement, dice, install |
| `.github/workflows/ci.yml` | CI: runs the Run-it checks on every PR |
| `docs/research/` | Step-1 notes, one per topic (`_TEMPLATE.md`) |
| `docs/VISION.md`, `docs/HARBORS.md`, `docs/IDEAS.md` | The look, the dock layout, and unscheduled ideas |
| `docs/HANDOFF.md` | Old background from the Grok sandbox. History only. |
| `src/lib/game/types.ts` | Resources, pieces, costs, phases, `GameState`, `Action` |
| `src/lib/game/hex.ts` | Axial coordinates and hex, vertex, and edge ids |
| `src/lib/game/board.ts` | `createGame()`: the 19-hex deal, tokens, docks, and players |
| `src/lib/game/rules.ts` | `applyAction()` and the `legal*` helpers: **all the rules** |
| `src/lib/game/ai.ts` | Bots for practice |
| `src/lib/game/random.ts` | Seeded RNG for the board deal (not the dice) |
| `src/lib/game/store.ts` | The zustand store the UI uses |
| `src/lib/scene/isle-renderer.ts` | The Three.js island: slabs, trees, sheep, boats, and painted textures |
| `src/components/game/` | `EmberisleApp.tsx` (title and modes) and `Hud.tsx` (in-game bar), with the bar's parts `TakeFromBar.tsx`, `PlaceChip.tsx`, `TradeButton.tsx`, `SheetsFailed.tsx`, `TrayFailed.tsx` and `escape-disarm.ts` |
| `src/components/game/Chat.tsx`, `PlayerMenu.tsx`, `TradePanel.tsx`, `TradeToast.tsx`, `DiscardBar.tsx`, `WinScreen.tsx` | Chat and reactions, the player action menu, the trade panel and toast, the discard bar, the win screen |
| `src/components/scene/IslandCanvas.tsx` | The canvas that mounts the Three.js island |
| `src/lib/scene/mobile-fit.ts`, `palette.ts` | Phone camera fit and touch picking (pure math); the painted terrain colours |
| `src/lib/viewport.ts`, `turn-title.ts`, `utils.ts` | The phone and portrait test; the "Your turn" window title; the `cn()` class helper |
| `src/lib/net/table.ts` | The browser's socket client for the host |
| `src/components/ui/button.tsx` | Button with 8 px corners that press to 0.97 |
| `src/assets/textures/` | Drop terrain photos here (optional) |
| `server/host.mjs` | The rules host |
| `server/chat.mjs` | Pure chat and reaction validation |
| `server/hooks.mjs`, `server/register.mjs` | Node loader that lets the host import the `.ts` rules (used as `--import ./server/register.mjs`) |
| `server/*-prove.mjs` | Proof scripts (see Tests) |
| `public/audio/` | CC0 Kenney sounds and owner-approved clips, mapped in `server/cue.mjs` and played by `src/lib/sound.ts` |
| `public/manifest.webmanifest`, `public/icons/` | Add to Home Screen: the web app manifest and its icons, rendered from `public/icons/icon.svg` by `scripts/make-icons.mjs` (#468) |
| `scripts/client-prove.mjs` | Headless browser test of the client (the other `scripts/*-prove.mjs` follow the same pattern) |

**Owner-approved clips (not CC0)** in `public/audio/`, approved by the owner, Jarrod, 2026-10-16:

- `robbed_fah.mp3`
- `game_start.mp3`
- `game_lose.mp3`
- `match_point.mp3`
- `end_music.mp3`
- `sb_wololo.mp3`
- `sb_win_reaction.mp3`
- `sb_airhorn.mp3`
- `sb_quit_touchin.mp3`
- `sb_only_wood.mp3`
- `sb_perfect.mp3` (approved 2026-10-24)
- `three_wood.mp3`, `daking_wood.mp3`, `sheep_for_wood.mp3`, `stone_for_wood.mp3`, `corn_no.mp3`, `lucke_diggler.mp3`, `isaac_win.mp3`
- `tap_pasture.mp3` (CC0, OpenGameArt)
- `sb_nice_sheep.mp3`, `sb_sheep_please.mp3`, `sb_grain_please.mp3`, `sb_brick_please.mp3`, `sb_real_badman.mp3`, `sb_gong.mp3` (approved 2026-10-25)

---

## Messages between client and host

WebSocket JSON. The client sends intents. The server answers with `state` or `error`. `create` and `join` are accepted as aliases of `hello`. Every `hello` carries `proto`, the wire protocol version (`PROTO` in src/lib/net/proto.ts, now 1; bumped on breaking changes only), and every `welcome` carries the host's. A `hello` with no `proto` is taken as 0; one newer than the host's, or not a whole number, gets `error {message, proto}` ("Unknown protocol version; this table speaks protocol 1. Reload to update.") and opens, takes or watches nothing. A `welcome` with a newer `proto` than the page's shows "This page is out of date. Reload to update." where errors go. Full detail: [docs/design/connection.md](docs/design/connection.md) and [BUILD_BIBLE §10](docs/BUILD_BIBLE.md).

| Client → host | Meaning |
|---|---|
| `{type:"hello", name, color, avatarId}` | Open a table. Reply: `welcome {code, you, host:true}` |
| `{type:"hello", code, name, color, avatarId}` | Sit down at a table. The host cleans `name` (control characters stripped, 16 characters, a duplicate becomes "Ember 2") and takes only a palette `color`, else the first free swatch. |
| `{type:"hello", code, watch:true}` | Watch a started table with no seat (docs/design/spectator.md). Reply: `welcome {code, spectator:true, chat}`, then `seats` and every `state` the seats get, with `you:null` and the opponent view (at the win, the full reveal minus `seed` and `rng`). Errors: "Not started yet." (a lobby), "Table is full to watch." (`SPECTATOR_MAX` per room, default 8). Anything a watcher sends after that is refused with "Watching only."; the table logs "Someone is watching." and "A watcher left." |
| `{type:"hello", code, secret}` | Sit back down in your own seat after a drop. The seat is held 90 s in the lobby (`LOBBY_HOLD_MS`) and 10 min in a game (`HOLD_MS`); a held lobby seat is not ready. The client redials until 1 s before the hold it was told in `welcome` and then stops, so the host always outlasts its retries (G7). Errors: "Seat is taken." (that seat's socket is still open), "Seat is gone." |
| `{type:"peek", code}` | Before sitting down, ask which colours a lobby has taken. Reply: `seats` whose entries carry only `id`, `color` and `ready` (no name, picture or `host`/`away`, G10); an unknown or started code gets `seats: []`. Sent with no seat; throttled by its own pre-seat limit. |
| `{type:"ready", value}` / `{type:"start"}` | Lobby. Only the host can start, with 3 or 4 seated and everyone ready. |
| `{type:"need", kinds}` | During a live game, set this seat's public requested goods to an array of at most two distinct resource kinds (`timber`, `clay`, `wool`, `grain`, `ore`). Send `[]` to clear. Only the seated player can change their own needs; the host rejects updates after game over and shares the ordinary ACT rate limit. Need refusals include optional `request:"need"` metadata on the existing error message, including ACT rate refusals. Clients use it to roll back Need drafts without reacting to unrelated errors; older clients can ignore it. |
| `{type:"rename", name}` | Lobby only: change your own seat's name. The host cleans it like a `hello` name (control characters stripped, 16 characters, a duplicate becomes "Ember 2"; your own current name is not a duplicate), keeps it in the room file, and sends `seats` plus a `log` line "<Old> is now <New>." to everyone. Counts against the seat's ordinary 20-burst/4-per-second limit. Errors: "Pick a name." (nothing left after cleaning), "Names are fixed once the game starts." (a started table: names are copied into the game and cannot change). |
| `{type:"list"}` | With no seat. Ask for the open tables. Reply: `openTables {tables[]}`. Shares the pre-seat limit with `hello` and `peek`; past it, the frame is dropped. |
| `{type:"leave"}` | Lobby only. Give up your own seat on purpose; it is not held. Ignored once the game has started. |
| `{type:"setVictoryTarget", value}` | Host only, outside a running game. `value` is 7 or 10 points. Errors: "Only the host can choose the target.", "The target is fixed for this game.", "Choose 7 or 10 points." |
| `{type:"setWayfarerMode"}` | Always refused. A seated socket gets the error "Wayfarer mode is fixed when the table is created." for this message, or for any message carrying `wayfarerMode`. A seatless `join` or `hello` with a code gets the same error if it carries `wayfarerMode`. Only `create` and a `hello` with no code take `wayfarerMode`, because they open the table. |
| `{type:"turnExtensionAsk", target, key, ...stamp}` / `{type:"turnExtensionAnswer", voteId, yes, ...stamp}` | During a game, any seated human. The ask requests 60 s more for the player whose turn timer is running. `key` is the budget token from `state`. The other connected players vote for 15 s. A majority of yes grants the time. Each turn allows one ask. Both carry the `actionStamp` fields and a `cid`. Errors on an ask: "That timer has changed.", "More time was already requested this turn.", "No other connected players can vote." An answer to a closed or answered vote gets "That vote is closed or already answered." |
| `{type:"healthPing", nonce}` | Any socket. `nonce` is 32 lowercase hex characters. A seat or watcher gets `healthPong {nonce}`, one every 30 s, after a burst of 2. An unseated socket gets no reply. A bad `nonce` is dropped. It saves nothing and moves no game timer. |
| `{type:"tableProfileCard", id, profileId}` | Seat or watcher. Ask for the public profile card of a player at your own table. Any `code` is ignored. The limit is a burst of 10, refilled 2 a second. |
| `{type:"profileHello", id}` / `profileCreate` / `profileLogin` / `profileResume` / `profileLogout` / `profileEdit` / `profileChangePin` / `profileRecord` / `profileHistory` | These work on a seatless profile connection only. A table socket gets "Profiles use their own connection." `profileHello` asks whether profiles are available here. The rest create, sign in, resume, sign out, edit and change the PIN of a profile. `profileRecord` and `profileHistory` are owner-only results. The `credential` names the profile. Any profile id in the request is ignored. `profileHistory` takes an optional `before` (the last game id of the previous page). They work only on the HTTPS link. `id` echoes in the reply. The limit is a burst of 10, refilled 1 a second. |
| `{type:"addBot"}` / `{type:"removeBot", id}` | Lobby only, host only. `addBot` seats a practice bot in the next free seat (it is ready, has no socket, is never "away", and is saved in the room file as a seat with `bot:true`; `seats` entries carry `bot`). `removeBot` takes a bot seat out by seat `id`. Bots count toward the 3 or 4 and toward Ready. At Start the bot seat becomes a `kind:"bot"` player run by the host's bot machinery and stays at the table through a rematch. Errors: "Only the host can add a bot." / "Only the host can remove a bot.", "Table full." (4 seats), "Game already started.", "No such bot." |
| `{type:"again"}` | Rematch at the same table, after the win (docs/design/rematch.md). Host only. A new island; seats, code, chat and watchers stay; a seat with no socket is let go. The last winner is `p0` and places first, and the others roll off behind it. Errors: "Only the host can start.", "Game is not over.", "Need 3 or 4 at the table." (fewer than 3 seats with a socket). |
| `{type:"place", kind:"outpost"\|"path"\|"stronghold", id}` | Build or place during setup |
| `{type:"roll"}` `{type:"pass"}` `{type:"buy"}` | Turn actions. roll is also the roll-off die before setup. |
| `{type:"play", card:"knight", hexId, stealFrom}` (and `road`/`ids`, `plenty`/`resources`, `monopoly`/`resource`) | Fortunes |
| `{type:"rob", hexId, stealFrom}` `{type:"discard", cards}` | After a 7 |
| `{type:"tradeBank", give, take}` `{type:"tradeAsk", give, want}` `{type:"tradeAnswer", tradeId, yes}` `{type:"tradeCancel", tradeId}` | Trades. The asker may cancel its open offer. A `tradeAsk` is refused to the asker alone, with "Bad trade." (`give` or `want` is not a bag of known resources), "You lack those goods." or "Offer something." (both bags empty). A new ask closes the open one with `tradeClosed`. |
| `{type:"chat", text}` | One chat line, lobby or game (200 chars, rate-limited) |
| `{type:"sound", id}` | A soundboard tap over the chat path: `id` is one of `robbed_fah` ("Fah"), `sb_wololo` ("Wololo"), `sb_win_reaction` ("GG!"), `sb_airhorn` ("Airhorn"), `sb_quit_touchin` ("Quit touchin' me"), `sb_only_wood` ("Wood please"), `sb_perfect` ("Perfect"), `sb_plump_sheep` ("Plump sheep"), `sb_nice_sheep` ("Nice sheep"), `sb_sheep_please` ("Sheep please"), `sb_grain_please` ("Grain please"), `sb_brick_please` ("Brick please"), `sb_real_badman` ("Real badman"), `sb_gong` ("Gong"), and `bong` (the clips are in public/audio; the host relays only a whitelisted id). Plop and Pluck remain game sounds, not soundboard ids. Same chat bucket as `chat`, plus one tap per seat every `SOUND_MS` (default 3000); a seat's renames are paced the same way by `RENAME_MS` (default 2000, "Slow down."). Errors: "Unknown sound.", "Slow down.". Every seat gets `chat` with `sound:id` and `text:"🔊 Label"` (shown as the chip "Ember 🔊 Fah"; kept in the room's chat history, which a late joiner sees without hearing it); each page plays the clip unless that listener has muted. |
| `{type:"react", emote, to}` | A reaction image, `to` a seat or player id or omitted |
| `{type:"tttInvite", to}` `{type:"tttAnswer", id, yes}` `{type:"tttMove", id, cell}` `{type:"tttAgain", id}` `{type:"tttClose", id}` | Lobby tic-tac-toe in the Play games shelf (#1263, `server/tictactoe.mjs`). `tttInvite` asks one named seat; `tttAnswer` is that seat's Yes or No; `tttMove` places on `cell` 0 to 8 (row by row); `tttAgain` starts a fresh board under a new `id` after a win or draw, the other mark first; `tttClose` closes the game for both. The inviter is X and goes first. A seat is in at most one game. The host keeps the board in memory only and sends `ttt` to the two seats playing. Every game closes when the table starts; a seat's game closes when that seat leaves (Leave, or the lobby hold running out). A dropped seat keeps its game and gets it again on rejoin. A seat's tic-tac-toe messages have their own bucket (8 at once, refilled 2 a second), apart from the table's, so a flood never slows Ready or Start. Errors: "Slow down.", "Games close when the table starts.", "Pick a table-mate." (yourself, a bot or no such seat), "<Name> is away.", "<Name> is busy.", "Close your game first.", "That game is over." (a stale or someone else's `id`), "Not your turn.", "Pick an empty square.", "Finish this game first.". A watcher gets "Watching only.". Older hosts answer these with "not ready"; older clients ignore `ttt`. `PROTO` is unchanged. |

| Host → client | Meaning |
|---|---|
| `seats {code, seats[], watching}` | Seat list. `player` is the seat's current game-player id, or `null` in a lobby; `needs` is that seat's public list of requested goods (empty when none). `away: true` marks a dropped player whose seat is held. `watching` counts the spectators. |
| `welcome {proto, code, you, host, chat[], secret, holdMs, lobbyHoldMs}` | `proto` is the host's wire protocol version. `chat` is the room's last 30 lines. `secret` reclaims this seat with `hello {code, secret}`. `holdMs` and `lobbyHoldMs` are how long the host holds the seat after a drop, in a game and in the lobby, so the client's redials stop before the seat is let go. A spectator gets `welcome {proto, code, spectator:true, chat[]}` instead, with no `you`, `host` or `secret`. |
| `state {you, game, legal, actionStamp}` | The full game for you, plus `legal` = the ids you may click and the actions you may take. A seated client also gets `actionStamp {turn, baseSeq, connection}`; watchers get no stamp. |
| `rolled {dice:[a,b], sum, gains[], short[]}` | The server's dice and who got what. `short` lists the resources the bank was too short to pay anyone |
| `chat {id, seat, player, name, color, text, at, sound?}` | A chat line, sent to every seat, sender included. `sound` is set on a soundboard line |
| `react {seat, player, emote, to, at}` | A reaction, sent to every seat, sender included |
| `openTables {tables[]}` | The reply to `list`: the tables that are open to join. |
| `turnExtension {target, key, used, vote, result}` | Sent to every seat when the turn-extension budget or vote changes. The same object is nested in `state`. `target` is the player whose timer is running, or `null`. `key` is the budget token to send with a `turnExtensionAsk`, or `null`. `used` is true once this turn's ask is spent. `vote` is `null` or `{id, target, until, voters[], yes[], no[]}`. `result` is `null` or `{id, target, outcome}`, where `outcome` is `passed`, `failed` or `cancelled`. |
| `healthPong {nonce}` | The reply to `healthPing`, echoing its `nonce`. |
| `tableProfileCard {id, card}` | The reply to `tableProfileCard`: the public card for `profileId`. A refusal is `profileError`. |
| `profileHello {id, caps, available, reason}` / `profileRecord {id, record:{games, wins, losses, winRate, streak, lastPlayed}}` / `profileHistory {id, rows[], next}` / `profileSession {id, profile, expiresAt, credential?}` / `profileLoggedOut {id}` / `profileError {id, code, message}` | Replies on a profile connection. `credential` comes only with a create, a login or a PIN change. `reason` says why profiles are unavailable, else `null`. `profileHistory` is newest first, 20 rows a page; `next` is null on the last page. |
| `ttt {game, id?, reason?, by?}` | Tic-tac-toe, to the two seats in the game only. `game` is `{id, x, o, board, status, turn, winner, line}`: `x` and `o` are seat ids, `board` is nine characters (`x`, `o` or `.`), `status` is `invited`, `playing`, `won` or `draw`, `turn` and `winner` are seat ids or null, and `line` is the three winning cells or null. A closed game is `game: null` with its `id`, `reason` (`closed`, `declined`, `left` or `start`) and `by` (the seat that closed, declined or left; null at Start). |
| `log {text}` / `error {message}` | One line to show. Four come from the host's limits: "The host is full." (a `hello` that would open a table past `ROOM_MAX`, default 64), "Too many new tables right now. Try again in a minute." (the host-wide opening cap, `OPEN_CAP` and `OPEN_REFILL_MS`), "You have opened several tables lately. Try again in a minute." (one client address past `OPEN_IP_CAP`, default 3, refilled one per `OPEN_IP_MS`, default 60 s) and "Slow down." (a seat sent more than about 20 non-chat messages in a burst, refilled 4 a second; the message is dropped) |
| `tradeOffer {tradeId, from, give, want, seconds}` | An ask-the-table trade. A person’s offer has `seconds: null` and holds until answered or closed for a reason below. A Yes or every other seat’s No answers it. A bot offer has a 20 s run-out. After `state`, a rejoining seat gets the open offer and each missed `tradeDeclined`; a watcher does not. The re-sent `seconds` is null or the remaining time. |
| `tradeDeclined {tradeId, by, name}` | One seat said no, sent to every seat with a `log` line "<Name> declines." The offer stays open for seats that have not answered. |
| `tradeClosed {tradeId, taker?}` | Sent to every seat when an offer closes. It closes on acceptance (`taker`), all other seats declining, cancellation or a bot offer timing out. It also closes when the turn ends, the asker spends offered goods, or a bot takes over the asker’s seat. A new ask or a game start or rematch closes it too. A late `tradeAnswer` gets "Offer is gone." |

Every gameplay intent (place, roll, pass, buy, play, rob, discard, bank trade, trade ask and answer) copies the latest `actionStamp` fields and adds a fresh random `cid`. The host requires the exact current turn, the current connection id, and an id absent from that seat's last 32 intents. Current-player actions require the exact current sequence, except a discard, which may use an older sequence from the same discard phase. Non-current players' discards and trade answers may use an older sequence within the same turn; the rules still validate the discard or open offer. Sequence numbers must be safe non-negative integers and cannot be ahead of the host. A reconnect, host restart or rematch invalidates old connection stamps, including when the turn and sequence match. A stale or duplicate frame gets a calm "The table has updated. Please try again." error followed by that seat's private state; it changes no game, offer or deadline. The client sends gameplay only on a live connection after its first state, and never queues it while reconnecting. Older clients must reload to use stamped actions. Seat/room saves keep their existing shape.

---

## Tests and proofs

| Command | Proves |
|---|---|
| `node --import ./server/register.mjs server/prove.mjs` | Short bank pays nobody, dice histogram, setup goods, illegal placement rejected |
| `node --import ./server/register.mjs server/trade-prove.mjs` | Bank 4:1, discards, steals |
| `node --import ./server/register.mjs server/needs-prove.mjs` | Real host sockets validate public need updates and the ACT limit; restart/rejoin preserves expiry, matching trades clear requests, starting and rematching clear stale requests, post-game changes are rejected without changing state, and `runBots` ages a bot's request only on that bot's own turns |
| `npm run needs-prove` | Browser proof: the live Need picker composes rapid changes with 250 ms host echoes, stays within the five 44 px controls and two-good limit, clears, publishes the public chip within 1 s without exposing a hand, survives rejoin without moving the map hole, and clears matching real and local trades; hotseat expiry counts only the owner's turns |
| `npm run music-prove` | Browser (`scripts/music-prove.mjs`): waits for first interaction, then loops background music at 0.12. Ducks to 30% (0.036) under stings and restores. Mute, watcher mute, and the Sound panel's Music and ambience mute pause and resume it. Stops on the win screen and plays across title, lobby, and game. |
| `npm run phone-volume-prove` | Browser (`scripts/phone-volume-prove.mjs`): on a page that ignores `volume`, as an iPhone does, the measured level of music, clips and the soundboard follows every slider, mute and the dip, also after an interruption. Where `volume` works, nothing goes through Web Audio. |
| `npm run sounds-prove` | Browser: every table sound plays its clip once, a bot round is spaced, mute and a focused chat silence them (`scripts/sounds-prove.mjs`) |
| `npm run audio-level-prove` | Every file in `public/audio/` is within 1 LU of its type's target (reactions and soundboard -16 LUFS, music -18 LUFS, table effects -18 by short-clip loudness) and peaks at or below -1 dBTP; needs ffmpeg (`scripts/audio-level-prove.mjs`; levels made by `scripts/level-audio.mjs`, #1073) |
| `npm run audio-silence-prove` | Every clip in `public/audio/` but the two loops starts with at most 20 ms of silence and ends with at most 150 ms, and cutting that silence changes no other sample; needs ffmpeg (`scripts/audio-silence-prove.mjs`; cut by `node scripts/level-audio.mjs --trim`, #3148) |
| `node server/sound-prove.mjs` | The host finds the wavs in `public/audio/` through `server/cue.mjs`, and a missing sound is null, not a crash |
| `node --import ./server/register.mjs server/table-prove.mjs` | 3 sockets: codes, color taken, peek before sitting, ready, start, setup glow and neighbor rule, 20 rolls match the host, and the table's error strings (full, host-only start, 3 or 4, already started, not your turn) |
| `node --import ./server/register.mjs server/trade-table-prove.mjs` | 3 sockets: a table trade's decline reaches every seat, a yes swaps both hands, a pass closes the offer and a late yes errors |
| `node --import ./server/register.mjs server/trade-hold-prove.mjs` | Real host: a person’s offer holds for 60 s, then tests acceptance, all-No, cancellation and rejoin. |
| `node --import ./server/register.mjs server/practice-trade-prove.mjs` | Practice's store with a faked clock (#363): bots answer the person's ask 1-2 s after it (No when it does not help them, Yes when it does, and all-No closes it at once); a bot asks once on its turn, waits, and plays on after the person's Yes or the bot offer's 20 s run-out; ending the turn or cancelling closes the person's offer |
| `node --import ./server/register.mjs server/tictactoe-prove.mjs` | Real host (#1263): lobby tic-tac-toe invite, accept, a win and a draw, Play again, decline, Close, busy, away, bot and self invites, stale and spoofed moves, a rejoin getting the board back, Leave and Start closing the game, a watcher refused, a 200-message flood refused on its own bucket while Ready and chat land, and the roll-off going on |
| `node --import ./server/register.mjs server/harden-prove.mjs` | Untrusted input: bad messages, card-minting discards, oversized pictures, a peek or hello flood, and a player who leaves mid-game; `SPECTATOR_MAX=0` refuses the first watcher with "Table is full to watch.", and with `ROOM_MAX=3` reached and two watchers on a started table a new table is still "The host is full." while the watchers stay and get the next `state` (#349) |
| `npm run timer-guard-prove` | One table's timer error stays its own (#3053): three damaged saved tables and a healthy one share a host; the damaged ones time out, close and are kept aside, the host never exits and the healthy table plays on. Then each guarded kind of timer gets an injected error: once (tried again, the table stays open) and three times (only that table closes) |
| `node --import ./server/register.mjs server/net-prove.mjs` | 3 `src/lib/net/table.ts` clients play setup through the host using the host's legal lists; two robberies pick the second of two targets; no state sent before the game ends carries the seed or rng |
| `node --import ./server/register.mjs server/rules-prove.mjs` | Longest path as a real trail, ties, cuts, fortune timing, paths past an outpost, then one check per Rule set line |
| `node --import ./server/register.mjs server/bots-prove.mjs` | 200 all-bot games: after every action the cards, the piece stock and the win still add up |
| `node --import ./server/register.mjs server/ai-prove.mjs` | Bot choices in hand-built positions: a plenty when one or two cards short of the next buy, a path fortune laying two legal edges toward an outpost corner, a monopoly for the card its goal lacks most, and none of them the turn they are bought |
| `node --import ./server/register.mjs server/serve-prove.mjs` | The host serves the built client, the socket and the avatars from one address, and the client dials the page's own origin. Text goes out as brotli or gzip, a file the browser already has gets a 304, a new build is served at once, sounds answer byte ranges, and the memory limit on kept files holds (#3084) |
| `npm run keep-build-prove` | #3088: small real builds read back through the host's file serving. The files of the last two builds are served and older ones are gone, `index.html` is always the newest, and a build that stops half way or fails never replaces the kept one. Only hashed names are kept, inside a size limit |
| `node --import ./server/register.mjs server/lobby-prove.mjs` | Lobby rename (cleaned, deduplicated, empty refused, rate-limited, refused once started, saved) and lobby bots (host only, 4 seats at most, ready, saved and restored, start with 2 people and a bot that rolls on its own) |
| `npm run lobby-prove` | Browser: a rename reaches every tab and survives a reload, an empty name field can be edited and commits "Ember", the host adds a bot and starts 2 people + 1 bot, a guest has no Add bot (`scripts/lobby-prove.mjs`). `npm run sounds-prove` also covers `robbed_fah` (played only for the player with a piece on the hex the wayfarer lands on), the soundboard (heard and chipped on every seat, paced, muted per listener), `game_start` (once per seat at a new game, practice and online), `game_lose` (every seat but the winner), `end_music` (once at game over, 1.5 s after the sting on every seat; stops when the end screen is left or a rematch starts; not replayed on a reload into a finished game; not a soundboard clip), and `match_point` with its banner (public points only, once per player) |
| `node --import ./server/register.mjs server/chat-prove.mjs` | `cleanText`/`allow`/`remember`/`loadEmotes` units, the host fills in the sender, rate limit, reactions, chat history for a late joiner, an over-limit frame closes only that socket |
| `node --import ./server/register.mjs server/rejoin-prove.mjs` | A dropped seat is held: the table waits through the grace, `hello {code, secret}` returns the same seat, a second socket gets "Seat is taken.", the bot plays the seat after the grace and hands it back on return, the room survives every socket closing, the seat is let go after the hold, a socket that stops answering pings is cut within two intervals and can rejoin |
| `npm run save-prove` | G5: the real host coalesces room saves. 51 changes in a burst are one write (never more than 5 in 2 s), the room file parses on every 1 ms read, also across kill -9 mid-burst, and the last state is on disk within `SAVE_MS`. SIGTERM and SIGINT flush a pending save at once (exit 143 and 130), and a table closed before its flush is not written back. A lone chat, a lone move and the first change after a restart are written at once, not `SAVE_MS` later, and the chat and move survive a kill -9 (#3050). With the rooms folder unwritable for 5 s, a table changing every 50 ms makes at most 6 tries and one log line, and its newest state is on disk within 11 s of the folder coming back. A stop with one table that cannot be written saves the others (#3059). |
| `npm run preseat-prove` | G10 (#530): with `OPEN_CAP=4`, `OPEN_REFILL_MS=3000`, `OPEN_IP_CAP=2` and `ROOM_MAX=16`, 12 sockets open a table at once: 4 get `welcome`, 8 get "Too many new tables right now. Try again in a minute.", 4 room files exist and `ROOM_MAX` is never approached; a retry and a fresh `create` are still refused by the cap, not "The host is full."; a `join` to a live lobby still sits down and sees named seats; a `peek` on it returns 2 seats with exactly `id`, `color`, `ready` and no name, picture or secret anywhere; a client at 127.0.0.2 opens 2 tables then gets "You have opened several tables lately. Try again in a minute." without spending the shared cap, and a client at 127.0.0.3 still opens one; two loopback sockets with different `cf-connecting-ip` headers behave the same; after the refill one more `hello` opens a table and the next is refused again. |
| `npm run proto-prove` | G2 (#525): against the real host every `welcome` (open, sit down, rejoin, watch) carries `proto`; a `hello` with no `proto` sits down as proto 0; `proto` 999, 2, `"1"`, -1, 1.5 or `{}` gets an error naming the protocol and "Reload to update" with nothing else, opens no table, takes no lobby seat (no broadcast), leaves a held seat free for a matching rejoin, adds no watcher, and saves nothing. |
| `npm run stale-prove` | G1: the real host refuses exact frames replayed after reconnect with and without game progress, duplicate action/trade ids, malformed/old/future stamps and pre-rematch stamps; private resync leaves the game, deadline and saved file unchanged, and fresh actions succeed. |
| `npm run dead-link-prove` | #3054: the real client and host through a relay that goes silent without closing. After `wake()` the player is back in the same seat within 10 s, without it within 75 s, and a reloaded page within 5 s, and the bot never takes over. Answers 2 s late for a minute, one answer 4 s late, and a `wake()` every 4 s cause no redial. A second live tab is still refused. |
| `node --import ./server/register.mjs server/reconnect-prove.mjs` | The client's reconnect edge cases against a fake socket: a second tab keeps the saved seat, a failed first dial sends one hello, a half-open old socket keeps it backing off, actions queued while down are dropped, the redials follow the `holdMs`/`lobbyHoldMs` the welcome announced (the last lands 1 s before the hold, a backoff step is cut to fit, a rejoin there keeps the seat, a welcome without them falls back to 10 min / 90 s), a replaced socket's late close is ignored; an error while applying a message is logged once per type without its body, a broken `state` or `welcome` takes no move and leads to one rejoin, never a loop, and a malformed frame changes nothing (#3056) |
| `node --import ./server/register.mjs server/hold-prove.mjs` | G7 (#528), against the host through a TCP relay the proof cuts: `welcome` carries `holdMs` and `lobbyHoldMs`; in the lobby a rejoin on the client's last redial (1 s before `LOBBY_HOLD_MS`) keeps the seat; with the relay still cut the client gives up and forgets the seat before the host lets it go, no redial pending past the hold; in a game the same holds for `HOLD_MS`; after a reload (a fresh client whose only welcome is the rejoin's) the same again |
| `npm run turn-discard-prove` | #3108: the real host, rolling a seven each time. The player on turn may discard from an older table of the same discard phase: with two seats owing, and with three in all six orders, each discard counts once. Refused: the same discard twice, one made before the roll, in the turn or round before, on an old connection or on a table older than this connection, and every other move by the player on turn made on an older table |
| `node --import ./server/register.mjs server/persist-prove.mjs` | Three seats set up and roll three times. The host is killed and restarted on the same port. All three rejoin with their secrets and see the same `seq` and the chat. A watcher connected before the crash leaves nothing in the room file, dies with the host, and the restored room counts `watching: 0` and takes a new watcher at the same `seq` (#349). A 25-hour-old room file is dropped, and a broken one and one with a null seat are skipped. |
| `node --import ./server/register.mjs server/finish-prove.mjs` | `src/lib/net/table.ts` clients (4, then 3) play two hosted games to the win, each seat running the practice bot on its own view: no hand or seed leaks before the end, the final state reaches every seat in full (hands, fortunes, deck) and agrees with what each seat held, the VP cards add up to 5, every post-win roll, pass, buy and trade ask is refused while chat still arrives, and the last log line is the winner's. The second game is the first one's rematch (#266): `again` before the win gets "Game is not over.", from a guest "Only the host can start.", from a watcher "Watching only.", and twice "Game is not over."; a seat that closed at the win is let go by the host's `again` and its uploaded picture then answers 404 while a kept seat's still loads; `again` keeps the code and the other seats, saves a new seed, makes the last winner `p0`, who has no roll-off die while the others roll and then places first, the rest by their dice; the watcher stays and gets the new game; with one seat closed `again` is "Need 3 or 4 at the table." and nothing changes |
| `npm run slow-tap-prove` | #3083: the page behind a relay that adds 350 ms each way. A double tap on Roll, End turn, a build, a discard, a wayfarer hex and a setup outpost reaches the host once, with no error line and no error sound, also when another player's discard or the same table lands first. A trade ask and a withdrawal wait too; chat, stickers, needs and trade answers do not. After a drop, a refusal or leaving for another table, the next tap plays |
| `npm run silent-tap-prove` | #3254: the page behind a relay that goes silent without closing. After a tap on Roll into the silence, "Reconnecting" shows within 10 s and a new tap reaches the host within 15 s, once, also just after a return from the background with the health budget used up. Moves for a minute with every answer 2 s late, a move followed only by another player's frame, and a page that stood still for 7 s before reading its answer cause no redial |
| `npm run cap-prove` | G3: under `TURN_MS=1500`, `TURN_TOTAL_MS=3600` a seat sending a bank trade every 400 ms is passed by the host at the cap (not later) with the log line "took too long; the table moved on" and stays human, no `turnDeadline` runs past the cap, and the next seat gets a fresh full window that an action restarts. |
| `npm run restart-prove` | G9: the real host, killed -9 and restarted. Seat A's `turnDeadline` (under `TURN_MS=8000`) is in the room file and the rejoin's `state` carries it again within 1 s, not a fresh 8 s; a deadline that passed while the host was down fires "took too long" on the rejoin, the seat stays human; under `TURN_TOTAL_MS=3000` a seat that drops while another seat joins, then rejoins at 2 s, keeps the 3 s cap (no fresh window) and is passed at it. |
| `npm run metrics-prove` | #2399: the real host with `src/lib/net/table.ts` clients. `GET /metrics` over loopback reports exactly the 40 moves three seats play as accepted, one out-of-turn roll as refused, and an action-to-broadcast p95 under 250 ms. A seat that drops and redials adds 1 to `rejoins`; one that stays away adds 1 to `takeOver` and then to `letGo`; an idle seat adds to `turnOut`. `saveFailures` stays 0 and `unsaved` comes back to 0. The request gets 404 with a `cf-connecting-ip` header (even an empty one), with `x-forwarded-for` or `forwarded`, behind 1,100 padding headers, under any host name but this machine's, over a network address, and as a POST. The body has the documented keys, every value is a number or null, and it holds no table code, player name, seat secret or chat line. |
| `npm run room-backup-prove` | #2400: the real host, booted 4 times on one `ROOMS_DIR`. After each boot the newest folder in `<ROOMS_DIR>.bak/` is byte-identical to the room files before it, and after the 4th exactly 3 are left. A copy that fails half way, and a backup target that cannot be written, log one line, keep the older backups and still serve the saved table. A boot with no saved room pushes out no backup and restores none. A room copied back by hand is served. A deleted profile is out of every backup before the host listens, and so is a temp file left there by a killed host. |
| `npm run host-safety-prove` | #3060: with one room save held open on the real host, a win waits for it and stays on disk, a SIGTERM still writes the change it carries, a table closed meanwhile does not come back after a restart, and a lobby change is refused while a game starts. The startup sweep keeps a running process's temp file, and a restored table drops needs that are not valid |
| `node --import ./server/register.mjs server/turn-prove.mjs` | Under `TURN_MS=1200`: a seat idling on its roll-off roll is rolled for, then a connected seat that does nothing is moved past within the window with the log line "took too long; the table moved on" and stays human, the `state` carries `turnDeadline`, a seat that acts inside the window is never moved and its deadline restarts, an idle discard is halved by the bot, the idle wayfarer move and main-phase pass spend nothing, and a dropped seat still waits out `GRACE_MS` with no turn-timer line |
| `node --import ./server/register.mjs server/watch-prove.mjs` | Spectators (#347): `hello {code, watch:true}` on a lobby gets "Not started yet." and never opens or sits at a table; on a started table it gets `welcome {spectator:true}` with no seat or secret, `seats {watching:n}` and a `state` with `you:null`, no hand, no hidden card, no deck, seed or rng and nothing legal; the seats log "Someone is watching." once (the second join inside the 5 s window is counted, not logged again) and count 1 then 2, a third watcher past `SPECTATOR_MAX=2` gets "Table is full to watch."; with every seat idle on the roll-off the turn timer moves a seat and never a watcher; 3 `table.ts` clients then play to the win and the watcher gets every `state` and `rolled` the seats get, each state the opponent view; mid-game every seat drops with the watchers still connected and after `GRACE_MS` the bot takes each seat but waits (no `state` reaches a watcher until a seat rejoins, #349); then at the win the seats' full reveal minus `seed` and `rng`; every message a watcher sends (a seat's secret, intents, chat, react, lobby, peek, junk) is refused with "Watching only." and moves nothing, with exactly the pre-seat burst answered and silence after; a seat's chat reaches the watchers; a watcher leaving counts down at once with at most one "A watcher left." line; when every seat has closed and `HOLD_MS` has passed, the dropped room tells its last watcher "The table closed." and closes it |
| `npm run client-prove` | The browser client plays setup and a roll with zero console errors; a peek during a pending rejoin is quiet, and opens its own connection after a stale one |
| `npm run hotseat-prove` | In hotseat, a 7 where another seat owes a discard shows that seat's discard bar and charges the discard to that seat, while the turn banner reads "{seat} — discard 4" (not "{seat}'s turn") and the roller's turn again after (#430); zero console errors |
| `npm run chat-prove` | 3 browser tabs at 1280x720: the host's lobby status line runs "Waiting for 2 more players (3 or 4 play)" → "0 of 3 ready" → "All ready" as seats join and ready up, Start and Leave sit inside the 1280x720 lobby card without scrolling, lobby chat and presets, a reaction floats over the sender's rail card for 2 s, the unread badge, the remembered dock state, the minimized dock covers no board target; after setup and the first roll every dock (the phone sheet too) lists the game log as muted rows with the roll and an outpost, the Chat chip hides them, Copy log puts the whole log on the clipboard; zero console errors |
| `npm run tabs-prove` | 3 browser tabs (or 4 with `--seats 4`, `npm run tabs-prove-4`, at 1280x720 with four rail cards inside the viewport on every tab) host, join, ready, start, roll off, play setup and 5 rolls through the rules host; dice and board match on every tab; one table trade through the store moves both hands and the goods counts on every tab; each tab draws the roll as two pip faces matching the banner and the log, labelled "Rolled a and b, sum", with no settle animation under reduced motion; then plays on until a gain has flashed green +N and a loss red -N on the hand, each gone within 2 s; a taken color dims before Join; the third tab opens the lobby's copied join link (`?code=` fills Join, the taken color dims, the code leaves the URL, `?host=` is kept); zero console errors |
| `npm run practice-trade-prove` | Practice in the browser, no host (#363): Trade, 1 wheat for 1 sheep, Ask the table, and the bot that needs wheat takes it; a bot one wheat short asks on its turn in one toast line with Yes and No, the person's Yes moves the goods and the bot plays on; the same ask declined by everyone closes and the bot still plays on; zero console errors |
| `npm run trade-prove` | 3 browser tabs on the rules host: the Trade panel asks the table, the toast's No reaches every tab and leaves the offer open, Yes moves the goods (own hands exact, others' `goods` counts), a second person’s ask stays open past 20 s, then the asker's Cancel closes every toast with nothing moved, zero console errors |
| `npm run served-prove` | The same 3 tabs, but the host serves the built `dist/` and the tabs open it with no `?host=`, so they find the socket at the page's own address (the tunnel case) |
| `npm run chunk-fail-prove` | #488: the lazy chunks (`online`: lobby, chat dock, reactions; `sheets`: How to play, trade panel, win screen) refused on the built page. With `sheets` failing the title's idle prefetch reloads the page once and not again, Play renders the table (HUD header, canvas, four seats) with no sheet, How to play with the chunk still failing opens nothing and drops its flag, and once the route recovers the next press opens it. With `online` failing, Host shows "Couldn't load the table lobby." and a Reload button instead of a blank page; after the route recovers that Reload rejoins the saved seat into a working lobby. No other page errors |
| `npm run update-open-page-prove` | #3088: the game is built twice, and the second build replaces the first while a phone page is in an online game. The host restarts, the page takes its seat again without reloading, and How to play, the game log and the trade sheet open from scripts only the first build had. A page opened then gets the second build |
| `npm run first-load-prove` | #3152: what the built page shows before the game's main script has run. At 1.6 Mbit/s the wordmark is painted within 1 s of the first bytes and stays in place as the loading screen takes over; a fast load never shows it. A main script that fails to download is asked for once more, then the page says so with a Reload that works. A script that does not parse, a browser without modules and JavaScript off each get their own words. A page left while loading shows no error. A reload into a table in play looks as before. |
| `npm run invite-offline-prove` | #3147: `/invite.html` at 390x844 with its 3D library (three.js r128, `public/vendor/`) held open: a tap, Skip to map and Join table each answer within 2 s. Then the library arrives late (the scene fades in on the map and the guest stays on that step), lands just after a second tap (the scene opens from the question step), fails (the story runs without a scene) and loads as usual (no request goes to another site) |
| `npm run night-prove` | Runs `npm run night` on port 8797 with a temp rooms folder: it builds, prints the three join lines within 120 s, serves `<title>Emberisle</title>`, answers a `peek` for an unknown table with an empty seat list, comes back under night with the join lines reprinted within 10 s of a `kill -9` on the host (same port, `restarting (1/5)` logged, page and `peek` answer again), and on SIGINT leaves no host behind within 5 s. No tunnel is started. Also checks `supervise()` with fake hosts: six fast deaths give five restarts then exit 1; a stop is not a restart. |
| `npm run wayfarer-prove` | Browser: wayfarer stands beside the token (on waste, at centre) and hops, not slides. Target hexes wear a band (docs/design/wayfarer.md). Zero console errors. |
| `npm run tokens-prove` | Browser: number tokens are rimmed and legible. Nothing is placed or wanders within 0.31 of a hex centre (docs/design/tokens.md). |
| `npm run pieces-prove` | Pieces read in every seat colour: the five checks in docs/design/pieces.md, no browser |
| `npm run pieces-land-prove` | In practice (#438): an outpost is built 0.2 above rest and settles exactly at rest at 280 ms with an --ease-snap overshoot, its knock plays after the fall (≥ 250 ms), a path is built at scale z 0.2 and the real loop brings it to exactly 1, a stronghold swaps in at 1.05 and settles at 1 by 320 ms, a redraw with no new piece leaves every piece at rest, a fresh board (first board, new island) is drawn standing, a rebuild mid-fall keeps the fall's original start; under reduced motion the outpost is built at rest and knocks at once; poses read by stepping the renderer's own stepLandings on a virtual clock; zero console errors |
| `npm run touch-place-prove` | The camera fit through the 25° leaned overhead camera (island corners and the far pine tops inside the hole, the island centred on it, at 390x844, 844x390 and 1280x720), the `chromeInsets` rules that turn the HUD's measured chrome into the hole (bands stack from the top and bottom, a seat rail or open chat is a rail, a lone button and a sheet are not, the safe area pads a bare edge), and touch picking, checked on the pure math in `src/lib/scene/mobile-fit.ts`, no browser |
| `npm run dpr-prove` | Browser: renderer pixel ratio caps at 1.5 on a coarse pointer with simple sea. Crystal sea and desktop cap at 2. Resizing keeps each cap. |
| `npm run idle-prove` | In the browser with the draw stubbed out: the title keeps its 30 fps gate, an idle board renders at most 30 times in 2 s, a drag and a state push each bring back full rate, reduced motion idles the same way; zero console errors |
| `npm run upgrade-prove` | Practice past setup at 440x956, 956x440 (touch), and 1280x720 (mouse). With Upgrade armed, one tap upgrades a starter outpost with no Place chip (online sends `buildStronghold`). A path still selects first, then places on the Place chip. A short hand keeps Upgrade pressable. It reports "You need 1 more stone" in `aria-description` and the alert, with no HUD error line. |
| `npm run keyboard-place-prove` | In hotseat at 1280x720, with the keyboard alone: Enter on Roll through the roll-off, Tab from How to play reaches a visible "Place an outpost" list holding exactly the glowing corners with distinct names, Enter places all eight setup outposts and paths (focus stays in the list, and a phone mark left pending on another corner or hex is never placed instead), then an armed Path, Outpost and Stronghold (each turning the turn banner into what to pick plus "Esc cancels", and Escape restoring it, #419) and a wayfarer move each match the glow and place; the legal corners wear the acting seat's colour and breathe on the 1.2 s pulse (read off `window.__isle.marks`), and hold a steady glow in a page that starts under reduced motion; zero console errors. Saves `test-results/keyboard-place-prove.png` |
| `npm run flash-prove` | Real rolls through the store's dispatch (dice steered by queueing `crypto.getRandomValues`) on a table with every corner owned: the caps that glow, read from every drawn frame of `window.__isle.caps`, are exactly the hexes whose token is the sum, not under the wayfarer, and whose resource a hand gained (hand diff). Two same-token sheep hexes with one sheep left in the bank glow once; one push carrying a roll and an end turn still flashes the payers. A bank-short roll leaves that resource's hexes dark, a wayfarer-blocked hex stays dark, and a state met with dice already down (first load, or a seq jump) never flashes. Under reduced motion the glow steps to the peak and back with no ramp; zero console errors. Port from `FLASH_PORT`/`VITE_PORT`, default 8441 |
| `npm run turn-gain-prove` | Jarrod's playtest ("not intuitive on when it's your turn", gains "too quick"): practice at 1280x720 and, with safe-area insets, 390x844, 360x640 and 844x390. "Your turn" shows in the middle of the island when a bot's turn passes to the person and is gone within 2 s; never on a bot's turn, nor in the roll-off or setup; Roll is the one filled primary and the person's seat card wears the turn ring; on a bot's turn the banner reads "Waiting for {bot} …". A steered roll shows one "+N Good" line per good in green, after the roll moment, readable ≥ 1.2 s, 150 ms apart; a bank trade shows the stone given in red and the wheat in green; another seat's gain and a watcher show nothing. Every line and the moment is centred on the island's hole (or moved off it only as far as the HUD makes it), inside the safe area, over no HUD control, and its text measures ≥ 3:1 against the pixels behind it. Reduced motion: fade only. Hotseat names the seat taking the device. Zero console errors; screenshots in `test-results/turn-gain-*.png` |
| `npm run size-prove` | After a build, the gzip size of each `dist/assets/*.js` chunk is under its absolute ceiling, and no chunk lacks a ceiling. In CI, with `--base <dir>` (the PR's base, built), each chunk also grows by no more than its allowance (index 400 B, others 0.33% and at least 200 B); both are in `scripts/size-prove.mjs` |
| `npm run size-delta-prove` | `size-prove`'s growth check on fixture sizes, no build: +300 B on index passes, +600 B fails naming chunk, base, PR and allowance, a new chunk is held to its ceiling, a removed chunk passes, a missing chunk or a chunk over its ceiling fails |
| `npm run contrast-prove` | In the browser, the title's Play with bots and Join buttons, white on the `sea-ink` and `accent-ink` fills (Start, End turn), the 12 px "Code for private tables" line and the error line each measure at least 4.5:1 from their computed colours; and, sampled from screenshots over the island, the turn banner (another seat's and your own) at 1280x720 and 390x844 and the log line at 1280x720 hold the text colour at 4.5:1 or more against both the mean and the darkest 5 % of the glass behind it, and every text on a glass chip (banner, log line, header pill, rail, seat strip) clears 4.5:1 against the glass token composited over black (#424); zero console errors |
| `npm run high-contrast-prove` | #3149: with forced colours on (Windows contrast themes), dark and light, at 390x844, 844x390 and 1280x720, on the title, the lobby with chat, a turn, another seat's turn, Build, Trade, the Table menu, the Sound sheet and the results: every seat's dot keeps that seat's colour inside a ring in the text colour, goods tiles keep their fill, every button has an edge of at least 3:1, chosen, switched-off and focused ones differ in shape as well as colour, the dice's pips and the switches' knobs show, and words use the theme's colours; with the setting off (390x844) none of it applies; zero console errors |
| `npm run reflow-prove` | In the browser at 640x360 (a 1280x720 window at 200 % zoom) and 320x568: the title's Join is fully visible, no title button runs past the right edge and nothing scrolls sideways; in hotseat `main` with every fortune held, the bottom HUD starts below the header + 8 px (landscape) or the seat strip (portrait), at least 120 px of island between them takes the pointer, and End turn is reachable by scrolling the stack; at 390x844 on touch with four seats the strip stays 44 px with no name cut off (a short form under 100 px: the roll-off die during the roll-off, the points after it, never both, #420), and two seats sharing three letters ("Ember", "Emberly") still read differently, and an armed Path's banner ends "tap Path again to cancel" until a second tap restores it (#419); zero console errors |
| `npm run fortune-tray-prove` | #423: in hotseat at 1280x720, 390x844 and 844x390 (touch) with every fortune kind held: the action row has one "Fortunes ×N" button and no `<select>`; the tray lists each kind by the Names above (wayfarer, path, plenty, monopoly, points) with its effect, plays the wayfarer, the path fortune (two paths), a plenty (two goods picked as chips, from the bank) and a monopoly (every seat's one kind) and closes on each; a card bought this turn is marked and refuses, and the seat menu's breakdown uses the same names; a good the bank lacks is a greyed chip, a pick the bank empties is dropped, an empty bank turns Plenty off; Esc, Tab and a press outside behave, 44 px targets, reduced motion; zero console errors |
| `npm run title-prove` | In the browser at 1280x720, 1280x500, 640x360 and 390x844, 844x390, 667x375 (touch): the title's Play page has exactly one primary button (Play with bots), only Play with bots, Pass and play, Host a table and Join are filled, no uppercase text, no eyebrow or tagline, every element inside the viewport and the card's own clip box with no scroll at first paint, at most 60 % of a portrait screen, and Watch only once the code field holds 4 characters; zero console errors |
| `npm run first-minute-prove` | In the browser at 390x844, 844x390 (touch) and 1280x720, from the real front page: one heading and three controls on the front; the Play page's choices and one primary; with the seat open, a code typed, a join link and a watch link, every control is 44 px or more, all text 12 px or more, nothing off screen and no scroll; Back returns to the front; two taps start a bot game; leaving a table opens the Play page. `SHOTS=1` writes pictures to `docs/proofs/first-minute/`. Zero page errors. |
| `npm run howto-prove` | In the browser at 390x844 and 844x390 (touch) and 1280x720: the title's How to play opens as a dialog over the whole viewport, its Close button is on screen and takes the tap, and closes it; zero console errors |
| `npm run help-sheets-prove` | In the browser at seven sizes from 320x568 to 1280x720: How to play and Costs, opened from the Table menu, sit on mist at 70 % with a 16 px gutter on phones and 24 px from 1024 px wide, and share one white sheet (20 px corners, sheet shadow, no border, 448 px at most, 20/26 title, 16 px padding, 44 px Close focused on open). Tab stays inside, Escape returns focus, the game state does not move. At 320x400 the Costs body scrolls while its title row and Close stay put; zero console errors |
| `npm run polish-tokens-prove` | In the browser at 1280x720, 390x844 and 844x390 (touch), on the title and in a practice roll-off: every docs/design/polish.md token resolves on `:root` with its value, each resource's `-on` colour is at least 4.5:1 on its fill, Play and Roll have the token radius, press duration and easing, and Tab gives Roll a 2 px focus ring; zero console errors |
| `npm run board-look-prove` | Board look (docs/design/camera-light.md, #135): checks one warm key lamp, PCF shadow blur, exposure <= 1.1, and teal open water. In play, 1280x720 defaults to diorama and 390x844 to overhead (40° lean upright, 25° elsewhere). All 54 corners fit the HUD hole, with tokens >= 24 px desktop and >= 18 px phone. Dragging orbits without placing; wheel zooms; Home and double-click/tap refit (instant under reduced motion). Table menu View switches between Diorama and Overhead. Mid-game with an armed path gates tokens >= 24 px. Closed chat shows one seat bubble with no preview pills. It keeps the 312 px right inset and a still camera. Zero console errors. Saves `test-results/board-look-*.png`. Port from `VITE_PORT`, default 8112. |
| `npm run jelly-ocean-prove` | Desktop, phone portrait and landscape: dolphin, turtle and whale routes stay clear of the coast, docks and controls; at most 4 active animal meshes; grain geometry stays clear of tokens; random visits preserve the full game state and RNG; hidden pages and reduced motion freeze visitors, water and workers. Zero console errors. Port from `VITE_PORT`, default 8172. |
| `npm run climber-prove` | #966: the ore climber’s board-age story. Title/lobby hold age at 0 (foot); in play, fixed ages 0 / 4 / 20 / 100 / 160 show foot → climb → summit (or fall); rematch and a board after the lobby restart near the foot; reduced motion holds still. Screenshots at 390x844 and 1280x720. Port from `VITE_PORT`, default 8196. |
| `npm run splash-prove` | Touch the sea (docs/design/crystal-water.md, #616), at 390x844 (touch) and 1280x720 (mouse) on SwiftShader: in build mode a press on open water inside a coast corner's pick picks the corner with no splash and no wobble; with nothing armed a press on open water near a school makes one full splash there, already on pointerdown; the CPU twin dips at least 0.04 and lifts above the swell, its rings run out over 0.3 / 0.6 / 0.9 s, and `makeSwell` (the boats' sea) carries it; the drawn frame changes on the ring's circle and not far off; every fish within 1.5 darts away and comes back, a visitor darts off and never toward the island; a tile tap wobbles the tile and what stands on it to 1.03 and back, never while a piece lands; ten rapid taps and twelve at once keep at most 8 splashes, the newest kept; under reduced motion the foam patch shows and fades by 1 s, no ring, no wobble; on the simple sea the ring shows with no foam and the crystal sea is not built; zero console errors. Saves `test-results/splash-390.png` and `splash-1280.png`. Port from `VITE_PORT`, default 8173. |
| `npm run visual-direction-prove` | Geometry and contrast of the Jelly Ocean table at 1920x1080, 1280x720, 390x844, 844x390 and 320x568: every corner inside the board hole, 44 px touch targets, AA ink pairs, offer placement, the dice and sum in the sideways phone main phase, and a static reduced-motion table. Port from `VITE_PORT`, default 8171. |
| `npm run watch-ui-prove` | The spectator view (#348, docs/design/spectator.md): there is no Watch at 3 characters, and a Watch of a lobby reads "Not started yet." on the Title; a `?watch=CODE` link fills the field, leaves the URL and makes Watch the primary button; after the start a third tab watches a 3-seat table and sees the board at the seats' `seq`, the Watching badge, the eye count "1" (shown on every seat too), the title "Watching — Emberisle", no hand tiles, no legal glow (store and renderer), no game controls, a read-only dock that still receives a seat's chat (no mention highlight); the store's seat-only actions send nothing and an injected `roll` gets "Watching only." with the game unmoved; the seats then play to the win on the practice bot and the watcher's win screen has the same rows as a seat (every hand and hidden point revealed) with no seed or rng and no Play again; Leave goes to the Title with no confirm and the count falls to 0; a dropped watcher lands on the Title with "Lost the table" and another table's saved seat is kept; a `welcome` from a host on a newer `proto` (G2) shows "This page is out of date. Reload to update." while the tab keeps watching; zero console errors |
| `npm run wake-lock-prove` | The screen stays on during an online game (#3100), with a stand-in for `navigator.wakeLock`: one lock from the start, let go at the win, on Leave table and when the seat is lost; a new one after the page was hidden, after a reload and for a rematch; kept through a reconnect; none at the title, in the waiting room, in practice, in pass and play or for a watcher; no page error or repeated asking when the browser refuses, has no wake lock or answers late |
| `npm run orphan-check` | Not in CI. Starts two proofs, kills each mid-run, and counts the host processes left behind. Expect 0. |

`npm test` runs the 49 host proofs in the sequence in `server/package.json` (`scripts.test`): `prove`, `trade-prove`, `sound-prove`, `table-prove`, `roll-lines-prove`, `trade-table-prove`, `bot-trade-prove`, `trade-hold-prove`, `practice-trade-prove`, `harden-prove`, `net-prove`, `rules-prove`, `steal-loss-prove`, `bots-prove`, `ai-prove`, `bot-harbor-prove`, `serve-prove`, `chat-prove`, `rejoin-prove`, `hold-prove`, `stale-prove`, `turn-discard-prove`, `reconnect-prove`, `persist-prove`, `save-prove`, `seat-secret-log-prove`, `finish-prove`, `turn-prove`, `turn-extension-prove`, `cap-prove`, `restart-prove`, `metrics-prove`, `room-backup-prove`, `watch-prove`, `takeover-prove`, `preseat-prove`, `proto-prove`, `bot-action-log-prove`, `lobby-prove`, `leave-prove`, `tictactoe-prove`, `lobby-games-gaps-prove`, `profile-auth-prove`, `profile-write-prove`, `profile-seat-prove`, `profile-edit-prove`, `open-table-prove`, `result-journal-prove`, and `sticker-host-prove`. CI also runs `size-prove` (after the build), `client-prove`, `dpr-prove`, `hotseat-prove`, `tabs-prove`, `trade-prove`, `practice-trade-prove`, `served-prove`, `chunk-fail-prove`, `night-prove`, the browser `chat-prove`, `wayfarer-prove`, `tokens-prove`, `pieces-prove`, `touch-place-prove`, `idle-prove`, `contrast-prove`, `keyboard-place-prove`, `flash-prove`, `reflow-prove`, `watch-ui-prove`, and `tabs-prove-4`.

---

## Done: what 100% means

1. Two computers. One hosts. The other joins with a code over the internet.
2. They finish a game to 10. The points match the [Rule set](#rule-set) above.
3. The dice faces match the log. A 7 forces discards, then a wayfarer move.
4. Pictures show in the lobby. Path, outpost, and dice each make a sound.
5. First with the browser client, then with the Unreal client.

---

## Do not

- Do not put the board-game trademark anywhere in the UI. It is **Emberisle**.
- Do not write a second rules engine (in Blueprints, the client, or anywhere else). Call `rules.ts` or the host.
- Do not let a client decide the dice, the steal, or the winner.
- Do not download the 3.6 GB art pack into a cloud session.
- Use CC0 or owner-approved sounds and art only.
- Do not add a 5th seat to the 19-hex island.
