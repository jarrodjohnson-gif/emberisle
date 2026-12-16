# Online-only screens at 150% and 200% text size (#2172)

- gate worked: research
- date: 2026-12-13
- agent: claude-opus-d (Claude Opus 5.5)
- base: main at `69bef4e0` (main at `0f11e3a2` changes no file this audit measured)

Report only. No product, script, test or ceiling change. The measuring script is in the PR body.

## What I read

- Issue #2172, and its "Known, do not re-report" list (#2175, the seat strip).
- `Chat.tsx`, `talk.tsx`, `Reactions.tsx`, `TurnExtensionVote.tsx`, `TradeToast.tsx`, the `data-hud-stack` tray in `Hud.tsx`.
- `scripts/hud-safe-area-prove.mjs` (`online()`), `scripts/turn-extension-prove.mjs` (seeded room) and `scripts/lobby-text-capture.mjs` (root size).

## Method

- A real three-seat table on `server/host.mjs`, seeded as `turn-extension-prove` seeds it. Tide (p1) is the phone under test. Ember (p0, the seat to play) and Pine (p2) are 360x400 guest tabs.
- Phone context: `isMobile`, `hasTouch`, `deviceScaleFactor: 2`, reduced motion, no safe-area insets.
- Root size: `document.documentElement.style.fontSize = 16 * scale + "px"`, then the island refit is awaited.
- Each screen has its own roots. Every finding names an element inside them:
  1. Open chat (one unread line, so the badge shows).
  2. The chat sheet, Chat tab: 6 seeded lines, one of them 120 characters, plus Pine's live line. The input is not focused.
  3. The Sounds & stickers tab.
  4. The quick-react tray in the sheet (`emoji-row`) and Pine's reaction bubble at the seat (`Reactions.tsx`).
  5. The More time vote, as a voter. 5a is the same component's "Give Ember more time" link before the vote (extra rows).
  6. Ember's offer to the table: give 1 wood, get 1 sheep. Tide can pay, so No, Counter and Yes show.
- Checks, in CSS px:
  - sticks out of the screen by more than 1 px, after clipping by every ancestor that is not `overflow: visible`;
  - a control under 44 x 44;
  - own text under 11 px;
  - text cut: `scrollWidth > clientWidth + 1` with `text-overflow: ellipsis` or `overflow-x` hidden or clip, or text squeezed to 0 px;
  - two controls overlapping by more than 3 x 3, not parent and child, both reachable by a hit test;
  - a control of the screen that no hit test reaches (covered);
  - a control less than 90% inside its scrolling ancestor (in view).
- The 120-character line wraps at every row: its `scrollWidth` equals its `clientWidth` in all 12 chat-sheet rows.
- The Sounds & stickers tab scrolls by design, at 100% too. A row there is a finding only when 1 or no control of 35 is in view.
- Zero page errors in the run.

## What is true

