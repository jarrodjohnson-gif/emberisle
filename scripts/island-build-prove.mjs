// #3383: the island's buffers are made with less work and come out the same. Node only, no browser and no clock:
// `npm run island-build-prove`. It builds the Jelly boards of real deals (4 and 6 seats) with the game's own code and checks:
//   1. every part (and some made-up hard cases) the board indexes is what a plain weld with text
//      keys (written here) makes of it, byte for byte;
//   2. every baked mesh is what three.js's own vector maths (written here) makes of its sources, byte for byte;
//   3. shapes that are shared are never changed or freed: the same deal gives the same buffers after other boards were built,
//      drawn, rolled and thrown away;
//   4. the work itself, counted: spare shapes, text keys, corner-by-corner vector calls and lattice points per board.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as THREE from "three";

// A canvas that draws nothing: the scenes paint a few small textures, which this proof does not read.
const pen = new Proxy({}, {
  get: (t, k) => t[k] ?? (k === "getImageData" ? (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) : k === "measureText" ? () => ({ width: 10 }) : () => ({ addColorStop() {} })),
  set: (t, k, v) => ((t[k] = v), true),
});
globalThis.document = { createElement: () => ({ width: 1, height: 1, getContext: () => pen, style: {} }) };
globalThis.Path2D ??= class {};

const { createGame, worldOfHex } = await import("../src/lib/game/board.ts");
const { createExpandedGame } = await import("../src/lib/game/expanded.ts");
const { create, indexed } = await import("../src/lib/scene/jelly-board.ts");
const { shoreKit } = await import("../src/lib/scene/hex-jelly.ts");
const { buildShore } = await import("../src/lib/scene/harbor-jelly.ts");

const ok = (name) => console.log(`ok - ${name}`);
const people = (n) => Array.from({ length: n }, (_, i) => ({ name: `P${i}` }));
const deals = [
  ...[1, 2, 3].map((seed) => ({ name: `4 seats, seed ${seed}`, state: createGame({ seed, humans: people(4), bots: 0 }) })),
  ...[1, 2].map((seed) => ({ name: `6 seats, seed ${seed}`, state: createExpandedGame({ seed, humans: people(6), bots: 0 }) })),
];
const boardOf = ({ name, state }) => create(state.hexes.map((h) => ({ id: h.id, terrain: h.terrain, ...worldOfHex(h), y: 0.25 })), name, async () => true, false, () => false);

// The shore's coast and docks, near enough to the renderer's: the outer corners in order round the middle, a dock per harbour.
function shoreOf({ state }) {
  const outer = state.vertices.filter((v) => v.hexes.length < 3).map((v) => {
    const l = Math.hypot(v.x, v.z);
    return { id: v.id, x: v.x, z: v.z, mx: v.x / l, mz: v.z / l, harbor: v.harbor };
  }).sort((a, b) => Math.atan2(a.z, a.x) - Math.atan2(b.z, b.x));
  const docks = outer.flatMap((a, i) => {
    const b = outer[(i + 1) % outer.length];
    return a.harbor && a.harbor === b.harbor ? [{ cx: (a.x + b.x) / 2, cz: (a.z + b.z) / 2, mx: (a.mx + b.mx) / 2, mz: (a.mz + b.mz) / 2, kind: a.harbor, vids: [a.id, b.id] }] : [];
  });
  assert.ok(docks.length >= 9, `the deal has its docks (${docks.length})`);
  return buildShore(outer, docks, 7);
}

// --- 1. the plain weld

