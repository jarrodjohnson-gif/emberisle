import * as THREE from "three";
import type { LandAppearance } from "@/lib/scene/land-appearance";

// The soft light round what burns by day: the bonfire, the kiln's mouth, the mine's lantern, the harbour's lamps and the
// wayfarer's lantern. One instanced draw a pass of quads that face the camera, not a bloom pass: the sea and the paper are brighter
// than 1 before tone mapping, so a brightness threshold would light them too. Nothing flickers.
//
// A source is any object with `userData.lamp`: its colour, the glow's width in world units and its strength. The harbour's
// lamps are one merged mesh, so the shore lists where they stand in its group's `userData.lamps`.
export type Lamp = [color: string, size: number, strength?: number];

const HARBOR: Lamp = ["#ffb04a", 0.3];
// A number token keeps this much clear round its middle on the screen (docs/design/tokens.md: 0.31), and the glow is whole
// again at the second. The quad's own fade does the rest.
export const CLEAR = [0.32, 0.46] as const;
const FADE_S = 0.25;
// The biggest island has 30 hexes, so at most 30 tokens.
const TOKENS = 30;

type Hex = { T: THREE.Matrix4; dull: number };
type Spot = { at: THREE.Vector3; lamp: Lamp; hex?: Hex; walks?: THREE.Object3D };
// What the glow reads of the renderer and its boards (their own members, not copies).
type Host = {
  readonly scene: THREE.Scene;
  readonly wayfarer: THREE.Object3D;
  readonly tokens: THREE.Object3D[];
  readonly appearance: LandAppearance | null;
  readonly shore: { group: THREE.Group } | null;
  readonly landState: { displayed: string | null };
  readonly flashes: unknown[];
  readonly marks: THREE.Group;
};
type Kinds = { kinds: { tile: { group: THREE.Group }; hexes: Hex[] }[] };

const FAR = new THREE.Vector3(1e4, 0, 1e4);
const _m = new THREE.Matrix4();

