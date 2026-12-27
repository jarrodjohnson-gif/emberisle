import * as THREE from "three";

// #3237: one white ring spreads and fades around a placed piece's base, from the frame it touches down.
// An outpost lands at 280 ms, so 300 keeps the whole landing under 600 with a frame to spare.
export const RIPPLE_MS = 300;
const FROM = 0.24; // just outside an outpost's foot
const TO = 0.52;
const INNER = 0.86; // the band is 14% of the radius
const geo = new THREE.RingGeometry(INNER, 1, 40).rotateX(-Math.PI / 2);

type Ring = THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;

export class LandingRipple {
  readonly group = new THREE.Group();
  private rings: { mesh: Ring; start: number }[] = [];

  constructor() {
    this.group.name = "landing-ripple";
  }

  /** A ring that starts at `start` (performance.now() time). It waits unseen until then, so a board rebuild while the piece
   *  falls cannot lose or repeat it. */
  add(x: number, y: number, z: number, start: number) {
    // Over the scenery, as the corner rings are: a grove or a hill must not cut it.
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthTest: false, depthWrite: false, toneMapped: false });
    const mesh: Ring = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y + 0.01, z);
    mesh.visible = false;
    mesh.renderOrder = 97;
    this.group.add(mesh);
    this.rings.push({ mesh, start });
  }

  /** Wall-clock time, not frame time: a slow device shows fewer frames of the ring, never a longer one. */
  step(now: number) {
    this.rings = this.rings.filter(({ mesh, start }) => {
      const u = (now - start) / RIPPLE_MS;
      if (u >= 1) {
        this.group.remove(mesh);
        mesh.material.dispose();
        return false;
      }
      mesh.visible = u >= 0;
      if (u >= 0) {
        mesh.scale.setScalar(FROM + (TO - FROM) * (1 - (1 - u) ** 3));
        mesh.material.opacity = 0.95 * (1 - u * u);
      }
      return true;
    });
  }

  clear() {
    this.step(Infinity);
  }

  get active() {
    return this.rings.length > 0;
  }
}
