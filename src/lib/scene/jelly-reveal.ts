import * as THREE from "three";
import { hashStr } from "@/lib/utils";
import type { Terrain } from "@/lib/game/types";
import { rng32 } from "@/lib/scene/hex-jelly";
import { compile, prepare as signal, type AppearanceHost } from "@/lib/scene/appearance-controller";
import { type Batch, type Hx, type JellyHex, type Kind, type Leaf, type SpriteLeaf, JellyBoard, SpriteBatch, hexAt, indexed, prepare, turnsOf } from "@/lib/scene/jelly-board";
import type { LandHex } from "@/lib/scene/land-appearance";

// #3180: a fog reveal puts only the uncovered hexes on the Jelly board that is up. A terrain the board already shows keeps its
// scene: the new hex is one more copy of it. A terrain new to the board gets its scene built once, as a full build would.
// Everything is built aside first; `join` then puts it on the board in one go, between two frames. The finished board draws
// what a full build of the same hexes draws: the same scenes, turns, materials and draw order.

// The board's own parts, as this module reads and writes them.
type Parts = {
  kinds: Kind[];
  batches: Map<string, Batch>;
  bakes: THREE.Mesh[];
  sprites: SpriteBatch[];
  byHex: Map<string, { k: Kind; h: Hx }>;
  hexU: { uHexA: { value: THREE.Vector4[] } };
  bake(plans: { k: Kind; o: THREE.Mesh; key: string; own: boolean; attrs: string[]; cast: boolean; plain: boolean }[], leaves: Leaf[], breathe: () => Promise<boolean>): Promise<THREE.Mesh | null>;
};
const partsOf = (b: JellyBoard) => b as unknown as Parts;

// A baked mesh takes new hexes until its buffers are this big; the next hex then starts another mesh. So a reveal never sends
// the whole island again, and a full game adds few draws.
const MERGE_BYTES = 1e6;
const BAKED = new Set(["position", "normal", "color", "aHex", "aPivot"]);
const extras = (g: THREE.BufferGeometry) => Object.keys(g.attributes).filter((a) => !BAKED.has(a));
const bytesOf = (g: THREE.BufferGeometry) => Object.values(g.attributes).reduce((n, a) => n + (a.array as Float32Array).byteLength, g.index!.array.byteLength);

// Two baked geometries as one, without the unused tail that left-off specks leave in each.
function joined(parts: THREE.BufferGeometry[]) {
  const used = parts.map((g) => {
    const idx = (g.index!.array as Uint32Array).subarray(0, g.drawRange.count);
    return { g, idx, nv: idx.reduce((m, v) => Math.max(m, v + 1), 0) };
  });
  const nv = used.reduce((n, u) => n + u.nv, 0);
  const index = new (nv > 65535 ? Uint32Array : Uint16Array)(used.reduce((n, u) => n + u.idx.length, 0));
  const out = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(parts[0]!.attributes)) {
    const arr = new Float32Array(nv * a.itemSize);
    let at = 0;
    for (const u of used) {
      arr.set((u.g.getAttribute(name).array as Float32Array).subarray(0, u.nv * a.itemSize), at);
      at += u.nv * a.itemSize;
    }
    out.setAttribute(name, new THREE.BufferAttribute(arr, a.itemSize));
  }
  let i = 0;
  let v = 0;
  for (const u of used) {
    for (let j = 0; j < u.idx.length; j++) index[i++] = u.idx[j]! + v;
    v += u.nv;
  }
  out.setIndex(new THREE.BufferAttribute(index, 1));
  out.setDrawRange(0, index.length);
  return out;
}

