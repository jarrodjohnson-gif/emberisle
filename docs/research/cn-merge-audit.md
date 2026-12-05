# cn() merge audit (#2038)

- gate worked: research
- date: 2026-12-05
- agent: claude-sonnet-b
- base: main at `2587b231`
- tailwind-merge 3.7.0, clsx 2.1.1 (the `node_modules` versions from `npm ci`)

## Verdict

**No. The cut cannot land pixel for pixel with only call-site fixes.**

- 70 `cn()` calls exist in `src/`. 10 of them need `twMerge` today.
- 6 of the 10 are fixed by editing the one `cn()` call's own strings (A1 to A6).
- 4 of the 10 pass a caller's `className` through (B1 to B4).
  - B1 (`SeatDot`) is fixed at its 3 call sites.
  - B2 (`RollOffDie`) and B3 (`PlayerMenu`) need a one-line edit to the component's base string.
  - B4 (`Button`) is the large one. 51 of its 83 call sites that pass `className` lose a class to `twMerge`. 12 of the 51 are fixed by choosing another `variant` or `size`. The other 39 need an edit to `src/components/ui/button.tsx`, because the dropped classes sit in `Button`'s own base, `VARIANT` and `SIZE` strings.
- So the cut needs the `button.tsx` edit, which is more than call-site fixes. With that edit and the fixes below, it can land pixel for pixel. Every fix makes the `clsx` class list equal to today's `twMerge` list, or gives the same computed style.
- This report changes no product code. It does not change a ceiling.

## Counts

```
$ grep -rn "cn(" src | wc -l
69
$ grep -rn "cn(" src | grep -v "src/lib/utils.ts" | wc -l
68
```

- 69 lines include `src/lib/utils.ts:4`, the definition `function cn(`.
- 68 lines are calls. Two lines hold two calls (`Hud.tsx:467`, `SeatRail.tsx:101`, an inner `cn` inside an outer one). 68 + 2 = **70 calls**, all listed under "Every cn() call".
- The two sites the issue names have moved on main. `TableMenu.tsx:268` holds no `cn()` today. `Hud.tsx:363` is `cn("flex *:self-center", ...)`, and none of its branches conflict. The conflicts near them are the `Button` calls at `TableMenu.tsx:275` and `Hud.tsx:366` (see B4).

## How I found them

Two passes. They agree.

1. **Runtime log.** On a scratch branch, `cn` ran `twMerge(clsx(x))`, compared it with `clsx(x)`, and logged `console.warn("CNDIFF ...")` with both strings when they differed. `scripts/proof-browser.mjs` wrote each CNDIFF line to a file. I ran the proofs below one at a time with `CHROMIUM_PATH=/usr/bin/google-chrome`. I reverted every scratch edit and every proof screenshot. The branch holds only this doc.
2. **Static pass over every call.** A script parsed every `.ts` and `.tsx` file in `src/` with `rolldown`'s `parseAst`. For each of the 70 calls it expanded every `&&`, `?:` and `||` branch and resolved the constants (`CONTROL`, `RESOURCE_PAINT`, `CHIP`, `PLACE`, `TAIL`, `VARIANT`, `SIZE`). It ran `twMerge` on each combination. A call that passes `className` was also tested against every `className` its JSX callers pass (for `Button`, with the caller's real `variant` and `size`). This pass reaches calls that no proof reached.

### Proofs run, with the CNDIFF lines each logged

The log counts every render, so a count says how often a conflict fired, not how many sites differ.

| proof | CNDIFF lines |
|---|---|
| chat-prove | 5532 |
| chat-text-prove | 290 |
| countdown-prove | 2440 |
| dice-prove | 0 |
| first-game-coach-prove | 1222 |
| fortune-tray-prove | 6130 |
| hand-cards-prove | 4252 |
| hand-offer-prove | 408 |
| hud-roll-line-prove | 1768 |
| lobby-prove | 408 |
| lobby-layout-prove | 2174 |
| paired-hud-prove (killed at the 400 s limit, partial) | 7222 |
| player-menu-guards-prove | 546 |
| practice-trade-prove | 788 |
| quick-react-prove | 812 |
| react-prove | 246 |
| seat-rail-prove | 1070 |
| seat-menu-sheet-prove | 2346 |
| seat-tray-prove | 368 |
| six-seats-prove | 4956 |
| table-menu-prove | 2714 |
| trade-sheet-prove | 7286 |
| trade-tabs-prove | 14624 |
| roll-moment-prove | 20036 |
| hud-safe-area-prove (killed at the 400 s limit, partial) | 9094 |
| lobby-code-copy-prove | 1096 |
| seat-dot-ring-prove | 298 |
| **total** | **98126** |

- `dice-prove`, `player-menu-guards-prove`, `practice-trade-prove`, `trade-sheet-prove` and `trade-tabs-prove` need `node --import ./server/register.mjs`, as `package.json` runs them. The first try without it failed to resolve modules. I reran all five with it, and the table shows the rerun counts.
- The 98,126 lines hold 63 distinct class lists. They fall into the groups below. Every group matches a call or caller found by the static pass. The static pass found no conflict that the proofs missed, except where noted under "Not reached by a proof".

