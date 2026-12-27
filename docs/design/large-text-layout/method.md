# Repeating the table measurements

Every measurement here, in the CSV and in the pictures comes from
[11ad329ef6e50acbee552bb95e56be63de39d0df](https://github.com/jarrodjohnson-gif/emberisle/tree/11ad329ef6e50acbee552bb95e56be63de39d0df), **DejaVu Sans**.

## Set up

1. Check out that commit in a disposable folder. Use Linux, Node 22.24.0, `npm ci` and Chromium 158.0.8127.0.
2. Set `CHROMIUM_PATH` to the Chromium executable. Set `FONTCONFIG_FILE` to an absolute path containing the configuration below.
3. Check `fc-match system-ui` returns DejaVu Sans. Check Build with CDP's `CSS.getPlatformFontsForNode` in the rendered pass.
4. Run a local Vite server on 127.0.0.1. Use the browser wrapper from `scripts/proof-browser.mjs`.
5. Launch with `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`. Run one browser job at a time.

```xml
<fontconfig>
  <dir>/usr/share/fonts/truetype/dejavu</dir>
  <cachedir>/tmp/astra-fc</cachedir>
  <match target="pattern">
    <edit name="family" mode="prepend" binding="strong"><string>DejaVu Sans</string></edit>
  </match>
</fontconfig>
```

## Budget pass

Use [hole-prove](../../../scripts/hole-prove.mjs) as the harness. These steps specify the changes for a local copy only.

1. Start a fresh 800×600 browser context for each pointer. Set device scale to 1 and reduced motion to reduce.
   Use `isMobile` and `hasTouch` together for touch. Disable both for mouse. Select simple water before navigation.
2. Wait for `__isle.renders > 0`. Start Pass and play. Wait for both stores, then dispatch roll until roll-off ends.
   Wait for the temporary banner to leave. Stop the renderer's animation loop as in the enlarged-text sweep.
   Keep the DOM and React running. This pass measures permanent boxes, never projected dock controls.
3. Take distinct `width,height,pointer,safe,side` tuples from [budget.csv](budget.csv).
   The list combines the two proof scripts' fixtures and the extra tablet and computer cases.
   Keep the unusual 411, 421 and 431 widths from the loop after 410. Include 440 separately.
4. Call `setViewportSize`, then CDP `Emulation.setSafeAreaInsetsOverride` with all four edges.
   Call the store's `setControlsSide`. Set `document.documentElement.style.fontSize` successively to 16px, 24px and 32px.
   This matches the root sweep. Browser preferences that change rem media queries need an additional test.
5. For each scale use main, roll, robber, setupSettle and setupRoad in that order. Test held 1 then 0.
   Clone the current state. Set the first seat current and local. Set the phase and dice [3,5]. Advance seq.
   Give each player timber 4, clay 3, wool 2, grain 5 and ore 2. Set hidden.plenty to held.
   Write the state through `__emberisle.setState` with null banner and error.
   These are stress fixtures. A setup Fortune need not arise in ordinary play.
6. Wait at least seven animation frames. Require four identical consecutive signatures within 90 frames.
   Sign each frame with `__isle.insets()`, the header row, seat cards, stack and each direct stack child.
7. Read CSS border boxes via `getBoundingClientRect()`. Record dimensions to two decimals. Use a dash for absent or hidden elements.
   The generated board, dice history and final event text may vary. Compare the row geometry and decision controls.

| CSV column | Source |
|---|---|
| safe, hole | CDP inputs and `__isle.insets()`, both top/right/bottom/left |
| header, strip, seat, menu | `.hud-header > div`, seat-strip, first rail or strip card, Table menu |
| tray, status, hand | `[data-hud-stack]`, `.tray-top`, hand-dock |
| actions | First matching `.hud-actions`, `.hud-roll` or `.tray-extra` |
| numbers, footer | First matching `.tray-numbers` or `.my-numbers`, then `.end-footer` |
| scroll | Stack scrollHeight minus clientHeight |
| room | Width minus declared left and right, height minus declared top and bottom |
| excess | Positive part of reach minus declaration per edge, top/right/bottom/left |

Measure reach from each screen edge through the permanent box. Add 12 px for clearance.
Use the header row's bottom unless it sits over the column. There use 12 on the open side.
For the rail use the first card's right edge. For the column use its inside edge, mirrored for Right.
For a bottom tray use viewport height minus its top. Use 12 plus safe inset on unused edges.
Excess includes lost clearance. Subtract 12 and floor at zero to get penetration into the declared island rectangle.
Do not sum nested boxes. A hand can sit beside actions. The footer can stick over a scrolling region.

## Rendered comparison

Repeat startup with rendering enabled. Use main with held 1, no safe insets, left controls and the pictured dimensions.
Use touch except for 800×600 and 1280×720. Use the same deal for each pair.
At 16 px capture once. At 32 px capture before and after a temporary style injection.
Use the proposal's edge, row, gap and type values. Leave the renderer and its declarations unchanged.
Set spacing to 4 px on header, row and stack. Keep the strip’s 2.75 rem seat basis.
Give the mouse header and menu wrapper explicit 44 px heights. Use 20 px line height.
Keep the mouse rail’s existing horizontal size. Set its top to 68 and maximum height to viewport height minus 236.
Use 12 px vertical rail padding. Set desktop tray gaps to 6 vertical and 10 horizontal.
On upright phones pad the hand by 8 at the top. Use the steady tray arithmetic in slice 2.
For short sideways phones remove the negative action margin and footer padding. Hide optional numbers through 340 px height.
Run only the main-turn part of the proposal here. Do not inject an online clock or an offer.
Call the renderer's resize and wake methods. Wait for matching sequence, no pending refit, no glide and stable geometry.
Save a viewport clip as JPEG at quality 89. Keep temporary rules and harness outside the PR.

- Use [hud-safe-area-prove](../../../scripts/hud-safe-area-prove.mjs)'s control selector and 0.5 px tolerance.
  Count visible interactive elements outside the safe rectangle after clipping only scrollable axes.
  Exclude screen-reader-only nodes. Inspect raw target sizes before clipping.
- Independently require each action box inside the tray. Hit-test each centre with `elementFromPoint`.
  Compare label scroll dimensions to the button. These checks catch controls that a scrollport can conceal.
- Check visible text nodes using computed font size. Exclude invisible and screen-reader-only text.
- Project each vertex with `screenOf`. For harbor vertices also project the coast miter 0.7 units outward at height 0.1.
  Count projected points inside a header row, tray or rail card. Count both endpoints when both carry a harbor.
  This samples corners and dock points. It cannot detect every covered pixel of a tree, hull or shadow.
- Report those counts separately from the maximum edge excess. A zero point count does not prove clearance.

[Return to the proposal](../large-text-layout.md)
