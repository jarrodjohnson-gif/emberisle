// #3313: a frame draws less of the scene, and the picture stays the same.
//
// 1. On the crystal sea the solid scene is drawn once. The under pass draws it for the water to look through; as soon as
//    its solid things are down, their colour and depth are copied into the composer's target, and the main pass then
//    draws only the sea and the see-through things on top. Solid things sit on layer 0 only; the lights, the sea and
//    whatever is see-through are on layer 1 as well, which is all the main pass's camera sees.
// 2. The shadow map keeps the casters that have not moved. Their depths are drawn once into `still`; a frame copies
//    them into the map and draws only the movers. When a still caster moves, or a mover comes to rest, `still` is drawn
//    again. With no movers the map is not touched at all.
//
// Both copies are WebGL framebuffer blits between targets three made, so they read three's own framebuffer handles. When
// a handle is missing, or the targets differ in size or are multisampled, the frame is drawn the old way.
import * as THREE from "three";

type Fb = WebGLFramebuffer | undefined;
type Caster = THREE.Mesh & { count?: number; instanceMatrix?: { version: number }; _matricesTexture?: { version: number }; _visibilityChanged?: boolean; isSkinnedMesh?: boolean };
type Seen = { m: Float64Array; k: unknown[]; still: boolean; quiet: number };
type Pass = { clear: boolean };

// Frames a caster must hold still before its depths are kept.
const REST = 6;
const ON = !/[?&]share=0\b/.test(location.search);
const version = (a?: { version: number; data?: { version: number } } | null) => (a ? (a.data ?? a).version : -1);

export class FrameShare {
  // On: both savings. Off: every frame is drawn as before #3313 (a proof compares the two).
  on = ON;
  // How often the still depths were drawn again, and what the last frame did, for proofs.
  rebuilt = 0;
  last = { shared: false, shadow: "full" as "full" | "rebuilt" | "movers" | "kept" };

  private hook: THREE.Mesh;
  private still: THREE.WebGLRenderTarget | null = null;
  private seen = new Map<THREE.Object3D, Seen>();
  private casters: Caster[] = [];
  private held: Caster[] = [];
  private sunKey = new Float64Array(14);
  private tmp: unknown[] = [];
  private stale = true;
  private clean = false;
  private mapFb: Fb;
  private stillFb: Fb;
  private mode: "off" | "rebuild" | "hold" = "off";
  private busy = false;
  // 0: between frames. 1: armed, the frame's first draw of the scene prepares. 2: prepared. 3: the main pass is drawing.
  // 4: the main pass is drawn.
  private phase = 0;
  private copied = false;
  private want: THREE.WebGLRenderTarget | null = null;
  private always: THREE.Object3D[] = [];
  private from: THREE.WebGLRenderTarget | null = null;
  private into: THREE.WebGLRenderTarget | null = null;
  private mainCam: THREE.Camera | null = null;
  private strict: THREE.Material[] = [];