| component in the log | class twMerge dropped | lines | proofs that logged it |
|---|---|---|---|
| Button | `shrink-0` (and with others, see B4) | 2678 (+ 4320 with `h-11`, 1636 with `border px-5`, 120 with `min-w-11`, 1280 with `border bg-bg text-fg px-4`) | 24 or fewer each |
| Button | `px-4`, `px-5`, `px-3` | 7092, 1636, 1084 | 26, 26, 3 |
| Button | `h-11 px-4` | 1876 | 18 |
| Button | `justify-center h-11` | 16462 | 9 |
| Button | `justify-center text-fg px-4` | 1222 | 3 |
| Button | `bg-transparent` | 11472 | 25 |
| Button | `min-w-11` | 518 | 2 |
| Button | `text-[15px]/[22px]` | 1132 | 7 |
| Button | `text-fg px-3` | 84 | 1 |
| Button | `h-11` | 34 | 3 |
| Button | nothing (a duplicate class only) | 1956 | 18 |
| ResourceCard (`Hand.tsx:231`) | `focus-visible:outline` | 36550 | 18 |
| ResourceCard (`Hand.tsx:256`) | `text-caption` | 152 | 5 |
| Chat tab button (`Chat.tsx:123`) | `text-zinc-700` | 2688 | 10 |
| RollOffDie | `rounded-[8px]` | 3766 | 14 |
| PlayerMenu | `p-2` | 144 | 8 |
| SeatDot | `shrink-0` | 224 | 4 |

A duplicate-only line (`Button` row "nothing") is a class that appears twice, such as `h-11` from the size and again from `className`. `twMerge` removes the copy. `clsx` keeps both. The pixels do not change, so it needs no fix.

### Not reached by a proof

No proof logged these three. I found them by reading and by the static pass. Their class lists are the static ones.

- A1 `BuildCost.tsx:89`
- A5 `Reactions.tsx:81` (needs `dense`)
- A6 `talk.tsx:162` (needs `dense`)

## Calls that differ between twMerge(clsx(x)) and clsx(x)

"In" is `clsx(x)`. "Out" is `twMerge(clsx(x))`. Lists for A2, A3, A4 and B1 to B3 are copied from the scratch log. One list per call is shown. The dropped class is the same on every branch listed.

### A1. `src/components/game/BuildCost.tsx:89`

- Static list, not in the log. `RESOURCE_PAINT[r]` sets `text-timber-on` (or the clay, wool, grain or ore twin). That colour class beats `text-caption`.
- Dropped class: `text-caption` always. `ring-1 ring-black/10` too, when `missing` is true (`ring-2 ring-[#b23a2e]` wins).
- In, with `missing`, timber: `inline-flex h-5 items-center gap-0.5 rounded-[6px] px-1 text-caption tabular-nums ring-1 ring-inset ring-black/10 bg-timber text-timber-on ring-2 ring-[#b23a2e]`
- Out: `inline-flex h-5 items-center gap-0.5 rounded-[6px] px-1 tabular-nums ring-inset bg-timber text-timber-on ring-2 ring-[#b23a2e]`
- Fix: delete `text-caption` from the string. Write `missing ? "ring-2 ring-[#b23a2e]" : "ring-1 ring-black/10"`, and drop `ring-1 ring-black/10` from the base string.
- The chip never shows caption size today. Keeping `text-caption` would change pixels. Whether it should show is a design question, not part of this cut.

### A2. `src/components/game/Chat.tsx:123`

- Log, 2480 lines:
  - In: `h-11 flex min-w-[44px] cursor-pointer items-center gap-1 rounded-control bg-glass px-1.5 text-sm text-zinc-700 hover:text-zinc-900 shrink-0 font-semibold text-zinc-900 underline underline-offset-4`
  - Out: `h-11 flex min-w-[44px] cursor-pointer items-center gap-1 rounded-control bg-glass px-1.5 text-sm hover:text-zinc-900 shrink-0 font-semibold text-zinc-900 underline underline-offset-4`
- Dropped class: `text-zinc-700`, on the active tab (`tab === id`).
- Fix: remove `text-zinc-700` from the base string. Write `tab === id ? "font-semibold text-zinc-900 underline underline-offset-4" : "text-zinc-700"`.

### A3. `src/components/game/Hand.tsx:231`

- Log, 5936 lines:
  - In: `goods-card goods-grain relative h-[62px] rounded-control focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg short:h-11`
  - Out: `goods-card goods-grain relative h-[62px] rounded-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg short:h-11`
- Dropped class: `focus-visible:outline`, on every render.
- Fix: delete `focus-visible:outline` from the template string.

### A4. `src/components/game/Hand.tsx:256`

