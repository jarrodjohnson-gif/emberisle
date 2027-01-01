// What the table extras draw on the island (docs/design/extras.md): the volcano on the wastes, the champion's gold flag and
// a bottle on the shore for each player who has one to open. Its own chunk, loaded by the renderer the first time a game has
// extras. Never pickable.
import * as THREE from "three";
import { awardPlan } from "@/lib/scene/award-markers";
import type { GameState } from "@/lib/game/types";

type Spot = { x: number; y: number; z: number };

// The cone's outline, base to crater. It stands a little to the back of its hex, so the wayfarer has room in front of it.
const CONE: [number, number][] = [[0.76, 0], [0.66, 0.08], [0.52, 0.26], [0.4, 0.5], [0.3, 0.74], [0.25, 0.9], [0.19, 0.92], [0.14, 0.82], [0, 0.8]];
const BACK = -0.2;
const GOLD = "#ffc62e";
const rough = (a: number, y: number) => 1 + 0.09 * Math.sin(a * 5 + y * 3) + 0.05 * Math.sin(a * 9);

// What `drawExtras` reads and writes of the renderer, which passes itself (as in appearance-controller.ts).
export interface ExtrasHost {
  readonly stopped: boolean;
  readonly titleMode: boolean;
  readonly lastState: GameState | null;
  readonly lastLand: string | null;
  readonly scene: THREE.Scene;
  extras: ExtrasScene | null;
  cueAt(id: string): Spot | null;
  wake(): void;
}

// Draws the extras of the state the board shows now, and nothing off the table.
export function drawExtras(host: ExtrasHost) {
  if (host.stopped) return;
  host.extras ??= new ExtrasScene(host.scene);
  if (host.extras.sync(host.titleMode ? null : host.lastState, host.cueAt, 0.03, host.lastLand ?? "")) host.wake();
}

export class ExtrasScene {
  readonly group = new THREE.Group();
  private key = "";
  // What moves: each has its resting height and its own phase.
  private drift: { o: THREE.Object3D; y: number; rise: number; phase: number }[] = [];

  constructor(scene: THREE.Scene) {
    this.group.name = "extras";
    scene.add(this.group);
  }

  // Draws the state's extras; true when anything changed. `at` places a hex or corner id, `sea` is the water's height.
  sync(state: GameState | null, at: (id: string) => Spot | null, sea: number, land: string): boolean {
    const x = state?.extras;
    const top = state?.hexes.find((h) => h.volcano);
    const flag = state && x?.champion ? this.flagSpot(state, x.champion) : undefined;
    const bottles = state ? state.players.filter((p) => x?.bottles?.[p.id]) : [];
    const rich = state?.hexes.filter((h) => h.rich) ?? [];
    const key = x ? JSON.stringify([land, rich.map((h) => h.id), top?.id, top && x.heat, top && x.ash, flag, bottles.map((p) => p.color)]) : "";
    if (key === this.key) return false;
    this.clear();
    this.key = key;
    if (!state || !x) return true;
    const w = top && at(top.id);
    if (w) this.volcano(w, x.heat ?? 0, !!x.ash);
    // Rich soil: a bright green ring round the number.
    const leaf = rich.length ? this.solid("#6fd13c", { emissive: "#3f9f1f", emissiveIntensity: 0.6 }) : null;
    const ring = [[0.44, 0], [0.42, 0.05], [0.33, 0.05], [0.31, 0]] as const;
    for (const h of rich) {
      const c = at(h.id);
      if (c) this.add(this.group, new THREE.LatheGeometry(ring.map(([r, y]) => new THREE.Vector2(r, y)), 32), leaf!, c.x, c.y, c.z);
    }
    const f = flag && at(flag);
    if (f) this.flag(f);
    // The shore's corners that touch one land and no dock, the sides of the island first: the tray covers its front.
    const shore = state.vertices.filter((v) => v.hexes.length === 1 && !v.harbor && !v.building).sort((a, b) => Math.abs(a.z) - Math.abs(b.z) || a.x - b.x);
    bottles.forEach((p, i) => shore[i] && this.bottle(shore[i]!, sea, p.color));
    return true;
  }

  // The champion's first building that does not already carry the largest army's flag.
  private flagSpot(state: GameState, id: string) {
    const army = state.largestArmy === id ? awardPlan(state).army?.vertex : undefined;
    const own = state.vertices.filter((v) => v.building?.playerId === id).map((v) => v.id).sort();
    return own.find((v) => v !== army) ?? own[0];
  }

  private add(parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material, x = 0, y = 0, z = 0) {
    const m = new THREE.Mesh(geometry, material);
    m.position.set(x, y, z);
    m.raycast = () => {};
    parent.add(m);
    return m;
  }
  private solid(color: string, more: THREE.MeshStandardMaterialParameters = {}) {
    return new THREE.MeshStandardMaterial({ color, roughness: 0.85, ...more });
  }

