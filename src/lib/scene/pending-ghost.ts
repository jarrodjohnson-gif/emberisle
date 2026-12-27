// #3291: what Place will do, shown on the spot a touch tap has picked (docs/design/placement.md): the seat's own outpost or
// path, see-through, or a soft fill on the wayfarer's tile. It is never pickable, casts no shadow and holds no game state.
import * as THREE from "three";
import { HEX_SIZE } from "@/lib/game/hex";
import { makeJellyOutpost, makeJellyPath } from "@/lib/scene/pieces-jelly";

export type GhostSpot = { kind: "outpost" | "path" | "tile"; id: string; x: number; y: number; z: number; color: string; turn?: number; len?: number };

const OPACITY = 0.82;
const TILE_COLOR = 0xffb347; // the wayfarer ring's own
const TILE_OPACITY = 0.45;
const NUMBER_GAP = 0.31; // the number token is 0.26 across its radius
const POP_MS = 160;
const POP_FROM = 0.6;

const ORIGIN = new THREE.Vector2();
// The tile inside the ring, clear of the paths on its borders and open round the number, so both stay crisp. It is laid over
// the trees and hills.
function tileShape() {
  const s = new THREE.Shape(Array.from({ length: 6 }, (_, i) => new THREE.Vector2(HEX_SIZE * 0.8, 0).rotateAround(ORIGIN, Math.PI / 6 + (i * Math.PI) / 3)));
  s.holes.push(new THREE.Path().absarc(0, 0, NUMBER_GAP, 0, Math.PI * 2));
  return new THREE.ShapeGeometry(s, 24).rotateX(-Math.PI / 2);
}

export class PendingGhost {
  readonly group = new THREE.Group();
  private key = "";
  private start = 0;
  // The piece's own material twice over: depth alone first, so the see-through pass draws only the outside of the piece.
  private body: THREE.Material | null = null;
  private depth: THREE.Material | null = null;
  private tile = new THREE.MeshBasicMaterial({ color: TILE_COLOR, transparent: true, opacity: TILE_OPACITY, depthTest: false, depthWrite: false });

  constructor() {
    this.group.name = "pending-ghost";
  }

  // Shows the ghost on `spot`, or none. The same spot again keeps the ghost as it is.
  show(spot: GhostSpot | null, now: number, calm: boolean) {
    const key = spot ? `${spot.kind}|${spot.id}|${spot.color}|${spot.y}` : "";
    if (key === this.key) return;
    this.clear();
    if (!spot) return;
    this.key = key;
    this.start = now;
    this.group.userData = { kind: spot.kind, id: spot.id, color: spot.color };
    this.group.position.set(spot.x, spot.y, spot.z);
    this.group.rotation.y = spot.turn ?? 0;
    if (spot.kind === "tile") {
      const fill = new THREE.Mesh(tileShape(), this.tile);
      fill.renderOrder = 97;
      this.group.add(fill);
    } else {
      const { geometry, material } = spot.kind === "path" ? makeJellyPath(spot.color, spot.len!) : makeJellyOutpost(spot.color);
      this.body ??= Object.assign(material.clone(), { transparent: true, opacity: OPACITY });
      this.depth ??= Object.assign(this.body.clone(), { colorWrite: false });
      // Over the legal marks, which stop at render order 100.
      [this.depth, this.body].forEach((m, i) => {
        const pass = new THREE.Mesh(geometry, m);
        pass.renderOrder = 101 + i;
        this.group.add(pass);
      });
    }
    this.step(now, calm);
  }

  // A piece pops up to size; under reduced motion it is there at once. A tile only fills.
  step(now: number, calm: boolean) {
    if (!this.key) return;
    const u = calm || this.group.userData["kind"] === "tile" ? 1 : Math.min(1, Math.max(0, (now - this.start) / POP_MS));
    this.group.scale.setScalar(POP_FROM + (1 - POP_FROM) * (1 - (1 - u) ** 3));
  }

  clear() {
    this.key = "";
    this.group.userData = {};
    for (const o of this.group.children) (o as THREE.Mesh).geometry.dispose();
    this.group.clear();
  }

  dispose() {
    this.clear();
    for (const m of [this.body, this.depth, this.tile]) m?.dispose();
    this.group.removeFromParent();
  }
}
