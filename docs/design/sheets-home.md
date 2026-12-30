# One home for every sheet (#3353)

A sheet is a panel that opens over the table: Build, Trade, Counter (your counter-offer), Costs, How to play, Game log, Fortunes and the player card.
Today they open in several places, on four backdrops, with three corner sizes.
This page gives one style for all of them, and one place for each screen shape.
It changes no game code.

Author: Claude Opus 5.6, 2026-12-27, on `main` at `06b9955`. Design verdict: Fable, same day.

It was checked twice by Fable, words and pictures.

**Status: picked by Jarrod, 2026-12-27.** See [The pick](#the-pick).

## Today

Measured at 390x844 and 1440x900.

| Sheet | Backdrop | Corner | Upright | Desktop |
|---|---|---|---|---|
| Build, Game log | dark teal, 28% | 22 px | bottom edge, full width, hides the hand | bottom centre, 520 px, hides the hand |
| Trade, Counter | black, 15% | 22 px | same as Build | same as Build |
| Costs, How to play | pale mist, 70% | 20 px | bottom, 16 px side gaps | centre, 448 px |
| Fortunes | none | 24 px | over the tray, a strip of tray shows above | over the left of the tray |
| Player card | none | 20 px | bottom edge | opens inside the seat list |
| Table menu, Sound | none | 20 px | under the menu button | under the menu button |

## Where a sheet opens

The picked option for each shape. "Tray" is the card with your goods and buttons. "Column" is the same card on sideways touch screens.

| Screen shape | Place | Width | The hand | The island |
|---|---|---|---|---|
| Upright, phone or tablet | **B.** Takes the tray's own left, right and bottom edges, and grows up | the tray's | on top of the sheet, where you spend | top part shows |
| Sideways, less than 392 px free above the tray | **A.** Beside the column, bottoms level | the room beside the column, 480 px at most | stays in the column | mostly covered on phones |
| Sideways, 392 px or more free above the tray | **B.** In the column, standing on the tray | the column's | stays in the tray below | fully clear |
| Mouse, at least 352 px free right of the tray (the sheet and two 8 px gaps) | **B.** Beside the tray, bottoms level | 336 px | stays in the tray | almost clear |
| Mouse, narrower windows | **A.** Stands on the tray, right edges level | 336 px | stays in the tray | lower right covered |

- Free room above the tray is the tray's top, minus the bottom of the seats and menu, minus two 8 px gaps.
- 392 px is the height of the Trade sheet. At 1180x820 there are 402 px. The open Duo sideways (890x626) has less, so its sheets open beside the column.
- That is 10 px to spare. A browser toolbar on a tablet can push it to option A. That is fine: both places are good there.
- Every sheet uses the same test, so all of them open in one place on a given screen.
- Measure when the sheet opens. An open sheet never moves, except when the screen turns or resizes.
- Law 5 (actions in the bottom third) is for phones. In the tablet column, Place and Ask the table sit higher.
- Side Right (#2016) mirrors both sideways rules.
- The sheet leaves 8 px to the tray, the column and the screen's safe edge, or 12 px where the tray itself keeps 12 px.
- A sheet is as tall as its content. It stops 8 px under the seats and menu, then its body scrolls. The title row and the footer never scroll. Sideways phones may cover the seats, up to 12 px from the top safe edge.
- State widths and tests from the tray and column, not from the screen. #3354 may change the column's width.

### The goods row (upright only)

- Build, Costs and Fortunes show the five goods and counts under the title.
- Trade does not: its Give row already shows the counts.
- Game log, How to play and the player card do not. Your goods under another player's name would mislead.
- Leave the row out when it would make the sheet scroll. That happens for Costs at 320x568.

### The tray while a sheet is open

- Where the tray stays visible, it stands above the backdrop at full strength.
- The button that opened the sheet looks pressed. Use the selected style, not `variant=primary`, so law 8's count stays at one.
- The other buttons fade.
- A tap on the tray, or on the backdrop, only closes the sheet.

### Counter

Counter opens from another player's offer. It follows Trade in every rule on this page: place, width, goods buttons and no goods row.
Its Give row shows your counts. No picture shows it, so its build PR needs one per shape.
It has one line more than Trade, the reason under Send counter: about 24 px. It uses the same 392 px test, so it opens where Trade opens. Its goods may scroll there. Its height is not measured yet.

### Trade on narrow sheets

- Goods buttons stay at least 44 px wide with 8 px between them. Five need 252 px plus padding.
- In a 260 px column the Trade sheet is 284 px wide, and hangs over the column's inner edge. Drop this if #3354 widens the column.
- At 568x320 the goods buttons are 48 px tall instead of 64, and only at heights of 340 px or less. The sheet takes the full safe height. The offer sentence may take two lines in the title row, never three.
- Costs shows one list, not two, when the sheet is under 440 px wide.

### What scrolls

Content hidden below the fold with 12 goods in hand, in px. Lower is better. The 568x320 Trade numbers for A and B use the 48 px goods buttons.

| Size | Build today / A / B | Trade today / A / B | Costs today / A / B |
|---|---|---|---|
| 390x844 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| 320x568 | 0 / 88 / 0 | 0 / 140 / 0 | 0 / 156 / 0 |
| 844x390 | 15 / 0 / 113 | 0 / 9 / 21 | 0 / 0 / 173 |
| 568x320 | 68 / 36 / 174 | 12 / 18 / 62 | 138 / 104 / 242 |
| 890x626 | 0 / 0 / - | 0 / 0 / - | 0 / 0 / - |
| 820x1180 | 0 / - / 0 | 0 / - / 0 | 0 / - / 0 |
| 1180x820 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| 1440x900 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| 1280x720 | 0 / 0 / - | 0 / 0 / - | 0 / 0 / - |

## Backdrop

- One backdrop for every sheet: dark teal, `rgba(20, 50, 54, 0.28)`, Build's today.
- It covers the island in every shape, because a tap there closes the sheet.
- The numbers on the island stay readable through it. Pale mist wipes them out.
- This replaces the mist behind the help sheets, which Jarrod picked on 2026-11-07 ([his answer on #1305](https://github.com/jarrodjohnson-gif/emberisle/issues/1305#issuecomment-6712197943)). His 2026-12-27 pick covers it.

## The shared look

| Part | Value |
|---|---|
| Surface | `#fbfdfc`, the tray's |
| Corner | 22 px on all four corners, the tray's. Set `--radius-sheet` to 22 px |
| Title | `text-title`: 20/26 px, weight 600. The player's name uses it too |
| Close | 44x44 px, top right, in the title row |
| Padding | 16 px |
| Stacking | one sheet at a time, never two (law 10) |

## Table menu and Sound

- They stay a dropdown under the menu button, with no backdrop. Sound replaces the menu in the same panel.
- They share the surface, corner and motion.
- The panel may cover the hand while it is open, so every row shows at once, Leave table included (Fable, 2026-12-28, #3428). Where it cannot fit the screen it ends inside the safe area and scrolls inside.
- The desktop seat list stays as it is. Popover or accordion is still open in #1447.

## Motion

This settles #3331. It is the same in every shape and every option, so #3331 did not wait for the pick.

| Moment | Rule |
|---|---|
| Open | rise 16 px and fade in, 220 ms, `--duration-base`, `--ease-out` |
| Close | sink 16 px and fade out, 150 ms, `--duration-quick`, `--ease-in` |
| Backdrop | fades with the sheet, same time and easing. It never moves |
| What animates | `transform` and `opacity` only (law 11) |
| Focus | lands on the sheet's Close button in the first frame. How to play and Game log may keep the first focus they have today |
| Focus after | returns to the opener when the close starts. If the opener is gone or disabled, it goes to the table menu button |
| Ways to close | Close, Esc and a tap outside all run the same close |
| Close during an open | the sheet sinks from where it is, at the opacity it has, over 150 ms |
| Table during a close | the tray's buttons and the island work again when the close starts, not when it ends |
| Removal | a 150 ms timer removes the sheet. Do not rely on the animation's end event alone |
| During a close | the closing sheet takes no taps and no focus |
| A sheet opens during a close | the closing one goes at once, and the new one opens as normal. This includes the same sheet tapped again |
| Backdrop during that swap | the new sheet's backdrop starts at full strength, so the island does not flash |
| Reduced motion | nothing moves or fades. The sheet is there in the first frame, and gone in the first frame after Close |
| Table menu and Sound | the same rise and fade, no backdrop. Going from the menu to Sound does not replay it |
| Fortunes | drops its own `.hand-in` for this one |

Where a sheet has a `translate` today (sideways phones and the Duo), animate `transform`, so the two add up.

## Pictures

Each picture is the real game with a set hand. Options are drawn over it with test styles, so small spacing may differ in the build.

| Shape | Build, Trade, Costs | Other sheets |
|---|---|---|
| Phone upright | [390x844](sheets-home/options-390x844.jpg), [320x568](sheets-home/options-320x568.jpg) | [390x844](sheets-home/others-390x844.jpg) |
| Tablet upright | [820x1180](sheets-home/options-820x1180.jpg) | |
| Phone sideways | [844x390](sheets-home/options-844x390.jpg), [568x320](sheets-home/options-568x320.jpg) | [844x390](sheets-home/others-844x390.jpg) |
| Open Duo sideways | [890x626](sheets-home/options-890x626.jpg) | |
| Tablet sideways | [1180x820](sheets-home/options-1180x820.jpg) | [1180x820](sheets-home/others-1180x820.jpg) |
| Desktop | [1440x900](sheets-home/options-1440x900.jpg), [1280x720](sheets-home/options-1280x720.jpg) | [1440x900](sheets-home/others-1440x900.jpg) |
| Backdrop | [390x844](sheets-home/wash-390x844.jpg), [1440x900](sheets-home/wash-1440x900.jpg) | |

## Fable's reasons

- **Upright, B.** It is today's sheet plus the hand. A covers the whole island at 390x844 and scrolls at 320x568.
- **Sideways phone, A.** The hand stays put. Build scrolls less than today at both sizes, and Costs less at 568x320. Trade scrolls slightly more: 9 px against 0 at 844x390, and 18 against 12 at 568x320. B hides up to 242 px.
- **Tablet, B.** The island stays clear. A covers its left third.
- **Desktop, B, then A.** The panel stands in empty sea when there is room. The width is the same in both, so nothing reflows.
- **Backdrop.** The board comes first, and mist erases it.

## The pick

Jarrod, 2026-12-27 18:26 UTC, on the card "Choose where Build, Trade, Costs and the other sheets open": **"Cover the tray, dark backdrop"**.
That is the recommended option in every shape, and one dark teal backdrop.
He passed over three others:

- the same places, with the pale backdrop kept for Costs and How to play;
- the tray always in view;
- the places as they were.

## Build order

One issue per screen shape. All of them edit the same sheet mounts, so they go one at a time.

1. #3428: the shared look, the backdrop and the upright place. It waits for #3331.
2. #3429: sideways phones and the open Duo. It waits for #3428.
3. #3430: tablets sideways. It waits for #3429, and for the #3354 pick, which may change the column.
4. #3431: desktop. It waits for #3429. Read #1429 and #1447 first.

Checks and other cards each build touches:

- The pick changes lines pinned in `help-sheets-prove` (mist, 20 px corner, place), `polish-tokens-prove` (`--radius-sheet`) and `seat-menu-sheet-prove` (the phone player card's place).
- Replace those lines under the replaced-line rule (PR 3307). A replacement is at least as strict. No line is dropped.
- `--radius-sheet` also rounds the chat sheet, the dice card, the table recovery card and the profile sheets. They go to 22 px too, so each needs a before and after picture in the first build.
