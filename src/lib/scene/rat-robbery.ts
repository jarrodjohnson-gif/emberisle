// #1926 (#642): Bruno's rat carries a plain card back from a robbery's victim. docs/design/rat-robbery.md, "Deterministic
// victim building", "Route and presentation" and "Reduced motion, lifecycle and bounds".
//
// One committed robbery (the store's `robberyTap`, part 1 in #1924) waits for Bruno's own walk, then the rat leaves his
// shoulder, runs empty to the victim's building, pauses, and runs back carrying one plain card. The card is the same for
// every theft: one colour on every face and edge, no resource colour, icon, text or art. The layer plays no sound, takes no
// input and is never in the renderer's pickables. It keeps ids only and reads the board the renderer holds now, so a
// rebuild never strands it. At most one robbery is pending or running; a newer one replaces it, with no backlog.
import * as THREE from "three";
import type { GameState } from "@/lib/game/types";
import type { PublicRobbery } from "@/lib/game/robbery";

// The design's fixed phases, in ms after departure: out empty until `out`, a pause, the card shows from `card`, home at
// `back`. A robbery not started `wait` ms after it came in is dropped.
export const RAT_MS = { out: 360, card: 440, back: 800, wait: 1200 } as const;
// The scurry's lift (the design allows at most 0.04) and how far short of the corner the rat stops: just outside a
// stronghold's base, so it pauses beside the building, not in it.
export const SCURRY = 0.03;
export const BESIDE = 0.32;
// The card: [width, thickness, length] in world units, a little longer than the rat so it reads on a phone, and its one colour.
export const CARD = { size: [0.12, 0.01, 0.16], color: "#f6f0e2" } as const;

// The corner the rat runs to: the victim's own buildings on the robbed hex, lowest id by code unit (plain sort, never a
// locale compare). Outposts and strongholds count alike. None means no run.
export function victimCorner(state: GameState, victimId: string, hexId: string): string | null {
  const ids = state.vertices.filter((v) => v.building?.playerId === victimId && v.hexes.includes(hexId)).map((v) => v.id);
  return ids.sort()[0] ?? null;
}

// What the renderer tells the layer each step: the board it shows now, whether Bruno stands still (no walk), where the
// shoulder rat is in the world, and a corner's ground.
export interface RatScene {
  state: GameState | null;
  still: boolean;
  shoulder(out: THREE.Vector3): THREE.Vector3;
  ground(vertexId: string, out: THREE.Vector3): THREE.Vector3 | null;
}

type Run = { r: PublicRobbery; corner: string; start: number; from: THREE.Vector3; to: THREE.Vector3 };

export class RatRun {
  readonly group = new THREE.Group();
  private traveller = new THREE.Group();
  private card: THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>;
  private pending: { r: PublicRobbery; at: number } | null = null;
  private run: Run | null = null;
  // The newest robbery taken, one per game: an older or repeated one is refused. Cleared at a baseline (reset).
  private mark: { gameId: string; seq: number } | null = null;
  private from = new THREE.Vector3();
  private to = new THREE.Vector3();
  private at = new THREE.Vector3();

  // `shoulderRat` is Bruno's own rat, hidden while its double runs. `body` lends its geometry and material, which stay
  // Bruno's: dispose never frees them.
  constructor(private shoulderRat: THREE.Object3D, body: THREE.Mesh, scale: number) {
    const rat = new THREE.Mesh(body.geometry, body.material);
    rat.scale.setScalar(scale);
    this.card = new THREE.Mesh(new THREE.BoxGeometry(...CARD.size), new THREE.MeshStandardMaterial({ color: CARD.color, roughness: 0.7, metalness: 0 }));
    // Flat on the rat's back, tipped a little toward its nose.
    this.card.position.set(-0.004, 0.056, 0);
    this.card.rotation.z = 0.12;
    this.traveller.add(rat, this.card);
    this.group.add(this.traveller);
    this.group.name = "rat-robbery";
    this.group.traverse((o) => {
      o.castShadow = false;
      o.receiveShadow = false;
      o.raycast = () => {};
    });
    this.group.visible = false;
  }

