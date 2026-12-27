# Large text at the table

Proposal for #3044. Fable checks the look first. Jarrod decides before anyone files a build issue.

**Keep the island still.** Give each permanent row a box that both the table and camera know.
Grow words inside those boxes. Spend spare room on the turn instruction before the newest event.
Give actions their full targets before allocating space to history.

## 1. What breaks

I searched GitHub on 2026-12-27 for `is:issue created:>=2026-12-01 "large text" in:title`, including closed issues.
GitHub returned 32 matches, including this proposal, punctuation variants and #2988 (“large browser text”).
The original report counted 29. Keep #3044 outside the fault counts.

I also checked titles containing `text`, `150%`, `200%`, `larger text` or `browser text`.
The second column below adds explicit scaling cases outside the first search.
I counted each ticket once, including duplicate reports, design questions and coverage work.
Bold numbers were open at the snapshot.

| First constraint to fail | Large text search (31) | Additional scaling tickets (33) |
|---|---|---|
| The camera or another layer assumes the old size | 4 · #2915 #2984 #2988 **#3006** | 2 · #2398 #2838 |
| Row heights, gaps or minimum targets grow independently | 5 · #2848 #2866 #2944 #2987 **#3223** | 7 · #2166 #2256 #2257 #2284 #2396 #2826 **#3258** |
| A name, number or control cannot shrink or wrap within its row | 10 · #2841 #2842 #2850 #2867 #2931 #2967 #2968 #2979 **#3029** **#3040** | 13 · #2167 #2169 #2173 #2242 #2258 #2259 #2736 #2873 #2920 #2929 #2935 #2940 #2996 |
| Temporary messages or transparent surfaces compete for the same space | 8 · #2827 #2828 #2994 **#3011** #3025 #3026 **#3032** **#3081** | 3 · #2174 #2395 #2885 |
| Fixed content consumes the scrolling region | 4 · #2849 #2908 #2930 #2998 | 5 · #2165 #2170 #2255 #2281 #2397 |
| Cross-screen coverage | 0 | 3 · #2171 #2172 #2176 |

#2216 exposed the same finite height on Play at normal text. #2910 did so for the sideways End turn row.
Neither enters the scaling totals. #3041 concerns test visibility, including horizontal clipping inside a scroller.

The main fault is easy to reproduce. A held Fortune outside the action row uses `h-11`.
Its label stays at 14 px while its box doubles from 44 to 88.
The header's 0.75 rem margin doubles from 12 to 24.
The phone camera still reserves 12 for that margin.
Even a perfect fix for Fortune cannot restore the top gap.

### Other screens

Fable's [audit](https://github.com/jarrodjohnson-gif/emberisle/issues/3044#issuecomment-8109749613) also covers Play, waiting and sheets.
Reuse the priority rule there, without importing the island dimensions.

- **Play and title.** Grow button text before padding. Wrap the help link. Let options scroll after preserving Play and Back.
- **Waiting.** Keep the code and Ready, Start and Leave visible. Wrap tabs before names. Scroll seats and chat separately.
- **Sheets and results.** Keep Close and the primary action visible. Let headings wrap above chips. Scroll descriptions, names and fields.

Those screens have no permanent island boundary. Their flows and screenshots need separate review.
This proposal changes no wording or action there. Keep #3040 with its chat builder.

## 2. Space budget

All measured values and images here and in the linked files use **11ad329ef6e50acbee552bb95e56be63de39d0df, DejaVu Sans**.
I ran Chromium 158.0.8127.0 on Linux, with one CSS pixel per device pixel and reduced motion.
The mock adds local styles to that same commit. Values under “Rule” and “Build” are proposed constants.

[Full budget, CSV](large-text-layout/budget.csv) · [How to repeat it](large-text-layout/method.md)

