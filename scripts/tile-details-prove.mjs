// #3205: the small things on the board's tiles, built and run without a browser over many seeds.
// - Nothing a player cannot see is drawn: no see-through mesh is left showing at opacity 0 (the roll's snow on the ore, a
//   ripple between two leaps). The night windows are left out: they write depth, so they still shape the picture by day.
// - The goat stands on its ledge on at least 9 of 10 ore tiles: inside the edge, off the token, touching nothing else.
// - No crow on the grain is past the tile's edge, wherever it wanders.
// - The cat on a pier sits on top of the goods, in the open, for every kind of dock.
// Run: npm run tile-details-prove
import * as THREE from "three";
import { createServer } from "vite";

const SEEDS = 40;
// The board's own sample times (jelly-board.ts), then a stretch of a game.
const TIMES = [0.37, 1.91, 3.53, 5.2, 8, 13.1, 21.7, 60.4];
const KINDS = ["timber", "wool", "grain", "clay", "ore", "waste"];
// The tile's edge (from its centre to an edge's middle) and the token's clear ring (tokens-prove).
const EDGE = (1.12 * Math.sqrt(3)) / 2;
const TOKEN = 0.31;
const outTo = (x, z) => Math.max(Math.abs(x), Math.abs(0.5 * x + (Math.sqrt(3) / 2) * z), Math.abs(0.5 * x - (Math.sqrt(3) / 2) * z));
const report = (ok, text) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${text}`);
  if (!ok) process.exitCode = 1;
};

// The halos, the sails and the docks' marks are drawn on small canvases; nothing here looks at them.
const paint = new Proxy({}, { get: (t, k) => t[k] ?? (() => ({ addColorStop() {}, width: 1 })), set: () => true });
globalThis.document = { createElement: () => ({ getContext: () => paint }) };

globalThis.Path2D = class {};

const vite = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", logLevel: "error" });
try {
  const { buildTile, setBoardDetail } = await vite.ssrLoadModule("/src/lib/scene/hex-jelly.ts");
  setBoardDetail(true);

  const shownIn = (o, root) => {
    for (let p = o; p && p !== root; p = p.parent) if (!p.visible) return false;
    return true;
  };
  for (const kind of KINDS) {
    let faded = 0, tiles = 0, worst = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      // Few rings: the ground's own mesh is not looked at.
      const tile = buildTile(kind, seed, 4, true);
      const meshes = [];
      tile.group.traverse((o) => o.isMesh && o.material.transparent && !o.material.depthWrite && meshes.push(o));
      const bad = new Set();
      for (const t of TIMES) {
        tile.env.age = t;
        tile.update(t);
        tile.group.updateMatrixWorld(true);
        for (const o of meshes) {
          if (o.material.opacity !== 0 || !shownIn(o, tile.group)) continue;
          bad.add(o);
          o.geometry.computeBoundingSphere();
          worst = Math.max(worst, o.geometry.boundingSphere.radius * o.matrixWorld.getMaxScaleOnAxis());
        }
      }
      for (const o of bad) {
        faded += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3;
      }
      if (bad.size) tiles++;
    }
    console.log(`${tiles ? "FAIL" : "ok  "} ${kind}: ${tiles} of ${SEEDS} tiles draw something at opacity 0 (${faded / SEEDS} triangles a tile, radius up to ${worst.toFixed(2)})`);
    if (tiles) process.exitCode = 1;
  }

  const all = (root, ref) => {
    const out = [];
    root.traverse((o) => o.userData.ref === ref && out.push(o));
    return out;
  };
  // Every corner of a thing, in the tile.
  const corners = (root) => {
    const out = [];
    root.traverse((o) => {
      if (!o.isMesh) return;
      const at = o.geometry.attributes.position;
      for (let i = 0; i < at.count; i++) out.push(new THREE.Vector3().fromBufferAttribute(at, i).applyMatrix4(o.matrixWorld));
    });
    return out;
  };

  {
    let goats = 0;
    const bad = [];
    for (let seed = 1; seed <= SEEDS; seed++) {
      const { group, update } = buildTile("ore", seed, 4, true);
      update(0);
      group.updateMatrixWorld(true);
      const [goat] = all(group, "goat");
      if (!goat) continue;
      goats++;
      const pts = corners(goat);
      const box = new THREE.Box3().setFromPoints(pts);
      if (pts.some((p) => outTo(p.x, p.z) > EDGE)) bad.push(`${seed}: past the edge`);
      if (pts.some((p) => Math.hypot(p.x, p.z) < TOKEN)) bad.push(`${seed}: on the token`);
      // Its feet are on the ledge.
      const under = new THREE.Raycaster(new THREE.Vector3(goat.position.x, goat.position.y + 0.005, goat.position.z), new THREE.Vector3(0, -1, 0)).intersectObjects(all(group, "goat-ledge"))[0];
      if (!under || under.distance > 0.01) bad.push(`${seed}: not on its ledge`);
      // The pines, the miner, the cabin and the rest: none of their boxes meets the goat's.
      const props = goat.parent;
      const hit = new THREE.Box3();
      const m = new THREE.Matrix4();
      for (const o of props.children) {
        if (o === goat || !o.visible || o.isSprite || ["goat-ledge", "peaks", "eagle", "climber"].includes(o.userData.ref)) continue;
        if (o.isInstancedMesh) {
          o.geometry.computeBoundingBox();
          for (let i = 0; i < o.count; i++) if (hit.copy(o.geometry.boundingBox).applyMatrix4((o.getMatrixAt(i, m), m)).intersectsBox(box)) bad.push(`${seed}: into one of ${o.count} instances`);
        } else o.traverse((c) => {
          if (c.isMesh && c.visible && c.geometry.attributes.position.count < 3000 && corners(c).some((p) => box.containsPoint(p))) bad.push(`${seed}: into ${o.userData.ref ?? o.type}`);
        });
      }
    }
    report(goats >= SEEDS * 0.9 && !bad.length, `goat: on ${goats} of ${SEEDS} ore tiles${bad.length ? `; ${bad.slice(0, 5).join("; ")}` : ", each on its ledge, inside the edge, off the token and clear of the rest"}`);
  }

  {
    let past = 0, tiles = 0, far = 0, near = Infinity;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const { group, update } = buildTile("grain", seed, 4, true);
      const crows = all(group, "crow");
      const off = new Set();
      for (let t = 0; t < 60; t += 1.7) {
        update(t);
        for (const { position: p } of crows) {
          far = Math.max(far, outTo(p.x, p.z));
          near = Math.min(near, Math.hypot(p.x, p.z));
          if (outTo(p.x, p.z) > EDGE - 0.03) off.add(p);
        }
      }
      if (crows.length !== 3) report(false, `grain ${seed}: ${crows.length} crows`);
      past += off.size;
      if (off.size) tiles++;
    }
    report(!past && near > TOKEN + 0.03, `crows: ${past} of ${SEEDS * 3} reach past the edge, on ${tiles} of ${SEEDS} tiles (furthest ${far.toFixed(2)}, the edge at ${EDGE.toFixed(2)}; nearest the centre ${near.toFixed(2)})`);
  }

  {
    const { createGame } = await vite.ssrLoadModule("/src/lib/game/board.ts");
    const { buildShore } = await vite.ssrLoadModule("/src/lib/scene/harbor-jelly.ts");
    const cats = new Map();
    const bad = [];
    for (let seed = 1; seed <= SEEDS; seed++) {
      const { vertices } = createGame({ seed, numberTokens: "official", humans: [{ name: "Ember" }, { name: "Tide" }, { name: "Dune" }], bots: 0 });
      // The coast: the corners with fewer than three hexes, in order round the island, each with its outward direction.
      const ring = vertices.filter((v) => v.hexes.length < 3).sort((a, b) => Math.atan2(a.z, a.x) - Math.atan2(b.z, b.x));
      if (ring.length !== 30) throw new Error(`a coast of ${ring.length} corners`);
      const out = (a, b) => {
        const l = Math.hypot(b.x - a.x, b.z - a.z);
        return { x: (b.z - a.z) / l, z: -(b.x - a.x) / l };
      };
      const coast = ring.map((v, i) => {
        const [p, q] = [out(ring[(i + 29) % 30], v), out(v, ring[(i + 1) % 30])];
        const l = Math.hypot(p.x + q.x, p.z + q.z);
        return { id: v.id, x: v.x, z: v.z, mx: (p.x + q.x) / l, mz: (p.z + q.z) / l };
      });
      const docks = coast.flatMap((a, i) => {
        const j = (i + 1) % 30;
        const b = coast[j];
        if (!ring[i].harbor || ring[i].harbor !== ring[j].harbor) return [];
        const o = out(a, b);
        return [{ cx: (a.x + b.x) / 2, cz: (a.z + b.z) / 2, mx: o.x, mz: o.z, kind: ring[i].harbor, vids: [a.id, b.id] }];
      });
      const { group } = buildShore(coast, docks, seed);
      group.updateMatrixWorld(true);
      const pier = group.getObjectByName("harbors");
      pier.material.side = THREE.DoubleSide;
      const piles = group.userData.goodsPiles.map((p) => ({ ...p, inverse: new THREE.Matrix4().fromArray(p.frame).invert() }));
      // The cat is the one ginger mesh of its size.
      group.traverse((cat) => {
        if (cat.name !== "cat" && !(cat.isMesh && cat.parent === group && cat.geometry.attributes.color && new THREE.Color().fromBufferAttribute(cat.geometry.attributes.color, 0).getHexString() === "e0913e")) return;
        const pile = piles.map((p) => ({ p, at: cat.position.clone().applyMatrix4(p.inverse) })).sort((a, b) => Math.hypot(a.at.x, a.at.z) - Math.hypot(b.at.x, b.at.z))[0];
        const { min, max, kind } = pile.p;
        cats.set(kind, (cats.get(kind) ?? 0) + 1);
        const [x, , z] = pile.at;
        if (x < min[0] || x > max[0] || z < min[2] || z > max[2]) bad.push(`${kind} ${seed}: off the goods`);
        // From straight above, each corner of the cat's upper side is in the open.
        const pts = corners(cat).filter((p) => p.y > cat.position.y + 0.012);
        const covered = pts.filter((p) => new THREE.Raycaster(new THREE.Vector3(p.x, 2, p.z), new THREE.Vector3(0, -1, 0)).intersectObject(pier)[0]?.point.y > p.y);
        if (covered.length) bad.push(`${kind} ${seed}: ${Math.round((100 * covered.length) / pts.length)}% of the cat is under the goods`);
        const below = new THREE.Raycaster(new THREE.Vector3(cat.position.x, 2, cat.position.z), new THREE.Vector3(0, -1, 0)).intersectObject(pier)[0];
        if (!below || cat.position.y - below.point.y > 0.01) bad.push(`${kind} ${seed}: the cat floats`);
      });
    }
    const n = [...cats.values()].reduce((a, b) => a + b, 0);
    report(cats.size === 6 && !bad.length, `cat: ${n} cats on ${cats.size} of 6 kinds of dock, ${new Set(bad.map((b) => b.split(":")[0])).size} not in the open on top of the goods${bad.length ? `; ${bad.slice(0, 4).join("; ")}` : ""}`);
  }
} finally {
  await vite.close();
}
console.log(process.exitCode ? "tile-details-prove FAILED" : "tile-details-prove ok");