const CREASE = Math.cos((50 * Math.PI) / 180);
function plainWeld(geo) {
  const names = Object.keys(geo.attributes).filter((k) => k !== "normal");
  const pos = geo.getAttribute("position");
  const n = pos.count;
  const v = (i) => new THREE.Vector3().fromBufferAttribute(pos, i);
  const faces = [];
  for (let i = 0; i < n; i += 3) {
    const b = v(i + 1);
    faces.push(v(i + 2).sub(b).cross(v(i).sub(b)).normalize().toArray(new Float32Array(3)));
  }
  const key = (l, by) => l.map((x) => `${Math.round(x * by)}`).join();
  const places = new Map();
  const at = Array.from({ length: n }, (_, i) => key([pos.getX(i), pos.getY(i), pos.getZ(i)], 2e5));
  at.forEach((k, i) => (places.get(k) ?? places.set(k, []).get(k)).push(i));
  const nor = new Float32Array(n * 3);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  for (let i = 0; i < n; i++) {
    const own = faces[Math.floor(i / 3)];
    const sum = [0, 0, 0];
    for (const j of places.get(at[i])) {
      const f = faces[Math.floor(j / 3)];
      if (dot(f, own) >= CREASE) f.forEach((x, c) => (sum[c] += x));
    }
    const l = Math.hypot(...sum) || 1;
    sum.forEach((x, c) => (nor[i * 3 + c] = x / l));
  }
  const read = (k, i) => {
    const a = geo.getAttribute(k);
    return Array.from({ length: a.itemSize }, (_, c) => a.getComponent(i, c));
  };
  const seen = new Map();
  const kept = [];
  const index = at.map((k, i) => {
    const full = [k, key([...nor.subarray(i * 3, i * 3 + 3)], 1e3), ...names.filter((x) => x !== "position").map((x) => key(read(x, i), 1e3))].join("|");
    if (!seen.has(full)) seen.set(full, kept.push(i) - 1);
    return seen.get(full);
  });
  const out = { index: kept.length > 65535 ? new Uint32Array(index) : new Uint16Array(index), normal: new Float32Array(kept.flatMap((i) => [...nor.subarray(i * 3, i * 3 + 3)])) };
  for (const k of names) out[k] = new Float32Array(kept.flatMap((i) => read(k, i)));
  return out;
}
// Byte for byte, so 0 and -0 differ.
const bytes = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
const same = (a, b, what) => {
  assert.equal(a.constructor, b.constructor, `${what}: the same kind of array`);
  assert.equal(a.length, b.length, `${what}: the same length`);
  assert.ok(bytes(a).equals(bytes(b)), `${what}: the same bytes`);
};
function checkWeld(geo, what) {
  const out = indexed(geo);
  const plain = plainWeld(geo);
  assert.deepEqual(Object.keys(out.attributes).sort(), Object.keys(plain).filter((k) => k !== "index").sort(), `${what}: the same attributes`);
  same(out.index.array, plain.index, `${what} index`);
  for (const [k, a] of Object.entries(out.attributes)) same(a.array, plain[k], `${what} ${k}`);
  return geo.getAttribute("position").count;
}

// Hard cases made here: triangles on a coarse grid (many corners at a place), nudged to both sides of the rounding steps, with
// -0, far coordinates, and a uv and an aCrack that alone tell some corners apart.
function hardCase(seed, step) {
  let s = seed;
  const r = (n) => (s = (s * 48271) % 2147483647) % n;
  const n = 6000;
  const pos = Float32Array.from({ length: n * 3 }, () => (r(7) - 3) * step + [0, -0, 1e-6, 2.4e-6, 2.6e-6, -2.5e-6][r(6)]);
  for (let i = 0; i < pos.length; i++) if (pos[i] === 0 && r(2)) pos[i] = -0;
  const pick = (k, steps) => new THREE.BufferAttribute(Float32Array.from({ length: n * k }, () => steps[r(steps.length)]), k);
  const g = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(pos, 3));
  return g.setAttribute("color", pick(3, [1, 1, 1, 0.9995])).setAttribute("uv", pick(2, [0, -0, 0.0004, 0.0006])).setAttribute("aCrack", pick(1, [0, 0, 0.5]));
}

// --- 2. the plain bake: walk each baked mesh, taking its hexes' sources in the order the board lists them