export class LampGlow {
  mesh: THREE.InstancedMesh | null = null;
  spots: Spot[] = [];
  // 1 lit, 0 out of the way of a cue.
  level = 1;
  private last = 0;
  private seen: unknown[] = [];
  private mat = new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uLevel: { value: 1 }, uTok: { value: [] } }]),
    transparent: true,
    depthWrite: false,
    fog: true,
    // Part added light, part cover: added alone it would wash out over pale sand.
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    vertexShader: /* glsl */ `
      attribute vec4 aLamp;
      uniform vec3 uTok[ ${TOKENS} ];
      varying vec4 vLamp;
      varying vec2 vP;
      varying vec2 vT;
      #include <fog_pars_vertex>
      // A view point as the screen shows it, scaled back to world units at depth z.
      vec2 seen( vec3 p, float z ) { return projectionMatrix[ 3 ][ 3 ] == 1.0 ? p.xy : p.xy * z / p.z; }
      void main() {
        vLamp = aLamp;
        vP = position.xy * 2.0;
        vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 );
        vec3 mid = mvPosition.xyz;
        mvPosition.xy += position.xy * length( instanceMatrix[ 0 ].xyz );
        // From the token nearest on the screen, whatever the view.
        float best = 1e9;
        for ( int i = 0; i < ${TOKENS}; i ++ ) {
          vec3 t = ( viewMatrix * vec4( uTok[ i ], 1.0 ) ).xyz;
          float d = distance( seen( mid, t.z ), t.xy );
          if ( d < best ) {
            best = d;
            vT = seen( mvPosition.xyz, t.z ) - t.xy;
          }
        }
        // A little toward the eye, so its own post or logs do not cut it.
        mvPosition.z += 0.12;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      uniform float uLevel;
      varying vec4 vLamp;
      varying vec2 vP;
      varying vec2 vT;
      #include <fog_pars_fragment>
      void main() {
        float f = max( 0.0, 1.0 - length( vP ) ) * smoothstep( ${CLEAR[0]}, ${CLEAR[1]}, length( vT ) );
        float wide = f * f * 0.42, core = pow( f, 9.0 ) * 0.35;
        float k = uLevel * vLamp.a;
        #ifdef USE_FOG
          k *= 1.0 - smoothstep( fogNear, fogFar, vFogDepth );
        #endif
        gl_FragColor = vec4( vLamp.rgb * ( wide * 1.7 + core * 3.0 ), wide * 0.5 + core * 0.25 ) * k;
      }`,
  });

  constructor(private host: Host) {}

  // Still on its way in or out, so the loop should draw at full rate.
  get fading() {
    return this.level !== this.goal();
  }

  // A paying hex's glow and the pulse on a legal spot say something; the lamps only look nice.
  private goal() {
    const { flashes, marks } = this.host;
    return flashes.length || marks.children.some((m) => m.userData["baseGlow"] !== undefined) ? 0 : 1;
  }

  // Before each frame is drawn. `calm` (reduced motion): no fade, only on or off.
  step(calm: boolean) {
    const { appearance, shore, tokens, landState } = this.host;
    const now = performance.now();
    const goal = this.goal();
    const by = calm ? 1 : Math.min(now - this.last, 100) / 1000 / FADE_S;
    this.last = now;
    this.level = goal > this.level ? Math.min(goal, this.level + by) : Math.max(goal, this.level - by);
    // A new board, the harbour swapping in, a look change or a fog reveal: find the lamps again.
    const kinds = landState.displayed === "jelly" ? (appearance as unknown as Kinds).kinds : [];
    const board = [appearance, shore, tokens, tokens.length, kinds.reduce((n, k) => n + k.hexes.length, 0)];
    if (board.some((x, i) => x !== this.seen[i])) {
      this.seen = board;
      this.gather(kinds);
    }
    const mesh = this.mesh;
    if (!mesh) return;
    mesh.visible = this.level > 0 && this.spots.length > 0;
    if (!mesh.visible) return;
    this.mat.uniforms["uLevel"]!.value = this.level;
    const lamp = mesh.geometry.getAttribute("aLamp") as THREE.InstancedBufferAttribute;
    this.spots.forEach((s, i) => {
      if (s.walks) {
        s.walks.updateWorldMatrix(true, false);
        s.at.setFromMatrixPosition(s.walks.matrixWorld);
        mesh.setMatrixAt(i, _m.makeScale(s.lamp[1], s.lamp[1], s.lamp[1]).setPosition(s.at));
        mesh.instanceMatrix.needsUpdate = true;
      }
      // The hex he blocks goes dark, its fire with it.
      const k = (s.lamp[2] ?? 1) * (1 - (s.hex?.dull ?? 0));
      if (lamp.getW(i) === Math.fround(k)) return;
      lamp.setW(i, k);
      lamp.needsUpdate = true;
    });
  }

  private drop() {
    this.mesh?.removeFromParent();
    this.mesh?.geometry.dispose();
    this.mesh?.dispose();
    this.mesh = null;
  }

  dispose() {
    this.drop();
    this.mat.dispose();
  }

  private gather(kinds: Kinds["kinds"]) {
    const { scene, shore, wayfarer, tokens } = this.host;
    const spots: Spot[] = (this.spots = []);
    // The stand-in slabs and the Classic look have no fires, and the lamps wait with them. The last mesh stays, unseen: with it
    // goes the shader, and the next board would compile it again.
    if (!kinds.length) return;
    const lit = (root: THREE.Object3D, add: (o: THREE.Object3D, lamp: Lamp) => void) => root.traverse((o) => {
      const lamp = o.userData["lamp"] as Lamp | undefined;
      if (lamp) add(o, lamp);
    });
    for (const k of kinds) {
      k.tile.group.updateMatrixWorld(true);
      lit(k.tile.group, (o, lamp) => {
        for (const hex of k.hexes) spots.push({ at: new THREE.Vector3().setFromMatrixPosition(o.matrixWorld).applyMatrix4(hex.T), lamp, hex });
      });
    }
    for (const at of (shore?.group.userData["lamps"] ?? []) as THREE.Vector3[]) spots.push({ at, lamp: HARBOR });
    lit(wayfarer, (o, lamp) => spots.push({ at: new THREE.Vector3(), lamp, walks: o }));
    this.drop();
    const geo = new THREE.PlaneGeometry(1, 1);
    const lamps = new THREE.InstancedBufferAttribute(new Float32Array(spots.length * 4), 4);
    geo.setAttribute("aLamp", lamps);
    const mesh = (this.mesh = new THREE.InstancedMesh(geo, this.mat, spots.length));
    spots.forEach((s, i) => {
      new THREE.Color(s.lamp[0]).toArray(lamps.array, i * 4);
      mesh.setMatrixAt(i, _m.makeScale(s.lamp[1], s.lamp[1], s.lamp[1]).setPosition(s.at));
    });
    mesh.name = "lamp-glow";
    mesh.frustumCulled = false;
    mesh.renderOrder = 4;
    // The tokens' own positions, so a token that moves takes its clear ring with it.
    this.mat.uniforms["uTok"]!.value = Array.from({ length: TOKENS }, (_, i) => tokens[i]?.position ?? FAR);
    scene.add(mesh);
  }
}
