// #332 Debug: the built JS chunks stay inside a gzip size budget. Run after `npm run build`.
// Only dist/assets/*.js counts; sounds and images are not JS.
//
// Two checks (#868):
//   1. Ceiling: each chunk is under its absolute gzip size in CEILINGS below. Always runs.
//   2. Growth: each chunk grows by no more than its allowance against the base (main). Runs when a base is given:
//        node scripts/size-prove.mjs --base <dir>   <dir> is a checkout of the base commit, already built (<dir>/dist/assets)
//      CI builds the pull request's merge base into a second worktree and passes it. Without --base only the ceilings
//      run, and the script prints this command.
//      Fixture mode, used by size-delta-prove: --sizes <file.json> and --base-sizes <file.json> hold { chunkName: gzipBytes }
//      instead of a build.
//
// A normal pull request edits nothing here: growth inside the allowance passes. Growth over the allowance needs a reason in
// the PR body and the reviewer's OK; then raise ALLOWANCE for that chunk with a dated comment. The review desk lowers the
// ceilings about once a week, to the main measurement plus room.
import { readdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const DIR = "dist/assets";

// Hard ceilings, set 2026-10-19 (#868) from main's gzip sizes (index 122150 B, IslandCanvas 199470 B) plus generous room:
// +3 kB on the two big chunks, about +1 kB on the lazy ones.
const CEILINGS = [
  // #646: lazy public needs and picker; reviewed ceiling retained.
  { name: "SeatNeeds", gzipBytes: 1900 },
  // #1611: raised from 2,500 B to 2,600 B by the owner (q1656-online-six A, 2026-11-14): six lobby rows with seat numbers;
  // measured 2,527 B.
  // #3199, 2026-12-27: raised from 2,600 B to 2,800 B, Claude's call under Jarrod's size delegation (2026-11-30, 2026-12-10).
  // Main measured 2,557 B; with PR #3173 (screen readers) 2,581 B, with PR #3242 2,577 B, with both 2,601 B.
  // #3334, 2026-12-27: raised to 3,050 B for the Invite button Jarrod picked (#3466), +277 B measured there.
  { name: "LobbyView", gzipBytes: 3050 },
  // #1262: Sandwich Stacker shelf and player, measured 1867 B gzip. The owner must OK this new ceiling before merge.
  { name: "LobbyWaitBox", gzipBytes: 2100 }, // #1366, 2026-11-07: back to 2,100 B after the trim in PR #1373
  // #1263: tic-tac-toe tile and board, loaded with the shelf; measured 1390 B gzip. Decided 2026-11-07, q-size-standing.
  { name: "LobbyTicTacToe", gzipBytes: 1600 },
  // #553: shared on-demand table transport, measured 2.08 kB; existing caps stay fixed.
  // #1611: raised from 2,200 B to 2,300 B by the owner (q1656-online-six A, 2026-11-14): the capability in every hello and
  // the rematch choice; measured 2,222 B.
  // #1939: raised from 2,300 B to 2,325 B under the 2026-11-28 standing delegation (PR #1976, comment 7246687270): a revoked
  // credential at Host or Join signs the device out; measured 2,312 B.
  // #2050: raised from 2,325 B to 2,400 B under Jarrod's size delegation (2026-11-30), PR #2063: a dial or rejoin hello
  // with no answer is cut after 10 s; measured 2,374 B (main 2,319 B).
  // 2026-12-27: raised from 2,400 B to 2,600 B, Claude's call under Jarrod's size delegation (2026-11-30, 2026-12-10). Main
  // measured 2,398 to 2,402 B: the hash in its `index-<hash>.js` import moves the gzip size, so any PR could go red at random.
  { name: "table", gzipBytes: 2600 }, // #1366, 2026-11-07: back to 2,200 B after the trim in PR #1373
  // #542: optional phone motor/preferences/menu, loaded before the first interactive tap; measured 1.09 kB.
  // #3349, 2026-12-27: raised from 1,200 B to 1,600 B for the 7, robbery, trade, award and loss buzzes; measured 1,444 B. Only
  // phones that can vibrate load it. Size is Claude's call (Jarrod, 2026-11-30, 2026-12-10).
  { name: "haptics", gzipBytes: 1600 },
  // #1283: raised from 125,200 B to 127,000 B per owner decision 2026-11-03.
  // #1609: raised from 127,000 B to 128,000 B by the owner (q1655-five-six-start A, 2026-11-14): five and six seat games
  // start from the Play page; index measured 127,203 B.
  // #1044, 2026-11-27: raised from 128,000 B to 128,250 B by the owner (q1892-size-limit A): one long clip at a time.
  // index 128,500 B: Jarrod, project card 2026-11-28 07:39 UTC, for #760 (#1913) and #1045 (#1910)
  // #1893, 2026-11-28: raised from 128,500 B to 128,750 B under the owner's standing delegation (DECISIONS 2026-11-28, Opus
  // sets size numbers): roadWitness replaces roadLength's search in rules.ts so the board and the award agree on one trail.
  // Measured with #1893 on main at 8557274: 128,516 B, 16 B over the old ceiling.
  // #1924, 2026-11-29: raised from 128,750 B to 128,800 B by the owner (Jarrod, project card, 2026-11-29 12:38 UTC):
  // the robbery capture in the local dispatch path; CI measured index at 128.78 kB, +209 B inside the 400 B allowance.
  // 2026-11-30: raised from 128,800 B to 129,000 B by the owner (Jarrod, project card, 2026-11-30 15:17 UTC, "Raise limit
  // to 129,000 B"): main measured index 27 B over 128,800 B after #1979.
  // index 129,500 B: the sideways controls' Left/Right choice (Jarrod, 2026-12-01, "Buttons should be on right side") measured
  // 129.19 kB after a trim (129.31 before). Size is Claude's call (Jarrod, project chat 2026-11-30 15:17 UTC: "you have full control over game size").
  // index 130,000 B: the open Duo's seats and menu over the column (Jarrod's card 2026-12-03, "A sideways only", #2030)
  // measured 129.71 kB merged with main (main 129.44 kB). Size is Claude's call (same 2026-11-30 grant).
  // index 130,400 B: counter-offer store wiring (#1761, PR #1872), +306 B, measured 130,258 B. Dispatcher's call under the same 2026-11-30 grant.
  // index 130,700 B: short desktop windows show the seats as the header strip (#2302), +170 B, measured 130,548 B
  // (main 130.38 kB). Claude's call under the same 2026-11-30 grant.
  { name: "index", gzipBytes: 130700 },
  // #1857, 2026-11-28: three.js split to three.core; measured 132,485 B. Set by the dispatcher under the 2026-11-28 standing delegation (DECISIONS).
  // (Earlier: #1877, 2026-11-24, raised from 204,500 B to 205,500 B.)
  // #3394, 2026-12-27: raised from 140,000 B to 142,000 B: main at 98fd23ac merged with the open test groups (#3244, #3319, #3359,
  // #3376, #3379) measured 139,882 B (main 137,091 B). Claude's call under Jarrod's size delegation (2026-11-30, 2026-12-10).
  { name: "IslandCanvas", gzipBytes: 142000 },
  // #1857, 2026-11-28: the soft shadows (SSAOPass, SimplexNoise, SSAOShader) load after the first frame; measured 5,078 B gzip.
  // New chunk only; ceiling is measured plus about 10%. Owner chose A (shadows may arrive a moment later) on #1857.
  { name: "ssao-attach", gzipBytes: 5600 },
  // #1857, 2026-11-28: three.js, split out of IslandCanvas because ssao-attach shares it; measured 69,569 B gzip and preloaded
  // beside the island. New chunk only; ceiling is measured plus about 10%. Island plus three.core is no bigger in raw bytes.
  { name: "three.core", gzipBytes: 76500 },
  // #759: lazy Classic land builder; measured 18,015 B (7f3fa6f). Opus per owner delegation 2026-11-06.
  { name: "classic-board", gzipBytes: 19500 },
  // #759, 2026-11-17: the land look's build-and-swap and the shore hand-off, split out of IslandCanvas (desk answer A on #1341)
  // and shared by jelly-board and classic-board; measured 1,370 B gzip. New chunk only; the desk set this ceiling on 2026-11-17.
  { name: "appearance-controller", gzipBytes: 1500 },
  { name: "jelly-board", gzipBytes: 9000 },
  { name: "hex-jelly", gzipBytes: 50000 },
  { name: "harbor-jelly", gzipBytes: 11500 },
  // 9,400 B, 2026-12-27: online play's own file is at 8,907 B on main, and the reviewed online fixes waiting in #3244 and #3319
  // bring it to about 9,000 B. Room for those and the next few. Claude's call under Jarrod's size delegation (2026-11-30).
  // #3314: raised from 9,400 B to 9,600 B on 2026-12-28, the project coordinator's decision under Jarrod's size delegation
  // (2026-11-30). Main sat at 9,38x B after #3093 and #3360, the chat rows change measures 9.45 kB, and #3275 touches this file next.
  { name: "online", gzipBytes: 9600 },
  // #899: Chat C's Sounds & stickers tab and seat bubbles load as their own chunk, prefetched by online; measured 2.20 kB.
  // #2867: 2,900 to 3,300 B for placing a large-text bubble beside Open chat; measured 3.20 kB.
  { name: "Reactions", gzipBytes: 3300 },
  // #1107: owner-supplied clips are looked up only when one is first played.
  { name: "sound-extra", gzipBytes: 600 },
  // #1107: trade-specific clip selection loads with the first offer.
  { name: "trade-sound", gzipBytes: 600 },
  // #1107: sticker URLs load when a sticker is shown or the Sounds & stickers tab opens.
  { name: "emotes", gzipBytes: 600 },
  // #541, 2026-12-27: raised from 8,000 B to 8,200 B under Jarrod's size delegation (2026-11-30, 2026-12-10): the win screen
  // starts the win moment; measured 8,084 B (main 7,983 B).
  // #3491, 2026-12-27: 8,200 B to 8,600 B, the calm Seats, Fog and Online numbers rows (measured 8,470 B).
  // Claude Opus 5.6, under Jarrod's size delegation (2026-11-28).
  { name: "sheets", gzipBytes: 8600 },
  // #749: static setup diagrams load only when How to play opens; existing ceilings and growth limits stay unchanged.
  { name: "SetupReference", gzipBytes: 2200 },
  // moments 5,850 B: the notice for a player who left (#3346, PR #3410), measured 5,785 B (main 4,909 B). 2026-12-27, set in the
  // dispatch thread under Jarrod's size delegation.
  // 2026-12-28: 5,850 -> 5,950. The first-game tips (#3342) took main to 5,833 B, and the "Pass to Seat" cover (#3262) makes it 5,854 B.
  { name: "moments", gzipBytes: 5950 },
  // #721, 2026-11-29: new chunks only, set by Claude Opus 5.5 under the 2026-11-28 standing delegation (DECISIONS), measured
  // plus about 10%. BotMoment is a bot's centre line with its feed and queue (3,232 B). stage is useStage and SeatDot, now
  // shared by moments and BotMoment (822 B); moments shrank from 4,485 B to 3,970 B.
  // #725 leaf 2 (PR #2179), 2026-12-11: 3,600 B to 4,350 B, the client bot event feed (measured 3,947 B). Dispatcher, Claude Opus 5.5, under Jarrod's size delegation (2026-11-30, 2026-12-10).
  { name: "BotMoment", gzipBytes: 4350 },
  { name: "stage", gzipBytes: 950 },
  // #3238: a new chunk only, a bot's two-word reaction at its seat with the rules that pick the line (measured 2,310 B), plus about 10%. Proposed by the builder; the project dispatch thread decides sizes (DECISIONS, 2026-11-28).
  { name: "BotReaction", gzipBytes: 2550 },
  { name: "VictoryTargetSelect", gzipBytes: 1000 },
  // #538: coast inspection UI loads separately; measured 1030 B.
  { name: "DockInspection", gzipBytes: 1200 },
  { name: "HandRates", gzipBytes: 800 },
  // #831: shared quantity cards load separately.
  { name: "TradeResource", gzipBytes: 1650 },
  // #833: title open-table list; measured ~1.1 kB after extract from index.
  { name: "OpenTables", gzipBytes: 1300 },
  // #833: the existing closed title settings body loads separately; new chunk only.
  // #3154, 2026-12-27: 500 B to 580 B, the "Wayfarer moves" heading (measured 523 B; main was 489 B). Claude Opus 5.6, under Jarrod's size delegation (2026-11-28).
  // #3491, 2026-12-27: 580 B to 780 B, an icon on each row (measured 710 B). Its row and one icon are chunks shared with the lobby and
  // the buzzes: OptionRow and smartphone. Same delegation.
  { name: "WayfarerOptions", gzipBytes: 780 },
  { name: "OptionRow", gzipBytes: 350 },
  { name: "smartphone", gzipBytes: 300 },
  // #832: the online-only timer ballot loads separately (2026-10-20; measured 1.20 kB).
  // #2259: wrapping ask link and its last-30-s button classes, ~1.41 kB (2026-12-16, Claude under the size delegation).
  { name: "TurnExtensionVote", gzipBytes: 1500 },
  // #1285: trade toast, loss bars (discard/steal) and shared trade-panel helper chunk (ceilings per owner/Opus decision 2026-11-06).
  { name: "TradeToast", gzipBytes: 3000 },
  { name: "losses", gzipBytes: 1600 },
  // #766: the shared lucide X icon chunk, named trade-panel until the profile sheet also used it; same 300 B ceiling.
  { name: "x", gzipBytes: 300 },
  // #766: the title's profile sheet with its profile client, measured 5481 B; focus-trap now shared by it and the sheets,
  // measured 469 B. Ceilings decided by Opus under the owner's 2026-11-06 size-limit delegation (PR #1355 review).
  // #2301, 2026-12-14: Tab keeps a focused field clear of the sticky action bar, measured 6,022 B; ceiling 6,200 B decided by
  // Opus under Jarrod's size delegation (2026-11-30, "you have full control over game size").
  // #1352, 2026-12-19: raised from 6,200 B to 6,300 B under Jarrod's size delegation: the sheet's client keeps the title chip's
  // name and colour current; measured 6,228 B (main 6,103 B).
  // #2908, 2026-12-23: raised from 6,300 B to 6,600 B under Jarrod's size delegation: at large text the whole sheet scrolls
  // when its title and action bar leave a field no room; measured 6,524 B (main 6,244 B).
  // #2956, 2026-12-24: raised from 6,600 B to 6,700 B under Jarrod's size delegation: the signed-in summary opens with nothing
  // cut by Sign out on a 320 px tall screen; measured about 6,620 B (main 6,504 B).
  // #2930, 2026-12-24: raised from 6,700 B to 6,800 B under the same delegation: Wins and Your games keep their first entry
  // above Back at large text; measured 6,699 B (main about 6,620 B), and hash names alone move it by several bytes.
  // #3394, 2026-12-27: raised from 6,800 B to 7,000 B under the same delegation: main merged with the open test groups and #3355 and
  // #3208 measured 6,787 B, and hash names alone could take it over.
  { name: "ProfileSheet", gzipBytes: 7000 },
  // #2548, 2026-12-22: preventScroll on both focus calls, measured 577 B; ceiling 600 B decided by Claude under Jarrod's size delegation
  // (2026-11-30, "you have full control over game size").
  { name: "focus-trap", gzipBytes: 600 },
  // #3331, 2026-12-27: the one open and close every sheet shares (src/lib/sheet-motion.ts); measured 677 B. New chunk.
  { name: "sheet-motion", gzipBytes: 750 },
  // #766 slice 2, 2026-11-07. ProfileForms: measured 2,182 B. eye-off (the EyeOff icon the bundler split out): measured
  // 292 B. Ceilings decided by Opus per q-size-standing (PR #1401 review).
  { name: "ProfileForms", gzipBytes: 2350 },
  { name: "eye-off", gzipBytes: 310 },
  // #767, 2026-11-07: the Profile sheet's Wins and Your games views; measured 2,248 B. New chunk, per q-size-standing.
  { name: "ProfileRecords", gzipBytes: 2350 },
  // #1437, 2026-11-09: the Profile sheet's recovery code screens (Save your recovery code, Forgot your PIN, New recovery
  // code, the sign-in link and the summary row); measured 3,029 B gzip. New chunk only; the desk set this ceiling (2026-11-09).
  { name: "ProfileRecovery", gzipBytes: 3200 },
  // #1281, 2026-11-07: startup loading screen, preloaded beside index; measured 2,420 B gzip. Decided per q-size-standing; paired trim to follow.
  { name: "LoadingScreen", gzipBytes: 2600 },
  // #669, 2026-11-07: the Sound panel in the Table menu, loaded as the menu opens; measured 1,872 B gzip. New chunk only; the owner must OK this ceiling.
  { name: "SoundSheet", gzipBytes: 2000 },
  // #669, 2026-11-07: the mute-list hook shared by the chat chunk and the Sound panel; measured 414 B gzip. New chunk only; the owner must OK this ceiling.
  { name: "use-muted-seats", gzipBytes: 500 },
  // #748, 2026-11-07: the win screen's compact list on phones, loaded on phones as the table starts; measured 1,253 B gzip. New chunk only; the desk sets this ceiling.
  { name: "WinList", gzipBytes: 1360 },
  // #1363, 2026-11-07: a sticker as the tray, seat bubble and chat log draw it (animated loop, reduced-motion still), loaded
  // with the first sticker; measured 949 B gzip. New chunk only; the desk sets this ceiling.
  { name: "Sticker", gzipBytes: 1050 },
  // #1452 and #1453, 2026-11-09: the results screen's island awards and dice strip, one chunk the win screen fetches as the
  // table starts; measured 2,048 B gzip. New chunk only; the desk set this ceiling on #1452 (q-size-standing, option A).
  { name: "ResultsStory", gzipBytes: 2200 },
  // #541, 2026-12-27: the 2 s win moment before the results, fetched as the table starts; measured 1,546 B gzip. New chunk
  // only, measured plus about 10%, under Jarrod's size delegation (2026-11-30, 2026-12-10).
  { name: "WinMoment", gzipBytes: 1700 },
  // #662, 2026-11-08: the sea-and-wind ambience loop, loaded on its first start after the first gesture; measured 461 B gzip.
  // New chunk only; the desk sets this ceiling.
  { name: "ambience", gzipBytes: 550 },
  // #3156, 2026-12-27: the Web Audio levels for iPhones and iPads, loaded only where `volume` cannot be set; measured 464 B gzip.
  // New chunk only; Claude's call under Jarrod's size delegation (2026-11-30).
  { name: "sound-gain", gzipBytes: 750 },
  // #1411, 2026-11-08: a guest's I'll play again and the win screen's count, loaded as an online table starts; measured
  // 412 B gzip. New chunk only; the desk set this ceiling.
  { name: "PlayAgain", gzipBytes: 450 },
  // #1350, 2026-11-11: the read-only profile card for another lobby seat, loaded when a name is first pressed.
  // New chunk only; the desk set this ceiling in its review of PR #1531.
  { name: "OtherProfileCard", gzipBytes: 1550 },
  // #1539, 2026-11-12: the Build list sheet, loaded on idle; measured 1,439 B gzip. New chunk only; proposed, the desk sets
  // this ceiling.
  { name: "BuildList", gzipBytes: 1600 },
  // docs/design/end-of-game slice 1, 2026-11-12: the Game log sheet, loaded as the Table menu opens; measured 1,401 B gzip.
  // New chunk only; proposed, the desk sets this ceiling. Raised to 1,750 B by the owner on 2026-11-13 (q1617-gamelog-ceiling,
  // A): it sat at its 1,550 B ceiling and builds flipped on a byte of gzip variation.
  { name: "GameLog", gzipBytes: 1750 },
  // #2018: the log grouped into turns, split out of GameLog so the log card over a tall sideways column shares it.
  { name: "log-turns", gzipBytes: 700 },
  // #3236, 2026-12-27: the tray's "While you waited" words, fetched on idle by the table; measured 770 B gzip. New chunk only,
  // measured plus about 10%, under Jarrod's size delegation (2026-11-30, 2026-12-10).
  { name: "WaitedGoods", gzipBytes: 900 },
  // #1609: the five and six seat island and paired turns (src/lib/game/expanded.ts), loaded only for those games; measured
  // 2,952 B gzip. New chunk; the desk set this ceiling (PR #1655, 2026-11-14, with q1655-five-six-start A).
  { name: "expanded", gzipBytes: 3300 },
  // #1665, 2026-11-14: the seat menu, loaded on idle and on the first seat press; measured 2,726 B gzip. New chunk; the desk
  // set this ceiling (PR #1674).
  // #3331, 2026-12-27: 3,000 -> 3,060 for the shared sheet motion on the phone sheet; measured 3,032 B.
  { name: "PlayerMenu", gzipBytes: 3060 },
  // #1665, 2026-11-14: the fortune card table the seat menu shares with the hand; measured 543 B gzip. New chunk; the desk set
  // this ceiling (PR #1674).
  { name: "fortunes", gzipBytes: 600 },
  // #1665, 2026-11-14: the message icon the seat menu shares with chat; measured 248 B gzip. New chunk; the desk set this
  // ceiling (PR #1674).
  { name: "message-square", gzipBytes: 280 },
  // #1592, 2026-11-17: shared tray focus helper for TradeToast and losses; measured 638 B gzip. New chunk; the desk set this ceiling (PR #1647).
  { name: "tray-focus", gzipBytes: 700 },
  // #827: other seats' public roll and trade gains load lazily (online only); a new chunk, so this ceiling is its only limit.
  { name: "SeatPublicGains", gzipBytes: 1800 },
  // #1593, 2026-11-17: the dock-mark atlas (painted-board white symbols/pips and lite planks), shared by harbor-jelly and the
  // lite board; measured 1,090 B gzip. Desk set this 1,200 B ceiling on 2026-11-17 under q-size-standing A.
  { name: "dock-marks", gzipBytes: 1200 },
  // #743 (#642), 2026-11-27: the board's path banner and army flag, loaded the first time a game has a holder; measured
  // 1,964 B gzip. New chunk only; proposed, the desk sets this ceiling.
  // #541, 2026-12-27: raised from 2,100 B to 2,250 B under the same delegation: the winner's markers flip on in the win
  // moment; measured 2,137 B (main 2,020 B).
  { name: "award-markers", gzipBytes: 2250 },
  // #1923 (#642), 2026-12-05: the payout goods' flights (planner, five goods, overlay pass and the hand-card anchors), loaded
  // with the first table in play; measured 3,689 B gzip, 3,895 B after the look check (prop colours, sheaf). New chunk only;
  // Opus set this ceiling (the first measure plus about 10%) under the owner's 2026-11-28 size delegation (DECISIONS).
  { name: "payout-flight", gzipBytes: 4100 },
  // #1761, 2026-12-11: practice counter-offers (src/lib/game/practice-counter.ts), loaded on the first counter action;
  // measured 1,445 B gzip after merging main. New chunk only; the dispatcher set this ceiling (about 10% over) under
  // Jarrod's size delegation ("you have full control over game size", 2026-11-30), PR #1872 answer 7630455788.
  { name: "practice-counter", gzipBytes: 1600 },
  // #3099, 2026-12-26: the saved practice game (src/lib/game/practice-save.ts), loaded as a practice game starts or a page opens
  // with a save; measured 1,197 B gzip. New chunk only; Claude's call under Jarrod's size delegation (2026-11-30).
  // 1,450 B: it keeps pass and play games too (#3202), measured 1,352 B. Claude's call under the same delegation.
  { name: "practice-save", gzipBytes: 1450 },
  // #1762, 2026-12-12: the counter sheet (CounterSheet.tsx), loaded with the first counter offer; measured 1,730 B; dispatcher's call under Jarrod's size delegation (2026-11-30, 2026-12-10).
  { name: "CounterSheet", gzipBytes: 1900 },
  // #2993, 2026-12-25: the Table menu's open panel, fetched as the table starts, to leave room in index (130,684 B to
  // 127,790 B); measured 3,772 B. New chunk only; Claude's call under Jarrod's size delegation (2026-11-30).
  { name: "TableMenuPanel", gzipBytes: 4100 },
  // #2993: the lucide Eye icon the panel shares with the profile forms, split out by the bundler; measured 220 B. New chunk only.
  { name: "eye", gzipBytes: 260 },
  // The table extras (docs/design/extras.md), 2026-12-26: new chunks only, each ceiling its first measure plus about 10%; proposed, for
  // the project team to set. extras holds the rules, options the title's Game options (moved out of sheets), the switches and what the lobby and How to play say, ExtrasRow the tray line, extras-scene the volcano, flag
  // and bottles; a game with every extra off loads neither extras nor extras-scene.
  { name: "extras", gzipBytes: 2000 },
  { name: "options", gzipBytes: 3050 },
  { name: "ExtrasRow", gzipBytes: 1750 },
  { name: "extras-scene", gzipBytes: 2400 },
  // The copy fallback the lobby and the table menu share, moved out of the index chunk to keep it under its limit. New chunk only.
  { name: "CopyFallback", gzipBytes: 600 },
  // #3180, 2026-12-27: puts the hexes a fog reveal uncovers on the board that is up, loaded with a fog table; measured 2,331 B.
  // New chunk only; proposed (about 10% over), Claude in the project dispatch thread sets this ceiling.
  { name: "jelly-reveal", gzipBytes: 2600 },
  // #3528, 2026-12-28: the lamps' soft glow (src/lib/scene/lamp-glow.ts), loaded as a full board's scenes show; measured 2,013 B.
  // New chunk only (about 10% over), under Jarrod's size delegation (2026-11-30, 2026-12-10).
  { name: "lamp-glow", gzipBytes: 2250 },
];

// Growth allowance against the base, in gzip bytes. index is fixed at 400 B; the others take 0.33% of the base size, at least 200 B.
const ALLOWANCE = {
  // #2908, 2026-12-23: the Profile sheet's large-text layout, +280 B measured.
  ProfileSheet: 300,
  // index is 400 B. #1892 (q1892-size-limit, A) had 420 B for that change only; it merged 2026-11-28, so this is back to 400 B.
  index: 400,
  // 300 B, 2026-12-27, for #3245 only (+287 B): the goat, crows and pier cat placed where the design has them. Back to 200 B after it.
  // Claude's call under Jarrod's size delegation (2026-11-30).
  "harbor-jelly": 300,
  // #3334, 2026-12-27, for #3466 only: the Invite button, its share sheet and its "Link copied", +277 B measured there. Claude's call
  // under the same delegation.
  LobbyView: 330,
  // hex-jelly is 600 B per owner decision card q1255-size (2026-11-12).
  "hex-jelly": 600,
  // #1595, 2026-11-13: the tray polish may grow losses by up to 300 B, for this change only (owner, q1597-losses-size, A).
  losses: 300,
  // #2018 (owner card 2026-12-01, B online, A with bots), for this change only: the room over a tall sideways column and its log
  // card ride with the moments (GapLog.tsx), so the first load stays inside its ceiling. Size is Claude's call (Jarrod, project
  // chat 2026-11-30 15:17 UTC: "you have full control over game size").
  moments: 700,
  // #2318 (PR #2387), 2026-12-18, for this change only: the online-only turn timer moves out of index into online (+977 B
  // over main a9aa2db, while index drops 919 B, so the first load shrinks). Size is Claude's call (Jarrod, project chat
  // 2026-11-30: "you have full control over game size"; 2026-12-10: "YOU control size!!!!! always.").
  online: 1000,
  BotMoment: 750, // #725 leaf 2 (PR #2179), for this change only: the client bot event feed, +717 B over main. Dispatcher, Claude Opus 5.5, under Jarrod's size delegation (2026-11-30, 2026-12-10).
  // #1926, for this change only: Bruno's rat runs to a robbery's victim and back with a plain card (rat-robbery.ts and its
  // renderer wiring), +1,221 B over main 5bb2470. Claude's call (Jarrod: "i alr said YOU control size!!!!! always.").
  // #3313 (PR 3328), 2026-12-27, for this change only, then back to 1,300 B: one draw of the solid scene a frame and kept
  // shadows (frame-share.ts and its wiring), +2,205 B over main 6d789e53; IslandCanvas is 138.19 of 140.00 kB. Coordinator's
  // call under Jarrod's size delegation (2026-11-30, 2026-12-10).
  IslandCanvas: 2300,
  // #1762, for this change only: the tray's counter states for all three seats (+730 B); dispatcher's call under Jarrod's size delegation (2026-11-30, 2026-12-10).
  // #2182, for this change only: the counter name's 3-letter floor (+796 B in all with #1762); dispatch size call 2026-12-12
  // under Jarrod's size delegation.
  TradeToast: 900,
  // #2173 (PR #2762), 2026-12-22, for this change only: a seat bubble moves out of a scrolling strip (+395 B), kept here so
  // index stays inside its 400 B. Claude's call under Jarrod's size delegation (2026-11-30, 2026-12-10).
  Reactions: 450,
  // #3491, 2026-12-27, for this change only: the calm Game options rows and three icons (+338 B). Claude's call under the same delegation.
  sheets: 400,
  // #3349, 2026-12-27, for this change only: five new buzzes (+316 B). Claude's call under the same delegation.
  haptics: 400,
};
const ALLOWANCE_RATE = 0.0033;
const ALLOWANCE_MIN = 200;
const allowanceFor = (name, baseBytes) => ALLOWANCE[name] ?? Math.max(ALLOWANCE_MIN, Math.round(baseBytes * ALLOWANCE_RATE));

const kB = (n) => (n / 1000).toFixed(2) + " kB";
const arg = (flag) => {
  const i = process.argv.indexOf(flag);
  return i === -1 ? undefined : process.argv[i + 1];
};
// Vite hashes filenames: name-<hash>.js. Match the name, a dash, and the 8-character hash (which may itself hold a dash).
const HASHED = /^(.+)-[A-Za-z0-9_-]{8}\.js$/;

// Reads root/dist/assets: { chunkName: gzipBytes }. A name with several files sums them.
function measure(root) {
  const dir = `${root}/${DIR}`;
  let files;
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".js"));
  } catch {
    console.error(`FAIL no ${dir}: run npm run build first`);
    process.exit(1);
  }
  const sizes = {};
  for (const f of files) {
    const m = HASHED.exec(f);
    const name = m ? m[1] : f;
    sizes[name] = (sizes[name] ?? 0) + gzipSync(readFileSync(`${dir}/${f}`)).length;
  }
  return sizes;
}