- Log, 30 lines:
  - In: `hand-offer-delta pointer-events-none absolute left-0.5 top-0.5 rounded-control bg-surface px-1 text-caption font-semibold tabular-nums short:left-auto short:right-1 short:top-0 short:leading-3 text-loss short:hidden`
  - Out: `hand-offer-delta pointer-events-none absolute left-0.5 top-0.5 rounded-control bg-surface px-1 font-semibold tabular-nums short:left-auto short:right-1 short:top-0 short:leading-3 text-loss short:hidden`
- Dropped class: `text-caption`, on every render (`text-gain` and `text-loss` both beat it).
- Fix: delete `text-caption` from the base string. Same design note as A1.

### A5. `src/components/game/Reactions.tsx:81`

- Static list, not in the log. `CONTROL` (`talk.tsx:44`) holds `size-11`.
- In (dense): `flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-control bg-glass text-zinc-700 transition-transform duration-75 active:scale-[0.97] disabled:cursor-default disabled:opacity-50 size-8`
- Out: the same list without `size-11`.
- Dropped class: `size-11`, when `dense`.
- Fix: write `className={dense ? CONTROL.replace("size-11", "size-8") : CONTROL}`. Splitting `CONTROL` into a base and a size also works. That is a design choice for the builder.

### A6. `src/components/game/talk.tsx:162`

- Static list, not in the log.
- In (dense): `flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-control bg-glass text-zinc-700 transition-transform duration-75 active:scale-[0.97] disabled:cursor-default disabled:opacity-50 w-full text-2xl h-8 text-xl`
- Out: the same list without `text-2xl`.
- Dropped class: `text-2xl`, when `dense`.
- `twMerge` keeps `size-11` beside `h-8`, so that pair needs no fix.
- Fix: write `cn(CONTROL, "w-full", dense ? "h-8 text-xl" : "text-2xl")`.

### B1. `src/components/game/SeatDot.tsx:11` (base `shrink-0`, caller passes `flex-none`)

- Log, 224 lines:
  - In: `inline-block shrink-0 rounded-full [box-shadow:inset_0_0_0_1.5px_var(--control-line)] size-4 flex-none short:size-3`
  - Out: `inline-block rounded-full [box-shadow:inset_0_0_0_1.5px_var(--control-line)] size-4 flex-none short:size-3`
- Dropped class: `shrink-0`. 3 callers lose it:
  - `WinList.tsx:45` (`size-3 flex-none`)
  - `WinScreen.tsx:189` (`size-3 flex-none`)
  - `WinScreen.tsx:213` (`size-4 flex-none short:size-3`)
- The other 25 callers that pass `className` lose nothing. `OtherProfileCard.tsx:61` passes `shrink-0` again, a duplicate only.
- Fix: delete `flex-none` from those 3 `className` strings. `shrink-0` stays from the base. `flex-none` and `shrink-0` give the same computed style here, because grow `0` and basis `auto` are the defaults.

### B2. `src/components/game/SeatRail.tsx:30` (`RollOffDie`, base `rounded-[8px]`)

- Log, 3766 lines, caller `SeatRail.tsx:130`:
  - In: `grid shrink-0 place-items-center rounded-[8px] bg-fg font-medium text-bg tabular-nums size-4 rounded-[4px] text-xs`
  - Out: `grid shrink-0 place-items-center bg-fg font-medium text-bg tabular-nums size-4 rounded-[4px] text-xs`
- Dropped class: `rounded-[8px]`. The other caller, `SeatRail.tsx:144` (`size-5 text-xs`), has no conflict.
- Fix: remove `rounded-[8px]` from the base string at `:30`. Change the `:144` caller to `className="size-5 rounded-[8px] text-xs"`.

### B3. `src/components/game/PlayerMenu.tsx:106` (base `p-2`, caller `Hud.tsx:433` passes `p-4 pb-0`)

- Log, 144 lines:
  - In: `@container flex flex-col gap-1 overflow-y-auto overscroll-contain rounded-sheet border border-border bg-surface p-2 absolute bottom-0 z-30 rounded-b-none border-b-[length:max(1rem,env(safe-area-inset-bottom))] border-b-surface p-4 pb-0 shadow-[var(--shadow-sheet)] inset-x-0 max-h-[50dvh] border-x-0 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))]`
  - Out: the same list without `p-2`.
- Dropped class: `p-2`. Only `Hud.tsx:433` passes `className`, and it always passes `p-4`. It also passes `sheet`. The other caller, `SeatRail.tsx:211`, passes neither.
- Fix: remove `p-2` from the base string. Add `!sheet && "p-2"` as a second argument.

### B4. `src/components/ui/button.tsx:42` (base, `VARIANT[variant]`, `SIZE[size]`, `className`)

Can `Button` drop `twMerge` with only call-site fixes? **No.**

