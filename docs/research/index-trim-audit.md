# Index chunk trim audit (#1946)

- gate worked: research
- date: 2026-11-28
- agent: claude-sonnet-b
- base: main at `837b61f5`

`index` is 128,234 B gzip in my base build of main (`node scripts/size-prove.mjs` prints `index: 128.23 kB`, ceiling 128,250 B).
Each build differs by about 10 B (the build time and commit sha are strings in the bundle). The reviewer saw cut 4 at -82 to -88 B, so read every `index` figure as plus or minus 10 B. Cut 5 (-25 B) is within that noise. All numbers below come from one session, so all numbers below come from one session: one base build at `837b61f5`, each cut built in a tree at that same commit.
This note lists what is in `index` and five cuts, each measured on a scratch tree. No code changes in this PR.

## Read this first

- Cuts 1 to 3 move code into a chunk that already exists. `index` shrinks, and the receiving chunk grows by about the same.
  The total a player downloads grows by 99 to 187 B per cut. Cuts 4 and 5 move sound-table lines into `sound-extra`: cut 4 is a net drop of 13 B, cut 5 a net rise of 10 B.
- Cuts 1 to 3 make their receiving chunk fail `size-prove` growth (allowance 200 B). Cut 3 also fails the `sheets` ceiling. The owner must raise those, as `docs/DECISIONS.md` and the header of `scripts/size-prove.mjs` say. I raised nothing.
- All five together take `index` from 128,234 B to 124,456 B (-3,778 B). Real output is below.
- The first-frame rule: a lazy move counts only if the loading screen and title do not need the module, and the module is in memory before the player can need it. How each receiving chunk is fetched:
  - `online`: fetched on a pointer or focus of Host, Join or Watch, a join link, or a saved seat's rejoin (`src/components/game/EmberisleApp.tsx:248`, `:328`, `src/main.tsx:17`). It holds the lobby, so it is in memory before any online table renders. It is not an idle prefetch.
  - `sheets`: prefetched on idle by the title (`src/components/game/EmberisleApp.tsx:256`) and by the table (`src/components/game/Hud.tsx:186`).
  - `moments`: never prefetched. It is requested when the table first renders a component from it (`src/components/game/chunks.ts:77`). Only cut 2 uses it, and it needs nothing until a roll.

## Table 1: the 10 largest modules in `index`

Method:

1. Build with a source map: `npx vite build --sourcemap --outDir /home/user/dist-map`.
2. Decode `dist-map/assets/index-*.js.map`. Give every byte of the generated file to the source of the nearest mapping segment at or before it.
3. Concatenate each source's bytes, gzip that text alone at level 9, and sort by gzip bytes.

The script is 14 lines, using `@jridgewell/sourcemap-codec` from `node_modules`:

```js
import fs from "node:fs"; import zlib from "node:zlib";
import { decode } from "@jridgewell/sourcemap-codec";
const dir = "dist-map/assets/"; const f = fs.readdirSync(dir).find((x) => /^index-.*\.js$/.test(x));
const code = fs.readFileSync(dir + f, "utf8"); const map = JSON.parse(fs.readFileSync(dir + f + ".map", "utf8"));
const dec = decode(map.mappings); const buckets = new Map();
const add = (s, t) => buckets.set(s, (buckets.get(s) || "") + t);
code.split("\n").forEach((ln, i) => {
  const segs = dec[i] || []; let pos = 0, cur = "(unmapped)";
  for (const s of segs) { if (s[0] > pos) { add(cur, ln.slice(pos, s[0])); pos = s[0]; } cur = s.length > 1 ? map.sources[s[1]] : "(unmapped)"; }
  add(cur, ln.slice(pos) + "\n");
});
const rows = [...buckets].map(([s, t]) => [s, Buffer.byteLength(t), zlib.gzipSync(t, { level: 9 }).length]).sort((a, b) => b[2] - a[2]);
for (const r of rows.slice(0, 10)) console.log(r[2], r[1], r[0]);
```

