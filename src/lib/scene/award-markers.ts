// Board award markers (#743, docs/design/award-markers.md): a cloth strip on each edge of the longest-path holder's trail
// and one flag on the largest-army holder's stronghold. Static, unlit by any effect, never pickable. Its own chunk: the
// renderer loads it the first time a game has a holder. three sits in its own chunk since #1857, so importing it here is free.
import * as THREE from "three";
import { roadWitness } from "@/lib/game/rules";
import type { GameState } from "@/lib/game/types";
import { RIM } from "@/lib/scene/palette";

// A player has 15 paths; a larger network is malformed, and the banner is left off rather than searched.
export const MAX_STRIPS = 15;
const STRIP_SPAN = 0.6; // of the edge's length
// #1893, owner answer B: about 1.5 times the #743 width, so the face reads at phone size.
const STRIP_W = 0.085;
export const STRIP_LIFT = 0.045; // above the resting path's top
// #3469: the flag was a sliver from the overhead view (the pennant stood upright, seen edge on) and too small for its rims to
// show. It is now about 2.5 times as wide and 3.1 times as high as at #1893 (about 8 times the area), and tipped back toward
// the sky, so the view from above sees its face, also with the board turned round.
export const POLE_H = 0.3;
export const PENNANT_W = 0.38;
const PENNANT_H = 0.28;
const PENNANT_TILT = (70 * Math.PI) / 180;
// Its dark edge and cream band, each about a pixel or more on a phone: one of the two is 3:1 against any seat's stronghold.
const PENNANT_EDGE = 0.026;
const PENNANT_BAND = 0.035;
// #1893, owner answer B: the banner's face contrasts with the path under it, cream (RIM.light) on a dark seat and dark
// (RIM.dark) on a pale one. The seat shows in a band around the face, inside the pieces' dark rim, so every seat reads.
const EDGE = RIM.dark;
export const FACE = RIM.light;
const BAND = 0.005;

const FLIP_MS = 280;

export type AwardPlan = {
  road: { color: string; segs: { id: string; from: string; to: string }[] } | null;
  army: { color: string; vertex: string } | null;
};

// What to draw, from the canonical holder ids only. A null or unknown holder, or no anchor, draws nothing.
export function awardPlan(state: GameState): AwardPlan {
  const color = (id: string | null) => (id ? state.players.find((p) => p.id === id)?.color : undefined);
  const rc = color(state.longestRoad);
  let road: AwardPlan["road"] = null;
  if (rc && state.edges.filter((e) => e.path === state.longestRoad).length <= MAX_STRIPS) {
    const w = roadWitness(state, state.longestRoad!);
    if (w.edgeIds.length) road = { color: rc, segs: w.edgeIds.map((id, i) => ({ id, from: w.vertexIds[i]!, to: w.vertexIds[i + 1]! })) };
  }
  const ac = color(state.largestArmy);
  const vertex = ac
    ? state.vertices
        .filter((v) => v.building?.playerId === state.largestArmy && v.building.kind === "stronghold")
        .map((v) => v.id)
        .sort()[0]
    : undefined;
  return { road, army: ac && vertex ? { color: ac, vertex } : null };
}

