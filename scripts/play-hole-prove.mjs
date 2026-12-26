// #2388: Node proof for TALL_COLUMN (src/lib/tall-column.ts) and playHole phone/desktop layout rules (src/lib/scene/mobile-fit.ts).
// Run: npm run play-hole-prove
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TALL_COLUMN } from "../src/lib/tall-column.ts";
import { playHole } from "../src/lib/scene/mobile-fit.ts";

// 1. Upright phone switches bottom clearance at 360 px width (256 under 360, 232 from 360).
assert.deepEqual(playHole(359, 640, true), { top: 68, right: 12, bottom: 256, left: 12 }, "upright phone 359 px");
assert.deepEqual(playHole(360, 640, true), { top: 68, right: 12, bottom: 232, left: 12 }, "upright phone 360 px");
console.log("ok   playHole: upright phone switches bottom clearance at 360 px (256 vs 232)");

// #2775: a narrow phone under 600 px tall goes without the extra 24 px, except with larger text.
assert.deepEqual(playHole(320, 568, true), { top: 68, right: 12, bottom: 232, left: 12 }, "upright phone 320x568");
assert.deepEqual(playHole(320, 599, true), { top: 68, right: 12, bottom: 232, left: 12 }, "upright phone 320x599");
assert.deepEqual(playHole(320, 600, true), { top: 68, right: 12, bottom: 256, left: 12 }, "upright phone 320x600");
assert.deepEqual(playHole(320, 568, true, {}, false, false, 4, 2), { top: 68, right: 12, bottom: 256, left: 12 }, "upright phone 320x568, 200% text");
console.log("ok   playHole: narrow phone under 600 px tall: 232, and 256 with larger text");

// 2. Sideways phone uses TALL_COLUMN (560 px) only when headOver is true, and mirrors left/right columns.
assert.equal(TALL_COLUMN, 560, "TALL_COLUMN is 560");
assert.deepEqual(playHole(890, TALL_COLUMN - 1, true, {}, false, true), { top: 68, right: 12, bottom: 12, left: 284 }, "sideways below TALL_COLUMN");
assert.deepEqual(playHole(890, TALL_COLUMN, true, {}, false, true), { top: 12, right: 12, bottom: 12, left: 284 }, "sideways at TALL_COLUMN with headOver");
assert.deepEqual(playHole(890, TALL_COLUMN, true, {}, false, false), { top: 68, right: 12, bottom: 12, left: 284 }, "sideways at TALL_COLUMN without headOver");
assert.deepEqual(playHole(890, TALL_COLUMN, true, {}, true, true), { top: 12, right: 284, bottom: 12, left: 12 }, "sideways mirrored to right column");
console.log("ok   playHole: sideways phone respects TALL_COLUMN (560 px), headOver, and right mirror");

// 3. Safe-area offsets clamp top by -12 (non-negative), add right/left directly, and add the upright bottom only past 12 px (#2601: 34 adds 22, measured 258 vs 236 at rest).
assert.deepEqual(playHole(390, 844, true, { top: 8, right: 4, bottom: 34, left: 6 }), { top: 68, right: 16, bottom: 254, left: 18 }, "safe.top 8 clamps to 0");
assert.deepEqual(playHole(390, 844, true, { top: 47, right: 4, bottom: 34, left: 6 }), { top: 103, right: 16, bottom: 254, left: 18 }, "safe.top 47 adds 35");
console.log("ok   playHole: safe-area top clamps (safe.top - 12, 0) while adding other insets");

// 4. Desktop right hole interpolates linearly across 960..1024 px.
assert.equal(playHole(959, 720, false).right, 12, "desktop <= 960");
assert.equal(playHole(960, 720, false).right, 12, "desktop at 960");
assert.equal(playHole(992, 720, false).right, 162, "desktop midpoint 992");
assert.equal(playHole(1024, 720, false).right, 312, "desktop at 1024");
assert.equal(playHole(1280, 720, false).right, 312, "desktop > 1024");
console.log("ok   playHole: desktop right hole interpolates 12..312 across 960..1024 px");

// 5. Hud.tsx imports TALL_COLUMN instead of duplicating 560.
const hud = readFileSync(new URL("../src/components/game/Hud.tsx", import.meta.url), "utf8");
assert.ok(hud.includes("TALL_COLUMN"), "Hud.tsx uses TALL_COLUMN");
console.log("ok   Hud.tsx uses shared TALL_COLUMN constant");

console.log("play-hole-prove: ok");