The per-module sum is 144,182 B, above the real 128,269 B (the sourcemap build). Each slice loses the shared gzip dictionary.
Read the column as a ranking and a rough size, not as bytes you save by deleting the module.

| # | Module | gzip B (alone) | raw B | Note |
|---|---|---|---|---|
| 1 | `node_modules/react-dom/cjs/react-dom-client.production.js` | 62,706 | 203,286 | Fixed floor. |
| 2 | `src/lib/game/store.ts` | 8,731 | 25,670 | Rules glue, online client, offers. |
| 3 | `node_modules/tailwind-merge/dist/bundle-mjs.mjs` | 8,524 | 27,506 | Behind `cn` (`src/lib/utils.ts:2`, `:5`). See "Measured, not counted". |
| 4 | `src/lib/game/rules.ts` | 6,514 | 19,975 | Game rules. |
| 5 | `src/components/game/Hud.tsx` | 5,493 | 15,538 | The table. |
| 6 | `src/components/game/EmberisleApp.tsx` | 3,819 | 11,303 | Title and screens. |
| 7 | `node_modules/react/cjs/react.production.js` | 2,941 | 7,816 | Fixed floor. |
| 8 | `src/lib/sound.ts` | 2,635 | 6,016 | Clips table, queue, music. |
| 9 | `src/components/game/Hand.tsx` | 2,594 | 6,332 | The hand dock. |
| 10 | `src/components/game/TableMenu.tsx` | 2,560 | 7,246 | The "..." menu and its rows. |


## Table 2: five cuts, each measured alone against main

For every row, build a tree with only that cut and measure it against the base build:

```
npx vite build
node scripts/size-prove.mjs --base /home/user/base-dir   # base-dir/dist is main's build at 837b61f5
```

The `index` line is real output. The last column is the real line for the other chunk that grew.

| # | Cut | `size-prove` output line (`index`) | Other chunk |
|---|---|---|---|
| 1 | `TurnCountdown` into the `online` chunk | `ok   index growth: base 128234 B, PR 127343 B, -891 B, allowance 400 B` | `FAIL online growth: base 7082 B, PR 8072 B, +990 B, allowance 200 B` |
| 2 | `RollMoment` into the `moments` chunk | `ok   index growth: base 128234 B, PR 127542 B, -692 B, allowance 400 B` | `FAIL moments growth: base 4498 B, PR 5300 B, +802 B, allowance 200 B` |
| 3 | Table menu rows into the `sheets` chunk | `ok   index growth: base 128234 B, PR 126123 B, -2111 B, allowance 400 B` | `FAIL sheets growth: base 7715 B, PR 10013 B, +2298 B, allowance 200 B`; also `FAIL sheets: 10.01 kB gzip, ceiling 7.80 kB` |
| 4 | Seven soundboard clips from `FILES` to `EXTRA_FILES` | `ok   index growth: base 128234 B, PR 128159 B, -75 B, allowance 400 B` | `ok   sound-extra growth: base 225 B, PR 287 B, +62 B, allowance 200 B` |
| 5 | `end_music`, `board_plop`, `board_pluck` from `FILES` to `EXTRA_FILES` | `ok   index growth: base 128234 B, PR 128209 B, -25 B, allowance 400 B` | `ok   sound-extra growth: base 225 B, PR 260 B, +35 B, allowance 200 B` |

Sum of the five alone: 891 + 692 + 2,111 + 75 + 25 = 3,794 B, far above the 300 B target. The cuts overlap in `index`, so I measured all five together:

```
ok   index growth: base 128234 B, PR 124456 B, -3778 B, allowance 400 B
FAIL online growth: base 7082 B, PR 8048 B, +966 B, allowance 200 B
ok   sound-extra growth: base 225 B, PR 323 B, +98 B, allowance 200 B
FAIL sheets growth: base 7715 B, PR 10011 B, +2296 B, allowance 200 B
FAIL moments growth: base 4498 B, PR 5299 B, +801 B, allowance 200 B
```