  // Waiting for Bruno or running.
  get busy() {
    return !!this.pending || !!this.run;
  }

  get running() {
    return !!this.run;
  }

  // A newly committed robbery. It replaces whatever is pending or running. One already seen in this game is refused.
  queue(r: PublicRobbery, now: number): boolean {
    if (this.mark && this.mark.gameId === r.gameId && !(r.seq > this.mark.seq)) return false;
    this.mark = { gameId: r.gameId, seq: r.seq };
    this.cancel();
    this.pending = { r, at: now };
    return true;
  }

  // Drop the pending and running robbery: the card and the traveller go, the shoulder rat is back.
  cancel() {
    this.pending = null;
    this.run = null;
    this.group.visible = false;
    this.card.visible = false;
    this.shoulderRat.visible = true;
  }

  // A baseline (a new session, game or island): cancel, and forget the last robbery seen.
  reset() {
    this.cancel();
    this.mark = null;
  }

  // Advance to `now` (performance.now() ms). Returns true while the layer needs frames, and on the step that ends it.
  step(now: number, scene: RatScene): boolean {
    const p = this.pending;
    if (p) {
      const corner = scene.state && scene.state.robberHex === p.r.hexId ? victimCorner(scene.state, p.r.victimId, p.r.hexId) : null;
      if (!corner || now - p.at >= RAT_MS.wait) {
        this.cancel();
        return false;
      }
      if (!scene.still || !scene.ground(corner, this.to)) return true;
      scene.shoulder(this.from);
      // Stop BESIDE short of the corner, on the line from Bruno, so the rat waits by the building, not inside it.
      const dx = this.to.x - this.from.x;
      const dz = this.to.z - this.from.z;
      const d = Math.hypot(dx, dz);
      const k = d > BESIDE ? (d - BESIDE) / d : 0;
      this.to.set(this.from.x + dx * k, this.to.y, this.from.z + dz * k);
      this.pending = null;
      this.run = { r: p.r, corner, start: now, from: this.from, to: this.to };
      this.shoulderRat.visible = false;
      this.group.visible = true;
    }
    const run = this.run;
    if (!run) return false;
    // The robbed hex and the chosen building must still stand as captured: an upgrade keeps it, a new owner or a gone
    // building ends it, and so does Bruno leaving.
    const v = scene.state?.robberHex === run.r.hexId ? scene.state.vertices.find((x) => x.id === run.corner) : undefined;
    const e = now - run.start;
    if (!v || v.building?.playerId !== run.r.victimId || !scene.still || e >= RAT_MS.back) {
      this.cancel();
      return true;
    }
    this.pose(e);
    return true;
  }

  // The traveller at `e` ms: out along a straight line, a pause, back along the same line. Linear progress, the ground
  // height between the two ends, and a small scurry.
  private pose(e: number) {
    const { from, to } = this.run!;
    const back = e >= RAT_MS.card;
    const u = back ? (e - RAT_MS.card) / (RAT_MS.back - RAT_MS.card) : Math.min(1, e / RAT_MS.out);
    const [a, b] = back ? [to, from] : [from, to];
    this.at.lerpVectors(a, b, u);
    this.at.y += SCURRY * Math.abs(Math.sin(u * Math.PI * 3));
    this.traveller.position.copy(this.at);
    this.traveller.rotation.set(0, Math.atan2(-(b.z - a.z), b.x - a.x), 0);
    this.card.visible = back;
  }

  // Free what this layer made: the card. The traveller's geometry and material are Bruno's.
  dispose() {
    this.cancel();
    this.card.geometry.dispose();
    this.card.material.dispose();
    this.group.removeFromParent();
  }
}
