// #1923 (docs/design/payout-flight.md): on a live roll each good pops off the hex that paid it and flies to the local hand's
// card. Decoration only: it reads the roll's canonical grants (`lastProduction`), never the dice, the buildings or a hand
// diff, and it changes no rule, count, sound or layout. Its own chunk: the renderer loads it once a table is in play.
// The goods draw on a transparent pass over the island, in canvas CSS pixels, so they pass under the HUD and the card.
import * as THREE from "three";
import { handTarget, centreRects, type Rect } from "@/components/game/payout-anchors";
import { RESOURCES, type GameState, type Resource } from "@/lib/game/types";
import { worldOfHex } from "@/lib/game/board";

export const MAX_RECORDS = 24;
export const MAX_GOODS = 24;
// "Projection and motion" and "Bounds and lifecycle".
export const POP_MS = 120;
export const FLY_MS = 480;
export const STAGGER_MS = 40;
export const STAGGER_CAP_MS = 200;
export const SHRINK_MS = 120;
export const DONE_MS = 840;
export const FALLBACK_MS = 1120;
export const EXPIRE_MS = 1500;
const POP_PX = 10;
const SIZE_PX = 14;
const POP_SIZE_PX = 18;
const END_PX = 6;
const ARC_PX = 32;
const OUT = 0.58; // world units from the hex centre toward the paying corner
const LIFT = 0.2; // above the cap

export type Group = { hex: string; player: string; res: Resource; n: number; vertex?: string | undefined; local: boolean };
export type Origin = { x: number; y: number; z: number };
export type Good = { id: string; group: number; res: Resource; origin: Origin; delay: number };

// The grouped grants of one roll, in canonical order: invalid entries are dropped one by one, grants sharing (hex, player,
// res) are summed, distinct hexes stay apart, and each group keeps its first corner that touches its hex. Local groups come
// first when the 24-record cap applies.
export function planGroups(state: GameState, seat: string | undefined): Group[] {
  const groups: Group[] = [];
  const byKey = new Map<string, Group>();
  for (const g of state.lastProduction ?? []) {
    if (!g || !RESOURCES.includes(g.res) || !Number.isInteger(g.n) || g.n <= 0) continue;
    if (!state.hexes.some((h) => h.id === g.hex) || !state.players.some((p) => p.id === g.player)) continue;
    const key = `${g.hex}|${g.player}|${g.res}`;
    const corner = g.vertex && state.vertices.find((v) => v.id === g.vertex)?.hexes.includes(g.hex) ? g.vertex : undefined;
    const had = byKey.get(key);
    if (had) {
      had.n += g.n;
      had.vertex ??= corner;
      continue;
    }
    const group: Group = { hex: g.hex, player: g.player, res: g.res, n: g.n, vertex: corner, local: !!seat && g.player === seat };
    byKey.set(key, group);
    groups.push(group);
  }
  return [...groups.filter((g) => g.local), ...groups.filter((g) => !g.local)].slice(0, MAX_RECORDS);
}

// Where a group's goods start: 0.58 from the hex centre toward its corner (or +x with none), 0.2 above the cap.
export function originOf(state: GameState, group: Group, top: number, centre: (hex: string) => { x: number; z: number } | undefined): Origin | null {
  const c = centre(group.hex);
  if (!c) return null;
  const v = group.vertex ? state.vertices.find((x) => x.id === group.vertex) : undefined;
  let [dx, dz] = v ? [v.x - c.x, v.z - c.z] : [1, 0];
  const len = Math.hypot(dx, dz);
  if (!(len > 1e-6)) [dx, dz] = [1, 0];
  else [dx, dz] = [dx / len, dz / len];
  return { x: c.x + dx * OUT, y: top + LIFT, z: c.z + dz * OUT };
}

// The goods for the local groups whose card can take them: one for a grant of one, two for more. Every group's first good is
// placed before any second one, at most 24 in all. Groups stagger 40 ms apart (200 ms at most); a second good 40 ms later.
export function planGoods(groups: Group[], origins: (Origin | null)[], ok: (res: Resource) => boolean): Good[] {
  const live = groups.map((g, i) => ({ g, i, o: origins[i] })).filter((x) => x.g.local && x.o && ok(x.g.res));
  const goods: Good[] = [];
  for (const pass of [0, 1]) {
    live.forEach(({ g, i, o }, k) => {
      if (goods.length >= MAX_GOODS || (pass === 1 && g.n < 2)) return;
      goods.push({ id: `${g.hex}|${g.res}|${pass}`, group: i, res: g.res, origin: o!, delay: Math.min(k * STAGGER_MS, STAGGER_CAP_MS) + pass * STAGGER_MS });
    });
  }
  return goods;
}