const SPECK = 0.006;
const LAST_SAMPLE = 5.2; // jelly-board.ts bakes a source where the last of its SAMPLES left it
function checkBakes(board, what) {
  for (const k of board.kinds) {
    k.tile.env.age = LAST_SAMPLE;
    k.tile.update(LAST_SAMPLE);
    k.tile.group.updateMatrixWorld(true);
  }
  const queues = new Map(board.kinds.map((k) => [k, k.leaves.filter((l) => l.baked)]));
  const kindOf = new Map([...board.byHex.values()].map(({ k, h }) => [h.slot, k]));
  let corners = 0;
  for (const mesh of board.bakes) {
    const at = mesh.geometry.attributes;
    const extra = Object.keys(at).filter((k) => !["position", "normal", "color", "aHex", "aPivot"].includes(k));
    const want = Object.fromEntries(Object.entries(at).map(([k, a]) => [k, new Float32Array(a.array.length)]));
    const index = new mesh.geometry.index.array.constructor(mesh.geometry.index.array.length);
    const pivot = new THREE.Vector3(), W = new THREE.Matrix4(), M = new THREE.Matrix4(), N = new THREE.Matrix3(), v = new THREE.Vector3();
    let v0 = 0, i0 = 0;
    while (i0 < mesh.geometry.drawRange.count) {
      const kind = kindOf.get(at.aHex.getX(v0));
      const leaf = queues.get(kind).shift();
      assert.ok(leaf, `${what}: a source for every baked corner`);
      const g = indexed(leaf.o.geometry);
      g.boundingSphere ?? g.computeBoundingSphere();
      const colour = leaf.o.material.vertexColors ? g.getAttribute("color") : undefined;
      for (const h of kind.hexes)
        for (let j = 0; j < leaf.n; j++) {
          W.copy(h.T).multiply(leaf.at ?? leaf.o.matrixWorld);
          if (leaf.o.isInstancedMesh) {
            leaf.o.getMatrixAt(j, M);
            W.multiply(M);
            if (g.boundingSphere.radius * W.getMaxScaleOnAxis() < SPECK) continue;
          }
          N.getNormalMatrix(W);
          if (leaf.delay && leaf.o.isInstancedMesh) pivot.setFromMatrixPosition(W);
          else if (leaf.delay && leaf.top) pivot.setFromMatrixPosition(M.copy(h.T).multiply(leaf.topAt ?? leaf.top.matrixWorld));
          const delay = leaf.delay && (leaf.o.isInstancedMesh || leaf.top) ? leaf.delay[leaf.o.isInstancedMesh ? j : 0] : -1;
          const pos = g.getAttribute("position");
          for (let k = 0; k < pos.count; k++) {
            const o = v0 + k;
            v.fromBufferAttribute(pos, k).applyMatrix4(W).toArray(want.position, o * 3);
            v.fromBufferAttribute(g.getAttribute("normal"), k).applyMatrix3(N).normalize().toArray(want.normal, o * 3);
            leaf.base[j].toArray().forEach((x, c) => (want.color[o * 3 + c] = x * (colour ? colour.getComponent(k, c) : 1)));
            want.aHex[o] = h.slot;
            want.aPivot.set([pivot.x, pivot.y, pivot.z, delay], o * 4);
            for (const e of extra) for (let c = 0; c < at[e].itemSize; c++) want[e][o * at[e].itemSize + c] = g.getAttribute(e)?.getComponent(k, c) ?? 0;
          }
          for (let k = 0; k < g.index.count; k++) index[i0 + k] = g.index.getX(k) + v0;
          v0 += pos.count;
          i0 += g.index.count;
        }
    }
    for (const [k, a] of Object.entries(at)) same(a.array, want[k], `${what} baked ${k}`);
    same(mesh.geometry.index.array, index, `${what} baked index`);
    corners += v0;
  }
  return corners;
}

// --- 3. every buffer of a group, hashed
function hashOf(...groups) {
  const h = createHash("sha256");
  let n = 0;
  const add = (a) => (n++, h.update(`${a.constructor.name}${a.length}`), h.update(bytes(a)));
  for (const group of groups) {
    group.updateMatrixWorld(true);
    group.traverse((o) => {
      if (!o.geometry) return;
      add(new Float64Array(o.matrixWorld.elements));
      for (const [k, a] of Object.entries(o.geometry.attributes)) h.update(k), add(a.array);
      if (o.geometry.index) add(o.geometry.index.array);
      for (const a of [o.instanceMatrix, o.instanceColor]) if (a) add(a.array);
      if (o.isBatchedMesh) for (const t of [o._matricesTexture, o._colorsTexture]) if (t) add(t.image.data);
    });
  }
  return { hash: h.digest("hex").slice(0, 16), n };
}

// --- 4. the counters. A geometry class writes its name to `type` as it is made, and that is where shapes are counted.
const made = new Map();
const shapes = [];
Object.defineProperty(THREE.BufferGeometry.prototype, "type", {
  get() { return this._type; },
  set(t) { this._type = t; made.set(t, (made.get(t) ?? 0) + 1); if (t !== "BufferGeometry") shapes.push(this); },
});
const work = { keys: 0, vectors: 0, angles: 0 };
const { set } = Map.prototype;
Map.prototype.set = function (k, v) { if (typeof k === "string" && k.includes(",")) work.keys++; return set.call(this, k, v); };
const { applyMatrix3 } = THREE.Vector3.prototype;
THREE.Vector3.prototype.applyMatrix3 = function (m) { work.vectors++; return applyMatrix3.call(this, m); };
const { atan2 } = Math;
Math.atan2 = (y, x) => (work.angles++, atan2(y, x));
const counted = async (f) => {
  made.clear();
  Object.assign(work, { keys: 0, vectors: 0, angles: 0 });
  const r = await f();
  return [r, { cylinders: (made.get("CylinderGeometry") ?? 0) - (made.get("ConeGeometry") ?? 0), // a cone is made as a cylinder first
    balls: made.get("IcosahedronGeometry") ?? 0, ...work }];
};