- The dropped classes (`shrink-0`, `px-4`, `h-11`, `min-w-11`, `bg-transparent`, `justify-center`, `text-fg`, `text-[15px]/[22px]`, `border`, `inline-flex`) come from `Button`'s own base, `VARIANT` and `SIZE` strings. A caller can only add classes, so no call site can remove them.
- With no `className`, `Button` has no conflict. The base, `VARIANT` and `SIZE` strings do not conflict with each other in any of the 7 variant by 4 size pairs.
- 83 `<Button>` calls pass `className`. 51 lose a class to `twMerge`. 32 lose nothing, or lose only a duplicate (for example `HowTo.tsx:61` `size-11`, or `TableMenu.tsx:196` and `TableMenu.tsx:199`, which pass `h-11` on a default-size button that already has it). `Hud.tsx:366` is one of the 51: with `column`, `flex-1` drops `shrink-0`. Without `column` it passes `h-11` again, a duplicate only.
- **12 of the 51** are fixed at the call site, by picking another `variant` or `size` and trimming `className`. The result class set equals today's `twMerge` output. `size="icon"` gives `size-11 p-0` and no `min-w-11`, so those rows keep `min-w-11` in `className`.
- **39 of the 51** need `button.tsx` to change first. Options: a `size` with no horizontal padding, `shrink-0` moved out of the base into `VARIANT`/`SIZE`, or a `bare` size that sets nothing. Choosing between them is a design decision for the owner. I did not pick one.

All 51 sites. "drops" lists the classes `twMerge` removes today. `FortuneTray.tsx:37` has 10 branches (5 resources, selected or not) with the same drops.