const ease = (u: number) => 1 - (1 - u) ** 3;
const easeInOut = (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);

// One good at `t` ms after admission, from its popped source `s` to the card `e`, both canvas CSS pixels: where and how big,
// or null before its stagger and after it has gone under the card.
export function goodAt(t: number, s: { x: number; y: number }, e: { x: number; y: number }) {
  if (t < 0 || t >= POP_MS + FLY_MS) return null;
  if (t < POP_MS) {
    const u = t / POP_MS;
    return { x: s.x, y: s.y - POP_PX * ease(u), size: SIZE_PX + (POP_SIZE_PX - SIZE_PX) * Math.sin(Math.PI * u) };
  }
  const f = t - POP_MS;
  const u = easeInOut(f / FLY_MS);
  const a = { x: s.x, y: s.y - POP_PX };
  const lift = Math.min(ARC_PX, Math.hypot(e.x - a.x, e.y - a.y) * 0.25);
  const c = { x: (a.x + e.x) / 2, y: Math.min(a.y, e.y) - lift };
  const k = 1 - u;
  const shrink = Math.max(0, (f - (FLY_MS - SHRINK_MS)) / SHRINK_MS);
  return { x: k * k * a.x + 2 * k * u * c.x + u * u * e.x, y: k * k * a.y + 2 * k * u * c.y + u * u * e.y, size: SIZE_PX + (END_PX - SIZE_PX) * shrink };
}

const meets = (x: number, y: number, h: number, r: Rect) => x + h > r.left && x - h < r.right && y + h > r.top && y - h < r.bottom;

// ---- The five goods: one merged, unlit geometry each, about one unit across, its light baked into vertex colours. ----

