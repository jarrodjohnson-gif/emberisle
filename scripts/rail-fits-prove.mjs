// #2385: Node proof for railFits (src/lib/rail-fits.ts, #2302/#2307) and playHole desktop left hole across 2-6 seats.
// Run: npm run rail-fits-prove
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { railFits } from "../src/lib/rail-fits.ts";
import { playHole } from "../src/lib/scene/mobile-fit.ts";

// 1. Exact height thresholds for 2-4 seats: 276 + 54 * seats.
for (const seats of [2, 3, 4]) {
  const minH = 276 + 54 * seats;
  assert.equal(railFits(minH - 1, seats), false, `${seats} seats at ${minH - 1} px`);
  assert.equal(railFits(minH, seats), true, `${seats} seats at ${minH} px`);
  assert.equal(railFits(0, seats), false, `${seats} seats at 0 px`);
  assert.equal(railFits(1000, seats), true, `${seats} seats at 1000 px`);
}
console.log("ok   railFits: 2-4 seats switch at 276 + 54 * seats (384, 438, 492 px)");

// 2. Five and six seats keep their scrolling rail at every height.
for (const seats of [5, 6]) {
  for (const h of [0, 390, 440, 491, 492, 720]) {
    assert.equal(railFits(h, seats), true, `${seats} seats at ${h} px keeps rail`);
  }
}
console.log("ok   railFits: 5 and 6 seats stay true at all heights");

// 3. playHole desktop left inset switches between 216 (rail) and 12 (strip), plus safe.left.
for (const seats of [2, 3, 4, 5, 6]) {
  const minH = 276 + 54 * seats;
  const below = playHole(1280, minH - 1, false, { left: 8 }, false, false, seats);
  const atMin = playHole(1280, minH, false, { left: 8 }, false, false, seats);
  assert.equal(below.left, (seats > 4 ? 216 : 12) + 8, `${seats} seats below threshold`);
  assert.equal(atMin.left, 216 + 8, `${seats} seats at threshold`);
}
console.log("ok   playHole: desktop left hole matches railFits across 2-6 seats");

// 4. (#2988) A larger root text size needs a taller window; five and six seats then need room to scroll in.
for (const [text, minH] of [[1.25, 569], [1.5, 626], [2, 716]]) {
  assert.equal(railFits(minH - 1, 4, text), false, `4 seats at ${minH - 1} px, text ${text}`);
  assert.equal(railFits(minH, 4, text), true, `4 seats at ${minH} px, text ${text}`);
  assert.equal(playHole(1280, minH - 1, false, {}, false, false, 4, text).left, 12, `hole without the rail, text ${text}`);
}
assert.equal(railFits(625, 6, 2), false);
assert.equal(railFits(626, 6, 2), true);
assert.equal(railFits(492, 4, 0.75), true, "a smaller text asks no less than 100%");
console.log("ok   railFits: larger text needs a taller window");

// 5. SeatRail imports railFits instead of duplicating threshold math.
const seatRail = readFileSync(new URL("../src/components/game/SeatRail.tsx", import.meta.url), "utf8");
assert.ok(seatRail.includes("railFits"), "SeatRail.tsx uses railFits");
console.log("ok   SeatRail.tsx uses shared railFits helper");

console.log("rail-fits-prove: ok");
