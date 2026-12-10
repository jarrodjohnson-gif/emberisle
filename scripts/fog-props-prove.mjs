// #2126: a fog reveal leaves the props on every other hex where they were. Node only, no browser:
// `node scripts/fog-props-prove.mjs` (vite loads the TypeScript).
// A fog table is built with some hexes veiled, then again with one of them revealed, through the same boundary the renderer
// uses (land-seed.ts for the seed, each look's `create`). The land key changes on a reveal (the renderer must redraw), the seed
// must not. For both looks, the props within each unchanged hex are compared before and after: every vertex, by hex.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as THREE from "three";
import { createServer } from "vite";

// Jelly paints small canvases (glow sprites) for its textures; a canvas that draws nothing stands in, as node has none.
const ctx = new Proxy(function () {}, { get: (_, k) => (k === "createLinearGradient" || k === "createRadialGradient" ? () => ({ addColorStop() {} }) : k === "measureText" ? () => ({ width: 1 }) : ctx), apply: () => ctx, set: () => true });
globalThis.document ??= { createElement: () => ({ width: 1, height: 1, style: {}, getContext: () => ctx, addEventListener() {}, removeEventListener() {} }) };

const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "error" });
const load = (p) => vite.ssrLoadModule(p);
const { createGame, worldOfHex } = await load("/src/lib/game/board.ts");
const { landSeed, dealSeeder } = await load("/src/lib/scene/land-seed.ts");
const { create: classic } = await load("/src/lib/scene/classic-board.ts");
const { create: jelly } = await load("/src/lib/scene/jelly-board.ts");

const ok = (name) => console.log(`ok - ${name}`);
const game = createGame({ humans: [{ name: "A" }, { name: "B" }], bots: 0, seed: 7, wayfarerMode: "on", numberTokens: "official" });
const centre = game.hexes.find((h) => h.terrain !== "waste");
// Veil every hex but those near the middle (no ore among them, so ore is the new kind); then reveal one more, of a kind some revealed hex already has (the jelly deal's hard case).
const dist = (h) => Math.hypot(h.q, h.r);
const veiledAt = (reveal) => {
  const open = new Set(game.hexes.filter((h) => dist(h) <= 1.5 && h.terrain !== "ore").map((h) => h.id));
  for (const id of reveal) open.add(id);
  return { hexes: game.hexes.map((h) => ({ ...h, ...(open.has(h.id) ? {} : { veiled: true, terrain: "waste", pip: undefined }) })), vertices: game.vertices };
};
const revealed0 = veiledAt([]);
const kinds0 = new Set(revealed0.hexes.filter((h) => !h.veiled).map((h) => h.terrain));
const target = game.hexes.find((h) => dist(h) > 1.5 && kinds0.has(h.terrain) && h.terrain !== "waste");
const another = game.hexes.find((h) => h.terrain === "ore");
assert.ok(target && another, "fixture has a reveal of a known kind and of a new kind");

const landKey = (s) => s.hexes.map((h) => `${h.id}:${h.veiled ? "fog" : h.terrain}:${h.pip ?? ""}`).join(",");
const hexesOf = (s) => s.hexes.map((h) => Object.freeze({ id: h.id, terrain: h.terrain, q: h.q, r: h.r, ...worldOfHex(h), y: 0, ...(h.veiled && { veiled: true }) }));
const pause = async () => true;