// Baked in view space: the goods hold one three-quarter pose (a turn and a tilt toward the camera), lit from the upper left
// like the island (palette LIGHT). The light is steep: faces toward the lamp take the light tone, faces away the dark one,
// so every good shows a lit face and a shaded face, and one of them stands off whatever land or sea it crosses (the pieces' two-step idea, #1923 look check).
const KEY = new THREE.Vector3(-0.6, 0.75, 0.3).normalize();
const POSE = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0.5, -0.6, 0));
type Tone = [string, string];
type Part = { geo: THREE.BufferGeometry; color: Tone; ends?: Tone; at?: [number, number, number]; rot?: [number, number, number]; scale?: [number, number, number]; flat?: true };
function bake(parts: Part[]) {
  const pos: number[] = [];
  const col: number[] = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
  const lit = new THREE.Color(), dark = new THREE.Color(), mix = new THREE.Color();
  for (const p of parts) {
    const g = p.geo.index ? p.geo.toNonIndexed() : p.geo;
    const m = new THREE.Matrix4().compose(new THREE.Vector3(...(p.at ?? [0, 0, 0])), new THREE.Quaternion().setFromEuler(new THREE.Euler(...(p.rot ?? [0, 0, 0]))), new THREE.Vector3(...(p.scale ?? [1, 1, 1])));
    g.applyMatrix4(p.flat ? m : m.premultiply(POSE)); // a flat part faces the screen
    // A cylinder's caps (groups 1 and 2) take the part's `ends` tones: the log's cut face, the sheaf's ears.
    const capFrom = p.ends && g.groups.length > 1 ? g.groups[1]!.start : Infinity;
    const src = g.getAttribute("position");
    for (let i = 0; i < src.count; i += 3) {
      const tone = i >= capFrom ? p.ends! : p.color;
      lit.set(tone[0]);
      dark.set(tone[1]);
      a.fromBufferAttribute(src, i);
      b.fromBufferAttribute(src, i + 1);
      c.fromBufferAttribute(src, i + 2);
      n.subVectors(c, b).cross(a.clone().sub(b)).normalize();
      mix.copy(dark).lerp(lit, Math.min(1, Math.max(0, (n.dot(KEY) - 0.2) * 2.5)));
      for (const v of [a, b, c]) {
        pos.push(v.x, v.y, v.z);
        col.push(mix.r, mix.g, mix.b);
      }
    }
    g.dispose();
    p.geo.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  return out;
}

// From the tile props (palette.ts PROP and STRATA), not the caps (PAINT): a good is never the colour of the hex it leaves.
// Written out, not imported: importing PROP would keep the whole object in the island chunk. payout-flight-prove checks
// every value against palette.ts.
export const TONES = {
  log: ["#9b6a40", "#6b4428"], // PROP.wood, PROP.trunk
  logEnd: ["#d9b47e", "#d9b47e"], // PROP.woodEnd both ways: the cut end stays pale even in shade, so the log has a light face
  brick: ["#c65a36", "#5f4234"], // PROP.brick[1], STRATA.rock
  fleece: ["#eee4cf", "#8a6a3c"], // PROP.bleached, PROP.twine
  stalk: ["#e8c15a", "#8a6a3c"], // PROP.straw, PROP.twine
  ear: ["#f6dc8f", "#e8c15a"], // PROP.strawEnd, PROP.straw
  band: ["#8a6a3c", "#5f4234"], // PROP.twine, STRATA.rock
  ore: ["#d4d8dd", "#4a4f55"], // PROP.peakHigh, PROP.iron
} satisfies Record<string, Tone>;
const { log: LOG, logEnd: LOG_END, brick: BRICK, fleece: FLEECE, stalk: STALK, ear: EAR, band: BAND, ore: ORE } = TONES;
function goodsParts(res: Resource): Part[] {
  const half = Math.PI / 2;
  switch (res) {
    // Two logs side by side, pale cut ends.
    case "timber":
      return [
        { geo: new THREE.CylinderGeometry(0.22, 0.22, 1, 9), color: LOG, ends: LOG_END, at: [0, 0, 0.23], rot: [0, 0, half] },
        { geo: new THREE.CylinderGeometry(0.22, 0.22, 1, 9), color: LOG, ends: LOG_END, at: [0, 0, -0.23], rot: [0, 0, half] },
      ];
    // One brick.
    case "clay":
      return [{ geo: new THREE.BoxGeometry(1, 0.46, 0.52), color: BRICK }];
    // A tuft: four soft lumps.
    case "wool":
      return [
        { geo: new THREE.IcosahedronGeometry(0.32, 1), color: FLEECE, at: [-0.2, -0.05, 0] },
        { geo: new THREE.IcosahedronGeometry(0.32, 1), color: FLEECE, at: [0.2, -0.05, 0.05] },
        { geo: new THREE.IcosahedronGeometry(0.3, 1), color: FLEECE, at: [0, 0.2, -0.05] },
        { geo: new THREE.IcosahedronGeometry(0.26, 1), color: FLEECE, at: [0.02, -0.02, 0.26] },
      ];
    // A sheaf lying on its side like the logs: a stalk bundle, a twine band at a third, the ears flared and pale at one end.
    case "grain":
      return [
        { geo: new THREE.CylinderGeometry(0.2, 0.2, 0.62, 9), color: STALK, ends: STALK, at: [-0.17, 0, 0], rot: [0, 0, half] },
        { geo: new THREE.CylinderGeometry(0.31, 0.2, 0.4, 9), color: EAR, ends: EAR, at: [0.33, 0, 0], rot: [0, 0, -half] },
        { geo: new THREE.CylinderGeometry(0.215, 0.215, 0.08, 9), color: BAND, at: [-0.05, 0, 0], rot: [0, 0, half] },
      ];
    // A faceted lump: pale peak facets over dark iron.
    case "ore":
      return [
        { geo: new THREE.OctahedronGeometry(0.5), color: ORE, scale: [1, 0.85, 0.9], rot: [0.3, 0.75, 0.15] },
        { geo: new THREE.OctahedronGeometry(0.28), color: ORE, at: [0.34, -0.14, 0.12], rot: [0.4, 0.2, 0.3] },
      ];
  }
}

// #3235: each good rides a white coin rimmed in its tray colour, about twice its width, so it stands off the land it leaves
// (brown logs on forest, grey ore on rock). The coin is part of the good's own geometry: no more meshes, no more draws.
const COIN = 0.96; // its radius, in goods
const coin = (rim: string): Part[] => [
  { geo: new THREE.CircleGeometry(COIN, 32), color: [rim, rim], at: [0, 0, -1.1], flat: true },
  { geo: new THREE.CircleGeometry(0.8, 32), color: ["#fcfdfc", "#fcfdfc"], at: [0, 0, -1], flat: true },
];
// A good's depth on the overlay, in its own thin slice, so where two coins cross the later one lies whole over the earlier.
const DEPTH = 1.5;
const LAYER = 4;

type Batch = { key: string; seat: string; groups: Group[]; origins: (Origin | null)[]; captured: number; sawUp: boolean };
type Live = { good: Good; mesh: THREE.Mesh };

export type FlightView = {
  // A world point in canvas CSS pixels, or null behind the camera or off the canvas (never clamped onto it).
  project: (o: Origin) => { x: number; y: number } | null;
  rect: DOMRect;
  w: number;
  h: number;
};

const _v = new THREE.Vector3();
export function flightView(canvas: HTMLCanvasElement, cam: THREE.Camera): FlightView {
  const w = canvas.clientWidth || 1;
  const h = canvas.clientHeight || 1;
  return {
    w,
    h,
    rect: canvas.getBoundingClientRect(),
    project: (o) => {
      const p = _v.set(o.x, o.y, o.z).project(cam);
      if (!(p.z > -1 && p.z < 1)) return null;
      const x = ((p.x + 1) / 2) * w;
      const y = ((1 - p.y) / 2) * h;
      return x >= 0 && x <= w && y >= 0 && y <= h ? { x, y } : null;
    },
  };
}

// At most one batch: waiting for its roll's centre moment to release, then admitted. Five geometries, five materials and 24
// meshes for the renderer's lifetime; no per-frame allocation, no timers, no sound.
export class PayoutFlights {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.OrthographicCamera(0, 1, 0, -1, -100, 100);
  readonly meshes: THREE.Mesh[] = [];
  private geos = new Map<Resource, THREE.BufferGeometry>();
  private mats = new Map<Resource, THREE.MeshBasicMaterial>();
  private batch: Batch | null = null;
  private live: Live[] = [];
  private admitted = 0;
  private drawn = false;
  private w = 1;
  private h = 1;
  // What the last batch did, for the proof: groups captured, goods admitted, and why it ended.
  last: { key: string; groups: Group[]; goods: Good[]; end: string } | null = null;

  constructor() {
    const css = getComputedStyle(document.documentElement);
    for (const r of RESOURCES) {
      this.geos.set(r, bake([...goodsParts(r), ...coin(css.getPropertyValue(`--${r}`).trim())]));
      this.mats.set(r, new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }));
    }
    document.addEventListener("visibilitychange", this.onHidden);
    for (let i = 0; i < MAX_GOODS; i++) {
      const mesh = new THREE.Mesh(this.geos.get("timber"), this.mats.get("timber"));
      mesh.visible = false;
      mesh.matrixAutoUpdate = true;
      mesh.raycast = () => {};
      this.meshes.push(mesh);
      this.scene.add(mesh);
    }
  }

  // A live roll: replaces (and cancels) any batch, waiting or flying.
  capture(key: string, seat: string, groups: Group[], origins: (Origin | null)[], at: number) {
    this.cancel("replaced");
    this.batch = { key, seat, groups, origins, captured: at, sawUp: false };
    this.last = { key, groups, goods: [], end: "waiting" };
  }

  // A live roll's grants, planned against the table as it stands.
  plan(key: string, state: GameState, seat: string, top: number, at: number) {
    const groups = planGroups(state, seat);
    const centre = (id: string) => {
      const h = state.hexes.find((x) => x.id === id);
      return h ? worldOfHex(h) : undefined;
    };
    this.capture(key, seat, groups, groups.map((g) => originOf(state, g, top, centre)), at);
  }

  get busy() {
    return !!this.batch;
  }

  get waiting() {
    return !!this.batch && !this.live.length && !this.admitted;
  }

  get active() {
    return this.live.length > 0;
  }

  cancel(why = "canceled") {
    if (this.last && (this.batch || this.live.length)) this.last.end = why;
    this.batch = null;
    this.live = [];
    this.admitted = 0;
    for (const m of this.meshes) m.visible = false;
  }

  // One frame. `up`: the roll's centre moment holds the screen. True while goods are in the air (draw every frame).
  step(now: number, up: boolean, canvas: HTMLCanvasElement, cam: THREE.Camera): boolean {
    const b = this.batch;
    if (!b) return false;
    const view = flightView(canvas, cam);
    this.w = view.w;
    this.h = view.h;
    if (!this.admitted) {
      if (now - b.captured >= EXPIRE_MS) {
        this.cancel("expired");
        return false;
      }
      if (up) b.sawUp = true;
      if (up || (!b.sawUp && now - b.captured < FALLBACK_MS)) return false;
      this.admit(now, view);
      if (!this.live.length) return false;
    }
    const t = now - this.admitted;
    if (t >= DONE_MS) {
      if (this.last) this.last.end = "landed";
      this.batch = null;
      this.live = [];
      this.admitted = 0;
      for (const m of this.meshes) m.visible = false;
      this.drawn = true;
      return false;
    }
    const centre = centreRects(view.rect);
    const ends = new Map<Resource, { x: number; y: number } | null>();
    for (let i = this.live.length - 1; i >= 0; i--) {
      const { good, mesh } = this.live[i]!;
      if (!ends.has(good.res)) ends.set(good.res, handTarget(b.seat, good.res, view.rect, false));
      const end = ends.get(good.res);
      const src = view.project(good.origin);
      // A card that is no longer a fair destination, or a source the camera lost, ends that good's travel for good.
      if (!end || !src) {
        mesh.visible = false;
        this.live.splice(i, 1);
        continue;
      }
      const at = goodAt(t - good.delay, src, end);
      if (!at && t - good.delay >= POP_MS + FLY_MS) {
        mesh.visible = false;
        this.live.splice(i, 1);
        continue;
      }
      // Under a centre line the good hides for the frame; its clock runs on.
      mesh.visible = !!at && !centre.some((r) => meets(at.x, at.y, at.size * COIN, r));
      if (at) {
        mesh.position.set(at.x, -at.y, mesh.position.z);
        mesh.scale.set(at.size, at.size, DEPTH);
      }
    }
    this.drawn = true;
    return this.live.length > 0;
  }

  private admit(now: number, view: FlightView) {
    const b = this.batch!;
    const ok = new Map(RESOURCES.map((r) => [r, !!handTarget(b.seat, r, view.rect, true)]));
    const origins = b.origins.map((o) => (o && view.project(o) ? o : null));
    const goods = planGoods(b.groups, origins, (r) => ok.get(r)!);
    this.admitted = now;
    this.live = goods.map((good, i) => {
      const mesh = this.meshes[i]!;
      mesh.geometry = this.geos.get(good.res)!;
      mesh.material = this.mats.get(good.res)!;
      mesh.userData = { id: good.id, res: good.res };
      mesh.position.z = (i - MAX_GOODS / 2) * LAYER;
      mesh.visible = false;
      return { good, mesh };
    });
    if (this.last) {
      this.last.goods = goods;
      this.last.end = goods.length ? "flying" : "no-destination";
    }
    if (!goods.length) this.batch = null;
  }

  // After the island's own pass: depth cleared, so the world never hides a good, drawn in canvas CSS pixels.
  render(r: THREE.WebGLRenderer) {
    const { w, h } = this;
    if (!this.live.length && !this.drawn) return;
    this.drawn = false;
    if (!this.live.length) return;
    const c = this.camera;
    if (c.right !== w || c.bottom !== -h) {
      c.right = w;
      c.bottom = -h;
      c.updateProjectionMatrix();
    }
    const clear = r.autoClear;
    r.autoClear = false;
    try {
      r.clearDepth();
      r.render(this.scene, c);
    } finally {
      r.autoClear = clear;
    }
  }

  // A hidden page keeps no replay debt: everything waiting or in the air ends.
  private onHidden = () => {
    if (document.hidden) this.cancel("hidden");
  };

  dispose() {
    document.removeEventListener("visibilitychange", this.onHidden);
    this.cancel("disposed");
    for (const g of this.geos.values()) g.dispose();
    for (const m of this.mats.values()) m.dispose();
    this.geos.clear();
    this.mats.clear();
  }
}
