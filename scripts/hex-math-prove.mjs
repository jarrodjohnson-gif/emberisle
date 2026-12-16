// #2390: Node proof for axial/world geometry and id helpers in src/lib/game/hex.ts.
// Run: npm run hex-math-prove
import assert from "node:assert/strict";
import {
  AXIAL_DIRS,
  HEX_SIZE,
  SQRT3,
  axialKey,
  edgeId,
  hexCorners,
  hexToWorld,
  hexesInRadius,
  vertexId,
} from "../src/lib/game/hex.ts";

// 1. axialKey and AXIAL_DIRS.
assert.equal(axialKey(-2, 1), "-2,1");
assert.equal(AXIAL_DIRS.length, 6, "six axial directions");
assert.equal(new Set(AXIAL_DIRS.map(([q, r]) => axialKey(q, r))).size, 6, "six unique directions");
console.log("ok   axialKey and AXIAL_DIRS: 6 distinct neighbor offsets");

// 2. hexToWorld places origin at (0, 0) and every neighbor at distance HEX_SIZE * SQRT3.
assert.deepEqual(hexToWorld(0, 0), { x: 0, z: 0 }, "origin maps to world (0, 0)");
for (const [dq, dr] of AXIAL_DIRS) {
  const { x, z } = hexToWorld(dq, dr);
  assert.ok(Math.abs(Math.hypot(x, z) - HEX_SIZE * SQRT3) < 1e-12, `neighbor (${dq},${dr}) distance`);
}
console.log("ok   hexToWorld: origin at (0, 0) and 6 neighbors at HEX_SIZE * sqrt(3)");

// 3. hexesInRadius produces 1 + 3*r*(r+1) unique cells within axial distance r.
for (const radius of [0, 1, 2, 3]) {
  const cells = hexesInRadius(radius);
  const expected = 1 + 3 * radius * (radius + 1);
  assert.equal(cells.length, expected, `radius ${radius} count`);
  assert.equal(new Set(cells.map((c) => axialKey(c.q, c.r))).size, expected, `radius ${radius} unique`);
  for (const c of cells) {
    const dist = Math.max(Math.abs(c.q), Math.abs(c.r), Math.abs(c.q + c.r));
    assert.ok(dist <= radius, `radius ${radius}: (${c.q},${c.r}) within radius`);
  }
}
console.log("ok   hexesInRadius: radii 0..3 match 1 + 3r(r+1) unique hexes");

// 4. hexCorners are HEX_SIZE from center and share 2 vertexIds with every neighbor.
const centerIds = new Set(hexCorners(0, 0).map((p) => vertexId(p.x, p.z)));
assert.equal(centerIds.size, 6, "center hex has 6 distinct corners");
for (const p of hexCorners(0, 0)) {
  assert.ok(Math.abs(Math.hypot(p.x, p.z) - HEX_SIZE) < 1e-12, "corner at HEX_SIZE radius");
}
for (const [dq, dr] of AXIAL_DIRS) {
  const shared = hexCorners(dq, dr).filter((p) => centerIds.has(vertexId(p.x, p.z)));
  assert.equal(shared.length, 2, `neighbor (${dq},${dr}) shares 2 corners`);
}
console.log("ok   hexCorners & vertexId: 6 corners at HEX_SIZE, 2 shared per neighbor");

// 5. vertexId rounds to thousandths and edgeId is symmetric.
assert.equal(vertexId(1.2344, -2.5676), "1.234,-2.568", "vertexId rounds to 3 decimal places");
assert.equal(edgeId("1,2", "3,4"), "1,2|3,4");
assert.equal(edgeId("3,4", "1,2"), "1,2|3,4", "edgeId is order-independent");
console.log("ok   vertexId & edgeId: thousandths rounding and symmetric edge keys");

console.log("hex-math-prove: ok");
