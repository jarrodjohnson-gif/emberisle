# Open-table main refresh, 24 October 2026

> Some scripts and mock pages this page names were removed once the work shipped. They are in [this folder at an earlier commit](https://github.com/jarrodjohnson-gif/emberisle/tree/4df47f05a15334407fc3d42945a38a3ef956fe09/docs/proofs/833/refresh-main-2026-10-24).

PR #882 / issue #833. GPT-6.1 Sol. Runtime and full browser/server validation: `3cf5685`, including normal merges from main through `4892049`. Fresh clone: `work/verify882-oct24`, frozen dependencies installed; Node 24.19.0 and Playwright Chromium 1243/SwiftShader. CI uses Node 22; these are local results, not CI results. Only evidence changed afterward. The final published-head size belongs in the PR comment because the build embeds the commit and time.

Host/Join/Play stay eager. The same Host DOM node survives optional mode-module loading, with its 44 px toggle space reserved. Mode controls share the OpenTables module; the Wayfarer summary remains eager and its settings body moves verbatim to a separate module. Defaults, options, help text, store actions and approved loaded layout remain. Stable store actions are read through `getState`; reactive values retain subscriptions. SetupReference is byte-identical to main.

## Validation

Every command below exited 0. Raw output is in [logs](logs/).

| Command | Result |
|---|---|
| `cd server && npm test` | All 39 native commands, including auth118/write47/seat143/edit91 and open-table lifecycle/privacy/recovery |
| `npm run title-chunks-prove` | Six held/failed-module cases; focus/text, same-node first tap, native private Host, Play and settings preserved; no unrelated browser or host errors |
| `npm run title-prove` | All six desktop/phone/landscape views; one primary, full labels, no clipping |
| `npm run open-table-prove` | Private hidden, public visible, full row/buttons within bounds; one-tap native Join |
| `npm run client-prove` | Full offline/online client and rejoin/peek checks |
| `npm run wayfarer-setup-prove` | Defaults/overrides, sticky values, all three views, native join/rejoin/reload/restart/rematch |
| `npm run chunk-fail-prove` | Full refused-module, retry, recovery and results flow |
| `npm run howto-prove` | Full help/reference, scrolling, focus, keyboard and sound checks |
| `npm run pages-prove` | `/emberisle/`, including both optional title modules; no errors or failed resources |
| `python3 docs/proofs/833/refresh-main-2026-10-24/pages-renamed.py` | Same entire proof with only BASE changed to `/renamed/`; original proof SHA preserved |
| `npm run typecheck`, `npm run build` | Pass |
| `npm run registered-prove` | All 135 proofs registered |
| `npm run loosen-prove` | Four changed proofs against main4892049; none loosened |
| `npm run size-delta-prove` | All original growth and absolute-ceiling cases pass |

The environment restarted during the earlier sequence and removed its temporary logs. This complete sequence was rerun with durable workspace logs. No missing output was counted as validation.

## Controls and budgets

- [scope-audit.py](https://github.com/jarrodjohnson-gif/emberisle/blob/4df47f05a15334407fc3d42945a38a3ef956fe09/docs/proofs/833/refresh-main-2026-10-24/scope-audit.py): every existing main/published-PR ceiling and allowance retained. OpenTables keeps its published 1300 B cap. Only the new WayfarerOptions cap (500 B) and its fixture key are added. All main commands, matrix legs, guards and steps remain; open-table and title-chunks each run once in flows-b. Published title/chunk-fail/open-table browser/native proofs are byte-identical to 28b1686.
- [host-expected.mjs](https://github.com/jarrodjohnson-gif/emberisle/blob/4df47f05a15334407fc3d42945a38a3ef956fe09/docs/proofs/833/refresh-main-2026-10-24/host-expected.mjs): 72 actual old/new host-gate configurations agree, including Pages, development and manual host selection.
- [new-budget-control.py](https://github.com/jarrodjohnson-gif/emberisle/blob/4df47f05a15334407fc3d42945a38a3ef956fe09/docs/proofs/833/refresh-main-2026-10-24/new-budget-control.py): a 501 B WayfarerOptions fixture fails only its new 500 B cap; existing budgets still pass.
- [firsttap-control.py](https://github.com/jarrodjohnson-gif/emberisle/blob/4df47f05a15334407fc3d42945a38a3ef956fe09/docs/proofs/833/refresh-main-2026-10-24/firsttap-control.py): the unpublished full-Host prototype8728e4c fails `Host node survives optional mode arrival`. The final runtime passes; every substituted source byte is restored in finally and rebuilt. Original failure and restoration outputs are retained. This catches a real press/load/release race found during implementation.
- The cold fixture has its own temporary PROFILES_DIR and awaits host exit. An earlier attempt exposed a shared default profile lock; isolation fixes the fixture while keeping its strict no-host-errors assertion.
- Runtime build: index **125189 B gzip**, main4892049 **125171 B**, growth **+18/400 B**, absolute ceiling **125200 B**. Both optional chunks fit their fixed caps. See [size-runtime.log](logs/size-runtime.log); final commit/time can vary gzip bytes slightly.

## Captures and limits

[390×844](open-tables-390x844.png) and [1280×720](open-tables-1280x720.png) were generated by the unchanged native browser proof at3cf5685 and visually inspected. The phone capture is byte-identical to the [owner-approved capture](https://github.com/jarrodjohnson-gif/emberisle/pull/882#issuecomment-6387642124). Desktop keeps the approved card geometry and controls; background capture timing differs. SHA256 values are in [screenshots.json](screenshots.json).

These title fixtures suppress scene draws, as the existing discovery proof does. They prove DOM/input/network behavior; they make no scene-paint, pixel-equality-for-desktop or CPU claim. Separate lifecycle/policy issues #986–#988/#944 remain outside this PR. Independent review and current-head CI are still required.
