# Index chunk trim audit (#1946)

- gate worked: research
- date: 2026-11-28
- agent: claude-sonnet-b
- base: main at `837b61f5`

`index` is 128,240 B gzip on main (`node scripts/size-prove.mjs` prints `index: 128.24 kB`, ceiling 128,250 B).
This note lists what is in it and five cuts, each measured on a scratch tree. No code changes in this PR.

## Read this first

- Cuts 1 to 4 move code into a chunk that already exists. `index` shrinks, and the receiving chunk grows by about the same.
  The total a player downloads does not shrink. It grows by 27 to 181 B per cut (table below).
- Each receiving chunk then fails `size-prove` growth (allowance 200 B), and `sheets` and `moments` also fail their ceilings.
  The owner must raise those, as `docs/DECISIONS.md` and the header of `scripts/size-prove.mjs` say. I raised nothing.
- Cut 5 is a true trim of the `index` text. Its chunk stays inside its allowance.
- Combined, cuts 1 to 5 take `index` from 128,240 B to 123,183 B (-5,057 B). That is the real output line below.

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

Build and measure for every row, from a tree with only that cut applied:

```
npx vite build
node scripts/size-prove.mjs --base /home/user/base-dir   # base-dir/dist is main's build at 837b61f5
```

The `index` line is the real output. The "other chunk" column is the real line that failed or grew.
"First frame" means the loading screen and title that every load shows.
A lazy move counts only if that frame does not need the module, and the table's idle prefetch (see `src/components/game/chunks.ts:11`, `:43`, `:77`) loads it before the player can need it.

| # | Cut | `size-prove` output line | Other chunk |
|---|---|---|---|
| 1 | `TurnCountdown` into the `online` chunk | `ok   index growth: base 128240 B, PR 127342 B, -898 B, allowance 400 B` | `FAIL online growth: base 7077 B, PR 8072 B, +995 B, allowance 200 B` |
| 2 | `RollMoment` into the `moments` chunk | `ok   index growth: base 128240 B, PR 127534 B, -706 B, allowance 400 B` | `FAIL moments growth: base 4496 B, PR 5297 B, +801 B, allowance 200 B` |
| 3 | Table menu rows into the `sheets` chunk | `ok   index growth: base 128240 B, PR 126120 B, -2120 B, allowance 400 B` | `FAIL sheets growth: base 7714 B, PR 10015 B, +2301 B, allowance 200 B`; also `FAIL sheets: 10.02 kB gzip, ceiling 7.80 kB` |
| 4 | `PlaceList` into the `moments` chunk | `ok   index growth: base 128240 B, PR 126956 B, -1284 B, allowance 400 B` | `FAIL moments growth: base 4496 B, PR 5807 B, +1311 B, allowance 200 B`; also `FAIL moments: 5.81 kB gzip, ceiling 5.70 kB` |
| 5 | Seven soundboard clips from `FILES` to `EXTRA_FILES` | `ok   index growth: base 128240 B, PR 128154 B, -86 B, allowance 400 B` | none: `size-prove: all chunks inside ceiling and growth allowance` |

Sum of the five alone: 898 + 706 + 2,120 + 1,284 + 86 = 4,994 B, far above the 300 B target. The cuts overlap in `index`, so I measured all five together:

```
ok   index growth: base 128240 B, PR 123183 B, -5057 B, allowance 400 B
FAIL online growth: base 7077 B, PR 8059 B, +982 B, allowance 200 B
FAIL sheets growth: base 7714 B, PR 10020 B, +2306 B, allowance 200 B
FAIL moments growth: base 4496 B, PR 6623 B, +2127 B, allowance 200 B
```

Net download across `index`, `online`, `sheets` and `moments` for the combined tree: -5,057 + 982 + 2,306 + 2,127 = +358 B. The first three moves buy `index` room, not a smaller download.
The `tsc --noEmit` run passed on each tree. I did not run the browser proofs on the scratch trees.