const readSizes = (file) => JSON.parse(readFileSync(file, "utf8"));

const pr = arg("--sizes") ? readSizes(arg("--sizes")) : measure(".");
const baseDir = arg("--base");
const base = arg("--base-sizes") ? readSizes(arg("--base-sizes")) : baseDir ? measure(baseDir) : undefined;

const fails = [];
for (const { name, gzipBytes } of CEILINGS) {
  const size = pr[name];
  if (size === undefined) {
    fails.push(name);
    console.log(`FAIL ${name}: no chunk named ${name}-*.js in ${DIR}`);
    continue;
  }
  const ok = size <= gzipBytes;
  if (!ok) fails.push(name);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${kB(size)} gzip, ceiling ${kB(gzipBytes)}${ok ? "" : ` (${kB(size - gzipBytes)} over)`}`);
}

const unbudgeted = Object.keys(pr).filter((n) => !CEILINGS.some((c) => c.name === n));
if (unbudgeted.length) {
  fails.push("unbudgeted");
  console.log(`FAIL chunk with no ceiling: ${unbudgeted.join(", ")}. Add it to CEILINGS.`);
}

if (base) {
  for (const { name } of CEILINGS) {
    const size = pr[name];
    if (size === undefined) continue;
    const baseBytes = base[name];
    if (baseBytes === undefined) {
      console.log(`new  ${name}: ${kB(size)} gzip, not in the base; the ceiling is its only limit`);
      continue;
    }
    const allowance = allowanceFor(name, baseBytes);
    const growth = size - baseBytes;
    const ok = growth <= allowance;
    if (!ok) fails.push(`${name} growth`);
    console.log(
      `${ok ? "ok  " : "FAIL"} ${name} growth: base ${baseBytes} B, PR ${size} B, ${growth >= 0 ? "+" : ""}${growth} B, allowance ${allowance} B` +
        (ok ? "" : ` (${growth - allowance} B over). Say why in the PR body and get the reviewer's OK, then raise ALLOWANCE in scripts/size-prove.mjs.`),
    );
  }
  for (const name of Object.keys(base)) {
    if (pr[name] === undefined) console.log(`gone ${name}: ${kB(base[name])} gzip in the base, not in this PR`);
  }
} else {
  console.log("size-prove: no base given, ceilings only. For the growth check run: node scripts/size-prove.mjs --base <dir of the base commit, built>");
}

if (fails.length) process.exit(1);
console.log(`size-prove: all chunks inside ${base ? "ceiling and growth allowance" : "ceiling"}`);