type P = [number, number];
// Flat coloured triangles in the XY plane, each layer `z` off it, as one geometry (built by hand: no shared merge helper).
function flat(layers: { tris: P[][]; color: string; z: number }[]) {
  const pos: number[] = [];
  const col: number[] = [];
  for (const { tris, color: hex, z } of layers) {
    const color = new THREE.Color(hex);
    for (const t of tris) {
      for (const [x, y] of t) {
        pos.push(x, y, z);
        col.push(...color);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

// A swallow-tailed strip `len` long (along y), `w` across, forked `fork` deep at both ends: two convex halves.
function strip(len: number, w: number, fork: number): P[][] {
  const [l, h] = [len / 2, w / 2];
  const quad = (a: P, b: P, c: P, d: P) => [[a, b, c], [a, c, d]];
  return [...quad([-h, -l], [0, -l + fork], [0, l - fork], [-h, l]), ...quad([0, -l + fork], [h, -l], [h, l], [0, l - fork])];
}

export type AwardAnchors = {
  // A corner's position on the table.
  at: ReadonlyMap<string, { x: number; z: number }>;
  // The world y of a resting piece's top (`e:<id>` or `v:<id>`), missing if it is not on the board.
  top: ReadonlyMap<string, number>;
};

// The decorations for a plan, each keyed by the piece it sits on (`e:<id>`, `v:<id>`) for landing suppression.
export function buildAwards(plan: AwardPlan, anchors: AwardAnchors, material: THREE.Material): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  const add = (mesh: THREE.Mesh, key: string, id: string) => {
    mesh.userData = { key, id };
    mesh.raycast = () => {};
    meshes.push(mesh);
  };
  if (plan.road) {
    const seat = plan.road.color;
    const c = new THREE.Color(seat);
    const face = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b > 0.5 ? EDGE : FACE;
    for (const s of plan.road.segs) {
      const a = anchors.at.get(s.from);
      const b = anchors.at.get(s.to);
      const top = anchors.top.get(`e:${s.id}`);
      if (!a || !b || top === undefined) continue;
      const len = Math.hypot(b.x - a.x, b.z - a.z) * STRIP_SPAN;
      const fork = STRIP_W * 0.6;
      const geo = flat([
        { tris: strip(len, STRIP_W, fork), color: EDGE, z: 0 },
        { tris: strip(len - 0.006, STRIP_W - 0.006, fork), color: seat, z: 0.001 },
        { tris: strip(len - 0.006 - BAND * 2, STRIP_W - 0.006 - BAND * 2, fork), color: face, z: 0.002 },
      ]);
      // Laid flat: the shape's +Y runs along the edge, its face up.
      geo.rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(geo, material);
      m.position.set((a.x + b.x) / 2, top + STRIP_LIFT, (a.z + b.z) / 2);
      m.rotation.y = Math.atan2(b.x - a.x, b.z - a.z);
      add(m, `e:${s.id}`, s.id);
    }
  }
  if (plan.army) {
    const v = anchors.at.get(plan.army.vertex);
    const roof = anchors.top.get(`v:${plan.army.vertex}`);
    if (v && roof !== undefined) {
      const mast = POLE_H - PENNANT_H / 2; // the pennant's middle height
      // The pole stops there, so it never crosses the tipped-back pennant's face.
      const pole = new THREE.CylinderGeometry(0.009, 0.009, mast, 6);
      pole.translate(0, mast / 2, 0);
      const pc = pole.getAttribute("position").count;
      const dark = new THREE.Color(EDGE);
      pole.setAttribute("color", new THREE.Float32BufferAttribute(Array.from({ length: pc }, () => [...dark]).flat(), 3));
      // The pennant flies from the pole's top toward the island's middle (a flag flying outward left the screen on a phone):
      // a dark edge, a cream band and the seat's face, on each side, so it shows whose it is and still parts from a
      // stronghold of the same colour. Each ring is the triangle shrunk about its incentre, so it is one width on all three
      // sides.
      const slant = Math.hypot(PENNANT_W, PENNANT_H / 2);
      const radius = (PENNANT_W * PENNANT_H) / (PENNANT_H + 2 * slant);
      const side = v.x > 0 ? -1 : 1;
      const tri = (inset: number): P[] => {
        const k = 1 - inset / radius;
        return [[0, PENNANT_H / 2], [0, -PENNANT_H / 2], [PENNANT_W, 0]].map(([x, y]) => [side * (radius + (x! - radius) * k), mast + y! * k]);
      };
      const seat = plan.army.color;
      const pennant = flat([
        { tris: [tri(0)], color: EDGE, z: 0 },
        ...[0.001, -0.001].map((z) => ({ tris: [tri(PENNANT_EDGE)], color: FACE, z })),
        ...[0.0015, -0.0015].map((z) => ({ tris: [tri(PENNANT_EDGE + PENNANT_BAND)], color: seat, z })),
      ]);
      pennant.translate(0, -mast, 0);
      pennant.rotateX(-PENNANT_TILT);
      pennant.translate(0, mast, 0);
      for (const g of [pole, pennant]) {
        const m = new THREE.Mesh(g, material);
        m.position.set(v.x, roof, v.z);
        add(m, `v:${plan.army.vertex}`, plan.army.vertex);
      }
    }
  }
  return meshes;
}

// What `step` reads of the renderer, which passes itself (as in appearance-controller.ts).
export interface AwardHost {
  readonly lastState: GameState | null;
  // #541: when the winner's markers flip on (a performance.now() time).
  readonly awardFlip: number;
  // The hole the play view is fitted to.
  readonly awardHole: { top: number; right: number; bottom: number; left: number } | null;
  readonly renderer: THREE.WebGLRenderer;
  readonly landings: { obj: THREE.Object3D }[];
  readonly legalIds: ReadonlySet<string>;
  readonly pending: { id: string } | null;
  cam(): THREE.Camera;
  play(): boolean;
}

// The markers on one renderer: one group, rebuilt only when the plan or the island changes, disposed with the renderer.
export class AwardMarkers {
  readonly group = new THREE.Group();
  private key = "";
  // Shared by every marker: opaque, lit like the pieces, coloured per vertex, both faces drawn.
  private material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide });

  constructor(scene: THREE.Scene) {
    this.group.name = "awardMarkers";
    scene.add(this.group);
  }

  // Draw what the canonical holders earn on `state`, or nothing for null (title, lobby, no holder). `pieces` are the
  // renderer's current piece objects, keyed `e:<id>`/`v:<id>`, each with its resting y. True when the group changed.
  sync(state: GameState | null, pieces: THREE.Object3D[], land: string): boolean {
    const plan = state && (state.longestRoad || state.largestArmy) ? awardPlan(state) : null;
    const key = plan ? `${land}|${JSON.stringify(plan)}` : "";
    if (key === this.key) return false;
    this.clear();
    this.key = key;
    if (!plan || !state) return true;
    const vmap = new Map(state.vertices.map((v) => [v.id, v]));
    const tops = new Map<string, number>();
    const box = new THREE.Box3();
    for (const o of pieces) {
      // The resting top, measured from the piece's own geometry. A landing piece is posed at rest for the measure (its
      // drop and squash move it and scale it), then put back where its landing has it.
      const [y, scale] = [o.position.y, o.scale.clone()];
      o.position.y = o.userData["restY"] as number;
      o.scale.set(1, 1, 1);
      tops.set(o.userData["key"] as string, box.setFromObject(o).max.y);
      o.position.y = y;
      o.scale.copy(scale);
      o.updateMatrixWorld(true);
    }
    for (const m of buildAwards(plan, { at: vmap, top: tops }, this.material)) this.group.add(m);
    return true;
  }

  // Hide a marker while its piece lands, while its edge or corner is a legal or pending target, and
  // while any corner of its bounds falls outside the hole (or the canvas). It returns, unchanged, once these clear.
  // #541: from `awardFlip` the winner's markers grow from nothing over FLIP_MS. True when anything changed.
  step(host: AwardHost): boolean {
    let flipped = false;
    if (!this.group.children.length) return flipped;
    const k = 1 - (1 - Math.min(1, Math.max(0, (performance.now() - host.awardFlip) / FLIP_MS))) ** 4;
    const { lastState: state } = host;
    const won = { e: state?.longestRoad, v: state?.largestArmy };
    const busy = host.landings.map((l) => l.obj.userData["key"]);
    const cam = host.cam();
    const { clientWidth: w, clientHeight: h } = host.renderer.domElement;
    const hole = host.play() && host.awardHole;
    const [l, t, r, b] = hole ? [hole.left, hole.top, w - hole.right, h - hole.bottom] : [0, 0, w, h];
    cam.updateMatrixWorld();
    const box = new THREE.Box3();
    const p = new THREE.Vector3();
    for (const o of this.group.children) {
      const { key, id } = o.userData as { key: string; id: string };
      const s = state?.winner && won[key[0] as "e" | "v"] === state.winner ? k || 0.001 : 1;
      if (o.scale.x !== s) {
        flipped = true;
        o.scale.setScalar(s);
      }
      let show = !busy.includes(key) && !host.legalIds.has(id) && host.pending?.id !== id;
      if (show) {
        box.setFromObject(o);
        for (let i = 0; i < 8 && show; i++) {
          p.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).project(cam);
          const [x, y] = [((p.x + 1) / 2) * w, ((1 - p.y) / 2) * h];
          show = p.z < 1 && x >= l && x <= r && y >= t && y <= b;
        }
      }
      if (o.visible !== show) flipped = true;
      o.visible = show;
    }
    return flipped;
  }

  // Geometry goes with its meshes; the one material stays until dispose.
  private clear() {
    for (const m of this.group.children) (m as THREE.Mesh).geometry.dispose();
    this.group.clear();
    this.key = "";
  }

  dispose() {
    this.clear();
    this.group.removeFromParent();
    this.material.dispose();
  }
}