### Per-cut detail

**1. `TurnCountdown` into `online`.** Saves 898 B in `index`; `online` +995 B.
- Files: `src/components/game/online.ts:4` (add an export), `src/components/game/chunks.ts:16` (add `online.pick`), `src/components/game/Hud.tsx:8` (drop the import), `:501` (render only when `mode === "online"`, inside `LazyBoundary`).
- Why the first frame does not need it: the chip is online only and shows in the last 30 s of a turn (`TurnCountdown.tsx` header comment). Practice and hotseat have no timer. `online` is fetched before an online table renders.
- Risk: low. The chunk fails like the other `online` parts, to `LazyBoundary failed={null}`.
- Player sees: nothing, unless `online` loads after the last 30 s of a turn begins, which cannot happen on a table that has had the lobby.
- Needs: the owner raises the `online` growth allowance (ceiling 9,000 B holds: 8,072 B).

**2. `RollMoment` into `moments`.** Saves 706 B in `index`; `moments` +801 B.
- Files: `src/components/game/Dice.tsx:77` (move `RollMoment` and its three constants to a new `RollMoment.tsx`; export `Die`, `useMomentUp` from `Dice.tsx:18`, `:42`), `src/components/game/moments.ts`, `src/components/game/chunks.ts:77` (add a `moments.pick`), `src/components/game/Hud.tsx:9`, `:429`.
- Why the first frame does not need it: no roll has happened at the title or at a fresh table. `moments` is asked for when the table first renders.
- Risk: medium. The component starts reading `state.rolls` when it mounts, so a roll that lands before `moments` arrives gets no big-dice moment and no spoken line. The screen-reader line "X rolled A and B" is part of this component (`announce-roll`). A proof that reads `announce-roll` on the first roll needs a look.
- Player sees: only in that race, the first roll's centre dice and spoken line are missing. The resting dice row still shows.
- Needs: owner raises the `moments` growth allowance. Ceiling 5,700 B holds alone (5,297 B), not with cut 4 (6,623 B together).

**3. Table menu rows into `sheets`.** Saves 2,120 B in `index`; `sheets` +2,301 B.
- Files: `src/components/game/TableMenu.tsx:197` to `:304` (the `<>...</>` rows move to a new `TableMenuRows.tsx`, rendered in a `LazyBoundary`), `src/components/game/sheets.ts`, `src/components/game/chunks.ts:43`. The menu's open effect also calls `sheets.prefetch()`. The 12 lucide icons, `bug-report.ts` and the Sound row go with the rows.
- Why the first frame does not need it: the "..." button stays in `index`. The rows exist only after a tap. `sheets` is fetched on idle by the title and the table.
- Risk: medium. A tap before the idle fetch ends shows "The menu did not load." only if the fetch fails; otherwise the rows appear when the fetch ends. Focus moves to the first button on open (`TableMenu.tsx` open effect), so a late chunk means focus lands late. The menu proofs (`data-testid="table-menu"`) need a run.
- Player sees: nothing when `sheets` is in memory, which idle prefetch makes the normal case. On a cold, slow link, the first tap can show an empty panel for a moment.
- Needs: owner raises the `sheets` ceiling (7,800 B to at least 10,100 B) and its growth allowance. This is the largest ask.

**4. `PlaceList` into `moments`.** Saves 1,284 B in `index`; `moments` +1,311 B.
- Files: `src/components/game/EmberisleApp.tsx:6` (drop the import), `:95` (wrap in `LazyBoundary failed={null}`), `src/components/game/moments.ts`, `src/components/game/chunks.ts:77`.
- Why the first frame does not need it: it is the keyboard and screen-reader list of places, `sr-only` until focused, at the table only (`PlaceList.tsx:113`).
- Risk: medium. A keyboard player who tabs into the list before `moments` loads finds no list. Setup shows its targets from the first table frame, so a proof that tabs to the list at once needs a look.
- Player sees: nothing with a pointer. A keyboard player sees the list a moment later in the race above.
- Needs: owner raises the `moments` ceiling and allowance.