  private volcano({ x, y, z }: Spot, heat: number, erupting: boolean) {
    const g = new THREE.Group();
    g.position.set(x, y - 0.02, z + BACK);
    this.group.add(g);
    const outline = (points: [number, number][], out = 1) => points.map(([r, h]) => new THREE.Vector2(r * out, h));
    const shape = (geometry: THREE.BufferGeometry) => {
      const p = geometry.getAttribute("position");
      for (let i = 0; i < p.count; i++) {
        const [px, py, pz] = [p.getX(i), p.getY(i), p.getZ(i)];
        if (py >= 0.85 || Math.hypot(px, pz) < 0.16) continue;
        const k = rough(Math.atan2(pz, px), py);
        p.setX(i, px * k);
        p.setZ(i, pz * k);
      }
      geometry.computeVertexNormals();
      return geometry;
    };
    const cone = shape(new THREE.LatheGeometry(outline(CONE), 32));
    const [low, high] = [new THREE.Color("#8a6a5c"), new THREE.Color("#4a3b39")];
    const heights = cone.getAttribute("position");
    cone.setAttribute("color", new THREE.Float32BufferAttribute(Array.from({ length: heights.count }, (_, i) => low.clone().lerp(high, Math.min(1, heights.getY(i) * 1.1)).toArray()).flat(), 3));
    const body = this.add(g, cone, this.solid("#ffffff", { vertexColors: true, side: THREE.DoubleSide }));
    body.castShadow = body.receiveShadow = true;
    // The crater goes from dark ember to yellow as the sevens add up.
    const glow = new THREE.Color("#7d2c1e").lerp(new THREE.Color("#ffd257"), erupting ? 1 : heat / 4);
    this.add(g, new THREE.CylinderGeometry(0.175, 0.175, 0.02, 24), new THREE.MeshBasicMaterial({ color: glow }), 0, 0.85, 0);
    if (!erupting) return;
    const lava = new THREE.MeshBasicMaterial({ color: "#ff7a1a", side: THREE.DoubleSide });
    const spark = new THREE.MeshBasicMaterial({ color: "#ffd257" });
    for (const [turn, reach] of [[0.1, 1], [0.95, 3], [5.5, 2], [2.6, 1], [4, 2]] as const) this.add(g, shape(new THREE.LatheGeometry(outline(CONE.slice(reach, 6), 1.025), 3, turn, 0.17)), lava);
    for (let i = 0; i < 16; i++) {
      const a = i * 2.4;
      const d = 0.08 + (i % 5) * 0.08;
      const h = 1 + ((i * 7) % 10) * 0.06;
      this.drift.push({ o: this.add(g, new THREE.SphereGeometry(0.012 + (i % 3) * 0.008, 8, 6), i % 2 ? lava : spark, Math.cos(a) * d, h, Math.sin(a) * d), y: h, rise: 0.12, phase: i });
    }
    const smoke = this.solid("#aaa09b", { transparent: true, opacity: 0.8 });
    for (let i = 0; i < 9; i++) {
      const h = 1.06 + i * 0.11;
      this.drift.push({ o: this.add(g, new THREE.SphereGeometry(0.09 + i * 0.015, 14, 10), smoke, -0.05 * i + 0.05 * Math.sin(i * 2.1), h, -0.05 * i), y: h, rise: 0.05, phase: i * 0.7 });
    }
  }

  private flag({ x, y, z }: Spot) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    this.group.add(g);
    const gold = this.solid(GOLD, { roughness: 0.5, side: THREE.DoubleSide, emissive: "#ffb300", emissiveIntensity: 0.55 });
    this.add(g, new THREE.CylinderGeometry(0.014, 0.018, 0.72, 10), this.solid("#6b4a2b"), 0, 0.36, 0);
    this.add(g, new THREE.SphereGeometry(0.034, 14, 10), gold, 0, 0.74, 0);
    const cloth = new THREE.PlaneGeometry(0.38, 0.22, 14, 4);
    const p = cloth.getAttribute("position");
    for (let i = 0; i < p.count; i++) {
      const across = p.getX(i) + 0.19;
      // A swallow tail, waving.
      p.setX(i, across > 0.375 && Math.abs(p.getY(i)) < 0.01 ? 0.29 : across);
      p.setZ(i, 0.028 * Math.sin(across * 17));
    }
    cloth.computeVertexNormals();
    this.add(g, cloth, gold, 0, 0.58, 0);
    for (const o of g.children) o.castShadow = true;
  }

  // A green bottle with a note, its cork in the player's colour, lying in the shallows off this corner.
  private bottle(v: { x: number; z: number }, sea: number, color: string) {
    const g = new THREE.Group();
    const far = 1 + 0.42 / Math.hypot(v.x, v.z);
    g.position.set(v.x * far, sea + 0.08, v.z * far);
    g.rotation.set(1.15, 0, -0.75);
    g.scale.setScalar(1.35);
    this.group.add(g);
    const outline = [[0, 0], [0.075, 0], [0.085, 0.03], [0.085, 0.2], [0.07, 0.25], [0.032, 0.3], [0.03, 0.37], [0.038, 0.38], [0.038, 0.4], [0, 0.4]] as const;
    this.add(g, new THREE.CylinderGeometry(0.036, 0.036, 0.19, 14), this.solid("#f7e6bd"), 0, 0.13, 0);
    this.add(g, new THREE.LatheGeometry(outline.map(([r, h]) => new THREE.Vector2(r, h)), 24), this.solid("#5fae7e", { transparent: true, opacity: 0.62, roughness: 0.12 }));
    this.add(g, new THREE.CylinderGeometry(0.034, 0.03, 0.09, 12), this.solid(color), 0, 0.43, 0);
    this.drift.push({ o: g, y: g.position.y, rise: 0.025, phase: v.x });
  }

  // Smoke, sparks and bottles rise and fall gently; nothing else moves. Not called under reduced motion.
  step(t: number) {
    for (const d of this.drift) d.o.position.y = d.y + d.rise * Math.sin(t * 1.3 + d.phase);
  }

  private clear() {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose();
    });
    this.group.clear();
    this.drift = [];
    this.key = "";
  }

  dispose() {
    this.clear();
    this.group.removeFromParent();
  }
}