// Every vertex of what the look drew apart from the ground, rounded, grouped by the hex it stands nearest.
function propsByHex(look, hexes) {
  const out = new Map(hexes.filter((h) => !h.veiled).map((h) => [h.id, []]));
  look.group.updateWorldMatrix(true, true);
  const v = new THREE.Vector3(), m = new THREE.Matrix4();
  look.group.traverse((o) => {
    if (!o.isMesh || o.name.startsWith("classic-hex-")) return;
    const pos = o.geometry.getAttribute("position");
    const n = o.isInstancedMesh ? o.count : 1;
    for (let k = 0; k < n; k++) {
      m.copy(o.matrixWorld);
      if (o.isInstancedMesh) { const im = new THREE.Matrix4(); o.getMatrixAt(k, im); m.multiply(im); }
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(m);
        let best = null, bd = Infinity;
        for (const h of hexes) { const d = (h.x - v.x) ** 2 + (h.z - v.z) ** 2; if (d < bd) { bd = d; best = h; } }
        if (best && out.has(best.id)) out.get(best.id).push(`${v.x.toFixed(3)},${v.y.toFixed(3)},${v.z.toFixed(3)}`);
      }
    }
  });
  for (const [id, a] of out) out.set(id, `${a.length} verts ${createHash("sha1").update(a.sort().join("|")).digest("hex").slice(0, 12)}`);
  return out;
}
// Jelly stands one tile per kind and turns it on each hex, so its props on a hex are the kind's tile (by its seed) and the hex's matrix.
const jellyOf = (look) => new Map((look.kinds ?? []).flatMap((k) => k.hexes.map((h) => [h.id, `${k.kind} tile ${k.tile.layout.seed} at ${[...h.T.elements].map((e) => e.toFixed(4)).join(",")}`])));

// Two different deals seed differently (the docks are dealt anew each game), and a deal's seed is the same fogged or not.
{
  const seeds = new Set();
  for (let seed = 1; seed <= 100; seed++) {
    const g = createGame({ humans: [{ name: "A" }, { name: "B" }], bots: 0, seed, wayfarerMode: "on", numberTokens: "official" });
    seeds.add(landSeed(g));
  }
  assert.ok(seeds.size >= 50, `100 deals give ${seeds.size} different land seeds (want at least 50)`);
  ok(`100 different deals give ${seeds.size} different land seeds`);
}

const before = veiledAt([]);
for (const [label, reveal] of [["a hex of a kind already on the board", [target.id]], ["a hex of a new kind", [another.id]]]) {
  const after = veiledAt(reveal);
  assert.notEqual(landKey(before), landKey(after), "a reveal changes the land key");
  assert.equal(landSeed(before), landSeed(after), "a reveal leaves the land seed alone");
  ok(`${label}: the land key changes, the seed holds`);
  const [hb, ha] = [hexesOf(before), hexesOf(after)];
  for (const [name, make] of [["classic", classic], ["jelly", jelly]]) {
    const a = await make(hb, landSeed(before), pause, false, () => false);
    const b = await make(ha, landSeed(after), pause, false, () => false);
    const [pa, pb] = name === "jelly" ? [jellyOf(a), jellyOf(b)] : [propsByHex(a, hb), propsByHex(b, ha)];
    let same = 0;
    for (const [id, sig] of pa) if (id !== reveal[0]) { assert.equal(pb.get(id), sig, `${name}: props on ${id} stayed put after revealing ${reveal[0]}`); same++; }
    assert.ok(pb.has(reveal[0]) && pb.get(reveal[0]) !== "0 verts da39a3ee5e6b", `${name}: the revealed hex gets props`);
    ok(`${label}: ${name} props on ${same} unchanged hexes stayed put, the revealed hex got its own`);
    a.dispose(); b.dispose();
  }
}

// The renderer's seed: a fog table holds one seed through every reveal, the last one included; a table with no fog keeps its land key.
{
  const seeder = dealSeeder();
  const open = { hexes: game.hexes, vertices: game.vertices }; // nothing veiled
  assert.equal(seeder(open, landKey(open)), landKey(open), "a table with no fog seeds from its land key, as before fog");
  const seeds = new Set(), s0 = dealSeeder();
  const steps = game.hexes.filter((h) => !veiledAt([]).hexes.find((x) => x.id === h.id && !x.veiled)).map((h) => h.id);
  for (let i = 0; i <= steps.length; i++) { const st = veiledAt(steps.slice(0, i)); seeds.add(s0(st, landKey(st))); }
  assert.equal(seeds.size, 1, `every reveal, down to the last veil, keeps one seed (got ${seeds.size})`);
  ok("a fog table keeps one seed through every reveal to the last; a table with no fog keeps its land key");
}

await vite.close();