The CSV covers each viewport and inset combination from `hud-safe-area-prove` and `hole-prove`, including the width sweep.
Those scripts target touch screens. I added touch tablets and mouse windows, including 800×600 with both pointers.
A mouse and a finger can get different layouts at identical dimensions.
Each case includes 100%, 150% and 200%, five phases and both Fortune states.
These are four-seat Pass and play measurements. Online votes, open sheets and messages are separate acceptance cases.

### Reading the budget

Each cell shows the main turn with one Fortune. Triples run from 100% through 150% to 200%.
Use the CSV for widths, individual rows and other phases.
A slash separates top, right, bottom and left insets. All dimensions use CSS pixels.

These examples have zero safe insets. The full set contains 2,850 measurements across 95 fixtures.

| Screen | Header height | Tray height | Hand height | Room at 200% |
|---|---|---|---|---|
| 568×320 touch | 44 → 44 → 44 | 240 → 234 → 228 | 64 → 64 → 64 | 272x240 |
| 844×390 touch | 44 → 44 → 44 | 302 → 302 → 298 | 64 → 64 → 64 | 548x310 |
| 390×844 touch | 44 → 44 → 44 | 204 → 204 → 212 | 78 → 78 → 78 | 366x544 |
| 320×568 touch | 44 → 44 → 44 | 204 → 236 → 246 | 78 → 78 → 78 | 296x244 |
| 800×600 touch | 44 → 44 → 44 | 326 → 326 → 326 | 88 → 88 → 88 | 504x520 |
| 800×600 mouse | 44 → 66 → 88 | 140 → 140 → 148 | 78 → 78 → 78 | 496x364 |
| 844×390 mouse | 44 → 44 → 44 | 132 → 132 → 140 | 70 → 70 → 70 | 820x154 |
| 1280×720 mouse | 44 → 66 → 88 | 140 → 140 → 148 | 78 → 78 → 78 | 676x484 |

At 390×844 with 47/0/34/0 safe insets, the 200% tray takes 212 px on the main turn.
It takes 252 during outpost placement with a Fortune. Its lower edge sits 34 above the screen edge.
Adding 12 for clearance gives 298 against a 254 reservation. The tray itself intrudes 32 px.
At 890×626 the header can leave the column as text grows. The camera must follow that change too.

**Always in reach without scrolling**

Keep the Table menu, Open chat where present, active seat, turn instruction, seconds and current decision visible.
Keep Roll, Build, Trade, held Fortune, End turn, Cancel, Place and required answer buttons visible when applicable.
Keep hand counts visible during ordinary play. Make each dock reachable. Only side boats may crop in upright overhead view.
Other seats, number history, earlier events, optional details and sheet bodies may scroll.
Keep keyboard focus above pinned controls. Scroll indicators must leave the labels readable.

## 3. Rule

Keep the existing layout at a 16 px root and below. Apply the following only above 16 px.
Use the computed root size, including changes without a resize. Do not infer it from screen width.
Preserve the existing pointer, orientation, safe area, seat and Side choices.

1. Reserve the safe edges, visible controls and current decision.
2. Allocate the stable hand and status rows. An urgent answer replaces ordinary actions.
3. Give the remaining status width to the newest event. Return overflow to the existing Game log.
4. Keep temporary surfaces out of the camera calculation. Scroll their contents before moving any permanent row.

### What grows