| Screen | Viewport | Size | Finding |
|---|---|---|---|
| 1. Chat closed, Open chat | 375x667 | 100% | clean |
| 1. Chat closed, Open chat | 375x667 | 150% | clean |
| 1. Chat closed, Open chat | 375x667 | 200% | clean |
| 1. Chat closed, Open chat | 667x375 | 100% | clean |
| 1. Chat closed, Open chat | 667x375 | 150% | clean |
| 1. Chat closed, Open chat | 667x375 | 200% | clean |
| 1. Chat closed, Open chat | 320x568 | 100% | clean |
| 1. Chat closed, Open chat | 320x568 | 150% | clean |
| 1. Chat closed, Open chat | 320x568 | 200% | clean |
| 1. Chat closed, Open chat | 568x320 | 100% | clean |
| 1. Chat closed, Open chat | 568x320 | 150% | clean |
| 1. Chat closed, Open chat | 568x320 | 200% | clean |
| 2. Chat sheet | 375x667 | 100% | clean |
| 2. Chat sheet | 375x667 | 150% | clean |
| 2. Chat sheet | 375x667 | 200% | log 3 px tall, 0 whole lines [#2255](https://github.com/jarrodjohnson-gif/emberisle/issues/2255) |
| 2. Chat sheet | 667x375 | 100% | clean |
| 2. Chat sheet | 667x375 | 150% | log 0 px tall, 0 whole lines [#2255](https://github.com/jarrodjohnson-gif/emberisle/issues/2255) |
| 2. Chat sheet | 667x375 | 200% | emoji row 73 px below the screen, Send 177 px below the screen, input covered by React clap, Send covered by React sheep, log 0 px tall, 0 whole lines [#2255](https://github.com/jarrodjohnson-gif/emberisle/issues/2255) |
| 2. Chat sheet | 320x568 | 100% | tab label 118>63 px (known, [#2175](https://github.com/jarrodjohnson-gif/emberisle/issues/2175)) |
| 2. Chat sheet | 320x568 | 150% | log 40 px tall, 1 whole line [#2255](https://github.com/jarrodjohnson-gif/emberisle/issues/2255) |
| 2. Chat sheet | 320x568 | 200% | Send 80 px below the screen, log 0 px tall, 0 whole lines [#2255](https://github.com/jarrodjohnson-gif/emberisle/issues/2255); 6 React buttons 42x88 px [#2256](https://github.com/jarrodjohnson-gif/emberisle/issues/2256) |
| 2. Chat sheet | 568x320 | 100% | clean |
| 2. Chat sheet | 568x320 | 150% | Send 32 px below the screen, log 0 px tall, 0 whole lines [#2255](https://github.com/jarrodjohnson-gif/emberisle/issues/2255) |
| 2. Chat sheet | 568x320 | 200% | emoji row 108 px below the screen, Send 212 px below the screen, log 0 px tall, 0 whole lines [#2255](https://github.com/jarrodjohnson-gif/emberisle/issues/2255) |
| 3. Sounds & stickers | 375x667 | 100% | tab label 121>118 px ([#2175](https://github.com/jarrodjohnson-gif/emberisle/issues/2175)) |
| 3. Sounds & stickers | 375x667 | 150% | clean (the tab scrolls; 7 of 35 controls in view) |
| 3. Sounds & stickers | 375x667 | 200% | clean (the tab scrolls; 4 of 35 controls in view) |
| 3. Sounds & stickers | 667x375 | 100% | clean (the tab scrolls; 20 of 35 controls in view) |
| 3. Sounds & stickers | 667x375 | 150% | clean (the tab scrolls; 7 of 35 controls in view) |
| 3. Sounds & stickers | 667x375 | 200% | 0 of 35 controls in view [#2255](https://github.com/jarrodjohnson-gif/emberisle/issues/2255) |
| 3. Sounds & stickers | 320x568 | 100% | tab label 121>63 px (known, [#2175](https://github.com/jarrodjohnson-gif/emberisle/issues/2175)) |
| 3. Sounds & stickers | 320x568 | 150% | clean (the tab scrolls; 4 of 35 controls in view) |
| 3. Sounds & stickers | 320x568 | 200% | 1 of 35 controls in view [#2255](https://github.com/jarrodjohnson-gif/emberisle/issues/2255) |
| 3. Sounds & stickers | 568x320 | 100% | clean (the tab scrolls; 14 of 35 controls in view) |
| 3. Sounds & stickers | 568x320 | 150% | clean (the tab scrolls; 6 of 35 controls in view) |
| 3. Sounds & stickers | 568x320 | 200% | 0 of 35 controls in view [#2255](https://github.com/jarrodjohnson-gif/emberisle/issues/2255) |
| 4. Reactions | 375x667 | 100% | clean |
| 4. Reactions | 375x667 | 150% | clean |
| 4. Reactions | 375x667 | 200% | clean |
| 4. Reactions | 667x375 | 100% | clean |
| 4. Reactions | 667x375 | 150% | clean |
| 4. Reactions | 667x375 | 200% | emoji row 73 px below the screen [#2255](https://github.com/jarrodjohnson-gif/emberisle/issues/2255) |
| 4. Reactions | 320x568 | 100% | clean |
| 4. Reactions | 320x568 | 150% | clean |
| 4. Reactions | 320x568 | 200% | 6 React buttons 42x88 px [#2256](https://github.com/jarrodjohnson-gif/emberisle/issues/2256) |
| 4. Reactions | 568x320 | 100% | clean |
| 4. Reactions | 568x320 | 150% | clean |
| 4. Reactions | 568x320 | 200% | emoji row 108 px below the screen [#2255](https://github.com/jarrodjohnson-gif/emberisle/issues/2255) |
| 5. More time vote | 375x667 | 100% | clean |
| 5. More time vote | 375x667 | 150% | "Ember +60s?" needs 113 px, has 71 px [#2258](https://github.com/jarrodjohnson-gif/emberisle/issues/2258) |
| 5. More time vote | 375x667 | 200% | "Ember +60s?" 0 px wide [#2258](https://github.com/jarrodjohnson-gif/emberisle/issues/2258) |
| 5. More time vote | 667x375 | 100% | clean |
| 5. More time vote | 667x375 | 150% | "Ember +60s?" needs 113 px, has 12 px [#2258](https://github.com/jarrodjohnson-gif/emberisle/issues/2258) |
| 5. More time vote | 667x375 | 200% | Yes 71% in view [#2257](https://github.com/jarrodjohnson-gif/emberisle/issues/2257); "Ember +60s?" 0 px wide [#2258](https://github.com/jarrodjohnson-gif/emberisle/issues/2258) |
| 5. More time vote | 320x568 | 100% | clean |
| 5. More time vote | 320x568 | 150% | "Ember +60s?" needs 113 px, has 16 px [#2258](https://github.com/jarrodjohnson-gif/emberisle/issues/2258) |
| 5. More time vote | 320x568 | 200% | No 0% in view, Yes 0% in view [#2257](https://github.com/jarrodjohnson-gif/emberisle/issues/2257); "Ember +60s?" 0 px wide [#2258](https://github.com/jarrodjohnson-gif/emberisle/issues/2258) |
| 5. More time vote | 568x320 | 100% | clean |
| 5. More time vote | 568x320 | 150% | "Ember +60s?" needs 113 px, has 12 px [#2258](https://github.com/jarrodjohnson-gif/emberisle/issues/2258) |
| 5. More time vote | 568x320 | 200% | No 73% in view, Yes 52% in view [#2257](https://github.com/jarrodjohnson-gif/emberisle/issues/2257); "Ember +60s?" 0 px wide [#2258](https://github.com/jarrodjohnson-gif/emberisle/issues/2258) |
| 5a. Give … more time | 375x667 | 100% | clean |
| 5a. Give … more time | 375x667 | 150% | clean |
| 5a. Give … more time | 375x667 | 200% | label needs 305 px, has 283 px [#2259](https://github.com/jarrodjohnson-gif/emberisle/issues/2259) |
| 5a. Give … more time | 667x375 | 100% | clean |
| 5a. Give … more time | 667x375 | 150% | label needs 243 px, has 240 px [#2259](https://github.com/jarrodjohnson-gif/emberisle/issues/2259) |
| 5a. Give … more time | 667x375 | 200% | label needs 284 px, has 240 px [#2259](https://github.com/jarrodjohnson-gif/emberisle/issues/2259) |
| 5a. Give … more time | 320x568 | 100% | clean |
| 5a. Give … more time | 320x568 | 150% | clean |
| 5a. Give … more time | 320x568 | 200% | link 0% in view [#2257](https://github.com/jarrodjohnson-gif/emberisle/issues/2257) |
| 5a. Give … more time | 568x320 | 100% | clean |
| 5a. Give … more time | 568x320 | 150% | label needs 243 px, has 240 px [#2259](https://github.com/jarrodjohnson-gif/emberisle/issues/2259) |
| 5a. Give … more time | 568x320 | 200% | link 73% in view [#2257](https://github.com/jarrodjohnson-gif/emberisle/issues/2257); label needs 284 px, has 240 px [#2259](https://github.com/jarrodjohnson-gif/emberisle/issues/2259) |
| 6. Trade offer toast | 375x667 | 100% | clean |
| 6. Trade offer toast | 375x667 | 150% | clean |
| 6. Trade offer toast | 375x667 | 200% | No 0% in view, Counter 0% in view, Yes 0% in view [#2257](https://github.com/jarrodjohnson-gif/emberisle/issues/2257) |
| 6. Trade offer toast | 667x375 | 100% | clean |
| 6. Trade offer toast | 667x375 | 150% | clean |
| 6. Trade offer toast | 667x375 | 200% | No 15% in view, Counter 15% in view, Yes 15% in view [#2257](https://github.com/jarrodjohnson-gif/emberisle/issues/2257) |
| 6. Trade offer toast | 320x568 | 100% | clean |
| 6. Trade offer toast | 320x568 | 150% | No 46% in view, Counter 46% in view, Yes 46% in view [#2257](https://github.com/jarrodjohnson-gif/emberisle/issues/2257) |
| 6. Trade offer toast | 320x568 | 200% | No 0% in view, Counter 0% in view, Yes 0% in view [#2257](https://github.com/jarrodjohnson-gif/emberisle/issues/2257) |
| 6. Trade offer toast | 568x320 | 100% | clean |
| 6. Trade offer toast | 568x320 | 150% | No 58% in view, Counter 58% in view, Yes 58% in view [#2257](https://github.com/jarrodjohnson-gif/emberisle/issues/2257) |
| 6. Trade offer toast | 568x320 | 200% | No 0% in view, Counter 0% in view, Yes 0% in view [#2257](https://github.com/jarrodjohnson-gif/emberisle/issues/2257) |

New issues: #2255, #2256, #2257, #2258, #2259. The 375x667 Sounds & stickers cut went to #2175 as a comment.

Screenshots (project files, not in the repo): `/mnt/project-files/emberisle/2172/`, with `rows.json`, the raw measurements of all 84 rows.

## What I am not sure about

- The vote's countdown read "898s", because the audit ran with a 900 s vote timer. A real 15 s vote reads "15s", which is one digit narrower. The name still gets 12 to 16 px sideways at 150% and 0 px at 200%.
- No safe-area insets were set. Insets take width and height from the same rows, so real phones are no better.

## Handoff

```
done: 84 rows measured (72 asked, 12 extra for the ask link); 5 issues filed
left: the fixes, in #2255 to #2259
broke: nothing
next agent: #2255 and #2256 touch the same sheet section in Chat.tsx; #2257, #2258 and #2259 touch TurnExtensionVote.tsx
```
