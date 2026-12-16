// #2320: Proof for awardPlan (src/lib/scene/award-markers.ts), in Node, no browser.
// Proves:
// 1. A holder with a single line of exactly MAX_STRIPS (15) paths gets a banner: one seg per witness edge, consecutive corners.
// 2. A 16th path of the holder's, anywhere, leaves the banner off (road null).
// 3. A longestRoad id that is not in players draws no banner (no colour).
// 4. The army flag sits on the smallest-id stronghold in raw string order; outposts only draws no flag.
// 5. Neither award held: { road: null, army: null }.
// Run: npm run award-plan-prove
import assert from "node:assert/strict";
import { createGame } from "../src/lib/game/board.ts";
import { roadWitness } from "../src/lib/game/rules.ts";
import { awardPlan, MAX_STRIPS } from "../src/lib/scene/award-markers.ts";

assert.equal(MAX_STRIPS, 15, "MAX_STRIPS is 15");

// A fresh island with the placed pieces cleared, so each case builds its own.
function fresh() {
  const g = createGame({ seed: 42, humans: [{ name: "Ember" }], bots: 3 });
  for (const e of g.edges) e.path = null;
  for (const v of g.vertices) v.building = null;
  g.longestRoad = null;
  g.largestArmy = null;
  return g;
}

// A simple line of n edges (no corner twice), found by depth-first search from the first corner that has one.
function line(g, n) {
  const at = (v) => g.edges.filter((e) => e.va === v || e.vb === v);
  for (const s of g.vertices) {
    const path = [];
    const seen = new Set([s.id]);
    const go = (v) => {
      if (path.length === n) return true;
      for (const e of at(v)) {
        const w = e.va === v ? e.vb : e.va;
        if (seen.has(w)) continue;
        seen.add(w);
        path.push(e);
        if (go(w)) return true;
        path.pop();
        seen.delete(w);
      }
      return false;
    };
    if (go(s.id)) return path;
  }
  throw new Error(`no line of ${n} edges on the board`);
}

// --- 1. exactly 15 paths ---
{
  const g = fresh();
  const edges = line(g, MAX_STRIPS);
  for (const e of edges) e.path = "p0";
  g.longestRoad = "p0";
  assert.equal(g.edges.filter((e) => e.path === "p0").length, 15, "p0 has 15 paths");
  const w = roadWitness(g, "p0");
  const plan = awardPlan(g);
  assert.ok(plan.road, "15 paths: banner drawn");
  assert.equal(plan.road.color, g.players.find((p) => p.id === "p0").color, "banner takes p0's colour");
  assert.equal(plan.road.segs.length, w.edgeIds.length, "one seg per witness edge");
  assert.ok(w.edgeIds.length > 0, "witness is not empty");
  plan.road.segs.forEach((s, i) => {
    assert.equal(s.id, w.edgeIds[i], `seg ${i} is witness edge ${i}`);
    assert.equal(s.from, w.vertexIds[i], `seg ${i} from`);
    assert.equal(s.to, w.vertexIds[i + 1], `seg ${i} to`);
  });
  assert.equal(plan.army, null, "no army held");
  console.log("ok   1. exactly 15 paths: banner has one seg per witness edge, from/to consecutive");
}

// --- 2. a 16th path ---
{
  const g = fresh();
  for (const e of line(g, MAX_STRIPS)) e.path = "p0";
  g.longestRoad = "p0";
  const spare = g.edges.find((e) => e.path === null);
  assert.ok(spare, "a free edge exists");
  spare.path = "p0";
  assert.equal(g.edges.filter((e) => e.path === "p0").length, 16, "p0 has 16 paths");
  assert.equal(awardPlan(g).road, null, "16 paths: no banner");
  console.log("ok   2. a 16th path: road is null");
}

// --- 3. longestRoad names a player not in players ---
{
  const g = fresh();
  for (const e of line(g, 5)) e.path = "ghost";
  g.longestRoad = "ghost";
  assert.ok(!g.players.some((p) => p.id === "ghost"), "ghost is not a player");
  assert.equal(awardPlan(g).road, null, "unknown holder: no banner");
  console.log("ok   3. unknown longestRoad id: road is null");
}

// --- 4. largest army anchor ---
{
  const g = fresh();
  const ids = g.vertices.map((v) => v.id);
  const sorted = [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  // Place on the raw-order smallest and largest ids plus a middle one, so list order and numeric order cannot fake it.
  const picks = [sorted[sorted.length - 1], sorted[0], sorted[Math.floor(sorted.length / 2)]];
  g.largestArmy = "p0";
  g.vertices.find((v) => v.id === picks[0]).building = { playerId: "p0", kind: "stronghold" };
  g.vertices.find((v) => v.id === picks[2]).building = { playerId: "p0", kind: "stronghold" };
  g.vertices.find((v) => v.id === picks[1]).building = { playerId: "p0", kind: "stronghold" };
  const plan = awardPlan(g);
  assert.ok(plan.army, "stronghold holder: flag drawn");
  assert.equal(plan.army.vertex, sorted[0], "flag on the smaller id in raw string order");
  assert.equal(plan.army.color, g.players.find((p) => p.id === "p0").color, "flag takes p0's colour");
  const h = fresh();
  h.largestArmy = "p0";
  h.vertices[0].building = { playerId: "p0", kind: "outpost" };
  h.vertices[1].building = { playerId: "p0", kind: "outpost" };
  assert.equal(awardPlan(h).army, null, "outposts only: no flag");
  console.log("ok   4. army flag on smallest raw-order stronghold id; outposts only: army is null");
}

// --- 5. no award held ---
{
  const g = fresh();
  for (const e of line(g, 5)) e.path = "p0";
  g.vertices[0].building = { playerId: "p0", kind: "stronghold" };
  assert.deepEqual(awardPlan(g), { road: null, army: null }, "no holder: nothing");
  console.log("ok   5. neither award held: { road: null, army: null }");
}

console.log("award-plan-prove: ok");