  constructor(private scene: THREE.Scene, private sun: THREE.DirectionalLight, private pass: Pass) {
    // One mesh with no area, first among the scene's children and first in the see-through list. The shadow pass reaches
    // it before any caster, and the under pass reaches it when the solid things are drawn: the two moments to copy.
    const material = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, depthTest: false, colorWrite: false, fog: false });
    // #3480: with normals, as every caster has. three keys a program by them but does not look again when only they differ, so
    // without them this mesh got a depth program of its own, and only in a frame that drew it right after a batched caster.
    const zero = new THREE.Float32BufferAttribute(9, 3);
    const geometry = new THREE.BufferGeometry().setAttribute("position", zero).setAttribute("normal", zero);
    const hook = (this.hook = new THREE.Mesh(geometry, material));
    hook.name = "frame-share";
    hook.frustumCulled = false;
    hook.renderOrder = -1e6;
    hook.onBeforeRender = (renderer) => {
      if (this.phase !== 2 || !this.into || renderer.getRenderTarget() !== this.from) return;
      const gl = renderer.getContext() as WebGL2RenderingContext;
      this.blit(gl, this.fb(renderer, this.from), this.fb(renderer, this.into), this.into.width, this.into.height, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      // RenderPass clears before it draws: not this frame, the copy is already there.
      this.copied = true;
      this.pass.clear = false;
    };
    hook.onBeforeShadow = (renderer, _object, camera) => this.shadowPass(renderer, camera);
    scene.add(hook);
    scene.onBeforeRender = (renderer, _scene, camera) => {
      const target = renderer.getRenderTarget() as THREE.WebGLRenderTarget | null;
      if (this.phase === 1) {
        this.phase = 2;
        this.prepare(renderer, target);
      } else if (this.phase === 2 && this.copied && target === this.into && !scene.overrideMaterial) {
        this.phase = 3;
        this.mainCam = camera;
        camera.layers.set(1);
        // Where the sea and a solid thing are equally deep, the one drawn later shows. Before, that was the solid thing
        // (nearly all are drawn after the sea); now the sea comes last, so it must lose the tie.
        for (const o of this.always) {
          const m = (o as THREE.Mesh).material as THREE.Material;
          if (m.transparent || m.depthFunc !== THREE.LessEqualDepth) continue;
          m.depthFunc = THREE.LessDepth;
          this.strict.push(m);
        }
      }
    };
    scene.onAfterRender = () => {
      if (this.phase === 3) this.endMain();
    };
  }

  // Before a frame's draws, outside any of them. `main` is the target the main pass draws into when an under pass comes
  // first (the crystal sea), else null; `always` are the things the under pass hides and the main pass draws.
  arm(renderer: THREE.WebGLRenderer, main: THREE.WebGLRenderTarget | null, always: THREE.Object3D[]) {
    this.last = { shared: false, shadow: "full" };
    if (!this.on) {
      // three draws the whole map; the kept depths stay good, and what moves meanwhile is seen on the next frame here.
      this.clean = false;
      return;
    }
    const map = this.sun.shadow.map as THREE.WebGLRenderTarget | null;
    if (map && (!this.still || this.still.width !== map.width || this.still.height !== map.height)) {
      this.still?.depthTexture?.dispose();
      this.still?.dispose();
      const depth = new THREE.DepthTexture(map.width, map.height, THREE.UnsignedIntType);
      this.still = new THREE.WebGLRenderTarget(map.width, map.height, { depthTexture: depth });
    }
    // Also after the graphics memory came back: three then forgets its handles, and the kept depths are gone.
    if (this.still && !this.fb(renderer, this.still)) renderer.initRenderTarget(this.still);
    this.want = main;
    this.always = always;
    this.phase = 1;
  }

  // After the frame's draws, also when one of them threw.
  release() {
    for (const o of this.held) o.castShadow = true;
    this.held.length = 0;
    this.hook.castShadow = false;
    this.mode = "off";
    this.busy = false;
    this.endMain();
    this.phase = 0;
    this.copied = false;
    this.from = this.into = null;
  }

  // The graphics memory is gone (#3111): the kept depths with it, and three's listeners on their target must go too.
  drop() {
    this.still?.depthTexture?.dispose();
    this.still?.dispose();
    this.still = null;
    this.stale = true;
  }

  dispose() {
    this.release();
    this.scene.onBeforeRender = this.scene.onAfterRender = () => {};
    this.scene.remove(this.hook);
    this.hook.geometry.dispose();
    (this.hook.material as THREE.Material).dispose();
    this.drop();
    this.seen.clear();
    this.casters = [];
  }

  private endMain() {
    for (const m of this.strict) m.depthFunc = THREE.LessEqualDepth;
    this.strict.length = 0;
    this.mainCam?.layers.set(0);
    this.mainCam = null;
    this.pass.clear = true;
    if (this.phase === 3) this.phase = 4;
  }

  private fb(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null): Fb {
    if (!target || target.samples > 0) return undefined;
    const f = (renderer.properties.get(target) as { __webglFramebuffer?: unknown }).__webglFramebuffer;
    return f instanceof WebGLFramebuffer ? f : undefined;
  }

  // A copy between two framebuffers of one size, leaving bound what was bound.
  private blit(gl: WebGL2RenderingContext, from: Fb, to: Fb, w: number, h: number, mask: number) {
    if (!from || !to) return;
    const bound = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const scissor = gl.isEnabled(gl.SCISSOR_TEST);
    if (scissor) gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, mask, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, bound);
    if (scissor) gl.enable(gl.SCISSOR_TEST);
  }

  // Inside the frame's first draw of the scene, after three has updated every world matrix and before it lists what to draw.
  private prepare(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null) {
    const scene = this.scene;
    const kids = scene.children;
    if (kids[0] !== this.hook) {
      kids.splice(kids.indexOf(this.hook), 1);
      kids.unshift(this.hook);
    }
    const into = this.want;
    const share = !!into && !!target && target !== into && target.width === into.width && target.height === into.height && !!this.fb(renderer, target) && !!this.fb(renderer, into);
    this.from = share ? target : null;
    this.into = share ? into : null;
    this.last.shared = share;

    const sm = renderer.shadowMap;
    const map = this.sun.shadow.map as THREE.WebGLRenderTarget | null;
    const shadows = sm.enabled && sm.autoUpdate && sm.type !== THREE.VSMShadowMap && !!map && !!this.still && !!this.fb(renderer, map) && !!this.fb(renderer, this.still);
    const casters: Caster[] = [];
    const walk = (o: THREE.Object3D) => {
      if (!o.visible) return;
      if ((o as THREE.Light).isLight) {
        if (share) o.layers.enable(1);
      } else {
        const material = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        if (material) {
          if (share) {
            if (Array.isArray(material) ? material.some((m) => m.transparent) : material.transparent) o.layers.enable(1);
            else o.layers.disable(1);
          }
          if (shadows && o.castShadow && o !== this.hook && ((o as THREE.Mesh).isMesh || (o as THREE.Line).isLine || (o as THREE.Points).isPoints)) casters.push(o as Caster);
        }
      }
      const c = o.children;
      for (let i = 0; i < c.length; i++) walk(c[i]!);
    };
    walk(scene);
    if (share) for (const o of this.always) o.traverse((x) => x.layers.enable(1));
    this.hook.layers.set(0);
    if (!shadows) {
      this.clean = false;
      return;
    }

    let stale = this.stale || casters.length !== this.casters.length || this.fb(renderer, map) !== this.mapFb || this.fb(renderer, this.still) !== this.stillFb;
    for (let i = 0; !stale && i < casters.length; i++) stale = casters[i] !== this.casters[i];
    this.casters = casters;
    const s = this.sun, cam = s.shadow.camera, key = this.sunKey;
    const sunAt = (i: number, v: number) => {
      if (key[i] !== v) {
        key[i] = v;
        stale = true;
      }
    };
    s.position.toArray(this.tmp as number[], 0);
    s.target.position.toArray(this.tmp as number[], 3);
    for (let i = 0; i < 6; i++) sunAt(i, this.tmp[i] as number);
    sunAt(6, cam.left);
    sunAt(7, cam.right);
    sunAt(8, cam.top);
    sunAt(9, cam.bottom);
    sunAt(10, cam.near);
    sunAt(11, cam.far);
    sunAt(12, s.shadow.mapSize.x);
    sunAt(13, s.shadow.mapSize.y);
    let movers = 0;
    for (const o of casters) {
      let e = this.seen.get(o);
      if (!e) this.seen.set(o, (e = { m: new Float64Array(16), k: [], still: false, quiet: 0 }));
      if (this.moved(o, e)) {
        e.quiet = 0;
        if (e.still) {
          e.still = false;
          stale = true;
        }
      } else if (!e.still && ++e.quiet >= REST) {
        e.still = true;
        stale = true;
      }
      if (!e.still) movers++;
    }
    this.stale = stale;
    if (stale) {
      this.mode = "rebuild";
      this.hook.castShadow = true;
    } else if (movers) {
      this.mode = "hold";
      this.hook.castShadow = true;
      for (const o of casters) {
        if (!this.seen.get(o)!.still) continue;
        o.castShadow = false;
        this.held.push(o);
      }
    } else {
      // Nothing moves: the map is the kept depths, and no shadow pass runs in this frame.
      if (!this.clean) {
        const gl = renderer.getContext() as WebGL2RenderingContext;
        this.blit(gl, this.stillFb, this.mapFb, map.width, map.height, gl.DEPTH_BUFFER_BIT);
        this.clean = true;
      }
      sm.autoUpdate = false;
      this.last.shadow = "kept";
    }
  }

  // Whether a caster's shadow may differ from the one last seen: where it is, its shape, how many of it, how it is cut.
  private moved(o: Caster, e: Seen) {
    let moved = false;
    const from = o.matrixWorld.elements, m = e.m, k = e.k;
    for (let i = 0; i < 16; i++) {
      if (m[i] !== from[i]) {
        m[i] = from[i]!;
        moved = true;
      }
    }
    const g = o.geometry, mat = o.material as THREE.MeshBasicMaterial, v = this.tmp;
    v[0] = g;
    v[1] = version(g.attributes["position"] as never);
    v[2] = version(g.index);
    v[3] = g.drawRange.start;
    v[4] = g.drawRange.count;
    v[5] = o.instanceMatrix?.version;
    v[6] = o.count;
    v[7] = o._matricesTexture?.version;
    v[8] = mat;
    v[9] = mat.visible;
    v[10] = mat.side;
    v[11] = mat.shadowSide;
    v[12] = mat.alphaTest;
    v[13] = mat.map;
    v[14] = mat.alphaMap;
    v[15] = o.frustumCulled;
    for (let i = 0; i < 16; i++) {
      if (k[i] !== v[i]) {
        k[i] = v[i];
        moved = true;
      }
    }
    // What this cannot follow cheaply always counts as moving.
    return moved || !!o._visibilityChanged || !!o.isSkinnedMesh || !!o.morphTargetInfluences?.length || !!o.customDepthMaterial || Array.isArray(mat);
  }

  // From the hook, when three's shadow pass has cleared the map and is about to draw the first caster.
  private shadowPass(renderer: THREE.WebGLRenderer, camera: THREE.Camera) {
    if (this.busy || this.mode === "off") return;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const map = this.sun.shadow.map as THREE.WebGLRenderTarget;
    if (this.mode === "hold") {
      this.blit(gl, this.stillFb, this.mapFb, map.width, map.height, gl.DEPTH_BUFFER_BIT);
      this.clean = false;
      if (this.last.shadow === "full") this.last.shadow = "movers";
      return;
    }
    // The still casters alone, by three's own shadow pass, into the map; a copy of that is kept. The pass we are in
    // then goes on with the movers alone, on top.
    this.busy = true;
    this.hook.castShadow = false;
    let movers = 0;
    for (const o of this.casters) {
      const still = this.seen.get(o)!.still;
      o.castShadow = still;
      if (!still) movers++;
    }
    const sm = renderer.shadowMap;
    try {
      sm.needsUpdate = true;
      sm.render([this.sun], this.scene, camera);
    } finally {
      for (const o of this.casters) {
        const still = this.seen.get(o)!.still;
        o.castShadow = !still;
        if (still) this.held.push(o);
      }
      this.hook.castShadow = true;
      this.busy = false;
    }
    this.mapFb = this.fb(renderer, map);
    this.stillFb = this.fb(renderer, this.still);
    this.blit(gl, this.mapFb, this.stillFb, map.width, map.height, gl.DEPTH_BUFFER_BIT);
    for (const o of this.seen.keys()) if (!this.casters.includes(o as Caster)) this.seen.delete(o);
    this.stale = false;
    this.clean = movers === 0;
    this.mode = "hold";
    this.rebuilt++;
    this.last.shadow = "rebuilt";
  }
}
