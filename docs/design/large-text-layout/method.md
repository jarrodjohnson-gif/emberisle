# Repeating the measurements

[Back to the proposal](../large-text-layout.md)

Commit: `main` at **3bc36d778bad813a883abe4f6d8ce136e9f28da8**. Font: **DejaVu Sans**, which `scripts/proof-browser.mjs` forces, as CI does.
I used Linux, Node 22.24.0 and Chromium 159.0.8154.112, with one device pixel per CSS px and reduced motion.

## Run it

From the root of a checkout of that commit, with this folder copied in and `npm ci` done:

```sh
node docs/design/large-text-layout/measure.mjs budget budget.csv
node docs/design/large-text-layout/measure.mjs shots shots/
```

For the rule, save the scratch rules below as `rules.css`, make the one-line scratch change under them, and add `--css rules.css`.
The full budget takes about 40 minutes. `--part 0/3`, `1/3` and `2/3` split it over three runs.
`--sizes 320x568,890x626` picks picture sizes. An `m` after a size means a mouse. `--seats 6` seats six players.

## What it does

- **Same table each time.** The board uses seed 3044. Each seat has two outposts, two paths, and 4, 3, 2, 5 and 2 goods. The dice are 3 and 5.
- **Text size.** The script sets the root font size to 16, 24 or 32 px. A browser's own text setting also changes `rem` media queries. Check that apart.
- **States.** The phases are main, roll, robber, setupSettle and setupRoad, each with 1 and 0 Fortunes held. A Fortune during setup is a stress case that ordinary play does not deal.
- **Settling.** It reads a state only when every box has held still for four frames, at least seven frames after the change.
- **Pictures.** They wait until no gain tag, banner or camera move is left. Each trio shows the same deal.

## The files

| File | What it holds |
|---|---|
| [fixtures.csv](fixtures.csv) | The 95 screens: size, pointer, safe insets (top/right/bottom/left) and Side. They come from `hud-safe-area-prove` and `hole-prove`, plus touch tablets and mouse windows. |
| [budget.csv](budget.csv) | Today, 2,850 rows. |
| [budget-proposed.csv](budget-proposed.csv) | The same rows with the scratch rules on above 100%. |
| [rendered.csv](rendered.csv) | The pictured screens, with the checks below. |

Boxes are width × height in CSS px. A dash means not shown.

- `room` is the screen less what `playHole()` keeps clear, read from `__isle.insets()`.
- `excess` is how far a permanent box plus its 12 px gap reaches past that room: top/right/bottom/left.
- `scroll` is how much of the tray is out of view.

In `rendered.csv`:

- **Seats shown** counts seats whose dot and points are inside the strip.
- **Off screen** counts controls past the screen edge. "(scrolls)" means the strip can bring it back.
- **Not pressed** counts controls with something else on top of their centre.
- **Smallest text** is the smallest computed font size in the header, seats and tray.
- **Points covered** counts board corners under a header, seat, tray or column box. It cannot see a covered tree or boat.

The rows with six seats come from a second run with `--seats 6`.
The 890x626 row with the rule, and all of `budget-proposed.csv`, include the one-line scratch change.

## The scratch rules

These are a mock-up on top of the game, **not committed** to it and not the code to build. Section 5 of the proposal has the values to build.

```css
/* option A at 200% */
.hud-header { --spacing: 4px; padding-top: max(12px, env(safe-area-inset-top)) !important; }
.hud-header:not(.upright-table), .hud-stack-wrap { padding-left: max(12px, env(safe-area-inset-left)); padding-right: max(12px, env(safe-area-inset-right)); }
.hud-header button { --spacing: 4px; }
.hud-header > div { gap: 4px; }
.hud-header [data-testid="seat-strip"] { --spacing: 4px; }
.hud-header [data-testid="seat-strip"] .seat-card:not(.w-24) { flex-basis: 44px; min-width: 44px; }
.hud-header [data-testid="seat-strip"] > [data-scroll] { -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 24px), transparent); mask-image: linear-gradient(to right, #000 calc(100% - 24px), transparent); }
aside { --spacing: 4px; top: 80px !important; left: 12px !important; width: 256px !important; }
/* phones and computers: the outer edge */
div:has(> div > [data-hud-stack]) { padding-top: 12px; padding-left: max(12px, env(safe-area-inset-left)); padding-right: max(12px, env(safe-area-inset-right)); padding-bottom: max(12px, env(safe-area-inset-bottom)); }
div.upright-table:has(> div > [data-hud-stack]) { padding-left: 16px; padding-right: 16px; }
[data-hud-stack] { --spacing: 4px; }
/* the words */
.hud-tray .turn-instruction { font-size: 18px; line-height: 20px !important; }
.hud-tray .tray-event { font-size: 16px; line-height: 20px !important; }
.tray-event > span[data-w] { display: inline-block; }
.my-number { font-size: 16px; }
/* the shortest sideways phone: the row of your own numbers goes */
@media (max-height: 340px) {
  .hud-col:has(> .end-footer) > .tray-numbers { display: none !important; }
  .hud-col:has(> .end-footer) > .hud-actions { margin-top: 0 !important; }
  .hud-stack.hud-col > .end-footer { padding-top: 0 !important; }
  .hud-stack.hud-col { gap: 4px; padding-block: 8px; }
}
.hud-header > div { min-height: 44px; }
.hud-header:not(.upright-table) > div > div:has(> button[aria-label="Table menu"]) { display: flex; }
div:has(> [data-hud-stack].hud-col) { height: calc(100dvh - 56px - max(12px, env(safe-area-inset-top)) - max(12px, env(safe-area-inset-bottom))) !important; }
.end-footer [data-testid="dice-row"], .end-footer [data-testid="dice-row"] > span { font-size: 18px; line-height: 20px; }
.end-footer [data-testid="dice-row"] { gap: 6px; }
/* sideways phones from 341 to 480 px tall: the top line keeps the 62 px it has at 100% text, so the hand stays where it is */
@media (min-height: 341px) and (max-height: 480px) {
  .hud-col .turn-instruction { min-height: 40px; }
  .hud-col > .tray-top { min-height: 62px; }
}
.hud-header [data-testid="seat-strip"] { max-width: 768px; }
```

The one-line scratch change is in `useHeadOverColumn`, `src/components/game/Hud.tsx`. Replace
`2.75 * parseFloat(getComputedStyle(document.documentElement).fontSize)` with `44`.

For pictures, the script also wraps each word of the newest event in its own inline block, so a cut falls between words.