Net download across `index`, `online`, `sheets`, `moments` and `sound-extra` for the combined tree: -3,778 + 966 + 98 + 2,296 + 801 = +383 B. Cuts 1 to 3 buy `index` room, not a smaller download.
`tsc --noEmit` passed on each tree. I did not run the browser proofs on cuts 1 to 3. For cut 4, `scripts/foreground-clip-prove.mjs` passed (it plays `sb_airhorn` and `end_music`), run with `CHROMIUM_PATH=/usr/bin/google-chrome`. `scripts/sounds-prove.mjs` and `scripts/audio-recovery-prove.mjs` fail on unchanged main in my sandbox, so they prove nothing here.

### Per-cut detail

**1. `TurnCountdown` into `online`.** `index` -891 B; `online` +990 B. The exact diff:

```diff
--- a/src/components/game/online.ts
+++ b/src/components/game/online.ts
@@ -3,2 +3,3 @@
 export { Lobby } from "@/components/game/Lobby";
+export { TurnCountdown } from "@/components/game/TurnCountdown";
 export { ConnectionOverlay as Health } from "@/components/game/ConnectionStatus";
--- a/src/components/game/chunks.ts
+++ b/src/components/game/chunks.ts
@@ -15,2 +15,3 @@
 export const SeatBubbles = online.pick((m) => m.SeatBubbles);
+export const TurnCountdown = online.pick((m) => m.TurnCountdown);
 export const ConnectionOverlay = online.pick((m) => m.Health);
--- a/src/components/game/Hud.tsx
+++ b/src/components/game/Hud.tsx
@@ -4 +4 @@
-import { BuildList, ..., tradeToast, TradeToast, TurnMoment, ...
+import { BuildList, ..., tradeToast, TradeToast, TurnCountdown, TurnMoment, ...
@@ -8 +7,0 @@
-import { TurnCountdown } from "@/components/game/TurnCountdown";
@@ -501 +500 @@
-            <TurnCountdown header={phone ? null : timerHeader} />
+            {mode === "online" ? <LazyBoundary failed={null}><TurnCountdown header={phone ? null : timerHeader} /></LazyBoundary> : null}
```

- Why the first frame does not need it: the chip is online only and shows in the last 30 s of a turn (`TurnCountdown.tsx:100` returns null outside online play). `online` is in memory before an online table renders.
- Risk: low. A failed load falls to `LazyBoundary failed={null}`.
- Player sees: nothing.
- Needs: the owner raises the `online` growth allowance (ceiling 9,000 B holds: 8,072 B).

**2. `RollMoment` into `moments`.** `index` -692 B; `moments` +802 B.
- Edit: move `RollMoment` and its three constants (`src/components/game/Dice.tsx:65` to the end) into a new `src/components/game/RollMoment.tsx`. Export `Die` and `useMomentUp` from `Dice.tsx:18`, `:42`. Add `export { RollMoment }` to `moments.ts`, `export const RollMoment = moments.pick(...)` to `chunks.ts`, import it from `chunks` in `Hud.tsx:9`, and render `<LazyBoundary failed={null}><RollMoment /></LazyBoundary>` at `Hud.tsx:429`.
- Why the first frame does not need it: no roll has happened at the title or a fresh table. `moments` is requested when the table renders `RollMoment`.
- Risk: medium. The component reads `state.rolls` when it mounts, so a roll that lands before `moments` arrives gets no centre dice and no spoken line. The line "X rolled A and B" is part of this component (`announce-roll`). A proof that reads `announce-roll` on the first roll needs a look.
- Player sees: only in that race, the first roll's centre dice and spoken line are missing. The resting dice row still shows.
- Needs: the owner raises the `moments` growth allowance (ceiling 5,700 B holds: 5,300 B).