| call site | variant size | className passed | drops | fix |
|---|---|---|---|---|
| game/BuildList.tsx:48 | ghost default | `-mr-3 size-11 p-0` | h-11 px-4 | prop: `variant=ghost size=icon className="min-w-11 -mr-3"` |
| game/CostCard.tsx:61 | ghost default | `size-11 p-0` | h-11 px-4 | prop: `variant=ghost size=icon className="min-w-11"` |
| game/EmberisleApp.tsx:269 | ghost default | `px-3` | px-4 | prop: `variant=ghost size=sm className=""` |
| game/EmberisleApp.tsx:350 | ghost default | `-ml-2 px-3` | px-4 | prop: `variant=ghost size=sm className="-ml-2"` |
| game/EmberisleApp.tsx:365 | secondary lg | `mr-11 flex-1 whitespace-nowrap rounded-none border-0 px-2` | shrink-0 border px-5 | needs `button.tsx` edit |
| game/EmberisleApp.tsx:398 | secondary lg | `px-2` | px-5 | needs `button.tsx` edit |
| game/EmberisleApp.tsx:443 | ghost default | `mt-2 px-3` | px-4 | prop: `variant=ghost size=sm className="mt-2"` |
| game/FortuneTray.tsx:37 | secondary default | `h-11 min-w-11 flex-1 border-0 px-0 ring-1 ring-inset ring-black/10 aria-disabled:cursor-not-allowed aria-di...` | shrink-0 border bg-bg text-fg px-4 | needs `button.tsx` edit |
| game/FortuneTray.tsx:135 | ghost default | `size-11 p-0` | h-11 px-4 | prop: `variant=ghost size=icon className="min-w-11"` |
| game/FortuneTray.tsx:162 | primary/secondary default | `h-11 min-w-16 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:active:scale-100` | min-w-11 | needs `button.tsx` edit |
| game/GameLog.tsx:67 | ghost default | `-mr-3 size-11 p-0` | h-11 px-4 | prop: `variant=ghost size=icon className="min-w-11 -mr-3"` |
| game/GapLog.tsx:28 | ghost sm | `-mr-2 h-11 min-w-11 px-2 text-caption` | text-fg px-3 | needs `button.tsx` edit |
| game/Hud.tsx:293 | primary/secondary sm | `relative h-11 min-w-11 px-3 text-sm tabular-nums` | text-[15px]/[22px] | needs `button.tsx` edit |
| game/Hud.tsx:366 | primary sm | `flex-1` (+1 more) | shrink-0 | needs `button.tsx` edit |
| game/Hud.tsx:563 | secondary sm | `h-12 flex-1` | shrink-0 h-11 | needs `button.tsx` edit |
| game/Hud.tsx:564 | primary sm | `h-12 flex-[2]` | shrink-0 h-11 | needs `button.tsx` edit |
| game/Hud.tsx:568 | secondary sm | `h-12 w-full` | h-11 | needs `button.tsx` edit |
| game/Hud.tsx:573 | secondary sm | `relative h-12 min-w-11 flex-1` (+1 more) | shrink-0 h-11 | needs `button.tsx` edit |
| game/Hud.tsx:598 | default lg | `flex-1` | shrink-0 | needs `button.tsx` edit |
| game/LobbyView.tsx:140 | outline default | `px-2` | px-4 | needs `button.tsx` edit |
| game/LobbyWaitBox.tsx:154 | outline default | `min-h-11 flex-1 touch-none` | shrink-0 | needs `button.tsx` edit |
| game/OpenTables.tsx:84 | secondary sm | `h-11 min-w-0 px-3` | min-w-11 | needs `button.tsx` edit |
| game/OpenTables.tsx:89 | ghost sm | `h-11 min-w-0 px-3` | min-w-11 | needs `button.tsx` edit |
| game/OpenTables.tsx:107 | ghost default | `absolute right-0 top-0 w-11 rounded-none border-l border-control-line px-0` | px-4 | needs `button.tsx` edit |
| game/PlaceList.tsx:152 | secondary sm | `h-auto min-h-8 justify-start py-1 text-left` | justify-center h-11 | needs `button.tsx` edit |
| game/PlayAgain.tsx:12 | secondary/default default | `min-w-fit flex-1 whitespace-nowrap` | shrink-0 min-w-11 | needs `button.tsx` edit |
| game/PlayerMenu.tsx:115 | ghost default | `size-11 p-0` | h-11 px-4 | prop: `variant=ghost size=icon className="min-w-11"` |
| game/ProfileForms.tsx:97 | ghost default | `self-start px-3` | px-4 | prop: `variant=ghost size=sm className="self-start"` |
| game/ProfileRecovery.tsx:55 | ghost default | `h-auto min-h-11 self-start whitespace-normal px-3 text-left` | h-11 px-4 | needs `button.tsx` edit |
| game/ProfileRecovery.tsx:199 | ghost default | `self-start px-3` | px-4 | prop: `variant=ghost size=sm className="self-start"` |
| game/ProfileSheet.tsx:270 | ghost default | `self-start px-3` | px-4 | prop: `variant=ghost size=sm className="self-start"` |
| game/TableMenu.tsx:146 | ghost icon | `size-11 bg-glass backdrop-blur-md` | bg-transparent | needs `button.tsx` edit |
| game/TableMenu.tsx:206 | ghost default | `h-11 w-full justify-start px-3 text-body` | justify-center text-fg px-4 | needs `button.tsx` edit |
| game/TableMenu.tsx:216 | ghost default | `h-11 w-full justify-start px-3 text-body` | justify-center text-fg px-4 | needs `button.tsx` edit |
| game/TableMenu.tsx:227 | ghost default | `h-11 w-full justify-start px-3 text-body` | justify-center text-fg px-4 | needs `button.tsx` edit |
| game/TableMenu.tsx:239 | ghost default | `h-11 w-full justify-start px-3 text-body` | justify-center text-fg px-4 | needs `button.tsx` edit |
| game/TableMenu.tsx:275 | default/ghost sm | `min-w-11 px-1.5` | px-3 | needs `button.tsx` edit |
| game/TableMenu.tsx:283 | ghost sm | `mt-2 min-w-11 px-1.5` | px-3 | needs `button.tsx` edit |
| game/TableMenu.tsx:290 | ghost default | `h-11 w-full justify-start px-3 text-body` | justify-center text-fg px-4 | needs `button.tsx` edit |
| game/TableMenu.tsx:296 | ghost default | `h-11 w-full justify-start px-3 text-body` | justify-center text-fg px-4 | needs `button.tsx` edit |
| game/TableMenu.tsx:301 | ghost default | `h-11 w-full justify-start px-3 text-body` | justify-center text-fg px-4 | needs `button.tsx` edit |
| game/TableMenu.tsx:310 | ghost default | `h-11 w-full justify-start px-3 text-body` | justify-center text-fg px-4 | needs `button.tsx` edit |
| game/VictoryTargetSelect.tsx:10 | secondary default | `size-11 p-0 tabular-nums aria-checked:border-fg aria-checked:font-bold aria-checked:underline aria-checked:...` | h-11 px-4 | prop: `variant=secondary size=icon className="min-w-11 tabular-nums aria-checked:border-fg aria-checked:font-bold aria-checked:underline aria-checked:underline-offset-4"` |
| game/WinFailed.tsx:18 | secondary sm | `mt-2 flex` | inline-flex | needs `button.tsx` edit |
| game/WinScreen.tsx:236 | secondary default | `min-w-fit flex-1 whitespace-nowrap` | shrink-0 min-w-11 | needs `button.tsx` edit |
| game/WinScreen.tsx:250 | secondary default | `min-w-fit flex-1 whitespace-nowrap` | shrink-0 min-w-11 | needs `button.tsx` edit |
| game/WinScreen.tsx:254 | secondary/default default | `min-w-fit flex-1 whitespace-nowrap` | shrink-0 min-w-11 | needs `button.tsx` edit |
| game/WinScreen.tsx:260 | default default | `min-w-fit flex-1 whitespace-nowrap` | shrink-0 min-w-11 | needs `button.tsx` edit |
| game/WinScreen.tsx:264 | secondary default | `min-w-fit flex-1 whitespace-nowrap` | shrink-0 min-w-11 | needs `button.tsx` edit |
| game/WinScreen.tsx:269 | default default | `min-w-fit flex-1 whitespace-nowrap` | shrink-0 min-w-11 | needs `button.tsx` edit |
| src/lib/haptics.tsx:75 | ghost default | `h-11 w-full justify-start px-3 text-body` | justify-center text-fg px-4 | needs `button.tsx` edit |

