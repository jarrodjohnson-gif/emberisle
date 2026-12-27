# Helper scripts

Run commands from the repository root. Install dependencies first with `npm ci`.
Commands without a header usage line follow the script's entry point.
“CI” includes scheduled repository workflows and direct calls from their proofs.
The issue column lists numbers named in each script's opening comment.

| Script | Command | What it writes or does | CI | Header issues |
|---|---|---|---|---|
| `auto-merge-eligible.mjs` | `node scripts/auto-merge-eligible.mjs` | Writes eligibility to `GITHUB_OUTPUT`; requires workflow environment variables. | Yes: `auto-merge.yml` | #923 |
| `bot-feed-online-fixture.mjs` | Imported by `bot-feed-online-prove.mjs` and `bot-feed-online-fixture-prove.mjs`; no standalone command. | Builds the saved-game two-path fixture whose orders end the same by the rules. | Yes: `ci.yml` (`npm run bot-feed-online-prove`, `npm run bot-feed-online-fixture-prove`) | #2265, #721 |
| `bot-feed-online-hook.mjs` | Loaded by `bot-feed-online-prove.mjs` with `node --import`; no standalone command. | Wraps `rules.ts` and `ai.ts` in the spawned host to force rolls and path order. | Yes: `ci.yml` (`npm run bot-feed-online-prove`) | #725 |
| `ci-webkit-install.sh` | `bash scripts/ci-webkit-install.sh` | Installs Playwright's WebKit and its system libraries under `~/playwright-webkit/`, which `ci.yml` caches. Needs sudo and apt. | Yes: `ci.yml` (`webkit` and `dependencies`) | #3113 |
| `claude-observe.mjs` | `node scripts/claude-observe.mjs`; `node scripts/claude-observe.mjs why` | Builds and posts the one observe comment. The `why` argument prints a short failure warning. Requires workflow environment variables. | Yes: `claude-observe.yml` and `ci.yml` (`npm run claude-observe-prove`) | #1960 |
| `design-shots.mjs` | `node scripts/design-shots.mjs` | Writes screenshots and `metrics.json` under `SHOTS_OUT`, defaulting to `test-results/design/`; needs the app on port 8080. | No | None |
| `desk-board.mjs` | `node scripts/desk-board.mjs [--dry-run]` | Updates the #916 board and posts bounded #699 notifications; requires the workflow environment. | No: its workflow was retired in #1862; `classify`, `reviewOf` and `rest` now live in `pr-signal.mjs` | #1180 |
| `desk-gate.mjs` | `node scripts/desk-gate.mjs` | Posts the head's `desk-gate` status from review footers; requires the workflow environment. | Yes: `desk-gate.yml` | None |
| `duo-layout-options.mjs` | Imported by `duo-layout-options-prove.mjs`; no standalone command. | Holds CSS layout options for the folded iPhone Duo. The proof injects them at run time. Nothing ships. | Yes: `ci.yml` (`npm run duo-layout-options-prove`) | #1829 |
| `emberisle-up.sh` | `bash scripts/emberisle-up.sh` | Updates main, starts the host and tunnel, and writes state and logs under `~/.emberisle-up/`. | No | None |
| `emote.mjs` | `node scripts/emote.mjs <input image> <name>   ->   src/assets/emotes/<name>.webp` | Crops a reaction image and writes a transparent, square 128px WebP. | No | #120 |
| `flake-rerun.mjs` | `node scripts/flake-rerun.mjs` | Requests one failed-job rerun when every failure matches the allowlist; requires workflow variables. | Yes: `flake-rerun.yml` | None |
| `health-clock.mjs` | Imported by `health-clock-prove.mjs` and `connection-health-prove.mjs`; no standalone command. | Freezes the browser wall clock around a pause. Restores Date advancement so health elapsed-time checks keep their meaning. | Yes: `ci.yml` (`npm run health-clock-prove`, `npm run connection-health-prove`) | None |
| `hex-jelly.mjs` | `node scripts/hex-jelly.mjs [timber]` | Writes studio screenshots under `test-results/`; header options appear below. | No | None |
| `hex-jelly-gif.mjs` | `node scripts/hex-jelly-gif.mjs ore 23` | Writes `test-results/jelly-<kind>-<seed>-roll.gif`; needs Python with Pillow. | No | None |
| `jelly-showcase.mjs` | `node scripts/jelly-showcase.mjs` | Writes screenshots and video under `test-results/jelly/`; start `npm run dev` first. | No | None |
| `level-audio.mjs` | `node scripts/level-audio.mjs [--report out.md] [--listen dir]`; `node scripts/level-audio.mjs --new <name>...` | Overwrites selected `public/audio/` files; optionally writes a report and listening copies. | No | #1073 |
| `lobby-text-prove.mjs` | `npm run lobby-text-prove` | Checks real-host lobby font scaling, clipping, code fit and reachability at five viewports and three root sizes; retains captures. | Yes: `ci.yml` | #1235 |
| `lobby-text-capture.mjs` | `node scripts/lobby-text-capture.mjs --run <name> [--out <directory>]` | Writes screenshots and `measurements.json` under `--out`, default `test-results/lobby-text-capture/`. | No | #1235 |
| `make-ambience.mjs` | `node scripts/make-ambience.mjs [--output file.mp3]` | Generates sea ambience; defaults to `public/audio/amb_sea.mp3`. | Yes: `ambience-loop-prove` | #1014, #662 |
| `make-icons.mjs` | `npm run make-icons` | Renders four PNG icons into `public/icons/`. | No | #468 |
| `make-sounds.mjs` | `node scripts/make-sounds.mjs` | Generates and levels table clips in `public/audio/`; needs ffmpeg. | No | #609, #616, #1073 |
| `mobile-shots.mjs` | `node scripts/mobile-shots.mjs` | Writes phone screenshots under `test-results/mobile/` and checks the placement flow. | No | #175 |
| `named-tunnel.mjs` | `node scripts/named-tunnel.mjs --setup HOSTNAME TUNNEL-UUID [PORT] [CREDENTIALS-FILE]`; `node scripts/named-tunnel.mjs --run` | Saves `.emberisle-tunnel/config.yml` and `settings.json`, or starts the saved tunnel. | No | #746 |
| `named-tunnel.test.mjs` | `npm run named-tunnel-test` | Tests tunnel setup using temporary files and stub commands; needs no Cloudflare account. | Yes: `ci.yml` (`npm run named-tunnel-test`) | #746 |
| `next-up.mjs` | `node scripts/next-up.mjs` | Updates the labelled GitHub queue issue body; requires the workflow environment. | Yes: `next-up.yml` | #858 |
| `night.mjs` | `node scripts/night.mjs` | Builds `dist/`, starts the rules host, and prints the join line. | Yes: `night-prove` (`npm run night-prove`) | #87, #321 |
| `orphan-check.mjs` | `npm run orphan-check` | Terminates two proofs and checks for leftover host processes; writes no report. | No, deliberately | #242 |
| `proof-font-prove.mjs` | `npm run proof-font-prove` | Measures the game's font stacks against DejaVu Sans, the font CI draws with. `PROOF_FONT=system` makes any proof use this machine's own font. | Yes: `ci.yml` (`npm run proof-font-prove`) | #3063 |
| `proof-host-port-prove.mjs` | `npm run proof-host-port-prove` | Tests that host startup failures reject cleanly before browser launch. | Yes: `ci.yml` (`npm run proof-host-port-prove`) | #1556 |
| `seat-gains-pictures.mjs` | `OUT=<dir> node --import ./server/register.mjs scripts/seat-gains-pictures.mjs` | Writes real-board pictures of public goods cues under `OUT`. | No | #827 |
| `seat-tray-prove.mjs` | `npm run seat-tray-prove` | Verifies one-tray seats without boxes, 44px targets, and contrast across viewports. | Yes: `ci.yml` (`npm run seat-tray-prove`) | #1544 |
| `shots.mjs` | `node scripts/shots.mjs` | Writes screen captures under `test-results/shots/` and prints rendering measurements. | No | #125, #310 |
| `stale-pr-sweeper.mjs` | `node scripts/stale-pr-sweeper.mjs` | Records activity and closes stale PRs when `STALE_PR_SWEEPER=on`; otherwise prints `disabled`. | Yes: `stale-pr-sweeper.yml` | None |
| `trade-map.test.mjs` | `npm run trade-map-test` | Checks trade previews and settlement, writing `test-results/trade-map-*.png`. | Yes: `ci.yml` (`npm run trade-map-test`) | #536 |
| `trade-sheet-prove.mjs` | `npm run trade-sheet-prove` | Verifies one-tray trade sheet tokens, sentence wording, need dots, and bank trade states. | Yes: `ci.yml` (`npm run trade-sheet-prove`) | #1537 |
| `tray-prove.mjs` | `npm run tray-prove` | Verifies one-tray HUD three parts, BuildList sheet, armed actions, and insets across viewports. | Yes: `ci.yml` (`npm run tray-prove`) | #1539 |
| `trim-island-shaders.mjs` | Imported by `vite.config.ts`; no standalone command. | Blanks unused three.js shader chunks in the island build. Kept keys make a needed shader fail at compile. | Yes: `ci.yml` (`npm run build`, `npm run island-normal-shader-prove`) | #1877 |
| `tunnel-reconnect-prove.mjs` | `npm run tunnel-reconnect-prove` | Simulates phone-lock and Wi-Fi switch reconnect flows against real host rules. | Yes: `ci.yml` (`npm run tunnel-reconnect-prove`) | #197 |
| `verify-play.mjs` | `npm run verify-play` | Runs real practice actions in a browser. Writes screenshots to a temp directory. Uses no state injection, sleeps, or retries. | Yes: `ci.yml` (`npm run verify-play`) | #1883 |
| `webkit-prove.mjs` | `npm run webkit-prove` | Plays one practice game and one two-phone online table in WebKit, Safari's engine. `-- --engine chromium` runs the same steps in Chromium. Needs `npm run build`. | Yes: `ci.yml` (`webkit`) | #3113 |
| Libraries | Imported or loaded by scripts; no standalone command. | `audio-level-lib.mjs`, `proof-browser.mjs`, `proof-host-port.mjs`, `roll-off-oracle.mjs`, `fixtures/`, `hex-jelly.html`, `hex-jelly-lineup.html`, and `jelly-board.html` support scripts and proofs. | Through callers | #1073, #1281, #1286, #1556 |

The `emote.mjs` command copies the header's arrow notation; the arrow describes output, not a shell operator.
The `trade-map.test.mjs` command copies its header; choose an installed browser path when running locally.

The `hex-jelly.mjs` header continues its command with these options:

```text
[--seeds 7,11,23] [--t 2.05] [--focus pool,camp] [--q ring=1&az=200]; --lineup for the size ladder (jelly-lineup.png)
```

`level-audio.mjs` has two modes. The first reconstructs historical #1073 inputs and can overwrite later audio changes.
Use `--new` for named, currently unlevelled files. Read its header before replacing audio.

`trade-counter-prove` (`server/trade-counter-prove.mjs`) exercises counter-offer host validation, settlement, lifecycle, capabilities and bot timing with real sockets. It runs in the server CI job.