| Part | Proposed behaviour above 100% |
|---|---|
| Header | Use a 44 px row. Keep 4 px gaps and 44×44 menu and chat targets. Let the strip scroll horizontally. Bring the current seat into view. |
| Seats | Keep the dot, one-line name, points and active pill. Keep the full accessible name. Use the existing name fallback and player menu. Keep the rail's 16 px secondary type cap. |
| Status | Grow 15 px to 18 using `min(.9375rem,18px)` on 20 px lines. Protect the instruction. Allow two 16 px lines at 14 px for long or online text. |
| Newest event | Grow 13 px to 16 using `min(.8125rem,16px)` on a 20 px line. Yield the line to status, clock or vote before a word becomes unreadable. |
| Goods | Keep existing icons, counts, labels and gain tags. Keep five slots. Give each interactive slot at least 44 px. Keep the text floor at 11 px. |
| Actions | Keep existing 14–15 px labels, 20 px lines and 48 px targets. Allow two lines at spaces on narrow rows. Shrink padding before targets. Keep a 44 px minimum in both axes. |
| Clock and vote | Keep seconds together. Give the name a shrinkable track. Let the vote take the event slot. Keep Yes and No whole. An open chat starts below the live header. |
| Offer, discard and take | Keep the approved takeover in the tray. Pin required answers. Scroll only surplus terms or choices. Keep the existing long-terms sheet. |
| Chat and sheets | Keep current anchoring. Pin Close, Send and required answers. Give the body the remaining height and one vertical scroll region. Let long names wrap. |
| Messages | Use #2828's banner cap of 21/30 px and bot cap of 30/39 px. At heights through 340 use 20/26 for bots. Show only whole lines in the available gap. |

The last row uses type size / line height. Keep the existing short sideways scope for those caps.
For #3011 I recommend truncating only repeated news. Retain the full announcement and event.
For #3081 prefer a wider bot message within the free rectangle before reducing type.
Both choices need their own review if still unresolved. Never cover Place, Cancel or the seat controls.

### Where the camera fits

Use one set of values for layout and `playHole`. Keep the existing 12 px clearance.
Read safe insets in top, right, bottom, left order. Keep the values independent of the turn, banner and open sheets.

- **Upright.** Keep 16 px side gutters or the larger safe inset.
  Top equals `max(12,safeTop) + 44 + 12`.
  Bottom equals `max(12,safeBottom) + trayHeight + 12`.
  Keep 12 plus each side inset for the island. Preserve the current upright shore and dock rules.
- **Sideways.** Keep the 260 px column, limited to 46% of viewport width.
  Reserve `max(12,safeSide) + columnWidth + 12` on the chosen side. Mirror with Side.
  Keep 12 plus the opposite inset and 12 plus the bottom inset.
  Use the upright top formula unless the header fits over the column from 560 px tall.
  Then reserve only `max(12,safeTop)`. Keep the existing fit check, including the opened Duo.
- **Computer.** Keep the existing rail test, including the 48 rem media query.
  Use the current left reserve of `12 × scale + min(192 × scale,256) + 12` with the rail.
  Keep the strip's 12 px left reserve otherwise. Preserve the right ramp from 12 to 312 across 960–1024.
  Keep 68 at the top and 168 at the bottom before safe adjustments.

Compute on viewport, safe inset, root size, side, seat count or header mode changes.
Observe the root’s rem size with a non-interactive 1 rem probe.
Publish the same dimensions to CSS and the renderer before the next fit. Never measure a temporary overlay to refit.

### Alternatives

| Choice | Benefit | Cost |
|---|---|---|
| Keep local fixes | Lowest first cost | The 390×844 placement case still takes 40 px more than the main turn. Each new state needs another exception. |
| Fit every live rectangle | Accommodates unbounded text | The island shifts under the player's finger as rows change. The 16 px edge detector also misses an 18 px margin. |
| Stable boxes and capped labels | Keeps actions and island in place across turns | Some labels stop growing before 200%. Secondary text can move into the log. Check those compromises with Fable and Jarrod. |