### B4 In/Out pairs, one per drop group

Copied exactly from the scratch CNDIFF log (the 17 `Button` groups in the log table). Each pair is the highest-count entry of its group. The call site is the `<Button>` whose real `variant`, `size` and `className` rebuild that exact "In" string, found by the static pass. Where several sites share the list, the first three are named.

- Dropped: nothing (a duplicate class only). Call site: `game/Hud.tsx:366`. 1848 log lines.
  - In: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border bg-fg text-bg hover:bg-fg/90 h-11 min-w-11 px-3 h-11`
  - Out: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border bg-fg text-bg hover:bg-fg/90 min-w-11 px-3 h-11`
- Dropped: `bg-transparent`. Call site: `game/TableMenu.tsx:146`. 11472 log lines.
  - In: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border bg-transparent text-fg hover:bg-fg/5 size-11 p-0 size-11 bg-glass backdrop-blur-md`
  - Out: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border text-fg hover:bg-fg/5 p-0 size-11 bg-glass backdrop-blur-md`
- Dropped: `h-11 px-4`. Call site: `game/VictoryTargetSelect.tsx:10`. 1474 log lines.
  - In: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border border border-control-line bg-bg text-fg hover:brightness-105 h-11 min-w-11 px-4 size-11 p-0 tabular-nums aria-checked:border-fg aria-checked:font-bold aria-checked:underline aria-checked:underline-offset-4`
  - Out: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border border border-control-line bg-bg text-fg hover:brightness-105 min-w-11 size-11 p-0 tabular-nums aria-checked:border-fg aria-checked:font-bold aria-checked:underline aria-checked:underline-offset-4`
- Dropped: `h-11`. Call site: `game/Hud.tsx:568`. 34 log lines.
  - In: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border border border-control-line bg-bg text-fg hover:brightness-105 h-11 min-w-11 px-3 h-12 w-full`
  - Out: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border border border-control-line bg-bg text-fg hover:brightness-105 min-w-11 px-3 h-12 w-full`
- Dropped: `justify-center h-11`. Call site: `game/PlaceList.tsx:152`. 16462 log lines.
  - In: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border border border-control-line bg-bg text-fg hover:brightness-105 h-11 min-w-11 px-3 h-auto min-h-8 justify-start py-1 text-left`
  - Out: `inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border border border-control-line bg-bg text-fg hover:brightness-105 min-w-11 px-3 h-auto min-h-8 justify-start py-1 text-left`
- Dropped: `justify-center text-fg px-4`. Call site: `game/TableMenu.tsx:206`, `game/TableMenu.tsx:216`, `game/TableMenu.tsx:227` and 6 more with the same list. 1222 log lines.
  - In: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border bg-transparent text-fg hover:bg-fg/5 h-11 min-w-11 px-4 h-11 w-full justify-start px-3 text-body`
  - Out: `inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border bg-transparent hover:bg-fg/5 min-w-11 h-11 w-full justify-start px-3 text-body`
- Dropped: `min-w-11`. Call site: `game/FortuneTray.tsx:162`. 264 log lines.
  - In: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border border border-control-line bg-bg text-fg hover:brightness-105 h-11 min-w-11 px-4 h-11 min-w-16 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:active:scale-100`
  - Out: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border border border-control-line bg-bg text-fg hover:brightness-105 px-4 h-11 min-w-16 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:active:scale-100`
- Dropped: `px-3`. Call site: `game/TableMenu.tsx:275`. 542 log lines.
  - In: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border bg-fg text-bg hover:bg-fg/90 h-11 min-w-11 px-3 min-w-11 px-1.5`
  - Out: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border bg-fg text-bg hover:bg-fg/90 h-11 min-w-11 px-1.5`
- Dropped: `px-4`. Call site: `game/EmberisleApp.tsx:269`. 1638 log lines.
  - In: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border bg-transparent text-fg hover:bg-fg/5 h-11 min-w-11 px-4 px-3`
  - Out: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border bg-transparent text-fg hover:bg-fg/5 h-11 min-w-11 px-3`
- Dropped: `px-5`. Call site: `game/EmberisleApp.tsx:398`. 1636 log lines.
  - In: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border border border-control-line bg-bg text-fg hover:brightness-105 h-12 px-5 px-2`
  - Out: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border border border-control-line bg-bg text-fg hover:brightness-105 h-12 px-2`
- Dropped: `shrink-0 border bg-bg text-fg px-4`. Call site: `game/FortuneTray.tsx:37`. 256 log lines.
  - In: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border border border-control-line bg-bg text-fg hover:brightness-105 h-11 min-w-11 px-4 h-11 min-w-11 flex-1 border-0 px-0 ring-1 ring-inset ring-black/10 aria-disabled:cursor-not-allowed aria-disabled:opacity-40 aria-disabled:active:scale-100 bg-grain text-grain-on`
  - Out: `inline-flex cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border border-control-line hover:brightness-105 h-11 min-w-11 flex-1 border-0 px-0 ring-1 ring-inset ring-black/10 aria-disabled:cursor-not-allowed aria-disabled:opacity-40 aria-disabled:active:scale-100 bg-grain text-grain-on`
- Dropped: `shrink-0 border px-5`. Call site: `game/EmberisleApp.tsx:365`. 1636 log lines.
  - In: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border border border-control-line bg-bg text-fg hover:brightness-105 h-12 px-5 mr-11 flex-1 whitespace-nowrap rounded-none border-0 px-2`
  - Out: `inline-flex cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border border-control-line bg-bg text-fg hover:brightness-105 h-12 mr-11 flex-1 whitespace-nowrap rounded-none border-0 px-2`