**5. Seven soundboard clips to `EXTRA_FILES`.** Saves 86 B in `index`; no chunk fails.
- Files: `src/lib/sound.ts:44` to `:50` (remove `sb_wololo`, `sb_win_reaction`, `sb_airhorn`, `sb_quit_touchin`, `sb_only_wood`, `sb_plump_sheep`, `sb_perfect`; change `:75` to `clip: SoundName`), `src/lib/sound-extra.ts:1` (add the seven lines).
- Why the first frame does not need it: they play only from the online chat soundboard and trade requests. `start` already loads `sound-extra` on first use (`src/lib/sound.ts:182`).
- Risk: low. The first such clip waits for the `sound-extra` fetch, as the other extra clips do. Any proof that reads `FILES` for these names (`scripts/sounds-prove.mjs:627` reads `SOUNDBOARD`) needs a look.
- Player sees: nothing, except that the first soundboard clip of a page can start a moment late.

## Measured, not counted

| Idea | `size-prove` output line | Why it is not in the five |
|---|---|---|
| Drop `twMerge` from `cn` (`src/lib/utils.ts:5`: `return clsx(inputs)`) | `ok   index growth: base 128240 B, PR 119432 B, -8808 B, allowance 400 B` | Changes what players see. `Button` and callers rely on `twMerge` to let `className` override the defaults, for example `size="sm"` with `className="min-w-11 px-1.5"` (`TableMenu.tsx`) and `cn(phone && "h-11")` on a `Button` (`Hud.tsx:363`). It needs an owner decision and a per-call audit. It is the only cut that shrinks the total download. |
| `build.target` `esnext` (`vite.config.ts`, in `build`) | `ok   index growth: base 128240 B, PR 128234 B, -6 B, allowance 400 B` | Nothing to gain. |
| `build.target` `es2022` | `ok   index growth: base 128240 B, PR 128242 B, +2 B, allowance 400 B` | Nothing to gain. |

## Looked at and rejected

- `ai.ts` (about 2.1 kB alone): bots run synchronously through `runBots` (`src/lib/game/store.ts:885`, `:910`) and `dispatch`. A lazy module makes bot moves async, which is a design change.
- `TABLE_CAPS` and `TABLE_EVENTS` back into `table.ts` (`src/lib/net/proto.ts:15`, `:16`): saves a little in `index`, but pushes `table` over its 2,300 B ceiling. `docs/DECISIONS.md` (2026-11-17, #1760) keeps `table` at 2,300 B.
- `playTradePlease` into `trade-sound.ts`: `scripts/bot-moments-event-prove.mjs:71` and `scripts/store-lifecycle-guards-prove.mjs:85` stub it in `sound.ts`. Moving it means editing those proofs.
- Whole `Hud` as a lazy chunk: the table's first frame needs it, and it is a layout and design decision.

## What I am not sure about

- The browser proofs were not run on the scratch trees. Cuts 2, 3 and 4 touch a11y and focus behaviour that proofs cover.
- Per-module gzip is standalone, so the ranking is sound but the absolute numbers are high.
- Whether the owner wants `index` room bought with a bigger `sheets` and `moments`. Cut 5 and `twMerge` are the only ones that do not.

## Handoff

```
done: Table 1 (10 largest modules, method and script), Table 2 (5 cuts, 4,994 B alone, 5,057 B combined, real size-prove lines)
left: owner picks which of cuts 1 to 4 to build and raises online, sheets, moments allowances; the twMerge question
broke: nothing; scratch trees were discarded, only this file is committed
next agent: build the chosen cuts one per PR, run the table-menu, roll and keyboard proofs, then re-run size-prove --base
```
