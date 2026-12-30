import type * as THREE from "three";
import { boot, chunk, steady } from "@/lib/lazy";
import { hashStr } from "@/lib/utils";
import type { Dock, Shore } from "@/lib/scene/harbor-jelly";
import type { LampGlow } from "@/lib/scene/lamp-glow";
import type { LandAppearance, LandHex, LandLook, VisibilityContext } from "@/lib/scene/land-appearance";

// #759, desk answer A on #1341 (2026-11-12): the land look's build-and-swap, moved out of the island renderer's chunk so the
// renderer stays inside its growth allowance. It is its own chunk, loaded by the renderer beside whichever look is asked for
// (jelly-board.ts and classic-board.ts export only `create`), not a static import of the looks: the browser keeps a failed
// module fetch for the life of the page, so a dependency that failed once would fail every fresh-query retry of the look's
// entry. As its own entry it retries under its own fresh query (lazy.ts). A failed import of either is the renderer's, which
// keeps the retry and the error state, unchanged.
// The contract is the approved one (docs/design/classic-board.md "Builders and ownership"): build off screen, compile, then
// swap whole in one frame; a newer request or a dispose (the generation) drops the candidate; the shore follows the board.

// What `grow` reads and writes of the renderer. The renderer passes itself; these are its own members, not copies.
export interface AppearanceHost {
  readonly stopped: boolean;
  readonly lite: boolean;
  readonly titleMode: boolean;
  readonly renderer: THREE.WebGLRenderer;
  readonly composer: { readBuffer: THREE.WebGLRenderTarget };
  readonly scene: THREE.Scene;
  readonly living: THREE.Group;
  readonly land: THREE.Group;
  readonly walk: unknown;
  readonly wayfarer: THREE.Object3D;
  readonly robberTarget: THREE.Vector3;
  slabs: (THREE.InstancedMesh & { material: THREE.Material }) | null;
  appearance: LandAppearance | null;
  lamps: LampGlow | null;
  landState: { displayed: LandLook | null; loading: boolean; error: string | null };
  readonly lastState: { hexes: { id: string; terrain: string }[]; robberHex: string | null } | null;
  readonly caps: Map<string, { emissiveIntensity: number }>;
  readonly jellyT: number;
  readonly view: VisibilityContext["view"];
  readonly orbit: { getAzimuthalAngle(): number };
  readonly tokens: THREE.Object3D[];
  readonly glyphDrop: number;
  seeLand: () => void;
  cam(): THREE.Camera;
  poseTokens(): void;
  robberSpot(hex: never): void;
  readonly coast: unknown;
  readonly docks: Dock[];
  reportLand(): void;
  whenDrawn(done: () => void): void;
  freeSpent(): void;
  swapShore(shore: Shore): void;
  terrainStats(): unknown;
  wake(): void;
}

export type GrowRequest = {
  // #2126: the seed for props and shore (land-seed.ts); it holds across a fog reveal.
  seed: string;
  hexes: readonly LandHex[];
  look: LandLook;
  alive: () => boolean;
};

// The jelly shore (docs/design/harbor-jelly-prompt.md; the owner signed it off 2026-10-16) on every full board; ?harbor=0 or
// emberisle-harbor = "plain" in storage keeps the plain beach and docks. Its own chunk, loaded while the hexes
// are built (#3382), so both can show in one frame.
const HARBOR_JELLY = (() => {
  try {
    return new URLSearchParams(location.search).get("harbor") !== "0" && localStorage.getItem("emberisle-harbor") !== "plain";
  } catch {
    return true;
  }
})();
const shoreModule = steady(() => import("@/lib/scene/harbor-jelly"));
let shoreFailed = false;
// The lamps' soft glow (lamp-glow.ts), only on a full board: the lite one has no lamps. Without its file the island is as good.
const glowModule = chunk(() => import("@/lib/scene/lamp-glow"), /\/lamp-glow-[\w-]+\.js$/);