Keep the [approved tray and seats](../DECISIONS.md) from November 12–13.
The [archived October 22 decision](../DECISIONS-archive.md) keeps offers in the action row.
The later Fortune decision takes precedence. Show Fortune whenever held, even when it cannot be played.
The [cap decision](https://github.com/jarrodjohnson-gif/emberisle/issues/2828) stands.
[PR #3020](https://github.com/jarrodjohnson-gif/emberisle/pull/3020) was open at measurement time.
Its steady upright tray is a prerequisite for implementation. The current screenshots show main without that PR.

## 4. What a player would see

### Measured comparison at 200%

[Detailed rendered results](large-text-layout/rendered.csv) · Main turn, one held Fortune, four seats.
Each pair reads today → mock. Excess includes the 12 px clearance. Penetration excludes it.
The last column counts projected corners and dock samples inside permanent rectangles, including transparent header space.

| Screen | Controls outside | Worst excess, px | Penetration, px | Samples under HUD / 72 |
|---|---|---|---|---|
| 320×568 | 0 → 0 | 26 → 0 | 14 → 0 | 0 → 0 |
| 568×320 | 0 → 0 | 12 → 0 | 0 → 0 | 0 → 0 |
| 390×844 | 1 → 0 | 16 → 0 | 4 → 0 | 0 → 0 |
| 844×390 | 0 → 0 | 12 → 0 | 0 → 0 | 0 → 0 |
| 440×956 | 0 → 0 | 16 → 0 | 4 → 0 | 0 → 0 |
| 956×440 | 0 → 0 | 12 → 0 | 0 → 0 | 0 → 0 |
| 800×600 | 0 → 0 | 56 → 0 | 44 → 0 | 3 → 0 |
| 1280×720 | 0 → 0 | 56 → 0 | 44 → 0 | 1 → 0 |

All four actions fit and passed centre hit tests in each capture. The smallest visible text measured 12 px overall.
At 390×844 the baseline control sweep counted one outside. The sweep did not record its identity.
Do not infer a missed turn action from that count. The narrow strip still shows partial neighbours and scrolls.
At 568×320 the mock omits the optional numbers row to protect the hand and End turn.
The 320×568 and 800×600 baseline pictures at 100% caught the temporary goods gains. Compare geometry across text settings.
The mock enlarges the instruction from 15 to 18 px. Build stays at 15 px.

These images test the main turn only. They simulate the steady dimensions without importing #3020.
They do not prove online votes, placement, long names, keyboard navigation or the full phase sweep after implementation.
The CSV budget measures the original layout only. A real build must repeat it with the changes.

The first column serves both versions at 100%. The proposed rules are inactive there.
The next columns show the same deal at 200%, before and after local CSS changes.
Use the full-size image links for labels. Phones use touch. Computers use a mouse. All pictures use zero safe insets.

#### 320×568

| 100% · both | 200% · today | 200% · mock |
|---|---|---|
| ![320×568 100% unchanged](large-text-layout/320x568-100.jpg) | ![320×568 200% today](large-text-layout/320x568-200.jpg) | ![320×568 200% proposal](large-text-layout/320x568-mock.jpg) |

#### 568×320

| 100% · both | 200% · today | 200% · mock |
|---|---|---|
| ![568×320 100% unchanged](large-text-layout/568x320-100.jpg) | ![568×320 200% today](large-text-layout/568x320-200.jpg) | ![568×320 200% proposal](large-text-layout/568x320-mock.jpg) |

#### 390×844

| 100% · both | 200% · today | 200% · mock |
|---|---|---|
| ![390×844 100% unchanged](large-text-layout/390x844-100.jpg) | ![390×844 200% today](large-text-layout/390x844-200.jpg) | ![390×844 200% proposal](large-text-layout/390x844-mock.jpg) |

#### 844×390

| 100% · both | 200% · today | 200% · mock |
|---|---|---|
| ![844×390 100% unchanged](large-text-layout/844x390-100.jpg) | ![844×390 200% today](large-text-layout/844x390-200.jpg) | ![844×390 200% proposal](large-text-layout/844x390-mock.jpg) |

#### 440×956

| 100% · both | 200% · today | 200% · mock |
|---|---|---|
| ![440×956 100% unchanged](large-text-layout/440x956-100.jpg) | ![440×956 200% today](large-text-layout/440x956-200.jpg) | ![440×956 200% proposal](large-text-layout/440x956-mock.jpg) |

#### 956×440

| 100% · both | 200% · today | 200% · mock |
|---|---|---|
| ![956×440 100% unchanged](large-text-layout/956x440-100.jpg) | ![956×440 200% today](large-text-layout/956x440-200.jpg) | ![956×440 200% proposal](large-text-layout/956x440-mock.jpg) |

#### 800×600

| 100% · both | 200% · today | 200% · mock |
|---|---|---|
| ![800×600 100% unchanged](large-text-layout/800x600-100.jpg) | ![800×600 200% today](large-text-layout/800x600-200.jpg) | ![800×600 200% proposal](large-text-layout/800x600-mock.jpg) |

#### 1280×720

| 100% · both | 200% · today | 200% · mock |
|---|---|---|
| ![1280×720 100% unchanged](large-text-layout/1280x720-100.jpg) | ![1280×720 200% today](large-text-layout/1280x720-200.jpg) | ![1280×720 200% proposal](large-text-layout/1280x720-mock.jpg) |


## 5. Build after approval

Use these as independent tier 2 changes, in order. Recheck each linked issue before starting.
Some already have builders. If their work lands, retain its checks and use the slice only for outstanding work.
Do not close another builder's issue twice. File nothing from this proposal.

For every slice compare 100% positions with its own base, including #3020 when merged.
Check 16, 24 and 32 px roots, plus browser text preferences and each breakpoint either side.
Require 44×44 targets, at least 11 px visible text, reachable keyboard focus and no horizontal control clipping.
Run the listed proofs serially. Keep every existing assertion.

### 1. Share the permanent dimensions

- **Files** — `src/lib/scene/mobile-fit.ts`, `src/lib/viewport.ts`, `src/lib/scene/isle-renderer.ts`, `src/components/game/Hud.tsx`, `scripts/play-hole-prove.mjs`.
- **Change** — Extract one pure layout calculation with the values above. Publish CSS variables on the table only.
  Reuse the rem observer pattern in `SeatRail.tsx`. Return current values at 100%.
- **Remove** — No CSS in this preparatory slice. Replace duplicate numerical inputs to the fit and HUD with shared values.
- **Done** — `play-hole-prove` matches existing insets at every baseline size. A root change without resize updates the variables once.
  No closure.

### 2. Reconcile upright rows with #3020

- **Files** — `src/components/game/Hud.tsx`, `src/styles.css`, `scripts/hud-upright-text-prove.mjs`, `scripts/steady-tray-prove.mjs` after #3020.
- **Change** — Use 208 px from 360 wide and 232 below it.
  Budget 10 top, 32 or 56 status, 86 hand including gain space, 48 action, two 10 gaps and 12 bottom.
  Keep inactive buttons grey and a held Fortune available. Give a vote the event slot.
  Use 4 px action gaps and 4 px horizontal button padding with Fortune. Below 360 use 2 px padding.
- **Replace** — Scope the 0.75 rem bottom margin and 16 rem height limit away from the steady tray.
  Replace `.tray-extra` Fortune's `h-11` and the 9 rem event minimum there.
  Leave the legacy 400/401 wrap checks intact until their consumers change together.
- **Done** — Run both proofs with 0 and 1 Fortune. Compare every turn and required decision at 320, 359, 360, 390 and 466.
  Require the same tray top through each game. Advances #3006.

### 3. Restore the sideways and top gaps

- **Files** — `src/components/game/Hud.tsx`, `src/styles.css`, `src/lib/scene/mobile-fit.ts`, `scripts/hole-prove.mjs`.
- **Change** — Use the header and Side formulas above. Give the column `height − max(12,safeTop) − 56 − max(12,safeBottom)`.
  Keep current preferred heights of 302 through 480 tall and 326 above. Limit both to available height.
  Use a 42 px minimum status, including a 2 px gap. At 340 tall or less use 8 px vertical padding.
  Keep 4 px gaps and 44 px actions there. Let optional numbers give way before actions.
- **Replace** — Remove table dependence on `px-safe`'s 0.75 rem minimum and the matching column height term.
  Replace the large-type branches of `max(42px,82px - 1.25rem)` and the −10 px action margin.
  Preserve existing 100% geometry and the mirrored Side setting.
- **Done** — Run `hud-column-text-prove`, both safe-area proofs and `hole-prove`.
  Replace the #3006 allowances with zero excess checks after every case fits. Preserve the 100% output.
  Closes #3006.

### 4. Protect online Roll and required answers

- **Files** — `src/components/game/Hud.tsx`, `src/components/game/TurnCountdown.tsx`, `src/styles.css`, `scripts/more-time-row-prove.mjs`.
- **Change** — Follow PR #3239. At 568×320 allocate the available 240 px to 16 padding, 20 status, 44 clock and ask,
  64 hand, 48 Roll and three 4 px gaps. That leaves 36 px.
  Keep Roll whole. Keep the clock and ask side by side. A vote or offer uses the decision row.
- **Replace** — Remove the enlarged column's negative clock margins of −8/−4 and −4/−4. Give the clock its own track.
- **Done** — Check online roll-off at 568×320 and 667×375. Require whole words and centre hits without scrolling.
  Run `more-time-row-prove` and `tray-answers-text-prove`. Closes #3258 if still open.

### 5. Bound the computer tray

- **Files** — `src/components/game/Hud.tsx`, `src/styles.css`, `scripts/short-tray-prove.mjs`.
- **Change** — Reserve up to 144 px with 12 below. Use 10 top, 12 bottom, 32 status and 6 row gap.
  Give hand and actions one shared row of up to 84 px. Put the waiting Fortune beside the hand.
- **Replace** — Replace `h-11` on the waiting button with 48 px.
  Replace the enlarged desktop's 13 rem top limit with 208 px, retaining the existing landscape guard.
- **Done** — Require no clipped Fortune, unwanted fade or scroll on another seat's turn.
  Run `short-tray-prove` at 844×390, 852×393, 956×440 and 1024×400. Closes #3223 if still open.

### 6. Separate timer text from hit areas

- **Files** — `src/components/game/Hud.tsx`, `src/components/game/TurnCountdown.tsx`, `src/styles.css`, `scripts/more-time-row-prove.mjs`.
- **Change** — Use `minmax(0,1fr) max-content` for the name and seconds. Keep a 4 px gap.
  Make only actual widgets take presses. Let names wrap anywhere. Keep the strip scrollable and the menu 44 px.
- **Replace** — Remove `shrink-0` from the header chip and `pointer-events-auto` from the empty header row.
  Restore hit handling on each interactive child. Keep the chat anchor under the header.
- **Done** — Test sixteen W characters, ask, vote, result and chat at 800×600, 900×1100 and 1024×768.
  Check four and six seats. Require seconds inside the viewport and empty-row clicks reaching all underlying corners.
  Closes #3029 and #3032 if still open.

### 7. Fit repeated messages last

- **Files** — `src/components/game/Hud.tsx`, `src/styles.css`, `scripts/hotseat-prove.mjs`, `scripts/bot-moment-centre-prove.mjs`.
- **Change** — After approval use the #2828 caps above. Limit duplicate banner lines to `min(4,floor(freeHeight/lineHeight))`.
  Measure available height after padding. When no line fits, preserve the full news in the event and announcement.
  For bots use the free width minus 12 px on each side, avoiding both rails and the tray.
- **Replace** — Replace the enlarged banner's unconditional four-line clamp inside the 340 px height rule.
  Retain the type caps. Replace any narrower bot width only after reviewing the separate options.
- **Done** — Run both proofs. Check 568×320 while placing, then 844×390, 852×393 and 956×440 with a mouse.
  Require zero covered controls and no message outside the safe rectangle. Targets #3011 and #3081 after their look decisions.