// Adds every hex that is not veiled and not on the board yet. Rejects if the build fails; the renderer then builds the whole board.
export async function reveal(host: AppearanceHost, board: JellyBoard, seed: string, hexes: readonly LandHex[], alive: () => boolean) {
  const pause = () => new Promise<boolean>((resolve) => setTimeout(() => resolve(alive()), 0));
  const b = partsOf(board);
  const seedOf = (kind: Terrain) => hashStr(`${seed}|${kind}`);
  const open = hexes.filter((h) => !h.veiled);
  const missing = open.filter((h) => !b.byHex.has(h.id));
  const shown = new Set(b.kinds.map((k) => k.kind));
  // The terrains new to the board, as a small board of their own.
  const side = await JellyBoard.create(missing.filter((h) => !shown.has(h.terrain)), seedOf, pause, host.lite, () => host.titleMode, board);
  if (!side) return;
  const s = partsOf(side);
  try {
    // The terrains the board shows: each baked source once more, for the new hexes alone.
    const more = new Map<Kind, Hx[]>();
    let slot = b.byHex.size + s.byHex.size;
    for (const k of b.kinds) {
      const all = open.filter((h) => h.terrain === k.kind);
      if (!all.some((h) => missing.includes(h))) continue;
      const hill = k.tile.layout.hillAt;
      const pool = [0, 1, 2, 3, 4, 5].filter((n) => Math.sin(hill + (n * Math.PI) / 3) < -0.25);
      const turns = turnsOf(seedOf(k.kind), all.map((h) => h.id), pool, rng32(seedOf(k.kind)));
      const hx = all.flatMap((h, i) => (missing.includes(h) ? [hexAt(h as JellyHex, turns[i]!, slot++)] : []));
      for (const h of hx) b.hexU.uHexA.value[h.slot]?.set(h.T.elements[12]!, h.T.elements[14]!, -1, 0);
      more.set(k, hx);
    }
    const again = new Map<string, { k: Kind; leaf: Leaf }[]>();
    for (const [k, hx] of more)
      for (const leaf of k.leaves) if (leaf.baked) again.set(leaf.key, [...(again.get(leaf.key) ?? []), { k: { ...k, hexes: hx }, leaf }]);
    let since = performance.now();
    const breathe = async () => {
      if (performance.now() - since < 40) return true;
      const ok = await pause();
      since = performance.now();
      return ok;
    };
    for (const [key, list] of again) {
      const as = b.bakes.find((m) => m.userData["key"] === key)!;
      const plans = list.map(({ k, leaf }) => ({ k, o: leaf.o, key, own: false, attrs: extras(as.geometry), cast: false, plain: false }));
      const mesh = await s.bake(plans, list.map((l) => l.leaf), breathe);
      if (!mesh) return side.dispose();
      (mesh.material as THREE.Material).dispose();
      mesh.material = as.material;
    }
    await compile(host, side.group);
    if (!(await pause())) return side.dispose();
    join(b, s, more, open, board);
  } catch (error) {
    side.dispose();
    throw error;
  }
  // The renderer's signals (the wayfarer's hex, the glows, the tokens), as after a swap.
  const hex = signal(host, board);
  if (hex) {
    host.robberSpot(hex as never);
    if (!host.walk) host.wayfarer.position.copy(host.robberTarget);
  }
  (window as unknown as { __terrain: unknown }).__terrain = host.terrainStats();
  host.wake();
}

