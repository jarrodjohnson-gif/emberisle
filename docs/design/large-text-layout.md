# Large text at the table

Proposal for #3044. This document changes no game code. Each build slice in section 5 needs its own look check.

ChatGPT-Astra wrote the first draft in [PR #3301](https://github.com/jarrodjohnson-gif/emberisle/pull/3301).
This version keeps its issue audit and structure. It measures everything again and adds [Fable's four changes](https://github.com/jarrodjohnson-gif/emberisle/pull/3301#issuecomment-8115128533).

**The rule: keep the island still.** Every permanent box keeps its 100% size in px. Words grow inside their box, up to a cap.
Fable picked this option. The room kept clear for the island then stays right at every text size.

![390x844: 100%, then 200% before and after](large-text-layout/390x844.jpg)

## 1. What breaks

I searched GitHub on 2026-12-27 for `is:issue created:>=2026-12-01 "large text" in:title`, open and closed.
It returned 32 issues. One is #3044 itself, so 31 are faults.

The draft also searched titles for `text`, `150%`, `200%`, `larger text` and `browser text`. That found 33 more scaling issues.
Each issue counts once. **Bold** numbers are open.

| Root cause | "Large text" search (31) | More scaling issues (33) |
|---|---|---|
| The island's room or another layer assumes the old size | 4: #2915 #2984 #2988 **#3006** | 2: #2398 #2838 |
| Row heights, gaps or targets grow, but the words in them do not | 5: #2848 #2866 #2944 #2987 **#3223** | 7: #2166 #2256 #2257 #2284 #2396 #2826 **#3258** |
| A name, number or control cannot shrink or wrap in its row | 10: #2841 #2842 #2850 #2867 #2931 #2967 #2968 #2979 **#3029** **#3040** | 13: #2167 #2169 #2173 #2242 #2258 #2259 #2736 #2873 #2920 #2929 #2935 #2940 #2996 |
| Messages or see-through layers compete for one space | 8: #2827 #2828 #2994 **#3011** #3025 #3026 **#3032** **#3081** | 3: #2174 #2395 #2885 |
| Fixed content uses up the scrolling part | 4: #2849 #2908 #2930 #2998 | 5: #2165 #2170 #2255 #2281 #2397 |
| Checks across screens | 0 | 3: #2171 #2172 #2176 |

The main fault: margins, gaps and buttons are sized in `rem`, so they double at 200% text. `playHole()` counts them in px.
The words inside mostly have px sizes and do not grow. So the player loses room and gets no larger words for it.

[PR #3020](https://github.com/jarrodjohnson-gif/emberisle/pull/3020) has since fixed this for the upright tray on ordinary turns.
It is on `main`, and every number below includes it.

### Other screens

Fable's [audit](https://github.com/jarrodjohnson-gif/emberisle/issues/3044#issuecomment-8109749613) also covers Play, the waiting room and the sheets.
They have no island beside them, so this rule's sizes do not apply there. The order of who gives way does:

- **Play and title.** Play and Back stay in view. The options scroll.
- **Waiting room.** The code, Ready, Start and Leave stay in view. Seats and chat scroll.
- **Sheets and results.** Close and the main button stay in view. The body scrolls.

## 2. Space budget

Every number and picture in this document uses `main` at **3bc36d778bad813a883abe4f6d8ce136e9f28da8** and **DejaVu Sans**, the font CI draws.
The "proposed" ones add the scratch rules in [method.md](large-text-layout/method.md#the-scratch-rules) **(not committed)** to that same commit.

[All measurements today](large-text-layout/budget.csv) · [All measurements with the rule](large-text-layout/budget-proposed.csv) · [How to repeat them](large-text-layout/method.md)

Each file has 2,850 rows: 95 screens, three text sizes, five phases, with and without a held Fortune.
The screens are those of `hud-safe-area-prove` and `hole-prove`, plus touch tablets and mouse windows.

### Main turn with one Fortune, today

Heights are in CSS px at 100%, 150% and 200% text. These rows have no safe insets. "Room" is what `playHole()` keeps for the island.

| Screen | Header | Tray or column | Hand | Room at 100% | Room at 200% |
|---|---|---|---|---|---|
| 320×568 touch | 44, 44, 44 | 232, 232, 232 | 86, 86, 86 | 296×244 | 296×244 |
| 390×844 touch | 44, 44, 44 | 208, 208, 208 | 86, 86, 86 | 366×544 | 366×544 |
| 568×320 touch | 44, 44, 44 | 240, 234, 228 | 64, 64, 64 | 272×240 | 272×240 |
| 844×390 touch | 44, 44, 44 | 302, 302, 298 | 64, 64, 64 | 548×310 | 548×310 |
| 890×626 touch (open Duo) | 44, 44, 44 | 326, 326, 326 | 88, 88, 88 | 594×602 | 594×546 |
| 800×600 touch (tablet) | 44, 44, 44 | 326, 326, 326 | 88, 88, 88 | 504×576 | 504×520 |
| 800×600 mouse | 44, 66, 88 | 140, 140, 148 | 78, 78, 78 | 572×364 | 496×364 |
| 1280×720 mouse | 44, 66, 88 | 140, 140, 148 | 78, 78, 78 | 752×484 | 676×484 |

### How far the boxes reach into the island's room

This is the worst case over every screen, phase and Fortune state. The first 12 px only use up the gap. More than 12 px covers the room itself.

| Screens | Text | Today: top, right, bottom, left | With the rule |
|---|---|---|---|
| Upright touch | 150% | 6, 0, 36, 0 | 0 on every side |
| Upright touch | 200% | 12, 0, 74, 0 | 0 on every side |
| Sideways touch | 150% | 6, 6, 0, 6 | 0 on every side |
| Sideways touch | 200% | 12, 12, 0, 12 | 0 on every side |
| Mouse | 150% | 28, 0, 76, 0 | 0, 0, 48, 0 |
| Mouse | 200% | 56, 0, 112, 0 | 0, 0, 48, 0 |

At 100% every touch screen measures 0. Mouse windows measure up to 48 at the bottom, in the robber and setup phases with a held Fortune.
There the Fortune button has its own row. That row is the same at 100%, so this rule does not touch it.
The upright 36 and 74 also need a Fortune held during setup, which ordinary play does not deal.
With the rule the room on touch screens is the same at all three text sizes, on every screen.
The upright setup tray can still be 8 px taller than at 100%, where the larger event line wraps. It stays inside the room.

### What must stay in view without scrolling

- The Table menu, and Open chat when there is one.
- Every seat's dot and points, while short names let them fit. Otherwise the seat on turn.
- The turn instruction and the clock's seconds.
- The hand's counts.
- Roll, Build, Trade, a held Fortune, End turn, Cancel, Place and every answer button, when they apply.

These may scroll or give way: seats past the edge, your own numbers, the newest event, sheet bodies.

## 3. The rule

At 100% nothing moves. Above 100%:

1. **Boxes are px.** Margins, gaps, rows and targets keep the px size they have at 100%. The computer seat rail is the one exception. Controls stay at least 44×44.
2. **Words grow to a cap.** The instruction and newest event grow until their 20 px line is full.
3. **When room runs out,** give way in this order: your own numbers, then the newest event, then long names. Never a control, a count or the seconds.
4. **Messages float.** They never move a permanent box and never change the island's room.

| Part | Above 100% | Kind |
|---|---|---|
| Header | One 44 px row, 12 px from the edge or the safe inset. Gaps stay 4 px. | Stops |
| Table menu, Open chat | 44×44. | Stops |
| Seats on phones | See "Seats, in order" below. | Stops, then scrolls |
| Seat rail on computers | Starts 80 px down and 12 px in. Width `min(12rem, 256px)`, as today. | Grows to a cap |
| Turn instruction | 15 px grows to 18: `min(0.9375rem, 18px)` on a 20 px line. | Grows to a cap |
| Newest event | 13 px grows to 16: `min(0.8125rem, 16px)` on a 20 px line. Cut after a whole word, then "…". The Game log has the rest. | Grows to a cap, then gives way |
| Your own numbers | 12 px grows to 16 in a 20 px row. At 568×320 the row goes (below). | Grows to a cap, then gives way |
| Goods | Same icons, counts and labels. | Stops |
| Buttons in the tray | Same words, 44 or 48 px tall. A label may use two lines. | Stops |
| Dice and total | Same dice. The total grows to 18 px beside End turn. | Grows to a cap |
| Clock and vote | The seconds stay whole. The name shrinks with "…". A vote takes the event's place. | Gives way |
| Offer, discard, take | They keep today's place in the tray. Answers are pinned. Only long terms scroll. | Scrolls |
| Chat and sheets | Close, Send and the answers are pinned. The body scrolls. | Scrolls |
| Banner and bot messages | The caps of #2828: 21/30 px and 30/39 px, 20/26 up to 340 px tall (size/line). | Grows to a cap |

**Seats, in order.**

1. Try full names.
2. If they do not fit, use the short names the strip already has at 100% ("Emb", "S2"). Every seat keeps its dot and points.
3. Only if short names do not fit, the strip scrolls. It ends before the Table menu and fades over its last 24 px. The seat on turn scrolls into view.

**568×320 loses one thing.** The row of your own numbers (`.tray-numbers`) goes on your main turn above 100% text.
Today that row sits half under the End turn row. The dice and their total stay beside End turn.

![568x320: what goes](large-text-layout/568x320-what-goes.jpg)

### How the island's room follows

It does not need to. With px boxes, `playHole()` is already right at every text size.
The upright and sideways branches stay as they are. The computer branch keeps its left reserve for the wider seat rail.
So the camera never moves when the text size or the turn changes.

One case needs a change in code. On the open Duo and touch tablets the header sits over the column at 100% text.
At 200% it leaves the column today, because `useHeadOverColumn` counts each button as 2.75rem wide. The room loses 56 px of height.
Buttons are 44 px at every text size, so it should count 44. The header then stays over the column, and the island stays put.

### Compared with other ways

| Way | Good | Bad |
|---|---|---|
| Leave it, fix spots one by one | No new work now | The 64 issues in section 1. Every new state needs another exception. |
| The room follows the live boxes | Any text can grow without a cap | The island shrinks or jumps between turns. At 320×568 the tray and header already take 324 of 568 px. Jarrod's answers in #1274 and #3016 ask for a fixed island and a steady tray. |
| **Boxes keep their size, words stop at a cap** | The island, hand and buttons stay in place at every text size | Words stop at 16 to 18 px before 200%. At 320 and 390 px wide the newest event loses more words. |

This keeps the owner decisions in #2828 and #3016.

## 4. What a player would see

All pictures show one deal on the main turn with one Fortune, no safe insets, and no gain tags. Phones use touch and computers use a mouse.
Blue is 100%, the same before and after. Red is 200% today. Green is 200% with the rule.

### Measured at 200%, today and with the rule

"Reach" is the worst side, as in section 2. "Corners covered" counts the board's corners under a header, seat, tray or column box.

| Screen | Seats shown | Controls off screen | Controls you cannot press | Reach, px | Corners covered |
|---|---|---|---|---|---|
| 320×568 | 2 of 4, then 4 of 4 | 1 (Seat 4), then 0 | 1 (Seat 3), then 0 | 12, then 0 | 0, then 0 |
| 390×844 | 3 of 4, then 4 of 4 | 1 (Seat 4), then 0 | 0, then 0 | 12, then 0 | 0, then 0 |
| 440×956 | 4 of 4, then 4 of 4 | 0, then 0 | 0, then 0 | 12, then 0 | 0, then 0 |
| 568×320 | 4 of 4, then 4 of 4 | 0, then 0 | 0, then 0 | 12, then 0 | 0, then 0 |
| 844×390 | 4 of 4, then 4 of 4 | 0, then 0 | 0, then 0 | 12, then 0 | 0, then 0 |
| 956×440 | 4 of 4, then 4 of 4 | 0, then 0 | 0, then 0 | 12, then 0 | 0, then 0 |
| 800×600 mouse | 4 of 4, then 4 of 4 | 0, then 0 | 0, then 0 | 56, then 0 | 0, then 0 |
| 1280×720 mouse | 4 of 4, then 4 of 4 | 0, then 0 | 0, then 0 | 56, then 0 | 0, then 0 |
| 890×626 (open Duo) | 4 of 4, then 4 of 4 | 0, then 0 | 0, then 0 | 12, then 0 | 0, then 0 |
| 320×568, six seats | 2 of 6, then 5 of 6 | 3, then 0 | 1, then 1 (Seat 6) | 12, then 0 | 0, then 0 |

A seat off screen can still be reached by scrolling the strip. Six seats at 320×568 show 5 of 6 at 100% too.
With the rule every control is at least 44×44 px, and the smallest visible text is 12 px. [All the numbers](large-text-layout/rendered.csv).

### Upright phones

320×568, four seats:

![320x568](large-text-layout/320x568.jpg)

320×568, six seats. The strip scrolls and fades before the menu:

![320x568, six seats](large-text-layout/320x568-six-seats.jpg)

390×844 is at the top of this page. 440×956:

![440x956](large-text-layout/440x956.jpg)

### Sideways phones

568×320:

![568x320](large-text-layout/568x320.jpg)

844×390:

![844x390](large-text-layout/844x390.jpg)

956×440:

![956x440](large-text-layout/956x440.jpg)

### The open Duo

890×626. The seats stay over the column, as at 100%:

![890x626](large-text-layout/890x626.jpg)

### Computers

800×600:

![800x600](large-text-layout/800x600.jpg)

1280×720:

![1280x720](large-text-layout/1280x720.jpg)

### What the pictures do not show

These need their own Fable look check at 200% on the pull request that builds them:
a vote, placing a piece, long names, six seats on other screens, and the open Duo.
The Duo picture above shows only the main turn.
"Fortune · 1" still wraps before the dot at 320×568, at 100% too. Keep "· 1" together with a no-break space only if 100% does not move.

## 5. The build plan

Six slices, each small enough for one tier 2 model. Build them in this order. File nothing from this document.

For every slice:

- Compare every box at 100% text with its base. Nothing may move.
- Check root text of 16, 24 and 32 px, and a browser's own text setting. The two differ in `rem` media queries.
- Keep every existing check. Remove a rule only in the slice that lists it.
- `0.25rem` is Tailwind's `--spacing`. `min(0.25rem, 4px)` keeps 100% and stops growth. It also reaches children, so put `--spacing: 0.25rem` back on `#table-menu`, the chat and the sheets that open inside the box.

### Slice 1. Header and seat strip on phones

- **Files:** `src/components/game/Hud.tsx`, `src/components/game/SeatRail.tsx`, `src/styles.css`, `scripts/hole-prove.mjs`.
- **Values:** top `max(12px, safe top)`. Sides `max(12px, safe side)`, upright 16 px as today. `--spacing: min(0.25rem, 4px)` on the header row. Strip cards `flex: 1 0 44px`. Strip at most 768 px wide.
- **Over the column:** in `useHeadOverColumn` count `44` instead of 2.75 times the root text size.
- **Fade:** on `[data-scroll]` only, `mask-image: linear-gradient(to right, #000 calc(100% - 24px), transparent)`. Drop it when the strip is scrolled to its end.
- **Removes:** on this header, `px-safe`, `pt-[max(0.75rem,…)]`, `flex-[1_0_2.75rem]` and `max-w-[48rem]`. In `styles.css`, the 44 px height rule for the strip's cards and the `--spacing` rule for its buttons.
- **Done when:** `hole-prove` has no `top` allowance at 1.5 and 2, and passes. A new check in `seat-rail-prove` finds every seat's dot and points clear of the menu at 320×568 and 390×844, four seats, 200%.
- **Closes:** nothing yet. It is the first part of #3006.

### Slice 2. The sideways column

- **Files:** `src/components/game/Hud.tsx`, `src/styles.css`, `scripts/hole-prove.mjs`, `scripts/hud-column-text-prove.mjs`.
- **Values:** sides, top and bottom use 12 px or the safe inset. Column height `100dvh - 56px - max(12px, safe top) - max(12px, safe bottom)`. `--spacing: min(0.25rem, 4px)` on the column.
- **341 to 480 px tall:** the top line keeps 62 px, so the hand stays where it is at 100%. The newest event may use two lines there, as #2868 allows.
- **Up to 340 px tall, above 100% text, on your main turn:** hide `.tray-numbers`. Action row margin 0, column gap 4 px, top and bottom padding 8 px, End turn row padding 0. Read "above 100%" as `TurnExtensionVote.tsx` does for `data-big`.
- **Removes:** `max(42px, 82px - 1.25rem)` and `max(20px, 60px - 1.25rem)`, which become 62 px and 40 px from 341 px tall and stay as they are below. The column's `0.75rem` side and height terms.
- **Done when:** `hole-prove` has no `left` allowance and passes. `hud-column-text-prove`, `hud-safe-area-prove`, `hud-safe-area-right-prove` and `turn-panel-prove` pass. At 568×320 and 200%, nothing on the main turn scrolls.
- **Wait for:** PR #3239, which edits this column. #3258 keeps its own fix for Roll online.

### Slice 3. The upright tray in setup

- **Files:** `src/styles.css`, `scripts/hole-prove.mjs`, `scripts/steady-tray-prove.mjs`.
- **Values:** `--spacing: min(0.25rem, 4px)` on the tray. Bottom margin `max(12px, safe bottom)`. The held Fortune in `.tray-extra` is then 44 px tall.
- **Removes:** `pb-[max(0.75rem,…)]` on the upright tray.
- **Done when:** the whole #3006 allowance table is gone from `hole-prove`, and it passes at 150% and 200%. `steady-tray-prove` still reads 208 px, and 232 px under 360 px wide.
- **Closes:** #3006.

### Slice 4. The tray's words

- **Files:** `src/components/game/Hud.tsx`, `src/styles.css`, `scripts/tray-event-prove.mjs`.
- **Values:** instruction `min(0.9375rem, 18px)`, event `min(0.8125rem, 16px)`, numbers `min(0.75rem, 16px)`, dice total `min(0.875rem, 18px)`. Every line stays 20 px. Dice row gap 6 px above 100%.
- **Whole words:** wrap each word of the event in a `display: inline-block` span. `text-overflow: ellipsis` then drops whole words. Keep the line's text content the same for the log and screen readers. PR #3265 also writes this line, so build on it if it has landed.
- **Removes:** `text-[13px]` on the event, and `min(9rem, 100%)` as its smallest width on upright phones.
- **Done when:** `tray-event-prove` finds no part of a word before "…" at 320×568, 390×844, 568×320 and 844×390, at three text sizes. The instruction is never cut. No tray changes height.
- **Wait for:** PR #3241, which edits the same line in setup.

### Slice 5. Computers

- **Files:** `src/components/game/SeatRail.tsx`, `src/components/game/Hud.tsx`, `src/styles.css`, `scripts/short-tray-prove.mjs`, `scripts/seat-rail-prove.mjs`.
- **Values:** slice 1's header values with a mouse too, so the menu is 44×44. Rail `top: 80px`, `left: 12px`, `width: min(12rem, 256px)`. Tray 12 px from the bottom, `--spacing: min(0.25rem, 4px)`.
- **Leave alone:** the six-seat rail's own width (`.seat-no`) and `playHole()`'s left reserve.
- **Removes:** `left-3 top-20 w-48` on the rail. `h-11` on the waiting Fortune, unless PR #3288 has done that.
- **Done when:** at 800×600 and 1280×720 the main-turn tray is 140 px and the header 44 px at every text size. Robber and setup with a Fortune reach no further than at 100%.
- **Closes:** #3223, if PR #3288 has not.

### Slice 6. The placing banner

- **Files:** `src/components/game/Hud.tsx`, `src/styles.css`, `scripts/hotseat-prove.mjs`.
- **Values:** keep the #2828 caps. Beside the column, show at most `min(4, floor(free height / line height))` lines, cut after a whole word, then "…". The column's event line keeps the full news.
- **Removes:** the four-line clamp up to 340 px tall.
- **Done when:** `hotseat-prove` checks 568×320 at 200%, as it does 667×375. No banner passes the screen edge or covers Cancel or Place.
- **Closes:** #3011, after its own look choice.

### Already being built

These have open pull requests. This plan does not repeat them.

| Issue | Pull request | Fit with the rule |
|---|---|---|
| #3032 | #3221 | The empty part of the header lets presses through. |
| #3029 | #3243 | The seconds stay whole and the name shrinks. |
| #3223 | #3288 | The Fortune button stays 44 px. |
| #3081 | #3220 | The bot's line stays 20 px in short mouse windows. |
| #3258 | after #3239 | Online Roll in the smallest column. |

#3040 is in the chat, outside the table's permanent boxes, and has its own builder.
