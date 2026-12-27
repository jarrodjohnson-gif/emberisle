// #3205: the small things on the board's tiles, built and run without a browser over many seeds.
// - Nothing a player cannot see is drawn: no see-through mesh is left showing at opacity 0 (the roll's snow on the ore, a
//   ripple between two leaps). The night windows are left out: they write depth, so they still shape the picture by day.
// Run: npm run tile-details-prove
import { createServer } from "vite";

const SEEDS = 40;
// The board's own sample times (jelly-board.ts), then a stretch of a game.
const TIMES = [0.37, 1.91, 3.53, 5.2, 8, 13.1, 21.7, 60.4];
const KINDS = ["timber", "wool", "grain", "clay", "ore", "waste"];

// The halos and puffs draw their soft edge on a small canvas; nothing here looks at it.
const paint = { createRadialGradient: () => ({ addColorStop() {} }), fillRect() {} };
globalThis.document = { createElement: () => ({ getContext: () => paint }) };

const vite = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true, include: [] } });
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
} finally {
  await vite.close();
}
console.log(process.exitCode ? "tile-details-prove FAILED" : "tile-details-prove ok");