// Build a deal's board and shore, let `look` read them, play them a little, then throw them away.
async function game(d, look) {
  const [board, bw] = await counted(() => boardOf(d));
  const [shore, sw] = await counted(() => shoreOf(d));
  const made = { hash: hashOf(board.group, shore.group), work: Object.fromEntries(Object.keys(bw).map((k) => [k, bw[k] + (k === "vectors" ? 0 : sw[k])])) };
  look?.(board);
  board.update(1.7);
  board.roll(d.state.hexes.slice(0, 5).map((h) => h.id));
  board.update(2.3);
  shore.update(2.3);
  board.dispose();
  shore.dispose();
  return made;
}

for (const [seed, step] of [[1, 0.1], [2, 0.1], [3, 3], [4, 2 ** 26]]) checkWeld(hardCase(seed, step), `hard case ${seed}`); // 2 ** 26: whole numbers past 32 bits
ok("4 made-up shapes with -0, rounding steps, far corners and near-equal attributes weld as the plain weld does");

let parts = 0, corners = 0, baked = 0;
const first = [];
for (const d of deals)
  first.push(await game(d, (board) => {
    const seen = new Set();
    for (const k of board.kinds)
      k.tile.group.traverse((o) => {
        if (!o.isMesh || o.geometry.index || seen.has(o.geometry)) return;
        seen.add(o.geometry);
        corners += checkWeld(o.geometry, `${d.name} ${k.kind} part ${seen.size}`);
      });
    parts += seen.size;
    baked += checkBakes(board, d.name);
  }));
assert.ok(parts > 500 && corners > 5e5 && baked > 2e6, `real boards were read: ${parts} parts, ${corners} corners, ${baked} baked`);
ok(`${parts} parts (${corners} corners) of ${deals.length} deals weld as the plain text-key weld does, byte for byte`);
ok(`${baked} baked corners are what three.js's own vector maths makes of their sources, byte for byte`);

// The shapes in use that the kit hands out again for the same numbers: the shared ones. The loops above have used them all.
const kit = shoreKit();
const shared = [...new Set(shapes)].filter((g) => {
  const p = g.parameters;
  return g.type === "CylinderGeometry" ? p.height === 1 && kit.cyl(p.radiusTop, p.radiusBottom, p.radialSegments) === g : g.type === "SphereGeometry" && kit.sphere(p.widthSegments) === g;
});
assert.ok(shared.length > 40, `the shared shapes were found: ${shared.length}`);
let freed = 0;
const shape = (g) => createHash("sha256").update(Buffer.concat([...Object.values(g.attributes), g.index].map((a) => bytes(a.array)))).digest("hex");
const before = shared.map((g) => (g.addEventListener("dispose", () => freed++), shape(g)));
for (const g of shared) {
  const { radiusTop, radiusBottom, radialSegments, widthSegments, heightSegments } = g.parameters;
  const fresh = g.type === "CylinderGeometry" ? new THREE.CylinderGeometry(radiusTop, radiusBottom, 1, radialSegments) : new THREE.SphereGeometry(1, widthSegments, heightSegments);
  assert.equal(shape(g), shape(fresh), `the shared ${g.type} ${JSON.stringify(g.parameters)} is still as it was made`);
}
const again = [];
for (const d of deals) again.push(await game(d));
again.forEach((g, i) => assert.deepEqual(g.hash, first[i].hash, `${deals[i].name}: the same buffers the second time`));
shared.forEach((g, i) => assert.equal(shape(g), before[i], `the shared ${g.type} ${JSON.stringify(g.parameters)} is unchanged`));
assert.equal(freed, 0, "no board frees a shared shape");
ok(`${shared.length} shared shapes are unchanged after ${deals.length * 2} boards, and each deal makes the same buffers again: ${first.map((f) => f.hash.hash).join(" ")}`);

// Before #3383 each of these made at least 1,400 cylinders, 770 balls, 109,000 text keys, 668,000 vector calls and 235,000 angles.
const LIMITS = { cylinders: 60, balls: 60, keys: 2000, vectors: 300_000, angles: 60_000 };
first.slice(1).concat(again).forEach(({ work }) => {
  for (const [k, most] of Object.entries(LIMITS)) assert.ok(work[k] <= most, `a board after the first makes ${work[k]} ${k}, at most ${most}`);
});
ok(`work per board after the first: ${JSON.stringify(first.at(-1).work)}, at most ${JSON.stringify(LIMITS)}`);
console.log("island-build-prove: PASS");
