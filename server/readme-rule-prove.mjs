// README Rule set, Points: a tie for the longest path with nobody holding it yet
// stays unawarded until one trail is strictly longer. updateLongest in src/lib/game/rules.ts.
// Run: node --import ./server/register.mjs server/readme-rule-prove.mjs
import { createGame } from "../src/lib/game/board.ts";
import { applyAction, publicVP, roadLength } from "../src/lib/game/rules.ts";

function fail(why, extra) {
  console.log("FAIL", why, extra ?? "");
  process.exit(1);
}

const edgesAt = (g, v) => g.edges.filter((e) => e.va === v || e.vb === v);
const far = (e, v) => (e.va === v ? e.vb : e.va);

// A simple trail of k segments that does not visit a corner twice or enter `avoid`.
function line(g, k, avoid = new Set()) {
  for (const start of g.vertices) {
    const path = [];
    const seen = new Set([start.id]);
    const go = (v) => {
      if (path.length === k) return true;
      for (const e of edgesAt(g, v)) {
        const n = far(e, v);
        if (seen.has(n) || avoid.has(n)) continue;
        seen.add(n);
        path.push(e);
        if (go(n)) return true;
        path.pop();
        seen.delete(n);
      }
      return false;
    };
    if (avoid.has(start.id) || !go(start.id)) continue;
    const corners = [start.id];
    for (const e of path) corners.push(far(e, corners[corners.length - 1]));
    return { edges: path, corners };
  }
  fail(`no line of ${k}`);
}

const own = (g, edges, pid) => edges.forEach((e) => (g.edges.find((x) => x.id === e.id).path = pid));

function build(g, pid, edgeId) {
  g.current = pid;
  g.phase = "main";
  Object.assign(g.players.find((p) => p.id === pid).resources, { timber: 1, clay: 1, wool: 0, grain: 0, ore: 0 });
  const r = applyAction(g, pid, { type: "buildPath", edgeId });
  if (r.error) fail(`build ${pid} ${edgeId}`, r.error);
  return r.state;
}

const g0 = createGame({ humans: [{ name: "A" }, { name: "B" }, { name: "C" }], bots: 0, seed: 9 });
g0.phase = "main";
g0.current = "p0";
g0.longestRoad = null;

const a = line(g0, 6);
const near = new Set(a.corners.flatMap((c) => [c, ...edgesAt(g0, c).map((e) => far(e, c))]));
const b = line(g0, 5, near);
own(g0, a.edges.slice(0, 5), "p0");
own(g0, b.edges.slice(0, 4), "p1");

if (roadLength(g0, "p0") !== 5 || roadLength(g0, "p1") !== 4 || g0.longestRoad !== null) {
  fail("before the tying segment", { a: roadLength(g0, "p0"), b: roadLength(g0, "p1"), award: g0.longestRoad });
}

let g = build(g0, "p1", b.edges[4].id);
const tied =
  roadLength(g, "p0") === 5 &&
  roadLength(g, "p1") === 5 &&
  g.longestRoad === null &&
  publicVP(g, "p0") === 0 &&
  publicVP(g, "p1") === 0 &&
  !g.log.some((l) => l.includes("longest path"));
if (!tied) {
  fail("tie with nobody holding it", { a: roadLength(g, "p0"), b: roadLength(g, "p1"), award: g.longestRoad, vp: [publicVP(g, "p0"), publicVP(g, "p1")], log: g.log.slice(-3) });
}

g = build(g, "p0", a.edges[5].id);
const taken =
  roadLength(g, "p0") === 6 &&
  roadLength(g, "p1") === 5 &&
  g.longestRoad === "p0" &&
  publicVP(g, "p0") === 2 &&
  publicVP(g, "p1") === 0 &&
  g.log.some((l) => l === "A holds the longest path.");
if (!taken) {
  fail("strictly longer takes it", { a: roadLength(g, "p0"), b: roadLength(g, "p1"), award: g.longestRoad, vp: [publicVP(g, "p0"), publicVP(g, "p1")], log: g.log.slice(-4) });
}

console.log("README if two players tie for it and nobody holds it yet, nobody gets it until one is strictly longer: ok");