**3. Table menu rows into `sheets`.** `index` -2,111 B; `sheets` +2,298 B.
- Edit: move the `<>...</>` rows in `src/components/game/TableMenu.tsx:197` to `:304` into a new `src/components/game/TableMenuRows.tsx` (`MenuRows`, taking `trigger`, `leaveRef`, `copied`, `copy`, `reset`, `close`, `setLog`, `setSound`, `setAsking`, `confirm` as props; it reads the store and sound hooks itself). Render it in `TableMenu` inside `<LazyBoundary failed={<p className="p-2">The menu did not load.</p>}>`. Export it from `sheets.ts`, add `export const MenuRows = sheets.pick(...)` to `chunks.ts`, and call `sheets.prefetch()` in the menu's open effect. The 12 lucide icons, `bug-report.ts` and the Sound row go with the rows.
- Why the first frame does not need it: the "..." button stays in `index`. The rows exist only after a tap, and `sheets` is prefetched on idle (`EmberisleApp.tsx:256`, `Hud.tsx:186`).
- Risk: medium. If the player taps before `sheets` arrives, the rows appear when it does, and focus lands then. The menu proofs (`data-testid="table-menu"`) need a run.
- Player sees: nothing when `sheets` is in memory, which is the normal case. On a cold, slow link the first tap can show an empty panel for a moment.
- Needs: the owner raises the `sheets` ceiling (7,800 B to at least 10,100 B) and its growth allowance. This is the largest ask.

**4. Seven soundboard clips to `EXTRA_FILES`.** `index` -75 B; `sound-extra` +62 B (net -13 B).
- Files: `src/lib/sound.ts:43` to `:50`, `:75`; `src/lib/sound-extra.ts:1`. The exact diff:

```diff
--- a/src/lib/sound-extra.ts
+++ b/src/lib/sound-extra.ts
@@ -1,3 +1,10 @@
 export const EXTRA_FILES = {
+  sb_wololo: "sb_wololo.mp3",
+  sb_win_reaction: "sb_win_reaction.mp3",
+  sb_airhorn: "sb_airhorn.mp3",
+  sb_quit_touchin: "sb_quit_touchin.mp3",
+  sb_only_wood: "sb_only_wood.mp3",
+  sb_plump_sheep: "sb_plump_sheep.mp3",
+  sb_perfect: "sb_perfect.mp3",
   sheep_for_wood: "sheep_for_wood.mp3",
--- a/src/lib/sound.ts
+++ b/src/lib/sound.ts
@@ -42,9 +42,1 @@
-  // The chat soundboard (server/chat.mjs SOUNDBOARD): a tap plays on every seat's page.
-  sb_wololo: "sb_wololo.mp3",
-  sb_win_reaction: "sb_win_reaction.mp3",
-  sb_airhorn: "sb_airhorn.mp3",
-  sb_quit_touchin: "sb_quit_touchin.mp3",
-  sb_only_wood: "sb_only_wood.mp3",
-  sb_plump_sheep: "sb_plump_sheep.mp3",
-  sb_perfect: "sb_perfect.mp3",
@@ -75 +67 @@
-] as const satisfies readonly { id: string; label: string; clip: keyof typeof FILES }[];
+] as const satisfies readonly { id: string; label: string; clip: SoundName }[];
```

- Why the first frame does not need it: they play only from the online chat soundboard and trade requests. `start` already loads `sound-extra` on first use (`src/lib/sound.ts:182`).
- Risk: low. The first such clip of a page waits for the `sound-extra` fetch, as the other extra clips do.
- Player sees: nothing, except that the first soundboard clip of a page can start a moment late.

**5. `end_music`, `board_plop`, `board_pluck` to `EXTRA_FILES`.** `index` -25 B; `sound-extra` +35 B (net +10 B). A small trim, and the only reason it is here is that it keeps the rule. The edit is the same as cut 4 with these three lines: `src/lib/sound.ts:52`, `:55`, `:56` out, three lines in at the top of `EXTRA_FILES` (`src/lib/sound-extra.ts:1`).
- Why the first frame does not need it: `end_music` starts after a win (`src/lib/sound.ts:87` files it under music). `board_plop` and `board_pluck` play only for a chat line whose `sound` is `plop` or `pluck` (`src/lib/game/store.ts:1441`), and `server/chat.mjs:11` relays neither. No first frame plays them.
- Risk: low. `end_music` starts after a delay anyway, and `scripts/foreground-clip-prove.mjs` passed with cut 4's tree; I did not run it with this one.
- Player sees: nothing, except that the first end music of a page can start a moment late.