- Dropped: `shrink-0 h-11`. Call site: `game/Hud.tsx:573`. 4094 log lines.
  - In: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border border border-control-line bg-bg text-fg hover:brightness-105 h-11 min-w-11 px-3 relative h-12 min-w-11 flex-1`
  - Out: `inline-flex cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border border border-control-line bg-bg text-fg hover:brightness-105 px-3 relative h-12 min-w-11 flex-1`
- Dropped: `shrink-0 min-w-11`. Call site: `game/PlayAgain.tsx:12`, `game/WinScreen.tsx:236`, `game/WinScreen.tsx:250` and 2 more with the same list. 80 log lines.
  - In: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border border border-control-line bg-bg text-fg hover:brightness-105 h-11 min-w-11 px-4 min-w-fit flex-1 whitespace-nowrap`
  - Out: `inline-flex cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border border border-control-line bg-bg text-fg hover:brightness-105 h-11 px-4 min-w-fit flex-1 whitespace-nowrap`
- Dropped: `shrink-0`. Call site: `game/Hud.tsx:598`. 1480 log lines.
  - In: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border bg-fg text-bg hover:bg-fg/90 h-12 px-5 flex-1`
  - Out: `inline-flex cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border bg-fg text-bg hover:bg-fg/90 h-12 px-5 flex-1`
- Dropped: `text-[15px]/[22px]`. Call site: `game/Hud.tsx:293`. 998 log lines.
  - In: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border border border-control-line bg-bg text-fg hover:brightness-105 h-11 min-w-11 px-3 relative h-11 min-w-11 px-3 text-sm tabular-nums`
  - Out: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border border border-control-line bg-bg text-fg hover:brightness-105 relative h-11 min-w-11 px-3 text-sm tabular-nums`
- Dropped: `text-fg px-3`. Call site: `game/GapLog.tsx:28`. 84 log lines.
  - In: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border bg-transparent text-fg hover:bg-fg/5 h-11 min-w-11 px-3 -mr-2 h-11 min-w-11 px-2 text-caption`
  - Out: `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[transform,filter,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:scale-[0.97] disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border bg-transparent hover:bg-fg/5 -mr-2 h-11 min-w-11 px-2 text-caption`

## Every cn() call