// Everything built aside joins the board; nothing here waits, so no frame sees a half-joined board.
function join(b: Parts, s: Parts, more: Map<Kind, Hx[]>, open: readonly LandHex[], board: JellyBoard) {
  const order = new Map(open.map((h, i) => [h.id, i]));
  const byOrder = (x: Hx, y: Hx) => order.get(x.id)! - order.get(y.id)!;

  // The baked: into the last mesh of the same material while that is small, else beside it.
  for (const m of s.bakes) {
    const last = b.bakes.findLast((x) => x.userData["key"] === m.userData["key"]);
    if (last && bytesOf(last.geometry) < MERGE_BYTES) {
      const geo = joined([last.geometry, m.geometry]);
      last.geometry.dispose();
      m.geometry.dispose();
      last.geometry = geo;
      last.castShadow ||= m.castShadow;
      last.receiveShadow ||= m.receiveShadow;
      last.userData["tris"] = geo.index!.count / 3;
      continue;
    }
    if (last) {
      const geo = joined([m.geometry]);
      m.geometry.dispose();
      m.geometry = geo;
      m.material = last.material;
      m.castShadow = last.castShadow;
      m.receiveShadow = last.receiveShadow;
      m.renderOrder = last.renderOrder;
    }
    b.bakes.push(m);
    board.group.add(m);
  }
  s.bakes = [];

  // The moving: room for the new hexes' instances and the new terrains' shapes, then both. Each batch leaves `s` as the board
  // takes it: a batch dispose may run once only, and after a throw in here both boards are disposed.
  const room = new Map<Batch, number>();
  for (const [k, hx] of more) for (const L of k.leaves) if (L.batch) room.set(L.batch, (room.get(L.batch) ?? 0) + L.n * hx.length);
  for (const [key, from] of s.batches) {
    const to = b.batches.get(key);
    if (!to) {
      s.batches.delete(key);
      b.batches.set(key, from);
      board.group.add(from.mesh);
      continue;
    }
    room.set(to, (room.get(to) ?? 0) + from.mesh.maxInstanceCount);
    const [have, add] = [to.mesh.geometry, from.mesh.geometry];
    to.mesh.setGeometrySize(have.getAttribute("position").count + add.getAttribute("position").count, have.index!.count + add.index!.count);
    to.mesh.castShadow ||= from.mesh.castShadow;
    to.mesh.receiveShadow ||= from.mesh.receiveShadow;
  }
  for (const [batch, n] of room) batch.mesh.setInstanceCount(batch.mesh.maxInstanceCount + n);
  for (const [key, from] of s.batches) {
    const to = b.batches.get(key)!;
    for (const k of s.kinds)
      for (const L of k.leaves) {
        if (L.batch !== from) continue;
        let gid = to.geos.get(L.o.geometry);
        if (gid === undefined) {
          const g = prepare(indexed(L.o.geometry), extras(from.mesh.geometry), to.rgba, (L.o.material as THREE.Material & { vertexColors: boolean }).vertexColors);
          to.geos.set(L.o.geometry, (gid = to.mesh.addGeometry(g)));
          to.tris.set(gid, g.index!.count / 3);
        }
        L.ids = L.ids.map(() => to.mesh.addInstance(gid!));
        L.batch = to;
      }
    s.batches.delete(key);
    from.mesh.dispose();
    (from.mesh.material as THREE.Material).dispose();
  }

  // The new hexes, in the order a full build lists them.
  for (const [k, hx] of more) {
    const was = k.hexes;
    k.hexes = [...was, ...hx].sort(byOrder);
    for (const h of hx) b.byHex.set(h.id, { k, h });
    for (const L of k.leaves) {
      if (!L.batch) continue;
      const { batch, ids, n } = L;
      const gid = batch.geos.get(L.o.geometry)!;
      L.ids = Int32Array.from(k.hexes.flatMap((h) => Array.from({ length: n }, (_, j) => (was.includes(h) ? ids[was.indexOf(h) * n + j]! : batch.mesh.addInstance(gid)))));
    }
  }
  for (const k of s.kinds) k.born = board.age();
  for (const [id, e] of s.byHex) b.byHex.set(id, e);
  b.kinds = [...b.kinds, ...s.kinds].sort((x, y) => byOrder(x.hexes[0]!, y.hexes[0]!));

  // A batch with its own opacities wears the colour of its first source, in the order a full build takes them.
  for (const batch of b.batches.values()) {
    const first = batch.rgba && b.kinds.flatMap((k) => k.leaves).find((L) => L.batch === batch);
    if (first) (batch.mesh.material as THREE.MeshStandardMaterial).color.copy(first.base[0]!);
  }

  // The sprites: one more quad each, so their two draws are laid out again; each keeps its material and texture.
  const draws = new Map<string, SpriteLeaf[]>();
  for (const k of b.kinds)
    for (const sp of k.sprites) {
      const m = sp.o.material;
      const key = `${m.map?.uuid}|${m.blending}|${m.toneMapped}`;
      draws.set(key, [...(draws.get(key) ?? []), sp]);
    }
  const old = [...b.sprites, ...s.sprites];
  const of = (sp: SpriteLeaf) => b.kinds.find((k) => k.sprites.includes(sp))!.hexes.length;
  b.sprites = [...draws.values()].map((list) => {
    const m = list[0]!.o.material;
    const sb = new SpriteBatch(m.map, m.blending === THREE.AdditiveBlending, m.toneMapped, list.reduce((n, sp) => n + of(sp), 0));
    const keep = old.find((x) => list.some((sp) => sp.sb === x))!.mesh.material;
    (sb.mesh.material as THREE.Material).dispose();
    sb.mesh.material = keep;
    for (const sp of list) {
      sp.sb = sb;
      sp.first = sb.count;
      sb.count += of(sp);
    }
    board.group.add(sb.mesh);
    return sb;
  });
  for (const x of old) {
    x.mesh.removeFromParent();
    x.mesh.geometry.dispose();
    x.mesh.dispose();
    if (!b.sprites.some((n) => n.mesh.material === x.mesh.material)) (x.mesh.material as THREE.Material).dispose();
  }
}