## Measured, not counted

| Idea | `size-prove` output line | Why it is not in the five |
|---|---|---|
| `PlaceList` into `moments` (`src/components/game/EmberisleApp.tsx:6`, `:95`) | `ok   index growth: base 128234 B, PR 126961 B, -1273 B, allowance 400 B`; `FAIL moments growth: base 4498 B, PR 5807 B, +1309 B, allowance 200 B`; `FAIL moments: 5.81 kB gzip, ceiling 5.70 kB` | Fails the first-frame rule. The table renders `PlaceList` at once (`EmberisleApp.tsx:94`, `:95`), setup targets show on that first frame, and `moments` is never prefetched. |
| `PlaceList` into `sheets` | `ok   index growth: base 128234 B, PR 126960 B, -1274 B, allowance 400 B`; `FAIL sheets growth: base 7715 B, PR 9051 B, +1336 B, allowance 200 B`; `FAIL sheets: 9.05 kB gzip, ceiling 7.80 kB` | The same first table frame needs it. Idle prefetch on the title covers most loads, but a quick path from Play to a table can beat it, and a keyboard player would find no list. Owner call. |
| Drop `twMerge` from `cn` (`src/lib/utils.ts:5`: `return clsx(inputs)`) | `ok   index growth: base 128234 B, PR 119428 B, -8806 B, allowance 400 B` | Changes what players see. `Button` and callers rely on `twMerge` to let `className` override defaults, for example `className="min-w-11 px-1.5"` on a `size="sm"` `Button` (`TableMenu.tsx`) and `cn(phone && "h-11")` on a `Button` (`Hud.tsx:363`). It needs an owner decision and a per-call audit. It shrinks the total download by the same amount, with no other chunk growing. |
| `build.target` `esnext` or `es2022` (`vite.config.ts`, in `build`) | `-6 B` and `+2 B` against a 128,240 B base in my first session | Nothing to gain. |

## Looked at and rejected

- `ai.ts` (about 2.1 kB alone): bots run synchronously through `runBots` (`src/lib/game/store.ts:885`, `:910`) and `dispatch`. A lazy module makes bot moves async, which is a design change.
- `TABLE_CAPS` and `TABLE_EVENTS` back into `table.ts` (`src/lib/net/proto.ts:15`, `:16`): saves a little in `index`, but pushes `table` over its 2,300 B ceiling. `docs/DECISIONS.md` (2026-11-17, #1760) keeps `table` at 2,300 B.
- `playTradePlease` into `trade-sound.ts`: `scripts/bot-moments-event-prove.mjs:71` and `scripts/store-lifecycle-guards-prove.mjs:85` stub it in `sound.ts`. Moving it means editing those proofs.
- `board_bong` out of `FILES`: `scripts/audio-recovery-prove.mjs:225` times it.
- Whole `Hud` as a lazy chunk: the table's first frame needs it, and it is a layout and design decision.

## What I am not sure about

- The browser proofs were not run on the scratch trees for cuts 1 to 3 and 5. Cuts 2 and 3 touch a11y and focus behaviour that proofs cover.
- Per-module gzip in Table 1 is standalone, so the ranking is sound but the absolute numbers are high.
- Whether the owner wants `index` room bought with a bigger `sheets`, `moments` and `online`. Cuts 4 and 5 and `twMerge` are the only ones that do not.

## Handoff

```
done: Table 1 (10 largest modules, method and script), Table 2 (5 cuts, 3,794 B alone, 3,778 B combined, real size-prove lines, exact edits)
left: owner picks which of cuts 1 to 3 to build and raises online, sheets, moments allowances; the twMerge question
broke: nothing; scratch trees were discarded, only this file is committed
next agent: build the chosen cuts one per PR, run the table-menu, roll and sound proofs, then re-run size-prove --base
```