// A look has swapped in. The first one on a board brings the shore, which follows the canonical board, independently from
// look requests; a shore that fails to load or build leaves the plain beach (said once a page).
// A failed load is asked for once more a few seconds on (#3090), then by the next board. The loading screen does not wait for that.
function shown(host: AppearanceHost, seed: string, harbor: ReturnType<typeof shoreModule.now> | null, alive: () => boolean) {
  // The bar shows this step before the frame that draws the board, which can hold the page; Start waits for the shore's, after it.
  boot.scenes = true;
  // The board is whole. The last one's materials can go (#3177), unless a newer board is on its way and wants their programs.
  const whole = () => host.whenDrawn(() => {
    boot.shore = true;
    if (alive()) host.freeSpent();
  });
  if (harbor) {
    const plain = (error?: unknown) => {
      if (!shoreFailed) console.warn("The jelly shore did not load; the plain beach stays.", error);
      shoreFailed = true;
    };
    void harbor.then((m) => {
      if (m) return m;
      plain();
      whole();
      return shoreModule.until(alive, 1);
    }).then((m) => {
      // A newer board (the generation) or a dispose drops this shore, even when the newer board has the same hexes. A fog
      // reveal keeps the board (#3180), and so its shore.
      if (!m || !alive()) return;
      host.swapShore(m.buildShore(host.coast as never, host.docks, hashStr(`${seed}|shore`)));
    }).catch(plain).finally(whole);
  } else whole();
  if (!host.lite && !host.lamps) void glowModule.load().then(({ LampGlow }) => {
    host.lamps ??= new LampGlow(host as never);
    host.wake();
  }).catch(() => {});
  (window as unknown as { __terrain: unknown }).__terrain = host.terrainStats();
  host.wake();
  performance.mark("props-end");
}

// The camera and the tokens as this frame sees them, by value.
const visibility = (host: AppearanceHost): VisibilityContext => ({
  view: host.view,
  camera: { ...host.cam().position },
  azimuth: host.view === "diorama" ? host.orbit.getAzimuthalAngle() : 0,
  tokens: host.tokens.map((token) => ({ ...token.position, glyphBottom: token.position.y - host.glyphDrop })),
});

// The renderer's current signals, given to a look before it shows: token pose and visibility, the wayfarer's hex, the glows.
export function prepare(host: AppearanceHost, appearance: LandAppearance) {
  host.poseTokens();
  appearance.setVisibilityContext(visibility(host));
  const hex = host.lastState?.hexes.find((h) => h.id === host.lastState?.robberHex);
  appearance.robber(hex && hex.terrain !== "waste" ? hex.id : null);
  for (const [id, cap] of host.caps) appearance.glow(id, cap.emissiveIntensity);
  appearance.update(host.jellyT, true, true);
  return hex;
}

// Compiles a group's shaders before it shows, not in the first frame that draws it; without parallel compile that would only
// move the same stall earlier, so there it is skipped. Compiled in place, into the composer's own target.
export async function compile(host: AppearanceHost, group: THREE.Group) {
  if (!host.renderer.extensions.has("KHR_parallel_shader_compile")) return;
  host.living.add(group);
  const was = host.renderer.getRenderTarget();
  let done: Promise<unknown>;
  try {
    host.renderer.setRenderTarget(host.composer.readBuffer);
    done = host.renderer.compileAsync(host.scene, host.cam());
  } finally {
    host.renderer.setRenderTarget(was);
    host.living.remove(group);
  }
  await done;
}

export type CreateLook = (hexes: readonly LandHex[], key: string, pause: () => Promise<boolean>, lite: boolean, holdAge: () => boolean) => Promise<LandAppearance | null> | LandAppearance | null;

// Builds the look, compiles its shaders where the browser can do it in parallel, and swaps it in whole. Rejects (after
// disposing its own candidate) if the build fails; the renderer then retries.
export async function growWith(create: CreateLook, host: AppearanceHost, { seed, hexes, look, alive }: GrowRequest) {
  const pause = () => new Promise<boolean>((resolve) => setTimeout(() => resolve(alive()), 0));
  let candidate: LandAppearance | null = null;
  const harbor = HARBOR_JELLY && !host.lite && !host.appearance ? shoreModule.now() : null;
  harbor?.catch(() => {});
  try {
    candidate = await create(hexes, seed, pause, host.lite, () => host.titleMode);
    if (!candidate) return;
    if (!alive()) return candidate.dispose();
    prepare(host, candidate);
    await compile(host, candidate.group);
    if (!alive()) return candidate.dispose();
    // Visibility and game signals may have changed while shaders compiled.
    const hex = prepare(host, candidate);
    const previous = host.appearance;
    host.seeLand = () => host.appearance?.setVisibilityContext(visibility(host));
    host.living.add(candidate.group);
    if (previous) host.living.remove(previous.group);
    host.appearance = candidate;
    host.landState.displayed = look;
    host.landState.loading = false;
    host.landState.error = null;
    if (host.slabs) {
      host.land.remove(host.slabs);
      host.slabs.dispose();
      host.slabs.material.dispose();
      host.slabs = null;
    }
    previous?.dispose();
    if (hex) {
      host.robberSpot(hex as never);
      if (!host.walk) host.wayfarer.position.copy(host.robberTarget);
    }
    host.reportLand();
    shown(host, seed, previous ? null : harbor, alive);
  } catch (error) {
    if (candidate && candidate !== host.appearance) candidate.dispose();
    throw error;
  }
}
