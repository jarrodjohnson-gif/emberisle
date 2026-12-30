// #3048: the board rebuilds every piece on every move, so each different piece is shaped once and its meshes share the shape.
// Shaping them anew took about two thirds of the page's time in a bot game.
// 1. Two pieces of one kind and seat share a shape; another kind or another seat does not.
// 2. Every edge of a classic board gives one path shape per seat, 1.008 long or as near as rounding allows.
// 3. A shape the board disposed still has its points, and the next piece uses it again.
// Run: npm run piece-shapes-prove
import assert from "node:assert/strict";
const { makeJellyOutpost, makeJellyPath, makeJellyStronghold } = await import("../src/lib/scene/pieces-jelly.ts");
const { createGame } = await import("../src/lib/game/board.ts");

const RED = "#d94f4f", BLUE = "#4f7fd9";
for (const [name, make] of [["outpost", makeJellyOutpost], ["stronghold", makeJellyStronghold], ["path", (seat) => makeJellyPath(seat, 1.008)]]) {
  const [a, b, other] = [make(RED), make(RED), make(BLUE)];
  assert.notEqual(a, b, `${name}: each piece is its own mesh`);
  assert.equal(a.geometry, b.geometry, `${name}: one shape per seat`);
  assert.notDeepEqual(a.geometry.attributes.color.array, other.geometry.attributes.color.array, `${name}: another seat keeps its own colour`);
  assert.deepEqual(a.geometry.attributes.position.array, other.geometry.attributes.position.array, `${name}: every seat has the same form`);
  const points = a.geometry.attributes.position.count;
  a.geometry.dispose();
  const again = make(RED).geometry;
  assert.equal(again, a.geometry, `${name}: a disposed shape is used again`);
  assert.equal(again.attributes.position.count, points, `${name}: with all its points`);
  console.log(`ok   ${name}: one shape per seat, ${points} points, reused after the board disposes it`);
}
assert.equal(new Set([makeJellyOutpost(RED), makeJellyStronghold(RED), makeJellyPath(RED, 1.008)].map((m) => m.geometry)).size, 3, "each kind has its own shape");

const { edges, vertices } = createGame({ humans: [{ name: "Ember" }], bots: 3, seed: 7 });
const at = new Map(vertices.map((v) => [v.id, v]));
const lengths = edges.map((e) => Math.hypot(at.get(e.vb).x - at.get(e.va).x, at.get(e.vb).z - at.get(e.va).z) * 0.9);
const paths = lengths.map((l) => makeJellyPath(RED, l).geometry);
assert.equal(new Set(paths).size, 1, `${edges.length} edges share one path shape`);
assert.ok(lengths.every((l) => Math.abs(l - lengths[0]) < 1e-6), "the edges differ by rounding only");
assert.notEqual(makeJellyPath(RED, 1.2).geometry, paths[0], "a path of another length is another shape");
console.log(`ok   ${edges.length} edges of a classic board share one path shape`);
console.log("piece-shapes-prove: all passed");