70 rows. "branches" is how many class-list combinations the static pass tested. `NEEDS` rows point to the section above. Every other row has no conflict in any branch (and, for a call that passes `className`, none with any caller's `className`).

| call | function | branches | verdict |
|---|---|---|---|
| game/BuildCost.tsx:82 | CostChips | 1 | no conflict (callers checked) |
| game/BuildCost.tsx:89 | CostChips | 10 | NEEDS: A1 |
| game/BuildList.tsx:79 | BuildList | 2 | no conflict |
| game/BuildList.tsx:85 | BuildList | 5 | no conflict |
| game/Chat.tsx:112 | Tabs | 2 | no conflict |
| game/Chat.tsx:123 | Tabs | 16 | NEEDS: A2 |
| game/Chat.tsx:154 | LogRow | 2 | no conflict |
| game/Chat.tsx:244 | ChatBox | 1 | no conflict (callers checked) |
| game/Chat.tsx:359 | MuteMenu | 2 | no conflict |
| game/Chat.tsx:566 | ChatDock | 2 | no conflict |
| game/Chat.tsx:610 | ChatDock | 2 | no conflict |
| game/ConnectionStatus.tsx:12 | ConnectionStatus | 1 | no conflict (callers checked) |
| game/CopyText.tsx:58 | CopyFallback | 1 | no conflict (callers checked) |
| game/Dice.tsx:23 | Die | 2 | no conflict |
| game/Dice.tsx:32 | Die | 2 | no conflict |
| game/Dice.tsx:56 | Dice | 2 | no conflict |
| game/EmberisleApp.tsx:156 | SeatColors | 2 | no conflict |
| game/EmberisleApp.tsx:299 | Title | 16 | no conflict |
| game/EmberisleApp.tsx:355 | Title | 2 | no conflict |
| game/FirstGameCoach.tsx:111 | FirstGameCoach | 1 | no conflict (callers checked) |
| game/FortuneTray.tsx:46 | Chips | 10 | no conflict |
| game/FortuneTray.tsx:129 | FortuneTray | 1 | no conflict (callers checked) |
| game/Hand.tsx:231 | ResourceCard | 2 | NEEDS: A3 |
| game/Hand.tsx:256 | ResourceCard | 4 | NEEDS: A4 |
| game/Hand.tsx:326 | HandDock | 2 | no conflict |
| game/Hud.tsx:175 | Hud | 2 | no conflict |
| game/Hud.tsx:353 | Hud | 8 | no conflict |
| game/Hud.tsx:363 | Hud | 2 | no conflict |
| game/Hud.tsx:366 | Hud | 4 | no conflict |
| game/Hud.tsx:379 | Hud | 3 | no conflict |
| game/Hud.tsx:391 | Hud | 3 | no conflict |
| game/Hud.tsx:404 | Hud | 4 | no conflict |
| game/Hud.tsx:436 | Hud | 3 | no conflict |
| game/Hud.tsx:439 | Hud | 2 | no conflict |
| game/Hud.tsx:466 | Hud | 2 | no conflict |
| game/Hud.tsx:467 | Hud | 3 | no conflict |
| game/Hud.tsx:467 | Hud | 2 | no conflict |
| game/Hud.tsx:476 | Hud | 6 | no conflict |
| game/Hud.tsx:515 | Hud | 2 | no conflict |
| game/Hud.tsx:522 | Hud | 2 | no conflict |
| game/Hud.tsx:580 | Hud | 2 | no conflict |
| game/Hud.tsx:640 | Hud | 2 | no conflict |
| game/LobbyView.tsx:122 | LobbyView | 2 | no conflict |
| game/MyNumbers.tsx:64 | MyNumbers | 4 | no conflict |
| game/MyNumbers.tsx:69 | MyNumbers | 5 | no conflict |
| game/PlayerMenu.tsx:106 | PlayerMenu | 1 | NEEDS: B3 (1 caller) |
| game/Reactions.tsx:51 | SoundsTab | 2 | no conflict |
| game/Reactions.tsx:65 | SoundsTab | 2 | no conflict |
| game/Reactions.tsx:81 | SoundsTab | 2 | NEEDS: A5 |
| game/Reactions.tsx:159 | SeatBubble | 3 | no conflict |
| game/Reactions.tsx:165 | SeatBubble | 3 | no conflict |
| game/Reactions.tsx:168 | SeatBubble | 2 | no conflict |
| game/SeatDot.tsx:11 | SeatDot | 2 | NEEDS: B1 (3 callers) |
| game/SeatRail.tsx:30 | RollOffDie | 1 | NEEDS: B2 (1 caller) |
| game/SeatRail.tsx:53 | Tally | 2 | no conflict |
| game/SeatRail.tsx:94 | SeatLine | 2 | no conflict |
| game/SeatRail.tsx:101 | SeatLine | 3 | no conflict |
| game/SeatRail.tsx:101 | SeatLine | 2 | no conflict |
| game/SeatRail.tsx:118 | SeatLine | 2 | no conflict |
| game/SeatRail.tsx:122 | SeatLine | 2 | no conflict |
| game/SeatRail.tsx:173 | SeatCard | 2 | no conflict (callers checked) |
| game/SeatRail.tsx:182 | SeatCard | 2 | no conflict |
| game/SeatRail.tsx:204 | SeatRail | 2 | no conflict |
| game/SeatRail.tsx:241 | SeatStrip | 1 | no conflict (callers checked) |
| game/Sticker.tsx:87 | Sticker | 1 | no conflict (callers checked) |
| game/TakeFromBar.tsx:41 | TakeFromBar | 2 | no conflict |
| game/TurnCountdown.tsx:112 | TurnCountdown | 2 | no conflict |
| game/TurnMoment.tsx:118 | TurnMoment | 2 | no conflict |
| game/talk.tsx:162 | EmojiRow | 2 | NEEDS: A6 |
| ui/button.tsx:42 | Button | 24 | NEEDS: B4 (51 callers) |

## What I am not sure about

- The static pass reads class strings, not CSS. It treats a class `twMerge` drops as a class the browser would apply. Each fix therefore makes the DOM class list equal to today's, which proves identical pixels without a screenshot.
- The static pass sees a `className` only where JSX writes `className=` on a named component. A component that receives `className` and hands it on under another name (for example through a spread `...props`) is not followed. I found no such path to a `cn()` that reaches `twMerge`. The runtime log agrees: every logged component is in the lists above.
- A proof logs only the calls it renders. The static pass covers the rest, including A1, A5 and A6.
- `text-caption` (A1, A4) is dropped on every render today. Landing the cut without deleting it would make text smaller or larger on screen. If the owner wants caption size shown, that is a separate change.
- Two proofs hit the 400 s limit. Their counts are partial. They add no site the other proofs missed.

## Prove output

```
$ grep -rn "cn(" src | wc -l
69
$ grep -rn "cn(" src | grep -v "src/lib/utils.ts" | wc -l
68
$ git diff --stat origin/main
 docs/research/cn-merge-audit.md | 409 ++++++++++++++++++++++++++++++++++++++++
 1 file changed, 409 insertions(+)
```
