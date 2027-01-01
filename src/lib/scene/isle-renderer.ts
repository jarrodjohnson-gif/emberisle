import * as THREE from "three";
import {
  CAP_LEVEL,
  DIORAMA_AZIMUTH,
  DIORAMA_POLAR,
  playOrtho,
  CLASSIC_ISLE,
  isleShape,
  TouchGesture,
  PICK_EDGE,
  PICK_VERTEX_RADIUS,
  chromeInsets,
  defaultView,
  fitDiorama,
  freeMaxDistance,
  hudInsets,
  playHole,
  isSelectTap,
  pickBest,
  overheadReach,
  pickReach,
  tapSlop,
  type DioramaFit,
  type IsleShape,
  type Insets,
  type OrthoFit,
  type PlayView,
  type Rect,
} from "@/lib/scene/mobile-fit";
import { RAIL_WIDE } from "@/lib/rail-fits";
import { clampZoom, glideProgress, safeEyeDistance } from "./camera.ts";
import { calcPanLimit, clampPanOffset, PAN_DEAD } from "./pan-zoom.ts";
import { readViewport } from "../viewport";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import type { SSAOPass } from "three/addons/postprocessing/SSAOPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { worldOfHex } from "@/lib/game/board";
import { HEX_SIZE, SQRT3, hexCorners, hexesInRadius, vertexId } from "@/lib/game/hex";
import { mulberry32 } from "@/lib/game/random";
import { hashStr } from "@/lib/utils";
import { dealSeeder } from "./land-seed";
import { LAND_MS } from "@/lib/scene/landing";
import { LandingDust } from "@/lib/scene/landing-dust";
import { LandingRipple } from "@/lib/scene/landing-ripple";
import { PendingGhost, type GhostSpot } from "@/lib/scene/pending-ghost";
import { BotCues, footprint, type CueTarget } from "@/lib/scene/bot-cues";
import { boot, chunk } from "@/lib/lazy";
import { LIGHT, PAINT, RIM, TOKEN_EDGE } from "@/lib/scene/palette";
import { BLOCK_H, ROBBER_HEX_DIM, robberHexDim, setRobberHexDim, TILE_Y } from "@/lib/scene/jelly-dims";
export { ROBBER_HEX_DIM, robberHexDim };
import type { JellyBoard, JellyStats } from "@/lib/scene/jelly-board";
import type { LandAppearance, LandHex, LandLook, LandStatus } from "@/lib/scene/land-appearance";
import type { AppearanceHost } from "@/lib/scene/appearance-controller";
import type { Dock, Shore } from "@/lib/scene/harbor-jelly";
import type { ExtrasScene } from "@/lib/scene/extras-scene";
import type { AwardMarkers } from "@/lib/scene/award-markers";
import type { LampGlow } from "@/lib/scene/lamp-glow";
import { boxOf, findSpot, meets, type DiceSpot } from "@/lib/scene/dice-spot";
import type { PayoutFlights } from "@/lib/scene/payout-flight";
import { FrameShare } from "@/lib/scene/frame-share";
import { OceanLife } from "@/lib/scene/ocean-life";
import { makeBruno, SCALE as BRUNO_SCALE, type Bruno } from "@/lib/scene/bruno";
import { RatRun, type RatScene } from "@/lib/scene/rat-robbery";
import type { PublicRobbery } from "@/lib/game/robbery";
import { freePieceShapes, makeJellyOutpost, makeJellyPath, makeJellyStronghold } from "@/lib/scene/pieces-jelly";
import { CAUSTIC_GLSL, PAPER, SPLASH, addSplashRings, makeCrystalSea, makeFloorProps, makeSeaFloor, makeSplashes, makeSwell, makeWash, nearestCoast, type SeaUniforms, type WaterPath, type WaterStatus } from "@/lib/scene/crystal-water";
import { Wobble } from "@/lib/scene/wobble";
import { haptics, play, touchHex } from "@/lib/sound";
import { payingHexes } from "@/lib/game/rules";
import { type GameState, type HarborKind, type HexCell, type Terrain, type Vertex } from "@/lib/game/types";

// The y of a hex's top surface: the jelly block's flat pad (the token) and its rim (the pieces) are exactly here, the same on
// every kind (docs/design/hex-jelly-prompt.md "THE BLOCK").
export function topOf(_terrain: Terrain) {
  return TILE_Y + BLOCK_H;
}

// The Hex Jelly scenes load as their own chunk; the board shows plain slabs until every scene is built, then the island swaps
// in whole (the owner, 2026-10-16: wait for it, no pop-in). A failed load leaves the slabs (the board still plays) and tries
// again a few seconds on (five times at most), under a fresh query: the browser remembers a module that failed for the life of the page (lazy.ts).
const landModules = {
  jelly: chunk(() => import("@/lib/scene/jelly-board"), /\/(jelly-board|hex-jelly)-[\w-]+\.js$/),
  classic: chunk(() => import("@/lib/scene/classic-board"), /\/classic-board-[\w-]+\.js$/),
};
// #1341: the shared build-and-swap is its own entry, so a failed fetch of it retries under its own fresh query.
const controller = chunk(() => import("@/lib/scene/appearance-controller"), /\/appearance-controller-[\w-]+\.js$/);
// #743: the path banner and army flag load the first time a game has a holder.
const extrasModule = chunk(() => import("@/lib/scene/extras-scene"), /\/extras-scene-[\w-]+\.js$/);
const awardModule = chunk(() => import("@/lib/scene/award-markers"), /\/award-markers-[\w-]+\.js$/);
// #1923: the payout goods' flights, loaded once a table is in play (docs/design/payout-flight.md).
const flightModule = chunk(() => import("@/lib/scene/payout-flight"), /\/payout-flight-[\w-]+\.js$/);
const loadLand = (look: LandLook) => Promise.all([landModules[look].load(), controller.load()]);
// #3180: puts the hexes a fog reveal uncovers on the board that is up; loaded once a fog board shows.
const revealModule = chunk(() => import("@/lib/scene/jelly-reveal"), /\/jelly-reveal-[\w-]+\.js$/);
const JELLY_RETRY_MS = 4000;
// The jelly pieces (#638, pieces-jelly-prompt.md); ?pieces=slab keeps the slab pieces (for the classic look, #641).
const JELLY_PIECES = (() => {
  try {
    return new URLSearchParams(location.search).get("pieces") !== "slab";
  } catch {
    return true;
  }
})();
// How far beside a hex's token the wayfarer stands (robberSpot).
const WAYFARER_ASIDE = 0.43;
type TerrainStats = { ready: boolean } & Omit<JellyStats, "quality" | "objects">;
// The stand-in slab and the unseen pick block: a hex prism the jelly block's size (corners at 30 + 60k degrees, as the
// board's pointy-top hexes), standing on its base.
const SLAB_GEO = new THREE.CylinderGeometry(HEX_SIZE * 0.98, HEX_SIZE * 0.98, BLOCK_H, 6).translate(0, BLOCK_H / 2, 0);
const PICK_MAT = new THREE.MeshBasicMaterial({ visible: false });
PICK_MAT.userData["shared"] = true;
const _slab = new THREE.Matrix4();
const _edgeMat = new THREE.Matrix4();
const _edgePos = new THREE.Vector3();
const _edgeRot = new THREE.Quaternion();
const _edgeScale = new THREE.Vector3();
const _slabColor = new THREE.Color();
// #2121: fog, in the palette's own colours: the pale aqua sky for the slab and white puffs, both lit by a glow of the sky. `lit` halves
// the slab's own colour so the warm key light cannot tan it. An instance's colour is a grey: 1, or `dull` under the wayfarer.
const FOG = { top: LIGHT.sky, puff: "#ffffff", dull: 0.35, lit: 0.3 } as const;
const FOG_PUFFS = 5;
const FOG_PUFF = new THREE.SphereGeometry(1, 16, 8);
// The glow follows the instance colour too, so the wayfarer's fog dims in its light as well as its diffuse.
function fogMaterial(p: THREE.MeshStandardMaterialParameters) {
  const m = new THREE.MeshStandardMaterial(p);
  m.onBeforeCompile = (s) => {
    s.fragmentShader = s.fragmentShader.replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\n#ifdef USE_COLOR\ntotalEmissiveRadiance *= vColor.rgb;\n#endif");
  };
  return m;
}
type Highlights = { vertices: string[]; edges: string[]; hexes: string[] };
// The paying-hex flash (docs/design/dice.md): the hex glows in over --duration-base, then fades linearly out by 600 ms.
const FLASH_IN_S = 0.22;
const FLASH_S = 0.6;
const FLASH_PEAK = 0.35;
// #3234: the white ring a paying hex shows as the dice land. The person's own roll waits this long for its dice to land
// (Dice.tsx lets go sooner); past it the hexes pay without them.
const PAY_RING_S = 0.32;
const PAY_RING = new THREE.RingGeometry(0.72, 0.79, 48).rotateX(-Math.PI / 2);
const LAND_BY_MS = 600;
// The pulse token (polish.md "Motion"): legal corners and paths breathe once per 1.2 s.
const LEGAL_PULSE_S = 1.2;
// The legal-corner ring (#830): wide enough to see from the default view, outlined dark so it holds on every terrain.
const VERTEX_RING = { radius: 0.2, tube: 0.04, outline: 0.025, outlineColor: 0x1c120a } as const;
// A corner that already holds a home (a Stronghold upgrade) gets a halo on the ground around the piece, never on it (owner
// card on PR #848, Fable spec, 2026-11-01): the piece's base ends at 0.276, so the halo's dark outline (0.285 out) meets the
// base's own dark rim and the white band (0.31 to 0.39) sits outside it. Depth-tested, so the house stands in front of it.
const HOME_HALO = { radius: 0.35, tube: 0.04, outline: 0.025 } as const;
// The warm orange-white glow a paying piece takes on a roll.
const WARM_GLOW = 0xffd27a;
// The legal-corner rings and discs glow plain white (#830, owner q848-glow-v2: "Keep it white"); the dark outline carries the contrast.
const RING_GLOW = 0xffffff;
// #3227: a legal path is the corner ring's twin, a white bar tinted by the seat inside a dark outline, drawn over trees and
// mountains. A tapped one fills with the seat's colour. Ivory keeps the wider outline Jarrod picked (#590), and as its two
// fills are close, a tapped ivory bar's outline grows by `picked`. `extra` is added to the bar's length.
const EDGE_OUTLINE = { w: 0.24, extra: 0.08, color: VERTEX_RING.outlineColor, picked: 1.4 } as const;

// The two views in play (docs/design/camera-light.md). Overhead: a frustum and a look-at point from the fit to the HUD hole,
// and the eye on an orbit around that point, ORBIT_RADIUS out. Diorama (the default, #597): a perspective eye on an orbit
// around the island's centre, its lens shifted onto the hole, `dist / zoom` out. Home is the fitted angle at zoom 1; a drag
// orbits, a wheel or a pinch zooms, and Home, a double tap or a double click on empty board glides back over GLIDE_MS
// (instant under reduced motion). A HUD that grows or shrinks glides the fit alone and leaves the eye where the player put it.
// The frustum keys are the overhead view's, the lens keys (`focal`, `dist`, `cx`, `cy`) the diorama's; each view leaves the
// other's at 0.
type Pose = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  tx: number;
  tz: number;
  focal: number;
  dist: number;
  cx: number;
  cy: number;
  polar: number;
  azimuth: number;
  zoom: number;
};
const FIT_KEYS: (keyof Pose)[] = ["left", "right", "top", "bottom", "tx", "tz", "focal", "dist", "cx", "cy"];
const NO_FIT = { left: 0, right: 0, top: 0, bottom: 0, tx: 0, tz: 0, focal: 0, dist: 0, cx: 0, cy: 0 };
const EYE_KEYS: (keyof Pose)[] = ["polar", "azimuth", "zoom"];
const ORBIT_RADIUS = 18;
const GATE_EVENTS = ["pointerdown", "pointermove", "pointerup", "pointercancel", "lostpointercapture"] as const;
const GLIDE_MS = 280;
// Frames after a resize that measure the hole again: the HUD settles into its new layout a frame or two after the event.
const RELAYOUT_FRAMES = 4;
// #3111: how long a lost graphics context may stay away, page in view, before the canvas gives it up.
const CONTEXT_WAIT_MS = 4000;
const DOUBLE_TAP_MS = 350;
const DOUBLE_TAP_PX = 32;
const _eye = new THREE.Vector3();
const _sph = new THREE.Spherical();
const _lifted = new THREE.Spherical();
const _held = new THREE.Vector3();
const _p = new THREE.Vector3();
const _q = new THREE.Vector3();
const _n = new THREE.Vector3();
const _sea = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

// Number tokens (docs/design/tokens.md): one size in every view and at every zoom (#599, the owner: "consistent across the
// full game"), a cream disc TOKEN_R across its radius and TOKEN_H thick with a face TOKEN_FACE in radius. In the diorama view
// each turns to face the camera's azimuth and pitches TOKEN_TILT toward it, resting on its near edge.
export const TOKEN_TILT = (22 * Math.PI) / 180;
export const TOKEN_R = 0.26;
export const TOKEN_H = 0.05;
export const TOKEN_FACE = 0.245;
// How far a tilted token is lifted so its near edge stays where the flat disc's underside was.
export const TOKEN_LIFT = TOKEN_R * Math.sin(TOKEN_TILT) + (TOKEN_H / 2) * Math.cos(TOKEN_TILT) - TOKEN_H / 2;

type DockPosition = { id: string; kind: HarborKind; x: number; y: number };

export class IsleRenderer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 80);
  private persp = new THREE.PerspectiveCamera(24, 1, 0.5, 160);
  // Free on the title and in the lobby; in play, the player's choice from the table menu, or with none, `defaultView` for
  // the canvas's shape (overhead on a portrait canvas, the diorama otherwise).
  view: "free" | PlayView = "free";
  private viewChoice: PlayView | null = null;
  // The diorama lens as last posed: focal length (px), fitted distance, and where its axis meets the canvas.
  private fitUpright = false;
  private lens: DioramaFit = { focal: 1, dist: 1, cx: 0, cy: 0 };
  private tokens: THREE.Object3D[] = [];
  private pending: { kind: string; id: string } | null = null;
  private downType = "mouse";
  private gesture = new TouchGesture();
  private lastTap = { t: 0, x: 0, y: 0, empty: false };
  // Set once a single pointer has moved past the tap slop; an out-and-back drag ends where it began and must not place.
  private dragged = false;
  private plopTimer: ReturnType<typeof setTimeout> | null = null;
  private safeProbe: HTMLDivElement;
  private controls: OrbitControls;
  private orbit: OrbitControls;
  // The fit the play view is on, null until the view is first shown; `shownAt` is `renders` when it was switched to.
  private fit: OrthoFit | DioramaFit | null = null;
  private shownAt = -1;
  private glide: { from: Pose; to: Pose; keys: (keyof Pose)[]; start: number } | null = null;
  // The hole is re-measured on the next frame after a view or state change (React has committed the HUD by then), never on
  // HUD housekeeping alone (a timed notice leaving, the Place chip): the camera moves with the game, and an idle board idles.
  private refitDue = false;
  private textWatch = new ResizeObserver(() => this.remeasure());
  private relayout = 0;
  private sizeW = 0;
  private sizeH = 0;
  private keyboardShrunk = false;
  private keyboardSettle = 0;
  private unshrunkH = 0;
  private unshrunkTop = 0;
  private unshrunkWorldH = 0;
  private unshrunkDiorama: DioramaFit | null = null;
  private parent: HTMLElement | null = null;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private land = new THREE.Group();
  private pieces = new THREE.Group();
  private marks = new THREE.Group();
  private living = new THREE.Group();
  private pickables: THREE.Object3D[] = [];
  private composer!: EffectComposer;
  // #1857: null until the lazy ssao-attach chunk arrives, a moment after the first frame.
  private ssao: SSAOPass | null = null;
  private renderPass!: RenderPass;
  private wayfarer: THREE.Group;
  // The wayfarer's figure (bruno.ts): his idle peeking and his scurry.
  private bruno: Bruno;
  // #1926: his rat's run to a robbery's victim and back with a card. Its own group: never in pieces, marks or pickables.
  private rat: RatRun;
  private oceanLife = new OceanLife();
  // Touch the sea (crystal-water.md): the live splashes, the tiles giving under a tap, and where a drag on the water last stirred.
  private splash = makeSplashes();
  private wobble = new Wobble();
  private trail: { x: number; z: number; t: number } | null = null;
  private boats: THREE.Group[] = [];
  // Each dock as buildLand found it, its plain pier, and the jelly shore once it swaps in.
  private docks: Dock[] = [];
  private piers: THREE.Mesh[] = [];
  private shore: Shore | null = null;
  private liteMarkTex: THREE.CanvasTexture | null = null;
  private beach!: THREE.Mesh;
  // The crystal sea's own lace, kept while a shore's moved one stands in for it.
  private baseWash: THREE.Mesh | null = null;
  // The island's Hex Jelly scenes, batched (jelly-board.ts), once built; until then `slabs` stand in.
  private get jelly(): JellyBoard | null { return this.landState.displayed === "jelly" ? this.appearance as JellyBoard | null : null; }
  private appearance: LandAppearance | null = null;
  // The lamps' glow, once appearance-controller.ts has loaded it.
  private lamps: LampGlow | null = null;
  private landState: Omit<LandStatus, "quality" | "ready"> = { requested: "jelly", displayed: null, loading: false, error: null };
  private appearanceRetry: ReturnType<typeof setTimeout> | undefined;
  onLand: (status: LandStatus) => void = () => {};
  // Hands the shown look this frame's camera and tokens; appearance-controller.ts installs it with the first look.
  seeLand = () => {};
  // A token's glyph bottom, below its centre (the look keeps the numeral in sight).
  readonly glyphDrop = 0.13 * (TOKEN_FACE / 0.29);
  // Whether the GPU is software, and whether the board is lite (the ground only).
  software = false;
  lite = false;
  private slabs: THREE.InstancedMesh | null = null;
  // #2121: the fog on the hexes this seat has not revealed, drawn by the renderer itself (a look never builds them).
  private fog: THREE.InstancedMesh | null = null;
  private fogPuffs: THREE.InstancedMesh | null = null;
  private fogIds: string[] = [];
  private landGen = 0;
  private boardGen = 0; // bumped per board build; the dock marks drop on a rebuild, not on a look switch
  // The scenes' clock as last advanced (they hold at it under reduced motion).
  private jellyT = 0;
  private lastLand: string | null = null;
  private seedOf = dealSeeder();
  // The generation whose board a fog reveal is joining now, or -1 (#3180).
  private filling = -1;
  private oceanSeed: string | null = null;
  private lastSeq = -1;
  private lastState: GameState | null = null;
  // Scene proofs read these by property (pieces-land, landing-dust, tokens, watch-ui).
  lastHi: Highlights = { vertices: [], edges: [], hexes: [] };
  lastInteractive = false;
  // #438: each piece on the board by key ("e:<edge>" / "v:<vertex>") and its kind, and when the ones still landing were
  // placed (performance.now()), so a rebuild mid-fall carries the fall over to the new mesh instead of restarting it.
  private placed = new Map<string, PieceKind>();
  private landStart = new Map<string, number>();
  private landings: { obj: THREE.Object3D; kind: PieceKind; start: number; restY: number; dusted?: boolean }[] = [];
  private dust = new LandingDust();
  private ripple = new LandingRipple();
  // #3291: the piece or tile a tap has picked, before Place. Its own group: never in pieces, marks or pickables.
  private ghost = new PendingGhost();
  // #722: the decorative cue under a bot's line. Its own group: never in marks or pickables.
  private cues = new BotCues();
  private legalIds = new Set<string>();
  // #743: the award markers once their chunk is in, and the hole the play view is fitted to.
  private awards: AwardMarkers | null = null;
  // The table extras' volcano, flag and bottles, once a game has extras.
  private extras: ExtrasScene | null = null;
  private awardHole: Insets | null = null;
  // #541: the winner's markers (their keys' first letters) and when they flip on.
  private awardFlip: { keys: string; at: number } | null = null;
  // An armed Upgrade: only the player's own outposts are legal, so a touch tap on one raises it at once, with no Place chip.
  private oneTap = false;
  // A build is armed (#667): a tap on a hex is aimed at a placement, so it makes no touch sound.
  private armed = false;
  private down = { x: 0, y: 0 };
  private stopped = false;
  private robberTarget = new THREE.Vector3();
  private walk: { from: THREE.Vector3; to: THREE.Vector3; start: number; hops: number; dur: number } | null = null;
  private lantern: THREE.MeshStandardMaterial;
  // Each land hex's glow by hex id (its level read as `emissiveIntensity`, as when it was the cap's), and the flashes under
  // way (age in seconds, advanced by the frame's dt). The jelly board warms each hex by its level.
  caps = new Map<string, { emissiveIntensity: number }>();
  private payingPieces: { key: string; owner: string; age: number; delay: number; sounded: boolean }[] = [];
  private payerSeat: string | true | undefined;
  // #1923: the payout flights once their chunk is in; the roll moment's hold on the centre; the session they belong to (a
  // change cancels them and the next state is a silent baseline).
  private flights: PayoutFlights | null = null;
  private momentUp = false;
  // #3234: the dice are in the air, and the roll whose paying hexes wait for them.
  private tumbling = false;
  private held: { state: GameState; until: number } | null = null;
  private payRings = new THREE.Group();
  private payRingMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthTest: false });
  private diceAt: { key: string; spot: DiceSpot } | null = null;
  private flightKey = "";
  private flightFresh = false;
  private flashes: { mat: { emissiveIntensity: number }; id: string; age: number }[] = [];
  private clock = new THREE.Timer();
  private water = makeWater();
  // The crystal sea, or the simple shader when the GPU cannot render to a float target, the one-time probe finds it slow, or
  // the player chose Simple in the table menu (crystal-water.md). Reported through `onWater`.
  // Every load starts simple; only a saved Crystal choice or a passed probe switches it (software GL stays cheap while a
  // reloaded page rejoins its table).
  waterPath: WaterPath = "simple";
  onWater: (w: WaterStatus) => void = () => {};
  // The play view now shown, for the table menu's View row.
  onView: (v: PlayView) => void = () => {};
  onDocks: (docks: DockPosition[]) => void = () => {};
  onDock: (id: string) => boolean = () => false;
  private dockPositions: DockPosition[] = [];
  private docksDirty = true;
  private choice: WaterPath | null = null;
  private waterSet = false;
  private probed: { path: WaterPath; ms: number } | null = null;
  private probe: { stage: WaterPath; frames: number; ms: number } | null = null;
  private crystalOk = false;
  // #3289: the crystal sea's frame time as the probe measured it (at a pixel ratio of at most 2, with no multisampling), or
  // null until it has. Only a GPU with time to spare draws sharper than before, so a slow one keeps its picture and its cost,
  // and the picture only ever steps up, once.
  private crispMs: number | null = null;
  // Up to SMOOTH_MS the scene is multisampled (about a fifth more per frame, inside the sea's 22 ms budget). Up to FINE_MS a
  // screen finer than 2 gets its full pixel ratio, up to 3: 2.25 times the pixels, still under 16 ms.
  private static readonly SMOOTH_MS = 16;
  private static readonly FINE_MS = 7;
  // Sharper drawing is given up for good (this page, and this tab's reloads after a lost context) when moving frames run
  // late or the browser drops the graphics context: a warm phone, or one short of graphics memory, goes back to the
  // picture and cost it had before #3289.
  private plain = crispOff();
  private pace = { n: 0, late: 0, streak: false, lost: false, watched: false };
  private onSharpLost = () => {
    // Remembered for a reload of this tab too: a context lost for want of memory would be lost again.
    crispOff(true);
    this.plain = this.pace.lost = true;
  };
  private motion = { value: 1 };
  // The sea's shared clock, motion and paper fade (inner and outer radius), for the crystal sea, its floor and the simple sea.
  private sea!: SeaUniforms;
  // The scene without the crystal sea, colour and depth, drawn each crystal frame for the sea to refract and absorb.
  // Allocated on the first crystal frame.
  private under: THREE.WebGLRenderTarget | null = null;
  private share!: FrameShare;
  private opaqueSea!: THREE.Mesh;
  // The crystal sea, its edge strip, the floor and its props, and the CPU wave field: built on the first switch to crystal,
  // so a page on the simple sea does no more at boot than before the crystal sea existed.
  private coast!: ReturnType<typeof coastLoop>;
  // #1607: the island's measured shape (its middle and extents) for the fits, and the hexes it was measured from.
  private isle: IsleShape = CLASSIC_ISLE;
  private isleCells = CLASSIC_CELLS;
  private crystal: { group: THREE.Group; sea: THREE.Mesh; wash: THREE.Mesh; swell: ReturnType<typeof makeSwell> } | null = null;
  // The probe waits for a settled client (setSettled), then a second with no pointer on the canvas.
  private settledAt = 0;
  private lastPointer = 0;
  private titleMode = false;
  private lastFrame = 0;
  // Until when the loop runs at full rate: a drag, a camera move, a walk or a state change holds it there for 1 s (#331).
  private busyUntil = 0;
  private lastMarks = "";
  private marksKey: string | null = null;
  private wasCalm = false;
  // prefers-reduced-motion (#382): nothing ambient moves, and the loop draws only on a change.
  private calmMq = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  // Frames drawn; the idle proof counts them.
  renders = 0;
  // #1385: run once the next frame is drawn. New materials link their shaders on their first draw, which in software GL
  // holds the main thread; the loading screen's steps finish after that frame, so Start never opens onto it.
  // appearance-controller calls this through AppearanceHost; the grow cast hides that read.
  private afterDraw: (() => void)[] = [];
  // #3382: something has changed since the last drawn frame. Every change calls wake, or reduced motion would not show it.
  private stale = true;
  // That frame can hold the page for a second, so behind the sky it first leaves the loading bar two frames to show its last step.
  private hold = 0;
  whenDrawn(done: () => void) {
    this.hold = 2;
    this.afterDraw.push(done);
    this.wake();
  }
  private foam!: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private coastMiter = new Map<string, { mx: number; mz: number }>();
  private coastOrder: string[] = [];
  private onPick: (kind: "hex" | "vertex" | "edge", id: string) => void;
  private onSelect: (sel: { kind: "hex" | "vertex" | "edge"; id: string } | null) => void;

  constructor(
    canvas: HTMLCanvasElement,
    onPick: (kind: "hex" | "vertex" | "edge", id: string) => void,
    onSelect: (sel: { kind: "hex" | "vertex" | "edge"; id: string } | null) => void = () => {},
  ) {
    this.onPick = onPick;
    this.onSelect = onSelect;
    this.safeProbe = document.createElement("div");
    this.safeProbe.style.cssText =
      "position:fixed;visibility:hidden;box-sizing:content-box;width:1rem;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)";
    document.body.appendChild(this.safeProbe);
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "high-performance" });
    } catch (err) {
      this.safeProbe.remove();
      if (err && typeof err === "object") {
        (err as { isWebGL?: boolean }).isWebGL = true;
      }
      throw err;
    }

    try {
    // Frame cost tracks pixels (#310). The crystal sea runs at up to 2 everywhere (every player's phone is an iPhone Pro class
    // GPU); `applyWater` keeps 1.5 on a phone for the simple sea (2.25x the pixels of 1, against 4x at 2).
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.coarse() ? 1.5 : 2));
    this.renderer.setClearColor(PAPER, 1);
    // A software GPU (SwiftShader, llvmpipe: CI, and machines with no GPU) builds the lite board (jelly-board.ts): there the
    // drawing shares the CPU with the page, and the full scenes' build and frames starve it. `emberisle-jelly` in storage
    // ("full" or "lite") overrides either way; the proofs of the scenes themselves ask for full.
    {
      const gl = this.renderer.getContext();
      const dbg = gl.getExtension("WEBGL_debug_renderer_info");
      this.software = /swiftshader|llvmpipe|softpipe|software/i.test(String(gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER)));
      let saved: string | null = null;
      try {
        saved = localStorage.getItem("emberisle-jelly");
      } catch {
        // Storage blocked: the default.
      }
      this.lite = saved === "full" ? false : saved === "lite" ? true : this.software;
      // One line the owner can read off a phone's console: which board, and why.
      console.info(`Emberisle board: ${this.lite ? "lite (the jelly ground)" : "full Hex Jelly scenes"}${saved ? ` (emberisle-jelly=${saved})` : this.software ? " (software GPU)" : ""}`);
    }
    // A lost context takes its fences with it: drop ours, or ambient frames would wait on it for good.
    canvas.addEventListener("webglcontextlost", this.onContextLost);
    canvas.addEventListener("webglcontextrestored", this.onContextRestored);
    // `?fps` on the page's address: a small overlay of the frame's cost (frame interval, the draw's CPU time, the GPU's lag
    // behind it by fence), draw calls and triangles, for reading numbers off a phone.
    if (new URLSearchParams(location.search).has("fps")) this.fps = makeFps(this.renderer);
    // #3178: three starts anew after a loss but leaves its listeners on what it had sent; the shapes outlive a loss, so take them off.
    canvas.addEventListener("webglcontextlost", freePieceShapes);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.camera = new THREE.PerspectiveCamera(32, 1, 0.1, 80);
    this.camera.position.set(6.6, 9.1, 7.4);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.minDistance = 10;
    this.controls.maxDistance = 18;
    this.controls.maxPolarAngle = 1.02;
    this.controls.minPolarAngle = 0.7;
    this.controls.target.set(0.15, 0.05, 0);
    this.controls.autoRotateSpeed = 0.28;
    this.calmMq?.addEventListener("change", this.onCalm);
    this.controls.addEventListener("start", this.wake);
    this.controls.addEventListener("change", this.onCameraChange);
    this.orbit = new OrbitControls(this.ortho, canvas);
    this.orbit.enabled = false;
    // No damping: the board stops where the pointer stops, and nothing drifts after a glide home.
    this.orbit.enableDamping = false;
    // Two fingers (or the right button) pan along the ground; the target stays at cap level and within PAN_RADIUS of home.
    this.orbit.screenSpacePanning = false;
    this.orbit.minZoom = 0.8;
    this.orbit.maxZoom = 2.4;
    this.orbit.minPolarAngle = 0.12;
    this.orbit.maxPolarAngle = 1.15;
    this.orbit.addEventListener("start", this.wake);
    this.orbit.addEventListener("change", this.onCameraChange);

    this.scene.fog = new THREE.Fog(PAPER, 26, 52);
    // A lit board on a table (polish.md "The board look target", #135): one warm key lamp carries the light, so the
    // slabs shade on their sides and every prop casts a soft shadow; the sky and ground bounce are low and nearly grey,
    // so the caps' own paint is the colour on screen. No flat ambient: that was what washed the caps out.
    this.scene.add(new THREE.HemisphereLight(0xe9e4da, 0xc8ad86, 0.55));
    const sun = new THREE.DirectionalLight(0xffe3bd, 2.1);
    sun.position.set(8, 16, 6);
    sun.castShadow = true;
    // 1024 over 18 units, blurred 6 texels: shadow edges soften over about a tenth of a hex, like a lamp, not the noon sun.
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.radius = 6;
    sun.shadow.camera.left = -9;
    sun.shadow.camera.right = 9;
    sun.shadow.camera.top = 9;
    sun.shadow.camera.bottom = -9;
    sun.shadow.bias = -0.0003;
    this.scene.add(sun);
    const fill = new THREE.DirectionalLight(0xd9e4ea, 0.3);
    fill.position.set(-8, 8, -4);
    this.scene.add(fill);

    // Water, beach, and foam (docs/design/ocean.md). Built once: the outline does not change when the isle is dealt.
    this.opaqueSea = new THREE.Mesh(new THREE.CircleGeometry(48, 64), this.water);
    this.opaqueSea.rotation.x = -Math.PI / 2;
    this.opaqueSea.position.y = -0.02;
    this.scene.add(this.opaqueSea);
    this.scene.add(this.oceanLife.group, this.oceanLife.fish);

    this.sea = { uTime: this.water.uniforms["uTime"]!, uMotion: this.motion, uFade: { value: new THREE.Vector2(11, 22) }, ...this.splash.uniforms };
    this.water.uniforms["uFade"] = this.sea.uFade;
    addSplashRings(this.water, this.sea);
    // The crystal sea refracts a half-float copy of the scene.
    const ext = this.renderer.extensions;
    this.crystalOk = this.renderer.capabilities.isWebGL2 && (ext.has("EXT_color_buffer_float") || ext.has("EXT_color_buffer_half_float"));
    const beach = (this.beach = new THREE.Mesh(undefined, new THREE.MeshStandardMaterial({ color: 0xe8d7b0, roughness: 1, metalness: 0 })));
    beach.position.y = 0.015;
    beach.receiveShadow = true;
    this.scene.add(beach);

    this.foam = new THREE.Mesh(undefined, new THREE.MeshBasicMaterial({ color: 0xe8f8f8, transparent: true, opacity: 0.32, depthWrite: false }));
    this.foam.position.y = 0.028;
    this.scene.add(this.foam);
    this.traceCoast(hexesInRadius(2), 0, 0);

    this.bruno = makeBruno();
    this.wayfarer = this.bruno.g;
    this.lantern = this.bruno.lantern;
    this.living.add(this.wayfarer);
    this.rat = new RatRun(this.bruno.rat, this.bruno.ratBody, BRUNO_SCALE);
    this.scene.add(this.land, this.living, this.pieces, this.marks, this.payRings, this.dust.group, this.ripple.group, this.ghost.group, this.cues.group, this.rat.group);

    canvas.style.touchAction = "none";
    canvas.addEventListener("pointerdown", this.onDown);
    canvas.addEventListener("pointerup", this.onUp);
    canvas.addEventListener("pointermove", this.onMove);
    canvas.addEventListener("pointercancel", this.onCancel);
    this.parent = canvas.parentElement;
    // Capture phase on the shell, so the pinch gate sees a move before the orbit controls do.
    for (const t of GATE_EVENTS) this.parent?.addEventListener(t, this.gate, true);
    // OrbitControls' private pan step; the gate holds a pinch's midpoint still. If a three.js upgrade drops it, pinch just pans a little.
    const oc = this.orbit as unknown as { _pan?: (x: number, y: number) => void };
    const pan = oc._pan?.bind(this.orbit);
    if (pan) oc._pan = (x, y) => this.panOpen && pan(x, y);
    window.addEventListener("resize", this.resize);
    // A phone's bars sliding in or out move the visual viewport without always firing a window resize.
    window.visualViewport?.addEventListener("resize", this.onViewport);
    window.addEventListener("keydown", this.onKey);
    // Focus moving into or out of the chrome (the keyboard PlaceList shows while focused) changes the hole.
    this.parent?.addEventListener("focusin", this.remeasure);
    this.parent?.addEventListener("focusout", this.onFocusOut);
    this.parent?.addEventListener("focusout", this.remeasure);
    // #2984: the probe is 1rem wide, so a new text size measures the hole again (the canvas does not change).
    this.textWatch.observe(this.safeProbe);
    this.resize();
    this.clock.connect(document);
    document.addEventListener("visibilitychange", this.onVisibility);
    this.composer = new EffectComposer(this.renderer);
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);
    this.share = new FrameShare(this.scene, sun, this.renderPass);
    const out = new OutputPass();
    // #3289: the last pass draws to the screen, so nothing reads the other buffer: without the swap the scene always draws
    // into the same target, and the second one (and its samples) is never allocated.
    out.needsSwap = false;
    this.composer.addPass(out);
    this.resize();
    this.renderer.setAnimationLoop(this.tick);
    // #1857: the soft shadows join the composer after the first frame (owner, 2026-11-28, A).
    // It waits out the loading screen's push (boot.intro): building the pass and resizing there would land in the fade (#1385).
    const attach = () => (boot.intro && !this.stopped ? void this.afterDraw.push(attach) : void this.attachSsao());
    this.afterDraw.push(attach);
    } catch (err) {
      this.dispose();
      // In dev, forceContextLoss followed by a new WebGLRenderer on the same canvas throws
      // TypeError ... 'precision' (StrictMode's second mount hits it, which is why a second,
      // misleading error may appear). Production is unaffected because remounts get a new canvas.
      // It also means a transient constructor failure cannot recover on that canvas without a fresh element.
      this.renderer?.forceContextLoss?.();
      throw err;
    }
  }

  // #1857: build the soft shadows in their own chunk and slot them between the scene pass and the output pass.
  // Only the new pass is sized: a resize() here would end the payout goods of a roll that beat the chunk (#2886).
  private async attachSsao() {
    const { makeSsao } = await import("./ssao-attach.ts");
    if (this.stopped) return;
    // As on main: built on the perspective camera (its near and far), then pointed at the current view's camera, as setView does.
    const ssao = makeSsao(this.scene, this.camera);
    ssao.camera = this.cam();
    ssao.enabled = !this.titleMode && !this.play();
    this.composer.insertPass(ssao, 1);
    this.ssao = ssao;
    this.sizeSsao();
    this.wake();
  }

  // Off the table (title and lobby) the island is a backdrop under a card: the slow orbit, no SSAO, 30 frames a second.
  // In play it is the board fitted to the HUD hole, which the player may orbit and zoom and snap home again.
  setTitleMode(v: boolean) {
    if (v !== this.titleMode) this.onCameraChange();
    this.titleMode = v;
    if (v) this.clearPayers();
    if (v) this.rat.reset();
    if (this.lastState) this.syncAwards(this.lastState);
    if (this.ssao) this.ssao.enabled = !v && !this.play();
    if (v || !this.keyboardShrunk) this.setView(v ? "free" : this.playView());
  }

  // The sideways column's side, from the table menu: the hole mirrors, and the board refits to it.
  private side: "left" | "right" = "left";
  setControlsSide(side: "left" | "right") {
    if (side === this.side) return;
    this.side = side;
    this.refitDue = true;
    this.resize();
    this.wake();
  }

  // #2030: the seat strip and the menu sit over the column (Hud.tsx), so the island's side has no header above it.
  private headOver = false;
  private wantHead = false;
  setHeadOverColumn(v: boolean) {
    this.wantHead = v;
    // A keyboard that shortens the page also drops the header out of the column: hold the typing crop (#627), resize applies it after.
    if (v === this.headOver || this.keyboardShrunk || document.activeElement?.matches("input, textarea")) return;
    this.headOver = v;
    this.refitDue = true;
    this.resize();
    this.wake();
  }

  // The player's view in play, from the table menu: the tilted diorama (the default) or the overhead board.
  setPlayView(v: PlayView | null) {
    this.viewChoice = v;
    // Every store change lands here: one while typing must not re-pick the view from the keyboard-cropped canvas (#627).
    if (this.play() && !this.keyboardShrunk) this.setView(this.playView());
  }

  private playView(): PlayView {
    const c = this.renderer.domElement;
    return this.viewChoice ?? defaultView(c.clientWidth || 1, c.clientHeight || 1, readViewport().phone);
  }

  private play() {
    return this.view !== "free";
  }

  private cam(): THREE.Camera {
    return this.view === "overhead" ? this.ortho : this.view === "diorama" ? this.persp : this.camera;
  }

  private coarse() {
    return typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  }

  private calm() {
    return this.calmMq?.matches ?? false;
  }

  // The preference flipped: draw the island as it stands now. The event comes a frame after `matches` changes, so tick reads that.
  private onCalm = () => this.wake();

  private safe(withKeyboard = true): Insets {
    const cs = getComputedStyle(this.safeProbe);
    const viewport = window.visualViewport;
    // A focused phone field can bring a keyboard over a canvas whose CSS height has not changed.
    const typing = withKeyboard && this.coarse() && document.activeElement?.matches("input, textarea") && viewport && Math.abs(viewport.scale - 1) < 0.01;
    const keyboard = typing ? Math.max(0, this.renderer.domElement.clientHeight - viewport.height - viewport.offsetTop) : 0;
    return {
      top: parseFloat(cs.paddingTop) || 0,
      right: parseFloat(cs.paddingRight) || 0,
      bottom: Math.max(parseFloat(cs.paddingBottom) || 0, keyboard),
      left: parseFloat(cs.paddingLeft) || 0,
    };
  }

  // The declared island hole for this viewport and its safe areas. Proofs read it too.
  insets(): Insets {
    const c = this.renderer.domElement;
    // The keyboard is an overlay like the chat above it: only the notch counts.
    const { phone } = readViewport();
    const hole = playHole(c.clientWidth, c.clientHeight, phone, this.safe(false), this.side === "right", this.headOver, this.lastState?.players.length, parseFloat(getComputedStyle(document.documentElement).fontSize) / 16, matchMedia(RAIL_WIDE).matches);
    // The table extras' line makes the tray taller, but not the sideways column: one line of facts, or 44 px where a button can
    // come, with its gap (on a computer also the 8 px that keep an offer the same height, extras-row.css). extras-ui-prove holds it to the live tray.
    const on = this.lastState?.extras?.on;
    if (on && (!phone || c.clientHeight > c.clientWidth)) {
      const gap = phone ? 10 : 16;
      hole.bottom += on.includes("bottle") || on.includes("teams") ? 44 + gap : on.includes("volcano") ? 20 + gap : 0;
    }
    return hole;
  }

  // What the chrome around the canvas leaves right now, overlays and all: for proofs, never for the fit.
  liveInsets(): Insets {
    const c = this.renderer.domElement;
    const shell = c.parentElement;
    return chromeInsets(c.clientWidth, c.clientHeight, shell ? solidRects(shell, c) : [], this.safe());
  }

  // Overhead is one orthographic camera fitted to the HUD hole and diorama one perspective camera fitted to it, sharing one
  // orbit; Free is the title's view.
  setView(view: "free" | PlayView) {
    if (view === this.view) return;
    this.wake();
    this.view = view;
    if (view !== "free") this.onView(view);
    const play = this.play();
    this.controls.enabled = !play;
    this.orbit.enabled = play;
    this.orbit.object = view === "diorama" ? this.persp : this.ortho;
    // The diorama's dolly limits (applyPose) would clamp the overhead eye's orbit radius; overhead zooms by the frustum.
    if (view !== "diorama") [this.orbit.minDistance, this.orbit.maxDistance] = [0, Infinity];
    const cam = this.cam();
    this.renderPass.camera = cam;
    if (this.ssao) {
      this.ssao.enabled = !play && !this.titleMode;
      this.ssao.camera = cam;
    }
    // Each entry to the table starts from home.
    this.fit = null;
    this.glide = null;
    this.shownAt = this.renders;
    this.refitDue = true;
    this.resize();
  }

  // While a stronghold is armed, a touch tap on a legal outpost builds at once (no Place chip).
  setOneTap(on: boolean) {
    this.oneTap = on;
  }

  setArmed(on: boolean) {
    this.armed = on;
  }

  // The mark a coarse pointer has selected, waiting for the Place chip. Pulses it and locks orbit meanwhile.
  setPending(p: { kind: string; id: string } | null) {
    if (p?.id !== this.pending?.id) this.wake();
    this.pending = p;
    this.controls.enableRotate = !p;
    this.orbit.enableRotate = !p;
    const spot = p && this.legalIds.has(p.id) ? this.ghostSpot(p.id) : null;
    this.ghost.show(spot, performance.now(), this.calm());
    for (const o of this.marks.children) {
      const m = o as THREE.Mesh;
      const mat = m.material as THREE.MeshStandardMaterial | undefined;
      if (m.userData?.["id"] && mat && "emissiveIntensity" in mat) mat.emissiveIntensity = m.userData["id"] === p?.id ? 1.4 : (m.userData["baseGlow"] as number);
      // #3291: the white glow would shine through the see-through outpost and wash it out, so the ring under one goes plain.
      if (spot?.kind === "outpost" && m.userData?.["id"] === spot.id && mat) mat.emissiveIntensity = 0;
      if (m.userData?.["kind"] === "edge" && mat && "emissive" in mat) this.pickEdgeMark(m, mat, m.userData["id"] === p?.id);
    }
  }

  // #3291: what Place will put at a legal id, where buildPieces will put it, in the acting seat's colour. A corner that
  // already holds a home gets none.
  private ghostSpot(id: string): GhostSpot | null {
    const s = this.lastState;
    const at = this.cueAt(id);
    if (!s || !at) return null;
    const spot = { id, x: at.x, y: at.y, z: at.z, color: s.players.find((q) => q.id === s.current)?.color ?? "#ccc" };
    if (at.kind === "hex") return { ...spot, kind: "tile" };
    if (at.kind === "edge") return { ...spot, kind: "path", turn: at.rot!, len: at.span! * 0.9 };
    return s.vertices.find((v) => v.id === id)?.building ? null : { ...spot, kind: "outpost" };
  }

  private pickEdgeMark(bar: THREE.Object3D, mat: THREE.MeshStandardMaterial, picked: boolean) {
    if (picked) mat.emissive.copy(mat.color);
    else mat.emissive.set(RING_GLOW);
    mat.emissiveIntensity = bar.userData["baseGlow"] as number;
    const { outlines, slot } = bar.userData as { outlines?: THREE.InstancedMesh; slot: number };
    if (!outlines) return;
    outlines.getMatrixAt(slot, _edgeMat);
    _edgeMat.decompose(_edgePos, _edgeRot, _edgeScale);
    _edgeScale.x = picked ? EDGE_OUTLINE.picked : 1;
    outlines.setMatrixAt(slot, _edgeMat.compose(_edgePos, _edgeRot, _edgeScale));
    outlines.instanceMatrix.needsUpdate = true;
  }

  // Glow the hexes that paid: each warms and fades back, once, while its scene does the roll payoff's jelly squash and
  // ripple (not under reduced motion).
  flashHexes(ids: string[]) {
    this.payRingMat.opacity = 1;
    for (const id of ids) {
      const mat = this.caps.get(id);
      if (!mat) continue;
      this.flashes = this.flashes.filter((f) => f.mat !== mat);
      this.flashes.push({ mat, id, age: 0 });
      const h = this.lastState?.hexes.find((x) => x.id === id);
      if (!h) continue;
      const at = worldOfHex(h);
      const ring = new THREE.Mesh(PAY_RING, this.payRingMat);
      ring.position.set(at.x, topOf(h.terrain) + 0.05, at.z);
      ring.renderOrder = 5;
      this.payRings.add(ring);
    }
    if (!this.calm()) this.appearance?.roll(ids);
  }

  // The caps' emissive for each flash at its age. Reduced motion steps to the peak and back with no ramp.
  private stepFlashes(dt: number, calm: boolean) {
    if (!this.flashes.length) return;
    for (const f of this.flashes) {
      f.age += dt;
      const a = f.age;
      const level = a >= FLASH_S ? 0 : calm ? 1 : a < FLASH_IN_S ? 1 - (1 - a / FLASH_IN_S) ** 3 : 1 - (a - FLASH_IN_S) / (FLASH_S - FLASH_IN_S);
      f.mat.emissiveIntensity = FLASH_PEAK * level;
      this.appearance?.glow(f.id, f.mat.emissiveIntensity);
    }
    // The rings of one roll share an age. Reduced motion shows them whole, then not at all.
    const age = Math.max(...this.flashes.map((f) => f.age)) / PAY_RING_S;
    if (age >= 1) this.payRings.clear();
    this.payRingMat.opacity = calm ? 1 : Math.max(0, 1 - age ** 3);
    this.flashes = this.flashes.filter((f) => f.age < FLASH_S);
  }

  // What a roll pays, on the board: now, or as the person's own dice land.
  private pay(state: GameState) {
    this.held = null;
    this.flashHexes(payingHexes(state));
    this.pulsePayers(state);
  }

  // #3234: where the roll's dice lie at this layout (dice-spot.ts), from the fitted view, not the player's pan and zoom: it
  // stays put for every roll until the layout changes or a sheet or the chat takes its water. Null when there is no room.
  diceStyle() {
    const s = this.diceSpot();
    return s ? { left: s.x, top: s.y, "--die": `${s.die}px`, "--sum": `${s.sum}px`, "--from": s.from, "--stack": s.stack ? 1 : undefined } : undefined;
  }

  private diceSpot(): DiceSpot | null {
    const c = this.renderer.domElement, s = this.lastState, shell = c.parentElement;
    if (!this.play() || !this.fit || !s || !shell) return null;
    const base = c.getBoundingClientRect(), safe = this.safe(false);
    const solid = solidRects(shell, c).map((r) => ({ left: r.left + base.left, right: r.right + base.left, top: r.top + base.top, bottom: r.bottom + base.top }));
    const key = `${this.view}|${c.clientWidth}|${c.clientHeight}|${Object.values(this.insets())}`;
    if (this.diceAt?.key === key && !solid.some((r) => meets(boxOf(this.diceAt!.spot), r))) return this.diceAt.spot;
    const live = this.pose(), docks = this.docksDirty;
    this.applyPose(this.fitPose(this.fit));
    this.cam().updateMatrixWorld();
    const at = s.vertices.flatMap((v) => [this.screenAt(v.x, 0, v.z), this.screenAt(v.x, CAP_LEVEL, v.z)]);
    this.applyPose(live);
    this.cam().updateMatrixWorld();
    this.docksDirty = docks;
    const xs = at.map((p) => p.x), ys = at.map((p) => p.y);
    const land = { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
    const spot = findSpot({ left: base.left + safe.left + 4, right: base.right - safe.right - 4, top: base.top + safe.top + 4, bottom: base.bottom - safe.bottom - 4 }, land, solid);
    this.diceAt = spot && { key, spot };
    return spot;
  }

  // Canonical grants identify the actual paying corner, including coalesced builds before/after the roll.
  // Older saved grants have no vertex identity: keep those silent rather than guessing a neighbour.
  // `age` below zero: they wait for the dice (#3234), and the island keeps drawing meanwhile.
  private pulsePayers(state: GameState, age = 0) {
    const paid = new Set((state.lastProduction ?? []).map((g) => g.vertex));
    const ordered = state.players.flatMap((p) => state.vertices.filter((v) => paid.has(v.id) && v.building?.playerId === p.id));
    this.payingPieces = ordered.map((v, i) => ({ key: `v:${v.id}`, owner: v.building!.playerId, age, delay: i * 0.09, sounded: false }));
  }

  private clearPayers() {
    this.held = null;
    for (const p of this.payingPieces) { p.age = Infinity; p.sounded = true; }
    this.stepPayers(0, true);
  }

  private stepPayers(dt: number, calm: boolean) {
    const duration = calm ? 1.2 : 0.28;
    for (const p of this.payingPieces) {
      p.age += dt;
      const age = p.age - p.delay;
      const obj = this.pieces.children.find((o) => o.userData["key"] === p.key);
      if (!obj || age < 0) continue;
      if (!p.sounded) {
        p.sounded = true;
        if (p.delay < 0.72) {
          play("gain_tick", 0.35);
          haptics.pay?.(this.payerSeat === true || p.owner === this.payerSeat);
        }
      }
      const active = age < duration;
      obj.scale.setScalar(calm || !active ? 1 : 1 + 0.12 * snapBezier(age < 0.14 ? age / 0.14 : (0.28 - age) / 0.14));
      // Jelly pieces share their base material. Clone before warming one so its non-paying neighbours stay untouched.
      obj.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if (!(mesh.material instanceof THREE.MeshStandardMaterial)) return;
        if (calm && active && !mesh.userData["payerMaterial"]) {
          mesh.material = mesh.material.clone();
          mesh.material.userData["shared"] = false;
          mesh.userData["payerMaterial"] = true;
        }
        if (mesh.userData["payerMaterial"]) {
          const mat = mesh.material as THREE.MeshStandardMaterial;
          mat.emissive.set(WARM_GLOW);
          mat.emissiveIntensity = calm && active ? 0.35 : 0;
        }
      });
    }
    this.payingPieces = this.payingPieces.filter((p) => p.age - p.delay < duration);
  }

  // #722 (#608): show the decorative cue for one bot line, in `actor`'s seat colour, until `until` (performance.now() ms).
  // Replaces any cue already up. Returns how many of `targets` drew: an id the board lacks is skipped, and an older epoch's
  // line or an unknown seat draws nothing. With no targets it only ends the cue, and with a newer `epoch` it also starts that
  // epoch (a new deal, a welcome, a rematch), refusing older lines. It never touches highlights, picking, the camera or the
  // pieces.
  cueTargets(epoch: number, actor: string, targets: readonly string[], until: number): number {
    this.wake();
    const color = this.lastState?.players.find((p) => p.id === actor)?.color;
    return this.cues.show({ epoch, targets, color, until }, this.cueAt);
  }

  // #723: the screen box, in page pixels, of each target's cue and a corner's piece: the bot line keeps clear of them.
  cueBoxes(targets: readonly string[]) {
    return targets.flatMap((id) => {
      const t = this.cueAt(id);
      if (!t) return [];
      const ps = footprint(t).map(([x, y, z]) => this.screenAt(x, y, z));
      const xs = ps.map((p) => p.x), ys = ps.map((p) => p.y);
      return [{ left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) }];
    });
  }

  // Where a corner, path or hex id sits on the board last set. The cues and `screenOf` read it.
  private cueAt = (id: string): CueTarget | null => {
    const s = this.lastState;
    if (!s) return null;
    const tops = hexTops(s);
    const at = (id: string) => s.vertices.find((x) => x.id === id)!;
    const v = at(id);
    const e = s.edges.find((x) => x.id === id);
    const h = s.hexes.find((x) => x.id === id);
    if (v) return { kind: "vertex", x: v.x, y: vertexTop(tops, v), z: v.z };
    if (e) {
      const a = at(e.va);
      const b = at(e.vb);
      return { kind: "edge", x: (a.x + b.x) / 2, y: edgeTop(tops, a, b), z: (a.z + b.z) / 2, rot: Math.atan2(b.x - a.x, b.z - a.z), span: Math.hypot(b.x - a.x, b.z - a.z) };
    }
    return h ? { kind: "hex", ...worldOfHex(h), y: topOf(h.terrain) } : null;
  };

  setBoard(state: GameState, highlights: Highlights, interactive: boolean, payerSeat?: string | true) {
    this.payerSeat = payerSeat;
    // Only a roll seen live flashes: the same island and exactly one more dice roll than last time. Landing on a state that
    // already has rolls (a spectator, a rejoin, the title's island carried into a game) does not; several actions in one push
    // (online bots) still flash when one roll is among them.
    const prev = this.lastState;
    const rolled = prev && landKey(prev) === landKey(state) && (state.rolls ?? 0) === (prev.rolls ?? 0) + 1;
    this.lastState = state;
    this.lastHi = highlights;
    this.lastInteractive = interactive;
    // Online clients get no seed until the game ends (#111), so a new island is spotted by what buildLand draws.
    const land = landKey(state);
    const landChanged = this.lastLand !== land;
    // The store calls this on every change, chat and timers included; only what the island draws wakes the loop.
    const marks = `${interactive}|${highlights.vertices}|${highlights.edges}|${highlights.hexes}`;
    if (landChanged || this.lastSeq !== state.seq || marks !== this.lastMarks) this.wake();
    // A new state or an armed build (the marks change with the phase bar) re-measures the hole on the next frame.
    if (landChanged || this.lastSeq !== state.seq || marks !== this.lastMarks) this.refitDue = true;
    this.lastMarks = marks;
    // #1926: a new island, a new game (its sequence starts again) and the game's end each drop the rat's run.
    if (landChanged || state.seq < this.lastSeq || state.phase === "over") this.rat.reset();
    if (landChanged) {
      if (!this.liftVeil(state)) this.buildLand(state);
      this.lastLand = land;
      // #722: a new island is a new deal; the last deal's cue never carries over, even onto ids the new board shares.
      this.cues.clear();
    }
    if (this.lastSeq !== state.seq) {
      this.buildPieces(state, landChanged || this.lastSeq === -1);
      this.lastSeq = state.seq;
    }
    // #3386: built again only when something they are drawn from changed: the land, the spots, the colour of the seat to act, or
    // which of the corners holds a home. Each build throws the old marks' shaders away, and the next frame links them again.
    const homes = new Set(state.vertices.filter((v) => v.building).map((v) => v.id));
    const marksKey = interactive ? `${marks}|${state.players.find((p) => p.id === state.current)?.color}|${highlights.vertices.filter((id) => homes.has(id))}` : "";
    if (landChanged || marksKey !== this.marksKey) this.buildMarks(state, highlights, interactive);
    this.marksKey = marksKey;
    this.syncAwards(state);
    // #722: the same ids, placed on the board as it is now; a target that is gone drops out. Only while a cue is up.
    this.cues.resync(this.cueAt);
    if (landChanged) {
      this.payingPieces = [];
      this.held = null;
    }
    if (rolled) {
      // Moves after the roll in the same push: its dice are old news, and nothing waits (Dice.tsx reads it the same way).
      if ((payerSeat === true || payerSeat === state.current) && state.seq - prev.seq < 2 && !this.calm() && !document.hidden) {
        this.held = { state, until: performance.now() + LAND_BY_MS };
        this.pulsePayers(state, -Infinity);
      } else this.pay(state);
    }
    this.syncFlights(state, !!rolled && !landChanged);
    // #826: blacken the blocked hex and its token; skip the Wastes.
    const rh = state.hexes.find((h) => h.id === state.robberHex);
    this.shadeRobber(rh);
    if (rh) {
      this.robberSpot(rh);
      if (!this.wayfarer.userData["placed"] || landChanged) {
        this.walk = null;
        this.wayfarer.position.copy(this.robberTarget);
        this.wayfarer.userData["placed"] = true;
      } else if (!this.walk) this.startWalk();
    }
  }

  // The hexes that pay nothing now: the wayfarer's, and any under ash. A waste never paid, and a veiled hex has no scene to dull.
  barren() {
    const s = this.lastState;
    return new Set(s?.hexes.filter((h) => (h.id === s.robberHex || h.ash) && h.terrain !== "waste" && !h.veiled).map((h) => h.id));
  }

  // #826: blocked terrain/token with readable light ink (waste / missing → restore).
  private shadeRobber(rh?: HexCell) {
    const ids = this.barren();
    this.appearance?.robber(...ids);
    this.dullFog(rh?.veiled ? rh.id : null);
    for (const t of this.tokens) {
      const blocked = ids.has(t.userData["hex"] as string);
      for (const c of t.children as THREE.Mesh[]) {
        const m = c.material as THREE.MeshBasicMaterial;
        if (!m?.color) continue;
        m.userData["rest"] ??= m.color.clone();
        m.color.copy(m.userData["rest"] as THREE.Color).multiplyScalar(blocked && !m.map ? 1 - robberHexDim : 1);
        if (m.map && blocked !== !!m.userData["blocked"]) {
          if (!m.userData["restMap"]) {
            m.userData["restMap"] = m.map;
            m.addEventListener("dispose", () => {
              m.map?.dispose();
              if (m.map !== m.userData["restMap"]) m.userData["restMap"].dispose();
            });
          }
          if (blocked) m.map = blackNumberFace(m.userData["restMap"], t.userData["token"]);
          else {
            if (m.map !== m.userData["restMap"]) m.map.dispose();
            m.map = m.userData["restMap"];
          }
          m.userData["blocked"] = blocked;
        }
      }
    }
  }

  // #2121: the wayfarer's hex dulls like any other; the fog under him does too (a veiled hex has no scene to dull).
  private dullFog(id: string | null) {
    const { fog, fogPuffs: puffs } = this;
    if (!fog || !puffs) return;
    // Mist under him goes to dusk, a fixed step: robberHexDim suits a textured scene and turns a flat slab black.
    this.fogIds.forEach((h, i) => {
      const k = h === id ? FOG.dull : 1;
      fog.setColorAt(i, _slabColor.setScalar(k));
      for (let p = 0; p < FOG_PUFFS; p++) puffs.setColorAt(i * FOG_PUFFS + p, _slabColor.setScalar(k));
    });
    for (const m of [fog, puffs]) if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }

  setRobberHexDim(dim: number) {
    setRobberHexDim(dim);
    this.jelly?.setRobberHexDim(dim);
    for (const t of this.tokens) {
      for (const c of t.children as THREE.Mesh[]) {
        const m = c.material as THREE.MeshBasicMaterial;
        if (m?.map && m.userData["blocked"]) {
          if (m.map !== m.userData["restMap"]) m.map.dispose();
          m.map = blackNumberFace(m.userData["restMap"], t.userData["token"]);
        }
      }
    }
    const rh = this.lastState?.hexes.find((h) => h.id === this.lastState?.robberHex);
    this.shadeRobber(rh);
    this.wake();
  }

  // Where the wayfarer stands on a hex: on the waste (no token) its centre; on a hex with a number, beside the token, to its
  // left as the camera looks (0.43 out, past the token's 0.26 and his base), on the scene's own ground there, so the numeral
  // and its pips stay in sight (tokens-prove checks his figure as an occluder).
  private robberSpot(rh: HexCell) {
    const w = worldOfHex(rh);
    // The volcano fills the middle of its hex, so he stands in front of it.
    if (rh.pip === null) return this.robberTarget.set(w.x, topOf(rh.terrain), w.z + (rh.volcano ? 0.76 : 0));
    const [dx, dz] = [-Math.cos(DIORAMA_AZIMUTH) * WAYFARER_ASIDE, Math.sin(DIORAMA_AZIMUTH) * WAYFARER_ASIDE];
    const g = this.appearance?.groundAt(rh.id, dx, dz);
    return this.robberTarget.set(w.x + dx, g !== undefined && Number.isFinite(g) ? g : topOf(rh.terrain), w.z + dz);
  }

  // One 0.3-high hop per hex of distance, 300 ms each, 900 ms at most.
  private startWalk() {
    const from = this.wayfarer.position;
    const dist = Math.hypot(this.robberTarget.x - from.x, this.robberTarget.z - from.z);
    if (dist <= 0.01) return;
    if (this.calm()) {
      // Reduced motion: he turns and is simply there (#382).
      this.wayfarer.lookAt(this.robberTarget.x, from.y, this.robberTarget.z);
      this.wayfarer.position.copy(this.robberTarget);
      return;
    }
    const hops = Math.max(1, Math.round(dist / (HEX_SIZE * SQRT3)));
    // The clock is only as fresh as the last drawn frame, up to 83 ms old while idle; add the time since, so the hop starts at 0.
    const start = this.clock.getElapsed() + (performance.now() - this.lastFrame) / 1000;
    this.walk = { from: from.clone(), to: this.robberTarget.clone(), start, hops, dur: Math.min(0.9, 0.3 * hops) };
  }

  // Where a hex, corner, or edge id sits on screen, in page pixels. For the chat proof, which checks nothing covers a target.
  screenOf(id: string): { x: number; y: number } | null {
    const p = this.cueAt(id);
    return p && this.screenAt(p.x, p.y, p.z);
  }

  // Where a world point sits on screen, in page pixels, through the camera in use. Proofs read it too.
  screenAt(x: number, y: number, z: number): { x: number; y: number } {
    const p = _p.set(x, y, z).project(this.cam());
    const r = this.renderer.domElement.getBoundingClientRect();
    return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height };
  }

  // CSS px per world unit at a point, across the screen: a token's or a piece's size there. Proofs read it.
  pxPerUnit(x: number, y: number, z: number): number {
    const cam = this.cam();
    cam.updateMatrixWorld();
    const a = this.screenAt(x, y, z);
    _q.setFromMatrixColumn(cam.matrixWorld, 0);
    const b = this.screenAt(x + _q.x, y + _q.y, z + _q.z);
    return Math.hypot(b.x - a.x, b.y - a.y);
  }

  // The active camera's frustum aspect ratio. Keyboard proofs read it to verify no squashing.
  frustumAspect(): number {
    if (this.view === "overhead") {
      const w = this.ortho.right - this.ortho.left;
      const h = this.ortho.top - this.ortho.bottom;
      return h === 0 ? 0 : w / h;
    }
    if (this.view === "diorama") {
      const vo = this.persp.view;
      if (vo && vo.enabled && vo.height > 0) return vo.width / vo.height;
      return this.persp.aspect;
    }
    return this.camera.aspect;
  }

  get isKeyboardShrunk(): boolean {
    return this.keyboardShrunk;
  }

  private onFocusOut = (event: FocusEvent) => {
    const nextInput = event.relatedTarget instanceof Element && event.relatedTarget.matches("input, textarea");
    // A header change held while typing (setHeadOverColumn) also lands on blur.
    if (!nextInput && (this.keyboardShrunk ? !this.play() || this.renderer.domElement.clientHeight >= this.unshrunkH : this.headOver !== this.wantHead)) {
      this.resize();
    }
    this.settleKeyboard();
  };

  // A blurred close may settle below the saved height (browser chrome changed). Wait for resize to go quiet.
  private settleKeyboard() {
    clearTimeout(this.keyboardSettle);
    if (!this.keyboardShrunk) return;
    this.keyboardSettle = window.setTimeout(() => {
      if (!this.keyboardShrunk || document.activeElement?.matches("input, textarea")) return;
      this.keyboardShrunk = false;
      this.refit(true, true);
      this.resize();
    }, 600);
  }

  dispose() {
    clearTimeout(this.keyboardSettle);
    this.awards?.dispose();
    this.extras?.dispose();
    this.awards = null;
    this.flights?.dispose();
    this.flights = null;
    this.cues.dispose();
    this.rat?.dispose();
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.cancelPlop();
    this.clearPayers();
    this.stopped = true;
    clearTimeout(this.goneTimer);
    this.renderer?.domElement?.removeEventListener("webglcontextlost", this.onContextLost);
    this.renderer?.domElement?.removeEventListener("webglcontextrestored", this.onContextRestored);
    this.dropFence();
    this.fps?.el?.remove();
    this.cancelAppearance();
    this.appearance?.dispose();
    this.appearance = null;
    this.shore?.dispose();
    this.shore = null;
    this.lamps?.dispose();
    this.lamps = null;
    this.liteMarkTex?.dispose();
    this.liteMarkTex = null;
    this.freeSpent();
    this.renderer?.setAnimationLoop(null);
    this.controls?.dispose?.();
    this.orbit?.dispose?.();
    this.calmMq?.removeEventListener("change", this.onCalm);
    this.clock.dispose();
    window.removeEventListener("resize", this.resize);
    window.visualViewport?.removeEventListener("resize", this.onViewport);
    window.removeEventListener("keydown", this.onKey);
    if (this.parent) {
      this.parent.removeEventListener("focusin", this.remeasure);
      this.parent.removeEventListener("focusout", this.onFocusOut);
      this.parent.removeEventListener("focusout", this.remeasure);
      for (const t of GATE_EVENTS) this.parent.removeEventListener(t, this.gate, true);
      this.parent = null;
    }
    this.gesture.reset();
    this.fingers.clear();
    this.renderer?.domElement?.removeEventListener("pointerdown", this.onDown);
    this.renderer?.domElement?.removeEventListener("pointerup", this.onUp);
    this.renderer?.domElement?.removeEventListener("pointermove", this.onMove);
    this.renderer?.domElement?.removeEventListener("pointercancel", this.onCancel);
    this.textWatch.disconnect();
    this.safeProbe?.remove();
    this.dust?.dispose?.();
    this.ripple?.clear?.();
    this.ghost?.dispose();
    this.oceanLife?.dispose?.();
    this.bruno?.dispose?.();
    this.under?.dispose?.();
    freePieceShapes();
    this.share?.dispose();
    this.renderer?.dispose?.();
  }

  private wake = () => {
    this.stale = true;
    this.busyUntil = performance.now() + 1000;
  };

  private onCameraChange = () => {
    this.docksDirty = true;
    this.wake();
  };

  // The visual viewport also moves with the keyboard and a pinch, which leave the canvas as it is: only the hole is measured then.
  private onViewport = () => {
    this.docksDirty = true;
    const c = this.renderer.domElement;
    if ((c.clientWidth || 1) !== this.sizeW || (c.clientHeight || 1) !== this.sizeH) return this.resize();
    this.remeasure();
    this.relayout = RELAYOUT_FRAMES;
  };

  private resize = () => {
    this.onCameraChange();
    // #1923: a new layout would sweep the goods across it; the batch ends.
    this.cancelFlights();
    const c = this.renderer.domElement;
    const prevW = this.sizeW;
    const prevH = this.sizeH;
    const w = (this.sizeW = c.clientWidth || 1);
    const h = (this.sizeH = c.clientHeight || 1);
    // On browsers where the on-screen keyboard shrinks the layout viewport, keep the previous fit and skip both refit
    // and default-view re-evaluation so typing never moves the map (#627).
    const hasFocus = Boolean(document.activeElement?.matches("input, textarea"));
    const wasKeyboardShrunk = this.keyboardShrunk;
    // Blur can arrive before the keyboard close animation restores the canvas: keep the crop until it really returns.
    if (this.keyboardShrunk && (!this.play() || w !== prevW)) {
      this.keyboardShrunk = false;
    }
    const keyboardShrink =
      this.play() &&
      this.coarse() &&
      hasFocus &&
      prevW > 0 &&
      w === prevW &&
      h < prevH;
    if (keyboardShrink) {
      if (!this.keyboardShrunk) {
        this.keyboardShrunk = true;
        this.unshrunkH = prevH;
        this.unshrunkTop = this.ortho.top;
        this.unshrunkWorldH = this.ortho.top - this.ortho.bottom;
        this.unshrunkDiorama = { ...this.lens };
      }
    } else if (this.keyboardShrunk && h >= this.unshrunkH) {
      this.keyboardShrunk = false;
    }
    this.settleKeyboard();
    if (!this.keyboardShrunk && !hasFocus && this.headOver !== this.wantHead) {
      this.headOver = this.wantHead;
      this.refitDue = true;
    }
    // A phone turned upright or on its side changes the default view (setView resizes again, in the new view).
    if (!this.keyboardShrunk && this.play() && this.view !== this.playView()) return this.setView(this.playView());
    this.camera.aspect = w / h;
    // Dolly limit: OrbitControls.update() clamps the current distance to the new max on the next frame.
    this.controls.maxDistance = freeMaxDistance(h, hudInsets(w, h, this.coarse(), this.safe()), this.coarse(), this.isle);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.composer?.setSize(w, h);
    if (this.composer) this.smoothEdges();
    const ratio = this.renderer.getPixelRatio();
    this.under?.setSize(Math.round(w * ratio), Math.round(h * ratio));
    this.sizeSsao();
    if (this.keyboardShrunk) {
      // #627: keep world-per-pixel scale and crop to top of hole so the island never squashes while typing.
      if (this.view === "overhead") {
        const scale = h / this.unshrunkH;
        const worldH = this.unshrunkWorldH * scale;
        this.ortho.top = this.unshrunkTop;
        this.ortho.bottom = this.unshrunkTop - worldH;
        this.ortho.updateProjectionMatrix();
      } else if (this.view === "diorama") {
        const p = this.unshrunkDiorama ?? this.lens;
        const fullW = 2 * Math.max(p.cx, w - p.cx, 1);
        const fullH = 2 * Math.max(p.cy, this.unshrunkH - p.cy, 1);
        this.persp.fov = (2 * Math.atan(fullH / 2 / p.focal) * 180) / Math.PI;
        this.persp.aspect = fullW / fullH;
        this.persp.setViewOffset(fullW, fullH, fullW / 2 - p.cx, fullH / 2 - p.cy, w, h);
        this.orbit.panSpeed = h / fullH;
        this.persp.updateProjectionMatrix();
      }
    } else {
      this.refit(true, wasKeyboardShrunk);
      // The HUD re-lays out for the new size after this event (a rotation swaps its columns and rails), so the hole just
      // measured is the old one: measure again on each of the next frames.
      this.relayout = RELAYOUT_FRAMES;
    }
  };

  // #330: free view (title, lobby, and the free camera) runs SSAO at half the CSS size. Play views keep the full CSS size.
  private sizeSsao() {
    const half = this.view === "free";
    const [w, h] = [this.sizeW, this.sizeH];
    this.ssao?.setSize(half ? Math.ceil(w / 2) : w, half ? Math.ceil(h / 2) : h);
  }

  // Recheck the declared hole on the next frame. HUD events may call this, but they do not define the hole.
  // An unchanged hole does not refit the island or wake the loop.
  remeasure = () => {
    this.refitDue = true;
  };

  // Fit the play view to the hole the HUD leaves now. The first fit of a view lands at home; a later change of hole
  // (the phase bar grew with the state) glides the frustum and the look-at point and keeps the eye the player set.
  private refit(instant: boolean, restoreProjection = false) {
    this.refitDue = false;
    if (!this.play()) return;
    const c = this.renderer.domElement;
    const base = this.insets();
    this.awardHole = base;
    // The hole's edges on the shell, so the HUD can centre a moment on the island (TurnMoment): the one the map is fitted to.
    for (const k of ["top", "right", "bottom", "left"] as const) c.parentElement?.style.setProperty(`--hole-${k}`, `${base[k]}px`);
    if (this.keyboardShrunk) return;
    const [w, h] = [c.clientWidth || 1, c.clientHeight || 1];
    const f = this.view === "diorama" ? fitDiorama(w, h, base, DIORAMA_POLAR, DIORAMA_AZIMUTH, this.isle) : playOrtho(w, h, base, readViewport().phone, this.isle);
    const was = this.fit;
    // A keyboard crop changes the live projection without changing the saved fit signature.
    if (!restoreProjection && was && FIT_KEYS.every((k) => Math.abs(this.fitPose(f)[k] - this.fitPose(was)[k]) < 1e-6)) return;
    this.fit = f;
    const upright = h > w;
    const carry = upright === this.fitUpright;
    this.fitUpright = upright;
    if (!was) {
      const { carried } = this;
      this.carried = null;
      const home = this.fitPose(f);
      if (carried?.view === this.view) for (const k of ["tx", "tz", ...EYE_KEYS] as const) home[k] = carried.eye[k];
      this.applyPose(home);
      this.orbit.update();
      return;
    }
    // The pan survives any refit but a turn of the phone (a view toggle starts from home anyway): a Safari toolbar
    // resizing the canvas keeps the player's offset from home (an on-screen keyboard skips refit).
    const to = this.fitPose(f);
    if (carry) {
      const from = this.fitPose(was);
      to.tx += this.orbit.target.x - from.tx;
      to.tz += this.orbit.target.z - from.tz;
    }
    // #1509: a turn of the phone changes the overhead lean (40° upright, 25° on its side), so the eye goes to the new one.
    const lean = "lean" in f && "lean" in was && f.lean !== was.lean;
    this.moveTo(to, lean ? [...FIT_KEYS, "polar"] : FIT_KEYS, instant || this.renders <= this.shownAt);
  }

  // #1607: the fits are about the island's middle; the eye looks at it there.
  private fitPose(f: OrthoFit | DioramaFit): Pose {
    const { cx, cz } = this.isle;
    if ("focal" in f) return { ...NO_FIT, focal: f.focal, dist: f.dist, cx: f.cx, cy: f.cy, tx: cx, tz: cz, polar: DIORAMA_POLAR, azimuth: DIORAMA_AZIMUTH, zoom: 1 };
    return { ...NO_FIT, left: f.left, right: f.right, top: f.top, bottom: f.bottom, tx: f.x + cx, tz: f.z + cz, polar: f.lean, azimuth: 0, zoom: 1 };
  }

  // Read from the camera itself, so it is right straight after applyPose, before the controls' next update.
  private pose(): Pose {
    const cam = this.view === "diorama" ? this.persp : this.ortho;
    _sph.setFromVector3(_eye.copy(cam.position).sub(this.orbit.target));
    const eye = { polar: _sph.phi, azimuth: _sph.theta };
    if (this.view === "diorama") return { ...NO_FIT, ...this.lens, tx: this.orbit.target.x, tz: this.orbit.target.z, ...eye, zoom: this.lens.dist / _sph.radius };
    const o = this.ortho;
    return { ...NO_FIT, left: o.left, right: o.right, top: o.top, bottom: o.bottom, tx: this.orbit.target.x, tz: this.orbit.target.z, ...eye, zoom: o.zoom };
  }

  // Overhead: leaned toward the player (+Z is screen-down), looking at cap level over the hole's centre. Diorama: looking at
  // cap level over the island's centre, the lens axis meeting the canvas at (cx, cy), so the island sits in the hole.
  private applyPose(p: Pose) {
    this.docksDirty = true;
    const zoom = clampZoom(p.zoom, this.orbit.minZoom, this.orbit.maxZoom);
    const tx = Number.isFinite(p.tx) ? p.tx : this.isle.cx;
    const tz = Number.isFinite(p.tz) ? p.tz : this.isle.cz;
    if (this.view === "diorama") {
      const c = this.persp;
      const [w, h] = [this.sizeW || 1, this.sizeH || 1];
      // A frame centred on the lens axis that holds the canvas, and the canvas as a view into it.
      const fullW = 2 * Math.max(p.cx, w - p.cx, 1);
      const fullH = 2 * Math.max(p.cy, h - p.cy, 1);
      const focal = Number.isFinite(p.focal) && p.focal > 0 ? p.focal : fullH / 2;
      c.fov = (2 * Math.atan(fullH / 2 / focal) * 180) / Math.PI;
      c.aspect = fullW / fullH;
      c.setViewOffset(fullW, fullH, fullW / 2 - p.cx, fullH / 2 - p.cy, w, h);
      this.lens = { focal, dist: p.dist, cx: p.cx, cy: p.cy };
      this.orbit.minDistance = p.dist / this.orbit.maxZoom;
      this.orbit.maxDistance = p.dist / this.orbit.minZoom;
      this.orbit.target.set(tx, CAP_LEVEL, tz);
      // The lens frame is wider than the canvas, so a pan step in pixels is scaled to match the finger.
      this.orbit.panSpeed = h / fullH;
      c.up.set(0, 1, 0);
      const eyeDist = safeEyeDistance(p.dist, zoom);
      c.position.setFromSphericalCoords(eyeDist, p.polar, p.azimuth).add(this.orbit.target);
      c.lookAt(this.orbit.target);
      c.updateProjectionMatrix();
      return;
    }
    const o = this.ortho;
    o.left = p.left;
    o.right = p.right;
    o.top = p.top;
    o.bottom = p.bottom;
    o.zoom = zoom;
    this.orbit.target.set(tx, CAP_LEVEL, tz);
    this.orbit.panSpeed = 1;
    o.up.set(0, 1, 0);
    o.position.setFromSphericalCoords(ORBIT_RADIUS, p.polar, p.azimuth).add(this.orbit.target);
    o.lookAt(this.orbit.target);
    o.updateProjectionMatrix();
  }

  // The wake's 1 s hold covers the glide; nothing re-arms it frame by frame, so the loop idles again right after.
  private moveTo(to: Pose, keys: (keyof Pose)[], instant: boolean) {
    this.wake();
    if (instant || this.calm()) {
      const p = this.pose();
      for (const k of keys) p[k] = to[k];
      this.applyPose(p);
      this.glide = null;
      return;
    }
    this.glide = { from: this.pose(), to, keys, start: performance.now() };
  }

  // Each frame of a glide: the eased mix of the keys on the move, the rest as they are now (a drag mid-glide still orbits).
  private stepGlide(now: number) {
    const g = this.glide;
    if (!g) return;
    const { e, done } = glideProgress(now, g.start, GLIDE_MS, this.calm());
    const p = this.pose();
    for (const k of g.keys) {
      let d = g.to[k] - g.from[k];
      // The short way round.
      if (k === "azimuth") d = Math.atan2(Math.sin(d), Math.cos(d));
      p[k] = g.from[k] + d * e;
    }
    this.applyPose(p);
    if (done) this.glide = null;
  }

  // The legal marks a ray passes near, in the diorama view: a corner or a path within `pickReach` of the ray where it passes
  // (a far one is smaller on screen, so its reach in world units is larger), nearest miss on screen first; hexes as the ray meets them.
  private reachHits(coarse: boolean) {
    const ray = this.raycaster.ray;
    const hits: { kind: "hex" | "vertex" | "edge"; id: string; distance: number }[] = [];
    for (const o of this.pickables) {
      const { kind, id } = o.userData as { kind: "hex" | "vertex" | "edge"; id: string };
      if (!id || kind === "hex") continue;
      let miss: number;
      if (kind === "vertex") {
        miss = ray.distanceToPoint(o.position);
        ray.closestPointToPoint(o.position, _q);
      } else {
        const half = ((o as THREE.Mesh<THREE.BoxGeometry>).geometry.parameters.depth / 2);
        _n.set(Math.sin(o.rotation.y), 0, Math.cos(o.rotation.y)).multiplyScalar(half);
        miss = Math.sqrt(ray.distanceSqToSegment(_p.copy(o.position).sub(_n), _eye.copy(o.position).add(_n), _q));
      }
      const depth = _q.sub(this.persp.position).dot(this.persp.getWorldDirection(_n));
      // Ranked by the miss on screen, so a near mark and a far one compare in what the finger sees.
      if (miss <= pickReach(depth, this.lens.focal, coarse, kind === "edge" ? PICK_EDGE.w / 2 : PICK_VERTEX_RADIUS)) hits.push({ kind, id, distance: (miss * this.lens.focal) / depth });
    }
    for (const h of this.raycaster.intersectObjects(this.pickables.filter((o) => o.userData["kind"] === "hex"), true)) {
      if (h.object.userData["id"]) hits.push({ kind: "hex", id: h.object.userData["id"] as string, distance: h.distance });
    }
    return hits;
  }

  // Tokens face the diorama camera (TOKEN_TILT toward it, turned to its azimuth); in the other views they lie flat. Always
  // their own size. The wayfarer keeps standing on his.
  private poseTokens() {
    const diorama = this.view === "diorama";
    const az = diorama ? this.orbit.getAzimuthalAngle() : 0;
    const lift = diorama ? TOKEN_LIFT : 0;
    for (const t of this.tokens) {
      t.rotation.set(diorama ? TOKEN_TILT : 0, az, 0, "YXZ");
      t.position.y = (t.userData["restY"] as number) + lift;
      t.userData["lift"] = lift;
    }
  }

  // How far a pan may carry the look-at point from home: about the island's radius, and no more than PAN_VIEW of the shorter
  // half of what the canvas shows at the fitted zoom, so a short landscape canvas cannot carry the island off its edge. It
  // does not shrink as the player zooms in: that is when they want to reach the edge tiles.
  panLimit(): number {
    const f = this.fit;
    if (!f) return 0;
    const h = this.keyboardShrunk ? this.unshrunkH : this.sizeH;
    const half = "focal" in f ? (f.dist * Math.min(this.sizeW, h)) / 2 / f.focal : Math.min(f.right - f.left, f.top - f.bottom) / 2;
    return calcPanLimit(half, this.isle.grow);
  }

  // The eye moves with the target, so the view does not lag a frame.
  private clampPan() {
    if (!this.fit) return;
    const home = this.fitPose(this.fit);
    const t = this.orbit.target;
    const cam = this.orbit.object;
    const res = clampPanOffset(t.x, t.z, home.tx, home.tz, this.panLimit());
    if (!res.clamped) return;
    this.docksDirty = true;
    t.x = res.x;
    t.z = res.z;
    cam.position.x += res.shiftX;
    cam.position.z += res.shiftZ;
  }

  // Back to the fitted view, zoom 1, over the hole's centre.
  goHome() {
    if (!this.play() || !this.fit || this.keyboardShrunk) return;
    this.moveTo(this.fitPose(this.fit), [...FIT_KEYS, ...EYE_KEYS], false);
  }

  // A drag mid-glide takes the eye (a tap does not: the controls fire "start" on every press); the fit keeps gliding.
  private dragTakesEye() {
    if (!this.glide) return;
    this.glide.keys = this.glide.keys.filter((k) => !EYE_KEYS.includes(k));
    if (!this.glide.keys.length) this.glide = null;
  }

  // Two fingers mid-glide take the look-at point and the zoom; the fit's frustum and lens keep gliding.
  private fingersTakeFit() {
    if (!this.glide) return;
    this.glide.keys = this.glide.keys.filter((k) => k !== "tx" && k !== "tz" && k !== "zoom");
    if (!this.glide.keys.length) this.glide = null;
  }

  // Home snaps the view unless the key means something where it landed: a text field, a dialog, a scrolling region (the
  // chat log, the bottom stack), a modifier chord, or a handler that already took it.
  private onKey = (e: KeyboardEvent) => {
    if (e.key !== "Home" || !this.play() || this.titleMode) return;
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target instanceof HTMLElement ? e.target : null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
    if (t?.closest("[role=dialog], [role=alertdialog]") || inScroller(t)) return;
    e.preventDefault();
    this.goHome();
  };

  // Two fingers pan and pinch together; a pinch pans only once its midpoint has moved PAN_DEAD px from where the second finger landed.
  private fingers = new Map<number, { x: number; y: number }>();
  private panOpen = true;
  private pinchStart: { mx: number; my: number } | null = null;
  private gate = (e: PointerEvent) => {
    const f = this.fingers;
    if (e.type === "pointermove") {
      if (!f.has(e.pointerId)) return;
      f.set(e.pointerId, { x: e.clientX, y: e.clientY });
    } else {
      if (e.type === "pointerdown") {
        if (e.target !== this.renderer.domElement) return;
        f.set(e.pointerId, { x: e.clientX, y: e.clientY });
      } else f.delete(e.pointerId);
      this.pinchStart = null;
      this.panOpen = f.size < 2;
    }
    if (f.size !== 2 || this.panOpen) return;
    const [a, b] = [...f.values()] as [{ x: number; y: number }, { x: number; y: number }]; // f.size is 2 (tested above)
    const cur = { mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
    const st = (this.pinchStart ??= cur);
    this.panOpen = Math.hypot(cur.mx - st.mx, cur.my - st.my) >= PAN_DEAD;
  };

  private cancelPlop() {
    if (this.plopTimer !== null) {
      clearTimeout(this.plopTimer);
      this.plopTimer = null;
    }
  }

  private onDown = (e: PointerEvent) => {
    this.lastPointer = performance.now();
    this.wake();
    this.down.x = e.clientX;
    this.down.y = e.clientY;
    this.downType = e.pointerType;
    this.dragged = false;
    this.gesture.down(e.pointerId, e.clientX, e.clientY);
    if (this.gesture.pointers.size > 1) this.cancelPlop();
    this.poke(e);
  };

  // The orbit controls own the drag and the pinch; this keeps the finger count and whether the pointer ever left the tap.
  private onMove = (e: PointerEvent) => {
    if (!this.gesture.pointers.has(e.pointerId)) return;
    this.gesture.move(e.pointerId, e.clientX, e.clientY);
    this.lastPointer = performance.now();
    this.wake();
    if (this.gesture.pointers.size === 2) this.fingersTakeFit();
    if (this.dragged || this.gesture.pointers.size !== 1) return;
    if (Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) > tapSlop(this.downType, this.coarse())) {
      this.dragged = true;
      this.cancelPlop();
      // A drag orbits the camera: the stir ends where the tap slop does, so an orbit never splashes.
      this.trail = null;
      this.dragTakesEye();
      return;
    }
    if (this.trail) this.stir(e);
  };

  private onCancel = (e: PointerEvent) => {
    this.cancelPlop();
    this.trail = null;
    this.gesture.cancel(e.pointerId);
  };

  private onUp = (e: PointerEvent) => {
    this.trail = null;
    const isPinch = this.gesture.up(e.pointerId);
    if (isPinch || this.dragged) {
      this.cancelPlop();
      return;
    }
    if (this.plopTimer !== null) {
      this.cancelPlop();
      play("plop");
    }
    const coarse = this.coarse();
    if (Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) > tapSlop(this.downType, coarse)) return;
    if (e.button === 0) {
      let nearest: DockPosition | undefined;
      let distance = Infinity;
      for (const dock of this.dockPositions) {
        const dx = e.clientX - dock.x;
        const dy = e.clientY - dock.y;
        const d = dx * dx + dy * dy;
        if (Math.abs(dx) <= 22 && Math.abs(dy) <= 22 && d < distance) {
          nearest = dock;
          distance = d;
        }
      }
      if (nearest && this.onDock(nearest.id)) {
        this.lastTap.t = 0;
        return;
      }
    }
    const hit = pickBest(this.hitsAt(e, coarse || this.downType === "touch"));
    const legal = hit !== undefined && this.legalIds.has(hit.id);
    // Two taps on empty board (nothing legal under either) within DOUBLE_TAP_MS and DOUBLE_TAP_PX snap the view home.
    const now = performance.now();
    const again = now - this.lastTap.t < DOUBLE_TAP_MS && Math.hypot(e.clientX - this.lastTap.x, e.clientY - this.lastTap.y) <= DOUBLE_TAP_PX;
    if (this.play() && !legal && again && this.lastTap.empty) {
      this.lastTap.t = 0;
      if (this.pending) this.onSelect(null);
      this.goHome();
      return;
    }
    this.lastTap = { t: now, x: e.clientX, y: e.clientY, empty: !legal };
    // #667: a plain tap on a hex that places nothing (no drag or pinch got here; nothing armed, nothing legal to place) sounds its terrain.
    if (hit?.kind === "hex" && !this.armed && !this.pending && this.legalIds.size === 0 && !this.titleMode) {
      const terrain = this.lastState?.hexes.find((h) => h.id === hit.id)?.terrain;
      if (terrain) touchHex(terrain);
    }
    const touch = coarse || this.downType === "touch";
    if (!touch) {
      if (hit) this.onPick(hit.kind, hit.id);
      return;
    }
    if (!hit || !legal) {
      if (this.pending) this.onSelect(null);
      return;
    }
    if (!this.oneTap && isSelectTap(coarse, this.downType, this.pending?.id ?? null, hit.id)) this.onSelect({ kind: hit.kind, id: hit.id });
    else this.onPick(hit.kind, hit.id);
  };

  // What a press at this pointer would pick: every hex, corner and path target under it (the ray is left set for seaPoint).
  private hitsAt(e: PointerEvent, coarse: boolean) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.cam());
    // #1607: every store push rebuilds the marks' pick volumes, and the ray meets a mesh by its world matrix, which only a
    // draw brings up to date: a tap between a push and the next frame (12 fps idle, or a software GPU behind) met nothing.
    this.land.updateMatrixWorld();
    this.marks.updateMatrixWorld();
    if (this.view === "diorama") return this.reachHits(coarse);
    const hits = this.raycaster
      .intersectObjects(this.pickables, true)
      .filter((h) => h.object.userData["id"])
      .map((h) => ({ kind: h.object.userData["kind"] as "hex" | "vertex" | "edge", id: h.object.userData["id"] as string, distance: h.distance }));
    // #2782: only a ray that met no corner or path looks further, so whatever a tap picked before, it still picks.
    if (hits.every((h) => h.kind === "hex")) {
      const near = this.nearCorner(coarse);
      if (near) hits.push(near);
    }
    return hits;
  }

  // The legal corner nearest the ray within `overheadReach`, on screens where the corners' own volumes are tiny.
  private nearCorner(coarse: boolean) {
    const o = this.ortho;
    let best = overheadReach((this.sizeW * o.zoom) / (o.right - o.left), coarse);
    let near: { kind: "vertex"; id: string; distance: number } | undefined;
    for (const m of this.pickables) {
      if (m.userData["kind"] !== "vertex") continue;
      const miss = this.raycaster.ray.distanceToPoint(m.position);
      if (miss > best) continue;
      best = miss;
      near = { kind: "vertex", id: m.userData["id"] as string, distance: miss };
    }
    return near;
  }

  // Where the last ray meets the sea, if that is open water and not the beach.
  private seaPoint() {
    const p = this.raycaster.ray.intersectPlane(_sea, _p);
    if (!p) return null;
    const c = nearestCoast(this.coast, p.x, p.z);
    return c.offshore && c.o >= SPLASH.minOffset ? { x: p.x, z: p.z } : null;
  }

  // Touch the sea (crystal-water.md): on the press, not the release. A press on a tile wobbles it; one that picks no target at
  // all splashes the water under it. A corner or a path under the finger takes the press for the game: nothing here.
  private poke(e: PointerEvent) {
    this.trail = null;
    if (e.button !== 0 || this.gesture.pointers.size !== 1) return;
    const hit = pickBest(this.hitsAt(e, this.coarse() || e.pointerType === "touch"));
    if (hit) {
      if (hit.kind === "hex") this.wobbleHex(hit.id);
      return;
    }
    const p = this.seaPoint();
    if (!p) return;
    this.splashAt(p.x, p.z, 1, true);
    this.trail = { ...p, t: performance.now() };
  }

  // A finger moved on the water within the tap slop stirs a short trail of small ripples.
  private stir(e: PointerEvent) {
    const now = performance.now();
    if (!this.trail || now - this.trail.t < 80) return;
    this.hitsAt(e, false);
    const p = this.seaPoint();
    if (!p || Math.hypot(p.x - this.trail.x, p.z - this.trail.z) < 0.35) return;
    this.splashAt(p.x, p.z, 0.45);
    this.trail = { ...p, t: now };
  }

  /** A splash on the sea at (x, z), 1 for a tap. Starts at once; the fish and the visitor near it scatter. */
  splashAt(x: number, z: number, strength: number, deferSound = false) {
    this.splash.add(x, z, strength, this.clock.getElapsed() + (performance.now() - this.lastFrame) / 1000);
    if (!this.calm()) this.oceanLife.scatter(x, z, Math.max(0, performance.now() - this.lastFrame) / 1000);
    // A tap plops (sound.ts keeps it quiet while muted); a drag's trail does not.
    // #1543: defer plop by 100 ms so a two-finger pan/pinch or drag starting on water stays silent.
    if (strength >= 1) {
      if (deferSound) {
        this.cancelPlop();
        this.plopTimer = setTimeout(() => {
          this.plopTimer = null;
          play("plop");
        }, 100);
      } else {
        play("plop");
      }
    }
    this.busyUntil = Math.max(this.busyUntil, performance.now() + SPLASH.life * 1000);
  }

  /** The tapped tile and its scene give a little jelly wobble, and its token with them; never under reduced motion or while a
   *  piece is landing. */
  wobbleHex(id: string) {
    if (this.calm() || this.landings.length) return;
    const parts = this.land.children.filter((o) => o.userData["hex"] === id);
    this.wobble.start(id, parts, TILE_Y, performance.now());
    this.appearance?.tap(id);
    this.wake();
  }

  // The legal marks breathe between 0.6x and 1.2x of their base glow on the 1.2 s pulse token, one shared phase (#437).
  // Reduced motion holds the base glow. The wayfarer's hex ring keeps its own faster pulse. Marks pulse at the idle 12 fps by design.
  private pulseMarks(t: number, still: boolean) {
    const k = still ? 1 : 0.9 + 0.3 * Math.sin((t * 2 * Math.PI) / LEGAL_PULSE_S);
    for (const m of this.marks.children) {
      const base = m.userData["baseGlow"] as number | undefined;
      if (base === undefined || m.userData["id"] === this.pending?.id) continue;
      const mat = (m as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>).material;
      mat.emissiveIntensity = m.userData["kind"] === "hex" ? (still ? base : 0.5 + 0.35 * (0.5 + 0.5 * Math.sin(t * 4))) : base * k;
    }
  }

  private tick = () => {
    if (this.stopped || document.hidden) return;
    const now = performance.now();
    // Title: 30 fps. On the board with nothing moving: 12 fps, enough to keep the water, sheep and boats alive (#331).
    const pulsing = this.marks.children.some((m) => m.userData["kind"] === "hex" && m.userData["id"] !== this.pending?.id);
    // Reduced motion (#382): no tick at all; a drag, a camera move or a state push still draws for its 1 s hold.
    const calm = this.calm();
    const resumedMotion = this.wasCalm && !calm;
    // Reading `matches` here can swallow the change event, so a flip seen on this frame wakes the loop itself.
    if (calm !== this.wasCalm) this.wake();
    this.stepLandings(now, calm);
    this.ripple.step(calm ? Infinity : now); // reduced motion: no ring, and one in flight ends
    this.ghost.step(now, calm);
    this.stepAwards();
    if (this.held && (calm || now >= this.held.until)) this.pay(this.held.state);
    // #1923: reduced motion draws no flights, and turning it on ends any in the air. Waiting goods need no frames of their
    // own: the idle 12 fps notices the fallback, and the moment's release wakes the loop (setMomentUp).
    if (calm) this.cancelFlights();
    const flying = !!this.flights?.busy && this.flights.step(now, this.momentUp, this.renderer.domElement, this.cam());
    // A cue's end lands even when reduced motion runs no frames; with motion, each new pulse step keeps frames coming.
    if (this.cues.step(now, calm)) this.wake();
    if (this.relayout > 0) {
      this.relayout--;
      this.refitDue = true;
    }
    if (this.refitDue) this.refit(false);
    if (calm && this.walk) {
      this.walk = null;
      this.startWalk();
    }
    // #1926: reduced motion keeps the rat on his shoulder; turning it on ends a run at once.
    if (calm) this.rat.cancel();
    this.ratScene.state = this.lastState;
    this.ratScene.still = !this.walk;
    const ratting = this.rat.busy && this.rat.step(now, this.ratScene);
    // #3382: the loading screen's sky hides the island until the push lifts the camera: there only a change draws, once, and it
    // waits as long as it must (a hidden page, a busy GPU).
    const covered = boot.intro && !boot.lift;
    if (covered && (!this.stale || this.hold-- > 0)) return;
    const busy = covered || ratting || flying || now < this.busyUntil || this.flashes.length > 0 || this.payingPieces.length > 0 || !!this.appearance?.busy() || this.dust.active || this.ripple.active || !!this.lamps?.fading;
    const gap = calm ? (busy ? 0 : Infinity) : this.titleMode ? (boot.lift ? 0 : 1000 / 30) : this.walk || pulsing || busy ? 0 : 1000 / 12;
    if (now - this.lastFrame < gap - 2) return;
    // Camera constraints and glides are input state: process them even when the next draw waits on the GPU.
    if (this.play()) {
      this.orbit.update();
      this.clampPan();
      this.stepGlide(now);
    }
    // #3111: nothing can be drawn on a lost context, and a frame that only seemed to draw would settle the loading steps, the
    // water probe and the fence on it. The next frame after the return draws the newest state.
    if (this.renderer.getContext().isContextLost()) return;
    // Moving frames, including busy ones, wait for the previous GPU work instead of flooding a software renderer's queue.
    // Explicit reduced-motion frames still draw immediately, including synchronous snapshots, except while the loading screen
    // is up (#1385): there a burst of them filled a software renderer's queue and the next GL call held the main thread
    // through the fade. Such a frame waits for the GPU too, and the 1 s hold stays open until it draws.
    if ((!calm || boot.intro) && this.gpuBehind()) {
      if (calm) this.busyUntil = Math.max(this.busyUntil, now + 100);
      return;
    }
    this.watchPace(now, gap === 0 && !calm);
    // Keep a motion resume pending until a frame is accepted; a GPU wait must not consume the paused-time reset.
    this.wasCalm = calm;
    this.lastFrame = now;
    this.clock.update();
    const t = this.clock.getElapsed();
    // An idle frame is 83 ms apart; a smaller cap would slow the sheep while idle.
    const dt = Math.min(this.clock.getDelta(), 0.1);
    this.stepFlashes(dt, calm);
    this.stepPayers(dt, calm);
    this.dust.step(dt);
    this.controls.autoRotate = this.titleMode && !calm;
    if (!this.play()) {
      this.controls.enableDamping = !calm;
      this.controls.update();
    }
    // Reduced motion: a flat, still sea; only the foam lace stays.
    this.motion.value = calm ? 0 : 1;
    this.splash.step(t);
    if (calm) {
      this.oceanLife.step(0, false, this.oceanViewport);
      // The scenes hold still; a dulling or a glow still lands.
      this.appearance?.update(this.jellyT, false, true);
      this.shore?.update(this.jellyT);
      this.pulseMarks(0, true);
      this.draw();
      return;
    }
    this.extras?.step(t);
    this.water.uniforms["uTime"]!.value = t;
    const swell = this.waterPath === "crystal" ? this.crystal?.swell : undefined;
    // Analytic ocean poses follow elapsed visible time, even on slow frames; a motion resume excludes the paused interval.
    this.oceanLife.step(resumedMotion ? 0 : this.clock.getDelta(), true, this.oceanViewport, swell ? (x, z) => swell(x, z, t).y : undefined);
    this.foam.material.opacity = 0.32 + 0.23 * (0.5 + 0.5 * Math.sin(t * 0.8));
    this.jellyT = t;
    // Title and lobby show a demo island: hold board-age stories (the ore climber) at 0 until play (#966).
    this.appearance?.update(t, false, false);
    this.shore?.update(t);
    if (this.walk) {
      const w = this.walk;
      const u = Math.min(1, (t - w.start) / w.dur);
      const e = u < 0.5 ? 2 * u * u : 1 - (-2 * u + 2) ** 2 / 2;
      this.wayfarer.position.lerpVectors(w.from, w.to, e);
      this.wayfarer.position.y += 0.3 * Math.abs(Math.sin(Math.PI * u * w.hops));
      this.wayfarer.lookAt(w.to.x, this.wayfarer.position.y, w.to.z);
      if (u >= 1) {
        this.wake();
        this.walk = null;
        this.startWalk();
      }
    }
    this.lantern.emissiveIntensity = 1.6 + 0.3 * Math.sin(t * 2.2);
    this.bruno.update(t, !!this.walk);
    this.pulseMarks(t, false);
    for (const b of this.boats) {
      if (!swell) {
        b.position.y = 0.06 + Math.sin(t * 1.6 + b.position.x) * 0.04;
        b.rotation.z = Math.sin(t * 1.35 + b.position.z) * 0.07;
        b.rotation.x = Math.sin(t * 1.1) * 0.035;
        continue;
      }
      // Ride the same waves the sea draws: lift with the height, pitch and roll with the slope under the hull.
      const sea = swell(b.position.x, b.position.z, t);
      const yaw = b.rotation.y;
      b.position.y = 0.07 + sea.y;
      b.rotation.x = -Math.atan(sea.gx * Math.sin(yaw) + sea.gz * Math.cos(yaw));
      b.rotation.z = Math.atan(sea.gx * Math.cos(yaw) - sea.gz * Math.sin(yaw));
    }
    this.wobble.step(now);
    this.draw();
  };

  // In the overhead view the sea fills the canvas: the fade to paper starts 1.5x past the farthest visible point. In the free
  // view the far horizon reaches the paper; in the diorama the paper starts past the water the hole shows, and the fog
  // starts past the island however far the eye has backed off.
  private fadeSea() {
    const fade = this.sea.uFade.value;
    const fog = this.scene.fog as THREE.Fog;
    const diorama = this.view === "diorama";
    fog.near = diorama ? this.persp.position.distanceTo(this.orbit.target) + 8 : 26;
    fog.far = fog.near + 26;
    if (diorama) {
      fade.set(16, 30);
      return;
    }
    if (!this.play()) {
      fade.set(11, 22);
      return;
    }
    const o = this.ortho;
    const halfW = (o.right - o.left) / 2 / o.zoom;
    const halfH = (o.top - o.bottom) / 2 / o.zoom / Math.max(0.3, Math.cos(this.orbit.getPolarAngle()));
    const far = Math.hypot(halfW, halfH) + Math.hypot(this.orbit.target.x, this.orbit.target.z);
    fade.set(Math.min(40, far * 1.5), Math.min(47, far * 1.5 + 10));
  }

  // The scene under the crystal sea, without it and its edge strip, into `under`.
  private drawUnder(c: NonNullable<IsleRenderer["crystal"]>) {
    const cam = this.cam() as THREE.PerspectiveCamera | THREE.OrthographicCamera;
    const r = this.renderer;
    if (!this.under) {
      const size = r.getDrawingBufferSize(new THREE.Vector2());
      this.under = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(size.x, size.y) });
    }
    c.sea.visible = c.wash.visible = false;
    r.setRenderTarget(this.under);
    try {
      r.render(this.scene, cam);
    } finally {
      // A throw mid-render must not leave the target bound or the sea hidden for every later frame.
      r.setRenderTarget(null);
      c.sea.visible = c.wash.visible = true;
    }
    const u = (c.sea.material as THREE.ShaderMaterial).uniforms;
    u["uUnder"]!.value = this.under.texture;
    u["uUnderDepth"]!.value = this.under.depthTexture;
    u["uResolution"]!.value.set(this.under.width, this.under.height);
    u["uNear"]!.value = cam.near;
    u["uFar"]!.value = cam.far;
  }

  // The client is settled (on the title with nothing dialling, or in play with its first state), so the probe may run: never
  // during boot, a restore or a rejoin, when a slow GPU's measured frames would hold up the socket.
  setSettled(v: boolean) {
    if (!v) this.settledAt = 0;
    else if (!this.settledAt) this.settledAt = performance.now();
  }

  // The player's saved choice from the table menu, or null to let the probe decide. Switching swaps the sea in place.
  setWaterChoice(choice: WaterPath | null) {
    if (choice === this.choice && this.waterSet) return;
    this.waterSet = true;
    this.choice = choice;
    // The probe runs once, when nothing has chosen for it: first on the simple sea, then (if that is quick) on the crystal one.
    this.probe = !choice && !this.probed && this.crystalOk ? { stage: "simple", frames: 0, ms: 0 } : null;
    // #3289: a saved Crystal times the crystal sea once too, for the sharpness alone (the sea stays as chosen).
    if (choice === "crystal" && this.crispMs === null && this.crystalOk && !this.software && !this.plain) this.probe = { stage: "crystal", frames: 0, ms: 0 };
    this.applyWater();
  }

  private applyWater() {
    const path: WaterPath = !this.crystalOk ? "simple" : (this.choice ?? this.probed?.path ?? this.probe?.stage ?? "simple");
    this.waterPath = path;
    if (path === "crystal" && !this.crystal) {
      const sea = makeCrystalSea(this.coast, this.sea);
      const wash = makeWash(this.coast, this.sea);
      const group = new THREE.Group();
      group.add(sea, wash, makeSeaFloor(this.coast, this.sea), makeFloorProps(this.coast));
      this.scene.add(group);
      this.crystal = { group, sea, wash, swell: makeSwell(this.coast, this.splash) };
      this.baseWash = wash;
    }
    if (this.crystal) this.crystal.group.visible = path === "crystal";
    // The crystal sea's edge strip draws its own thin lace.
    this.opaqueSea.visible = this.foam.visible = path === "simple";
    const ratio = path === "crystal" && this.fine() ? Math.min(window.devicePixelRatio, 3) : Math.min(window.devicePixelRatio, path === "simple" && this.coarse() ? 1.5 : 2);
    // The first call at boot is usually the simple sea at the ratio the constructor set: no second resize then.
    if (ratio !== this.renderer.getPixelRatio()) {
      this.renderer.setPixelRatio(ratio);
      this.composer.setPixelRatio(ratio);
      this.resize();
    } else {
      this.smoothEdges();
      this.wake();
    }
    this.onWater({ path, source: this.choice ? "saved" : "probe", ms: this.probed?.ms ?? null });
  }

  // #3289: a screen with more than 2 pixels a point, on a real GPU quick enough to fill it.
  private fine() {
    return window.devicePixelRatio > 2 && this.quick() && this.crispMs! <= IsleRenderer.FINE_MS;
  }

  // #3289: a real GPU whose crystal sea left time to spare, and that has not run late or lost its context since.
  private quick() {
    return !this.software && !this.plain && this.crispMs !== null && this.crispMs <= IsleRenderer.SMOOTH_MS;
  }

  // #3289: called before each frame that is drawn; `moving` when the loop asked for it with no gap. While the picture is
  // sharper than before, counts the moving frames that follow one another later than LATE_MS (under about 40 a second).
  // When more than half of PACE_FRAMES are late, or the context was lost, the sharper drawing ends for good.
  private watchPace(now: number, moving: boolean) {
    const p = this.pace;
    if (p.lost) {
      // The context is back: draw as before #3289 from here on.
      if (!this.renderer.getContext().isContextLost()) {
        p.lost = false;
        this.applyWater();
      }
      return;
    }
    if (this.plain || this.waterPath !== "crystal" || !this.quick()) return void (p.streak = false);
    let drop = false;
    if (!moving || boot.intro || !this.settledAt) p.streak = false;
    else {
      if (p.streak) {
        p.n++;
        if (now - this.lastFrame > LATE_MS) p.late++;
        if (p.n >= PACE_FRAMES) {
          drop ||= p.late * 2 > p.n;
          p.n = p.late = 0;
        }
      }
      p.streak = true;
    }
    if (!drop) return;
    this.plain = true;
    this.applyWater();
  }

  // #3289: the scene is drawn into the composer's own target, which the canvas's antialiasing never reaches, so its edges
  // were stair-stepped. On the crystal sea, once the GPU has shown time to spare, the target is multisampled: 4 samples up
  // to 2.6 million pixels, 2 up to 6 million, none above (graphics memory grows with samples times pixels). Not above a
  // pixel ratio of 2, where the pixels are fine enough; not on the simple sea, a slow GPU or a software one, which keep
  // their picture and their cost.
  private smoothEdges() {
    const ratio = this.renderer.getPixelRatio();
    const mp = (this.sizeW * ratio * this.sizeH * ratio) / 1e6;
    const samples = this.waterPath !== "crystal" || !this.quick() || ratio > 2 ? 0 : mp <= 2.6 ? 4 : mp <= 6 ? 2 : 0;
    // The first sharper picture starts the watch for a lost context (one listener, gone with its first call).
    if ((samples || ratio > 2) && !this.pace.watched) {
      this.pace.watched = true;
      this.renderer.domElement.addEventListener("webglcontextlost", this.onSharpLost, { once: true });
    }
    for (const t of [this.composer.renderTarget1, this.composer.renderTarget2]) {
      if (t.samples === samples) continue;
      t.samples = samples;
      // The next frame builds it again with the new sample count.
      t.dispose();
    }
  }

  // Dock targets follow camera and canvas changes; ambient frames leave their cached positions alone.
  private updateDockPositions() {
    if (this.titleMode || !this.docksDirty) return;
    this.docksDirty = false;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const camera = this.cam();
    const docks = this.docks.map((d) => {
      const p = _p.set(d.cx + d.mx * 0.62, 0.12, d.cz + d.mz * 0.62).project(camera);
      // #1509 (owner card q1515-table-look, B): the upright island crops its side boats at the screen edge, but every dock's
      // 44 px target (its button and the canvas tap around it) stays wholly on the canvas.
      return {
        id: d.vids.join(":"),
        kind: d.kind,
        x: Math.min(rect.right - 22, Math.max(rect.left + 22, rect.left + ((p.x + 1) / 2) * rect.width)),
        y: Math.min(rect.bottom - 22, Math.max(rect.top + 22, rect.top + ((1 - p.y) / 2) * rect.height)),
      };
    });
    if (docks.length !== this.dockPositions.length || docks.some((d, i) => {
      const previous = this.dockPositions[i]!;
      return d.id !== previous.id || d.kind !== previous.kind || Math.round(d.x) !== Math.round(previous.x) || Math.round(d.y) !== Math.round(previous.y);
    })) {
      this.dockPositions = docks;
      this.onDocks(docks);
    }
  }

  // The one-time GPU check, on a built and warm scene of a settled client (a second after setSettled and after the last
  // pointer on the canvas), each frame made to finish by a 1-pixel read. First up to 10 simple frames after 5 warm ones: over 11 ms on average (the crystal sea draws the scene twice), the sea
  // stays simple and the crystal one is never drawn. Otherwise up to 10 crystal frames after 3 warm ones: over 22 ms, back to
  // simple. A stage stops as soon as its frames pass its 10-frame budget, so a slow GPU stalls for one frame.
  private draw() {
    const t0 = performance.now();
    // #1281: the startup push arrives on an aerial view: higher, farther out and more overhead, the fog pushed back with it,
    // settling into the title's orbit as the lift falls to 0. The orbit itself never sees the lift.
    const lift = this.titleMode ? boot.lift : 0;
    if (lift) {
      _held.copy(this.camera.position);
      _lifted.setFromVector3(_held.sub(this.controls.target));
      _lifted.radius *= 1 + lift;
      _lifted.phi *= 1 - 0.55 * Math.min(lift, 1);
      this.camera.position.setFromSpherical(_lifted).add(this.controls.target);
      this.camera.lookAt(this.controls.target);
      _held.add(this.controls.target);
    }
    this.poseTokens();
    this.seeLand();
    this.fadeSea();
    this.lamps?.step(this.calm());
    if (lift) {
      const fog = this.scene.fog as THREE.Fog;
      fog.near *= 1 + lift;
      fog.far *= 1 + lift;
    }
    // #2784: three draws the shadow map before it sets the lights up, so the first frame keys its depth programs with no
    // lights, and a later frame that draws the stand-in land compiles the same shaders again. Set the lights up first, drawing
    // nothing: the empty object compiles no program of its own.
    if (this.renders === 0) this.renderer.compile(new THREE.Object3D(), this.cam() as THREE.Camera, this.scene);
    const crystal = this.waterPath === "crystal" ? this.crystal : null;
    // #3313: the solid scene is drawn once a frame, and the shadows of what holds still are kept. Not once while the
    // probe times frames: what it decides may end the sharing (a multisampled target), so it times the dearer frame.
    this.share.arm(this.renderer, crystal && !this.probe ? this.composer.readBuffer : null, crystal ? [crystal.sea, crystal.wash] : []);
    try {
      if (crystal) this.drawUnder(crystal);
      // The under pass already drew this frame's shadow map.
      this.renderer.shadowMap.autoUpdate = !crystal;
      this.fps?.begin(t0);
      this.composer.render();
      this.flights?.render(this.renderer);
      this.fenceFrame();
      this.fps?.end(this.jelly?.stats() ?? null, this.lite);
    } finally {
      this.renderer.shadowMap.autoUpdate = true;
      this.share.release();
      if (lift) {
        this.camera.position.copy(_held);
        this.camera.lookAt(this.controls.target);
      }
    }
    this.renders += 1;
    this.stale = false;
    boot.drawn = true;
    for (const done of this.afterDraw.splice(0)) done();
    this.updateDockPositions();
    const p = this.probe;
    const warm = p?.stage === "simple" ? 5 : 3;
    const budget = p?.stage === "simple" ? 11 : 22;
    const now = performance.now();
    // #1385: not while the loading screen is up. Each probe frame waits for the GPU to finish (readPixels), which in
    // software GL holds the main thread for hundreds of ms, and would land in the fade or the push.
    const settled = this.settledAt > 0 && now - this.settledAt > 1000 && now - this.lastPointer > 1000 && !boot.intro;
    // #3289: the crystal stage also decides the sharpness, so it waits for the island's scenes: the stand-in slabs draw
    // far quicker than the land a game is played on.
    const standIn = p?.stage === "crystal" && this.landState.displayed !== this.landState.requested && !this.landState.error;
    // #3491: nor, with no saved choice, while the Table menu is open. Its Water row switches to the other choice, so the sea must not change under a tap.
    if (!p || p.stage !== this.waterPath || !this.lastState || !settled || standIn || (!this.choice && document.getElementById("table-menu")) || ++p.frames <= warm) return;
    const gl = this.renderer.getContext();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    p.ms += performance.now() - t0;
    const n = p.frames - warm;
    if (n < 10 && p.ms <= budget * 10) return;
    const ms = Math.round((p.ms / n) * 10) / 10;
    if (p.stage === "simple" && ms <= budget) this.probe = { stage: "crystal", frames: 0, ms: 0 };
    else {
      this.probe = null;
      // A saved choice keeps its "saved" report: its probe was for the sharpness alone.
      if (!this.choice) this.probed = { path: p.stage === "crystal" && ms <= budget ? "crystal" : "simple", ms };
      if (p.stage === "crystal") this.crispMs = ms;
    }
    this.applyWater();
  }

  // The fence the last frame left, and whether the GPU is still behind it.
  private fence: WebGLSync | null = null;
  private fps: Fps | null = null;
  private dropFence() {
    const gl = this.renderer.getContext();
    if (this.fence && gl instanceof WebGL2RenderingContext && !gl.isContextLost()) gl.deleteSync(this.fence);
    this.fence = null;
  }
  // #3111: a phone took the graphics memory back. three rebuilds itself when the context returns and uploads everything again
  // on the next draw; until then the loop draws nothing (tick).
  private onContextLost = () => {
    this.freeSpent();
    this.fence = null;
    this.releaseGpu();
    this.awaitContext();
  };
  private onContextRestored = () => {
    clearTimeout(this.goneTimer);
    this.fence = null;
    // The only setting of ours that three's rebuild drops.
    this.renderer.setClearColor(PAPER, 1);
    // The first frames compile every shader again: a water probe under way starts its stage over, or it would call the GPU slow.
    if (this.probe) this.probe = { ...this.probe, frames: 0, ms: 0 };
    this.wake();
  };
  // A context that stays away this long with the page in view is given up: the canvas makes a new renderer (IslandCanvas).
  onGone: () => void = () => {};
  private goneTimer: ReturnType<typeof setTimeout> | undefined;
  private awaitContext() {
    clearTimeout(this.goneTimer);
    if (!document.hidden && this.renderer.getContext().isContextLost()) this.goneTimer = setTimeout(() => this.onGone(), CONTEXT_WAIT_MS);
  }
  // three's rebuild forgets what it had uploaded but leaves its old "dispose" listeners, and all they hold, on every geometry,
  // material and texture: one more set per loss. A dispose takes them off, and the next draw uploads the object as if new.
  private releaseGpu() {
    const seen = new Set<unknown>();
    const free = (x: unknown) => {
      if (!x || typeof x !== "object" || seen.has(x)) return;
      seen.add(x);
      const o = x as { isMaterial?: boolean; isTexture?: boolean; isBufferGeometry?: boolean; isWebGLRenderTarget?: boolean; uniforms?: Record<string, { value: unknown }>; dispose(): void };
      if (o.isMaterial) {
        for (const v of Object.values(o as object)) if (v?.isTexture) free(v);
        for (const u of Object.values(o.uniforms ?? {})) free(u.value);
        // three's own lighting table, shared by every lit material, is only reachable here, and only until the dispose below.
        free((this.renderer.properties.get(o) as { uniforms?: { dfgLUT?: { value: unknown } } }).uniforms?.dfgLUT?.value);
      } else if (!o.isTexture && !o.isBufferGeometry && !o.isWebGLRenderTarget) return;
      o.dispose();
    };
    for (const root of [this.scene, this.flights?.scene]) root?.traverse((o) => {
      const m = o as THREE.InstancedMesh & THREE.DirectionalLight;
      free(m.geometry);
      [m.material].flat().forEach(free);
      free(m.customDepthMaterial);
      free(m.shadow?.map);
      // A batched mesh keeps its matrices and colours in textures of its own.
      for (const v of Object.values(o)) if (v?.isTexture) free(v);
      if (m.isInstancedMesh) m.dispose();
    });
    free(this.under);
    this.share?.drop();
    free(this.composer?.renderTarget1);
    free(this.composer?.renderTarget2);
    for (const pass of this.composer?.passes ?? []) {
      Object.values(pass).forEach(free);
      free((pass as { _fsQuad?: { _mesh: THREE.Mesh } })._fsQuad?._mesh.geometry);
    }
  }
  // What a new renderer takes over from one whose context never came back: the player's eye and the water probe's answer.
  carry() {
    return { view: this.view, eye: this.pose(), probed: this.probed, free: this.camera.position.clone() };
  }
  private carried: ReturnType<IsleRenderer["carry"]> | null = null;
  adopt(from: ReturnType<IsleRenderer["carry"]>) {
    this.probed = from.probed;
    this.camera.position.copy(from.free);
    this.carried = from;
  }
  private fenceFrame() {
    const gl = this.renderer.getContext();
    if (!(gl instanceof WebGL2RenderingContext) || this.fence || gl.isContextLost()) return;
    this.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
  }
  private gpuBehind() {
    const gl = this.renderer.getContext();
    if (!this.fence || !(gl instanceof WebGL2RenderingContext)) return false;
    if (gl.getSyncParameter(this.fence, gl.SYNC_STATUS) !== gl.SIGNALED) return true;
    gl.deleteSync(this.fence);
    this.fence = null;
    this.fps?.gpu(performance.now());
    return false;
  }

  // Compute the visible water once when choosing a visit, not on every animal frame.
  private oceanViewport = () => {
    const canvas = this.renderer.domElement;
    const width = canvas.clientWidth, height = canvas.clientHeight;
    const inset = this.insets();
    const camera = this.cam();
    const scale = this.view === "overhead" ? width * this.ortho.zoom / (this.ortho.right - this.ortho.left) : this.view === "diorama" ? this.pxPerUnit(this.isle.cx, CAP_LEVEL, this.isle.cz) : 28;
    const point = new THREE.Vector3();
    return (x: number, z: number, reach: number) => {
      point.set(x, 0.12, z).project(camera);
      const px = (point.x + 1) * width / 2, py = (1 - point.y) * height / 2;
      const margin = 8 + reach * scale;
      return point.z > -1 && point.z < 1 && px > inset.left + margin && px < width - inset.right - margin && py > inset.top + margin && py < height - inset.bottom - margin;
    };
  };

  // The jelly board (#599, jelly-board.ts): its draw calls and triangles in the main pass, read by board-look-prove through
  // `window.__terrain`; before it is built, the stand-in slabs.
  terrainStats(): TerrainStats {
    const n = this.slabs?.count ?? 0;
    return { ready: this.appearance !== null, lite: this.lite, drawCalls: n ? 1 : 0, triangles: n * 24,
      kinds: 0, batches: 0, bakes: 0, sprites: 0, ...this.appearance?.stats() };

  }

  // Ready once the island's scenes are built and showing (the proofs wait on it).
  get landReady() {
    return this.appearance !== null;
  }

  // The jelly board, for the proofs (its ground and clearance).
  get jellyBoard() {
    return this.jelly;
  }

  get landStatus(): LandStatus {
    return { ...this.landState, quality: this.lite ? "lite" : "full", ready: this.appearance !== null };
  }

  // Appearance-neutral proof access; jellyBoard keeps its original Jelly-only identity.
  get landAppearance() { return this.appearance; }

  setLandLook(look: LandLook) {
    if (this.stopped || this.landState.requested === look) return;
    this.landState.requested = look;
    this.requestAppearance();
  }

  retryLandLook() {
    if (!this.stopped && this.landState.error) this.requestAppearance();
  }

  private reportLand() { this.onLand(this.landStatus); }

  private cancelAppearance() {
    ++this.landGen;
    clearTimeout(this.appearanceRetry);
    this.appearanceRetry = undefined;
  }

  private requestAppearance() {
    this.cancelAppearance();
    this.landState.error = null;
    const state = this.lastState;
    if (!state) return this.reportLand();
    this.landState.loading = this.landState.displayed !== this.landState.requested;
    this.reportLand();
    if (!this.landState.loading) return this.fillVeil();
    this.growScenes(this.landGen, this.seedOf(state, landKey(state)), landHexes(state), this.landState.requested);
  }

  // #3180: a state that only lifts veils off the board that is up keeps that board. The fog goes, the token and a stand-in slab
  // come, and the scenes of the uncovered hexes join the board. False: this is another board, or no Jelly board is up yet.
  private liftVeil(state: GameState): boolean {
    const up = state.hexes.filter((h) => !h.veiled && this.fogIds.includes(h.id));
    const was = { ...state, hexes: state.hexes.map((h) => (up.includes(h) ? { ...h, veiled: true as const } : h)) };
    if (!up.length || !this.jelly || this.landState.loading || landKey(was) !== this.lastLand || this.seedOf(state, "") !== this.oceanSeed) return false;
    try {
      for (const h of up) this.addToken(h);
      const { fog, fogPuffs: puffs } = this;
      this.fog = this.fogPuffs = null;
      this.fogIds = [];
      this.buildFog(state.hexes.filter((h) => h.veiled));
      // The fog that stays keeps its materials, so no shader compiles again.
      for (const [old, now] of [[fog, this.fog], [puffs, this.fogPuffs]] as (THREE.InstancedMesh | null)[][]) {
        if (!old) continue;
        this.land.remove(old);
        old.dispose();
        // The last puffs go with the last fog, as after a full build. A slab's shape is in use elsewhere.
        if (!now && old === puffs) old.geometry.dispose();
        (now ? (now.material as THREE.Material) : (old.material as THREE.Material)).dispose();
        if (now) now.material = old.material;
      }
      this.fillVeil();
      return true;
    } catch {
      // The whole island is built instead; it clears what is half done here.
      return false;
    }
  }

  // Builds the uncovered hexes the board does not have yet, one run at a time: a reveal that comes during a run is the next run.
  private fillVeil() {
    const s = this.lastState, board = this.jelly;
    if (!s || !board) return;
    const missing = s.hexes.filter((h) => !h.veiled && Number.isNaN(board.groundAt(h.id, 0, 0)));
    if (this.slabs) {
      this.land.remove(this.slabs);
      this.slabs.dispose();
      (this.slabs.material as THREE.Material).dispose();
      this.slabs = null;
    }
    if (!missing.length) return;
    this.layStandIns(missing);
    const gen = this.landGen;
    if (this.filling === gen) return;
    this.filling = gen;
    const alive = () => gen === this.landGen && !this.stopped;
    void revealModule.load().then((m) => m.reveal(this as unknown as AppearanceHost, board, this.seedOf(s, ""), landHexes(s), alive)).then(() => {
      if (!alive()) return;
      this.filling = -1;
      this.fillVeil();
    }).catch(() => {
      // The chunk did not load or the build failed: build the whole board, as for a new one.
      if (!alive() || !this.lastState) return;
      this.lastLand = null;
      this.fogIds = [];
      this.setBoard(this.lastState, this.lastHi, this.lastInteractive, this.payerSeat);
    });
  }

  private growScenes(gen: number, seed: string, hexes: readonly LandHex[], look: LandLook, tries = 0) {
    const alive = () => gen === this.landGen && !this.stopped;
    if (!alive()) return;
    // Wait for the first playable stand-in frame before importing either builder.
    if (this.renders === 0) {
      requestAnimationFrame(() => alive() && this.growScenes(gen, seed, hexes, look, tries));
      return;
    }
    performance.mark("props-start");
    // The build and swap live in their own chunk (appearance-controller.ts); a failed import or build retries here.
    void loadLand(look).then(([m, c]) => (alive() ? c.growWith(m.create, this as unknown as AppearanceHost, { seed, hexes, look, alive }) : undefined)).then(() => alive() && this.fog && revealModule.prefetch()).catch(() => {
      if (!alive()) return;
      this.landState.error = `${look === "classic" ? "Classic" : "Jelly"} could not load`;
      this.landState.loading = tries < 5;
      this.reportLand();
      if (tries < 5) this.appearanceRetry = setTimeout(() => {
        if (alive()) this.growScenes(gen, seed, hexes, look, tries + 1);
      }, JELLY_RETRY_MS);
      else boot.scenes = boot.shore = true;
    });
  }

  // The coast of these hexes, from their middle (cx, cz): its loop and miters, the beach and the foam, and a fresh crystal sea.
  private traceCoast(cells: { q: number; r: number }[], cx: number, cz: number) {
    const coast = (this.coast = coastLoop(cells, cx, cz));
    this.coastMiter.clear();
    for (const c of coast) this.coastMiter.set(c.id, c);
    this.coastOrder = coast.map((c) => c.id);
    this.beach.geometry.dispose();
    this.beach.geometry = coastStrip(coast, -0.04, 0.22);
    this.foam.geometry.dispose();
    this.foam.geometry = coastStrip(coast, 0.22, 0.42);
    if (this.crystal) {
      this.scene.remove(this.crystal.group);
      if (this.crystal.wash !== this.baseWash) dropMesh(this.baseWash!);
      disposeGroup(this.crystal.group);
      this.crystal = null;
      if (this.waterPath === "crystal") this.applyWater();
    }
  }

  // #1607: a board on other hexes than the last (the expanded island, or back to the classic one) is measured (mobile-fit's
  // isleShape: its middle is the middle of its hex centres' bounds), its coast re-traced, the visitors' lanes moved out, and the
  // play view lands at its new home. The classic island keeps the classic constants.
  private setIsle(state: GameState) {
    const cells = state.hexes.map((h) => h.id).sort() + "";
    if (cells === this.isleCells) return;
    this.isleCells = cells;
    const xs = state.hexes.map((h) => worldOfHex(h).x);
    const zs = state.hexes.map((h) => worldOfHex(h).z);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const cz = (Math.min(...zs) + Math.max(...zs)) / 2;
    this.traceCoast(state.hexes, cx, cz);
    // The hexes on the coast: where the tallest props can stand nearest the edge.
    const ring = new Set(state.vertices.filter((v) => this.coastMiter.has(v.id)).flatMap((v) => v.hexes));
    const isle = (this.isle = cells === CLASSIC_CELLS ? CLASSIC_ISLE : isleShape(this.coast, state.hexes.filter((h) => ring.has(h.id)).map(worldOfHex), cx, cz));
    this.oceanLife.setIsle(cx, cz, isle.grow);
    this.controls.target.set(0.15 + cx, 0.05, cz);
    this.fit = null;
    this.refitDue = true;
  }

  // #2121: a veiled hex (a fog table, a hex this seat has not revealed) is a pale slab with a few low puffs round its rim, in the
  // sky and light of the palette. Opaque, so nothing of the land shows through; the middle stays clear for the wayfarer.
  private buildFog(veiled: HexCell[]) {
    if (!veiled.length) return;
    const fog = (this.fog = new THREE.InstancedMesh(SLAB_GEO, fogMaterial({ color: new THREE.Color(FOG.top).multiplyScalar(FOG.lit), roughness: 0.95, emissive: LIGHT.sky, emissiveIntensity: 0.6 }), veiled.length));
    fog.castShadow = fog.receiveShadow = true;
    fog.userData["fog"] = true;
    // For the proofs: instance i is this hex.
    fog.userData["ids"] = this.fogIds;
    const puffs = (this.fogPuffs = new THREE.InstancedMesh(FOG_PUFF, fogMaterial({ color: new THREE.Color(FOG.puff).multiplyScalar(FOG.lit), emissive: LIGHT.sky, emissiveIntensity: 0.7, roughness: 1, transparent: true, opacity: 0.9 }), veiled.length * FOG_PUFFS));
    puffs.receiveShadow = true;
    puffs.userData["fog"] = true;
    const at = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
    veiled.forEach((h, i) => {
      const { x, z } = worldOfHex(h);
      this.fogIds.push(h.id);
      fog.setMatrixAt(i, _slab.makeTranslation(x, TILE_Y, z));
      fog.setColorAt(i, _slabColor.setScalar(1));
      // The same puffs every time for the same hex.
      const rng = mulberry32(hashStr(`fog|${h.id}`));
      for (let k = 0; k < FOG_PUFFS; k++) {
        const a = ((k + rng() * 0.6) / FOG_PUFFS) * Math.PI * 2, d = HEX_SIZE * (0.5 + rng() * 0.18), s = 0.2 + rng() * 0.1;
        puffs.setMatrixAt(i * FOG_PUFFS + k, at.compose(_p.set(x + Math.cos(a) * d, topOf("waste") + 0.02, z + Math.sin(a) * d), q, sc.set(s * 1.5, s * 0.5, s * 1.5)));
      }
    });
    this.land.add(fog, puffs);
    this.dullFog(null);
  }

  // A hex's number disc. A veiled hex has none.
  private addToken(h: HexCell) {
    if (h.pip == null || h.veiled) return;
    const { x, z } = worldOfHex(h);
    const tok = numberToken(h.pip);
    tok.userData["token"] = h.pip;
    tok.userData["hex"] = h.id;
    tok.userData["restY"] = topOf(h.terrain) + 0.04;
    tok.userData["lift"] = 0;
    tok.position.set(x, topOf(h.terrain) + 0.04, z);
    this.land.add(tok);
    this.tokens.push(tok);
  }

  // A plain slab in its terrain's paint for each of these hexes, until its scene shows. A veiled hex has no terrain to show: fog
  // stands there.
  private layStandIns(hexes: HexCell[]) {
    const slabs = (this.slabs = new THREE.InstancedMesh(SLAB_GEO, new THREE.MeshStandardMaterial({ roughness: 0.85 }), hexes.length));
    slabs.castShadow = slabs.receiveShadow = true;
    hexes.forEach((h, i) => {
      const { x, z } = worldOfHex(h);
      slabs.setMatrixAt(i, h.veiled ? _slab.makeScale(0, 0, 0) : _slab.makeTranslation(x, TILE_Y, z));
      slabs.setColorAt(i, _slabColor.set(PAINT[h.terrain][0]));
    });
    this.land.add(slabs);
  }

  // #3177: a shader program goes with the last material that uses it, so a board cleared before the next is built took them
  // all, and the next compiled the same ones again. The old board's materials wait here until the new board has drawn with them.
  private spent = new Set<THREE.Material>();
  private keepSpent() {
    // The wayfarer walks on to the next board as he is.
    this.living.remove(this.wayfarer);
    for (const g of [this.land, this.living]) g.traverse((o) => {
      for (const m of [(o as THREE.Mesh).material ?? []].flat()) {
        if (m.userData["shared"]) continue;
        m.dispose = () => {};
        this.spent.add(m);
      }
    });
  }
  freeSpent() {
    for (const m of this.spent) {
      delete (m as { dispose?: () => void }).dispose;
      m.dispose();
    }
    this.spent.clear();
  }

  private buildLand(state: GameState) {
    const boardGen = ++this.boardGen;
    this.keepSpent();
    this.setIsle(state);
    this.docksDirty = true;
    this.appearance?.dispose();
    this.appearance = null;
    this.landState.displayed = null;
    this.slabs = null;
    this.fog = this.fogPuffs = null;
    this.fogIds = [];
    disposeGroup(this.land);
    disposeGroup(this.living);
    this.shore?.dispose();
    this.shore = null;
    this.liteMarkTex?.dispose();
    this.liteMarkTex = null;
    this.beach.visible = true;
    if (this.crystal && this.baseWash && this.crystal.wash !== this.baseWash) {
      this.crystal.group.remove(this.crystal.wash);
      dropMesh(this.crystal.wash);
      this.crystal.group.add(this.baseWash);
      this.crystal.wash = this.baseWash;
    }
    this.boats = [];
    this.docks = [];
    this.piers = [];
    this.living.add(this.wayfarer);
    this.pickables = [];
    this.tokens = [];
    this.caps.clear();
    this.flashes = [];
    this.payRings.clear();
    this.dust.clear();
    this.ripple.clear();
    // #2144: a fog reveal rebuilds the land but keeps the deal's seed, so the sea life plays on.
    const sea = this.seedOf(state, landKey(state));
    if (sea !== this.oceanSeed) this.oceanLife.reset((this.oceanSeed = sea));

    // Each hex: an unseen block to pick it by, a stand-in slab in its terrain's paint, and its token.
    for (const h of state.hexes) {
      const { x, z } = worldOfHex(h);
      const pick = new THREE.Mesh(SLAB_GEO, PICK_MAT);
      pick.position.set(x, TILE_Y, z);
      pick.userData = { kind: "hex", id: h.id, land: true };
      this.land.add(pick);
      this.pickables.push(pick);
      this.caps.set(h.id, { emissiveIntensity: 0 });
      this.addToken(h);
    }
    this.layStandIns(state.hexes);
    this.buildFog(state.hexes.filter((h) => h.veiled));

    // The scenes: loaded and built a kind per task after the first draw (#543 restore budget), so no one task holds the page;
    // then the island swaps in whole. A rebuild or a dispose before then drops them.
    this.requestAppearance();

    // A dock spans a coastal edge, so both its corners carry the harbor; the deal spaces docks at least three edges apart, so two
    // neighbouring harbor corners on the coast loop of one kind are always one dock. One pier and one boat per dock.
    const vbyId = new Map(state.vertices.map((v) => [v.id, v]));
    const n = this.coastOrder.length;
    for (let i = 0; i < n; i++) {
      const va = vbyId.get(this.coastOrder[i]!);
      const vb = vbyId.get(this.coastOrder[(i + 1) % n]!);
      if (!va?.harbor || va.harbor !== vb?.harbor) continue;
      const ma = this.coastMiter.get(va.id)!;
      const mb = this.coastMiter.get(vb.id)!;
      const cx = (va.x + vb.x) / 2;
      const cz = (va.z + vb.z) / 2;
      const mx = (ma.mx + mb.mx) / 2;
      const mz = (ma.mz + mb.mz) / 2;
      const jettyStart = 0.22; // the beach's own outer offset (docs/design/ocean.md)
      const jettyLen = 0.24; // ends at 0.46: just past the foam's 0.42 outer offset
      const pier = new THREE.Mesh(
        new THREE.BoxGeometry(0.16, 0.05, jettyLen),
        new THREE.MeshStandardMaterial({ color: 0x6b4a32, roughness: 0.82 }),
      );
      pier.position.set(cx + mx * (jettyStart + jettyLen / 2), 0.1, cz + mz * (jettyStart + jettyLen / 2));
      pier.lookAt(cx + mx, 0.1, cz + mz);
      pier.castShadow = true;
      this.land.add(pier);
      this.piers.push(pier);
      this.docks.push({ cx, cz, mx, mz, kind: va.harbor, vids: [va.id, vb.id] });

      const boat = makeBoat(va.harbor);
      boat.position.set(cx + mx * (jettyStart + jettyLen + 0.16), 0.08, cz + mz * (jettyStart + jettyLen + 0.16));
      boat.lookAt(cx, 0.08, cz);
      boat.userData["vids"] = [va.id, vb.id];
      boat.userData["kind"] = va.harbor;
      this.living.add(boat);
      this.boats.push(boat);
    }
    // #1593: the lite board (no harbour shore) paints a smaller dock plank on each plain pier in one merged mesh.
    if (this.lite && this.docks.length) {
      const docks = [...this.docks];
      const land = this.land;
      // The small dock-marks chunk, not the harbour shore's. A rebuild or a dispose before it lands drops it (as growScenes).
      void import("./dock-marks").then(({ markCanvas, PLATE_KINDS }) => {
        if (boardGen !== this.boardGen || this.stopped) return;
        this.liteMarkTex?.dispose();
        const atlas = (this.liteMarkTex = new THREE.CanvasTexture(markCanvas(PAINT)));
        atlas.colorSpace = THREE.SRGBColorSpace;
        const mat = new THREE.MeshStandardMaterial({ map: atlas, emissive: 0x6a645a, emissiveMap: atlas, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -1 });
        const parts = docks.map((d) => {
          const pl = new THREE.PlaneGeometry(0.24, 0.12);
          const row = PLATE_KINDS.indexOf(d.kind);
          const uv = pl.attributes["uv"] as THREE.BufferAttribute;
          for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - (row + 1 - uv.getY(i)) / PLATE_KINDS.length);
          // At the pier's root: the boat's sail stands in front of the pier's end on piers that face the camera.
          return pl.rotateX(-Math.PI / 2).translate(d.cx + d.mx * 0.29, 0.128, d.cz + d.mz * 0.29);
        });
        const merged = mergeGeometries(parts);
        parts.forEach((p) => p.dispose());
        if (merged) land.add(new THREE.Mesh(merged, mat));
        this.wake();
      });
    }
  }

  // A new board (or a first one, as on a reconnect) is drawn standing; only pieces added since the last board land.
  private buildPieces(state: GameState, fresh: boolean) {
    disposeGroup(this.pieces);
    const now = performance.now();
    if (fresh) {
      this.landStart.clear();
      this.ripple.clear();
    }
    const before = fresh ? new Map<string, PieceKind>() : this.placed;
    const calm = this.calm();
    this.placed = new Map();
    this.landings = [];
    const land = (obj: THREE.Object3D, key: string, kind: PieceKind, _seat: string) => {
      obj.userData = { piece: kind, key, restY: obj.position.y };
      this.placed.set(key, kind);
      const placed = !fresh && !calm && before.get(key) !== kind;
      const start = placed ? now : this.landStart.get(key);
      if (placed) this.ripple.add(obj.position.x, obj.position.y, obj.position.z, now + LAND_MS[LAND_SOUND[kind]]);
      if (start === undefined || now - start >= LAND_MS[LAND_SOUND[kind]]) {
        this.landStart.delete(key);
        return;
      }
      this.landStart.set(key, start);
      const l = { obj, kind, start, restY: obj.position.y };
      this.landings.push(l);
      poseLanding(l, now);
    };
    const vmap = new Map(state.vertices.map((v) => [v.id, v]));
    const pmap = new Map(state.players.map((p) => [p.id, p]));
    const tops = hexTops(state);

    for (const e of state.edges) {
      if (!e.path) continue;
      const a = vmap.get(e.va)!;
      const b = vmap.get(e.vb)!;
      const color = pmap.get(e.path)?.color ?? "#ccc";
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const rot = Math.atan2(dx, dz);
      const road = (JELLY_PIECES ? makeJellyPath : makePath)(color, Math.hypot(dx, dz) * 0.9);
      road.position.set((a.x + b.x) / 2, edgeTop(tops, a, b), (a.z + b.z) / 2);
      road.rotation.y = rot;
      this.pieces.add(road);
      land(road, `e:${e.id}`, "path", color);
    }

    for (const v of state.vertices) {
      if (!v.building) continue;
      const color = pmap.get(v.building.playerId)?.color ?? "#ccc";
      const house = JELLY_PIECES
        ? v.building.kind === "stronghold" ? makeJellyStronghold(color) : makeJellyOutpost(color)
        : v.building.kind === "stronghold" ? makeStronghold(color) : makeOutpost(color);
      house.position.set(v.x, vertexTop(tops, v), v.z);
      this.pieces.add(house);
      land(house, `v:${v.id}`, v.building.kind, color);
    }

    this.paintSails(state);
  }

  // A claimed dock's sail wears the claiming seat's colour.
  private paintSails(state: GameState) {
    const vmap = new Map(state.vertices.map((v) => [v.id, v]));
    const pmap = new Map(state.players.map((p) => [p.id, p]));
    for (const b of this.boats) {
      const corners = ((b.userData["vids"] as string[] | undefined) ?? []).map((id) => vmap.get(id));
      const claimed = (corners.find((v) => v?.building) ?? null)?.building?.playerId;
      const sail = b.getObjectByName("sail") as THREE.Mesh | undefined;
      if (sail && sail.material instanceof THREE.MeshStandardMaterial) {
        sail.material.color.set(claimed ? pmap.get(claimed)?.color ?? "#eee" : "#f4efe4");
      }
    }
    // #1593: a claimed dock's pennant goes up in the claiming seat's colour.
    for (const pen of (this.shore?.group.userData["pennants"] as THREE.Group[] | undefined) ?? []) {
      const claimed = ((pen.userData["vids"] as string[]).map((id) => vmap.get(id)).find((v) => v?.building) ?? null)?.building?.playerId;
      pen.visible = Boolean(claimed);
      const cloth = pen.children[1] as THREE.Mesh;
      if (claimed) (cloth.material as THREE.MeshStandardMaterial).color.set(pmap.get(claimed)?.color ?? "#ccc");
    }
  }

  // The jelly shore swaps in for the plain beach, piers and boats; its boats take their places on the swell.
  // appearance-controller calls this through AppearanceHost; the grow cast hides that read.
  swapShore(shore: Shore) {
    for (const p of this.piers) p.visible = false;
    for (const b of this.boats) {
      this.living.remove(b);
      disposeGroup(b);
    }
    // The ships, the rowboats and the buoys ride the swell as the plain boats did. Yaw alone (no lookAt): the tick writes
    // pitch and roll over x and z, so a lookAt's flipped Euler would not survive it.
    this.boats = shore.floaters;
    for (const b of shore.floaters) {
      const rest = b.userData["rest"] as { x: number; z: number; yaw: number };
      b.position.set(rest.x, 0.07, rest.z);
      b.rotation.set(0, rest.yaw, 0);
    }
    this.beach.visible = false;
    // The crystal sea's lace and swash move out to the apron's waterline.
    if (this.crystal) {
      const wash = makeWash(shore.waterline, this.sea);
      wash.visible = this.crystal.wash.visible;
      this.crystal.group.remove(this.crystal.wash);
      if (this.crystal.wash !== this.baseWash) dropMesh(this.crystal.wash);
      this.crystal.group.add(wash);
      this.crystal.wash = wash;
    }
    this.shore = shore;
    this.living.add(shore.group);
    if (this.lastState) this.paintSails(this.lastState);
    this.wake();
  }

  // Pose every landing piece for this moment; a finished one is left exactly at rest. Reduced motion skips to rest.
  // Dust fires once per landing at LAND_MS, aligned with the placement sound.
  private stepLandings(now: number, calm: boolean) {
    if (!this.landings.length) return;
    for (const l of this.landings) poseLanding(l, calm ? Infinity : now);
    if (!calm) {
      for (const l of this.landings) {
        if (!l.dusted && now - l.start >= LAND_MS[LAND_SOUND[l.kind]]) {
          l.dusted = true;
          if (now - l.start < LAND_MS[LAND_SOUND[l.kind]] + 100) this.dust.emit(l.obj.position.x, l.restY, l.obj.position.z);
        }
      }
    }
    this.landings = this.landings.filter((l) => !calm && now - l.start < LAND_MS[LAND_SOUND[l.kind]]);
    for (const [key, start] of this.landStart) if (calm || now - start >= LAND_MAX) this.landStart.delete(key);
  }

  // #1923: the session the flights belong to: screen, mode, seat, watcher and reconnect. A change cancels them, and the state
  // that comes with it is a silent baseline (a hotseat handover never hands the last seat's goods to the next).
  setFlightSession(key: string) {
    if (key === this.flightKey) return;
    this.flightKey = key;
    this.flightFresh = true;
    this.cancelFlights();
    // #1926: the same session ends the rat's run too (a hotseat handover, leaving, a reconnect).
    this.rat.reset();
  }

  // #1926: a robbery just committed (practice and hotseat; the store's robberyTap). Bruno's rat runs to the victim's
  // building once his own walk is done. Reduced motion, a hidden page, the title island and a finished game run nothing,
  // and drop any run already going. Returns whether it was taken.
  robbery(r: PublicRobbery): boolean {
    if (this.calm() || document.hidden || this.titleMode || !this.lastState || this.lastState.phase === "over") {
      this.rat.cancel();
      return false;
    }
    const taken = this.rat.queue(r, performance.now());
    if (taken) this.wake();
    return taken;
  }

  private ratScene: RatScene = {
    state: null,
    still: false,
    shoulder: (out) => this.bruno.rat.getWorldPosition(out),
    ground: (id, out) => {
      const s = this.lastState;
      const v = s?.vertices.find((x) => x.id === id);
      return s && v ? out.set(v.x, vertexTop(hexTops(s), v), v.z) : null;
    },
  };

  private onVisibility = () => {
    if (document.hidden) this.rat.cancel();
    this.awaitContext();
  };

  // The roll moment's hold on the centre (Dice.tsx useMomentUp). Its release lets the waiting goods go at once.
  // #3234: and its dice in the air; as they land the hexes pay.
  setMomentUp(up: boolean, tumbling = false) {
    if (this.tumbling && !tumbling && this.held) {
      this.pay(this.held.state);
      this.wake();
    }
    this.tumbling = tumbling;
    this.momentUp = up;
    if (!up && this.flights?.waiting) this.wake();
  }

  private cancelFlights() {
    if (this.flights?.active) this.wake();
    this.flights?.cancel();
  }

  // Only a roll seen live, on a table in play, by a seat with a hand: watchers, the title island, a hidden page, reduced
  // motion and the first state of a session draw nothing. The goods' start points are numbers, so a rebuild never strands them.
  // The chunk loads with the first table in play, long before its first roll; a roll that beats it simply flies nothing.
  private syncFlights(state: GameState, rolled: boolean) {
    const fresh = this.flightFresh;
    this.flightFresh = false;
    if (this.titleMode || state.phase === "over") return this.cancelFlights();
    if (!this.flights && !this.calm()) {
      flightModule.load().then((m) => {
        if (!this.stopped) this.flights ??= new m.PayoutFlights();
      }, () => {});
    }
    const seat = this.payerSeat === true ? state.current : this.payerSeat;
    if (rolled && !fresh && seat && !this.calm() && !document.hidden) this.flights?.plan(`${this.flightKey}|${state.rolls}`, state, seat, topOf("timber"), performance.now());
  }

  // #743: the banner and flag the canonical holders earn; none off the table (the title's demo island). The chunk loads the
  // first time a game has a holder; until then nothing is drawn. A failed fetch leaves the board unmarked, and the next
  // state asks again. The table extras are drawn from the same places, so they are synced here too.
  private syncAwards(state: GameState) {
    this.syncExtras(state);
    const want = !this.titleMode && Boolean(state.longestRoad || state.largestArmy);
    if (!this.awards) {
      if (want) {
        awardModule.load().then((m) => {
          if (this.stopped || this.awards) return;
          this.awards = new m.AwardMarkers();
          this.scene.add(this.awards.group);
          if (this.lastState) this.syncAwards(this.lastState);
        }, () => {});
      }
      return;
    }
    if (this.awards.sync(want ? state : null, this.pieces.children, this.lastLand ?? "")) {
      this.stepAwards();
      this.wake();
    }
  }

  // What the table extras draw, loaded with the first game that has any; none off the table. A failed fetch leaves the board
  // plain, and the next state asks again.
  private syncExtras(state: GameState) {
    const want = !this.titleMode && state.extras ? state : null;
    if (this.extras) {
      if (this.extras.sync(want, this.cueAt, 0.03, this.lastLand ?? "")) this.wake();
    } else if (want) {
      extrasModule.load().then((m) => {
        if (this.stopped || this.extras) return;
        this.extras = new m.ExtrasScene();
        this.scene.add(this.extras.group);
        if (this.lastState) this.syncExtras(this.lastState);
      }, () => {});
    }
  }

  // #541: `delay` ms from now, the winner's markers flip onto their pieces; until then they are off (a past time shows them whole). For the win moment only.
  flipAwards(delay: number) {
    const s = this.lastState;
    if (!s?.winner) return;
    this.awardFlip = { keys: (s.longestRoad === s.winner ? "e" : "") + (s.largestArmy === s.winner ? "v" : ""), at: performance.now() + delay };
    this.stepAwards();
    this.wake();
  }

  private stepAwards() {
    const c = this.renderer.domElement;
    const view = { cam: this.cam(), w: c.clientWidth || 1, h: c.clientHeight || 1, hole: this.play() ? this.awardHole : null };
    const busy = new Set(this.landings.map((l) => l.obj.userData["key"] as string));
    if (this.awards?.step(busy, (id) => this.legalIds.has(id) || this.pending?.id === id, view, this.awardFlip)) this.wake();
  }

  private buildMarks(state: GameState, hi: Highlights, interactive: boolean) {
    disposeGroup(this.marks);
    this.pickables = this.pickables.filter((o) => o.userData["kind"] === "hex" && o.userData["land"]);
    this.legalIds = interactive ? new Set([...hi.vertices, ...hi.edges, ...hi.hexes]) : new Set();
    if (!interactive) return this.ghost.clear();
    const vset = new Set(hi.vertices);
    const eset = new Set(hi.edges);
    const hset = new Set(hi.hexes);
    const vmap = new Map(state.vertices.map((v) => [v.id, v]));
    const tops = hexTops(state);
    // Marks show only for the seat to act, so that seat's colour is the one every mark wears.
    const seat = new THREE.Color(state.players.find((p) => p.id === state.current)?.color ?? "#fff6e8");
    // The corner rings (#830) and the path bars (#3227) glow plain white over the seat's colour.
    const ringGlow = new THREE.Color(RING_GLOW);

    const legalVertices = state.vertices.filter((v) => vset.has(v.id));
    const emptyCorners = legalVertices.filter((v) => !v.building);
    const builtCorners = legalVertices.filter((v) => v.building);
    const dummy = new THREE.Object3D();
    if (emptyCorners.length > 0) {
      // Outlines and discs are instanced across all empty legal corners: drops 108 draw calls down to 2 (#830).
      const outlineGeo = new THREE.TorusGeometry(VERTEX_RING.radius, VERTEX_RING.tube + VERTEX_RING.outline, 8, 32);
      const outlineMat = new THREE.MeshBasicMaterial({ color: VERTEX_RING.outlineColor, depthTest: false });
      const outlines = new THREE.InstancedMesh(outlineGeo, outlineMat, emptyCorners.length);
      outlines.renderOrder = 98;
      outlines.userData = { kind: "vertex-outlines" };

      const discGeo = new THREE.CircleGeometry(VERTEX_RING.radius, 32);
      const discMat = new THREE.MeshBasicMaterial({ color: RING_GLOW, transparent: true, opacity: 0.3, depthWrite: false, depthTest: false });
      const discs = new THREE.InstancedMesh(discGeo, discMat, emptyCorners.length);
      discs.renderOrder = 99;
      discs.userData = { kind: "vertex-discs" };

      emptyCorners.forEach((v, i) => {
        const y = vertexTop(tops, v) + 0.03;
        dummy.position.set(v.x, y - 0.04, v.z);
        dummy.rotation.set(Math.PI / 2, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        outlines.setMatrixAt(i, dummy.matrix);

        dummy.position.set(v.x, y - 0.016, v.z);
        dummy.rotation.set(-Math.PI / 2, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        discs.setMatrixAt(i, dummy.matrix);
      });
      outlines.instanceMatrix.needsUpdate = true;
      discs.instanceMatrix.needsUpdate = true;
      this.marks.add(outlines);
      this.marks.add(discs);
    }
    if (builtCorners.length > 0) {
      // A home's halo: one instanced dark outline under the white band, depth-tested with the default render order so the
      // house stands in front of the halo's far side. No disc at a built corner.
      const haloGeo = new THREE.TorusGeometry(HOME_HALO.radius, HOME_HALO.tube + HOME_HALO.outline, 8, 48);
      const haloMat = new THREE.MeshBasicMaterial({ color: VERTEX_RING.outlineColor });
      const haloOutlines = new THREE.InstancedMesh(haloGeo, haloMat, builtCorners.length);
      haloOutlines.userData = { kind: "home-halo-outlines" };
      builtCorners.forEach((v, i) => {
        dummy.position.set(v.x, vertexTop(tops, v) + 0.03 - 0.04, v.z);
        dummy.rotation.set(Math.PI / 2, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        haloOutlines.setMatrixAt(i, dummy.matrix);
      });
      haloOutlines.instanceMatrix.needsUpdate = true;
      this.marks.add(haloOutlines);
    }

    for (const v of legalVertices) {
      // An empty corner's ring draws over everything; a home's halo is depth-tested so the house stands in front of it.
      const ring = v.building ? HOME_HALO : VERTEX_RING;
      const m = new THREE.Mesh(
        new THREE.TorusGeometry(ring.radius, ring.tube, 8, v.building ? 48 : 32),
        new THREE.MeshStandardMaterial({ color: seat, emissive: ringGlow, emissiveIntensity: 1, depthTest: Boolean(v.building) }),
      );
      if (!v.building) m.renderOrder = 100;
      m.rotation.x = Math.PI / 2;
      // Both sit on the ground at the corner (no lift onto a home's base).
      m.position.set(v.x, vertexTop(tops, v) + 0.03, v.z);
      m.userData = { kind: "vertex", id: v.id, baseGlow: 1 };
      this.marks.add(m);
      const pick = new THREE.Mesh(new THREE.SphereGeometry(PICK_VERTEX_RADIUS, 8, 6), new THREE.MeshBasicMaterial());
      pick.visible = false;
      pick.position.copy(m.position);
      pick.userData = { kind: "vertex", id: v.id };
      this.marks.add(pick);
      this.pickables.push(pick);
    }
    // Path bars wear a dark outline so they read on every land; keep it outside the pickable set, like the corner outlines.
    const ivory = seat.getHex() === 0xf3ecd9;
    const edgeOutlines = eset.size
      ? new THREE.InstancedMesh(
          new THREE.BoxGeometry(ivory ? 0.32 : EDGE_OUTLINE.w, 0.068, 1),
          new THREE.MeshBasicMaterial({ color: ivory ? RIM.dark : EDGE_OUTLINE.color, depthTest: false }),
          eset.size,
        )
      : null;
    if (edgeOutlines) {
      edgeOutlines.renderOrder = 98;
      edgeOutlines.userData = { kind: "edge-outlines" };
      this.marks.add(edgeOutlines);
    }
    let edgeInstance = 0;
    for (const e of state.edges) {
      if (!eset.has(e.id)) continue;
      const a = vmap.get(e.va)!;
      const b = vmap.get(e.vb)!;
      const span = Math.hypot(b.x - a.x, b.z - a.z);
      const m = new THREE.Mesh(
        new THREE.BoxGeometry(0.16, 0.07, span * 0.72),
        new THREE.MeshStandardMaterial({ color: seat, emissive: ringGlow, emissiveIntensity: 0.45, depthTest: false }),
      );
      m.renderOrder = 100;
      m.position.set((a.x + b.x) / 2, edgeTop(tops, a, b) + 0.035, (a.z + b.z) / 2);
      m.rotation.y = Math.atan2(b.x - a.x, b.z - a.z);
      m.userData = { kind: "edge", id: e.id, baseGlow: 0.45, slot: edgeInstance, ...(ivory && edgeOutlines ? { outlines: edgeOutlines } : {}) };
      this.marks.add(m);
      if (edgeOutlines) {
        dummy.position.set(m.position.x, m.position.y - 0.001, m.position.z);
        dummy.rotation.copy(m.rotation);
        dummy.scale.set(1, 1, ivory ? span * 0.8 : span * 0.72 + EDGE_OUTLINE.extra);
        dummy.updateMatrix();
        edgeOutlines.setMatrixAt(edgeInstance++, dummy.matrix);
      }
      const len = span * PICK_EDGE.lengthScale;
      const pick = new THREE.Mesh(new THREE.BoxGeometry(PICK_EDGE.w, PICK_EDGE.h, len), new THREE.MeshBasicMaterial());
      pick.visible = false;
      pick.position.copy(m.position);
      pick.rotation.y = m.rotation.y;
      pick.userData = { kind: "edge", id: e.id };
      this.marks.add(pick);
      this.pickables.push(pick);
    }
    if (edgeOutlines) edgeOutlines.instanceMatrix.needsUpdate = true;
    for (const h of state.hexes) {
      if (!hset.has(h.id)) continue;
      const { x, z } = worldOfHex(h);
      const ring = new THREE.Mesh(
        hexRing(HEX_SIZE * 0.94, HEX_SIZE * 0.76),
        new THREE.MeshStandardMaterial({ color: 0xffb347, emissive: 0xffb347, emissiveIntensity: 0.6, roughness: 0.6 }),
      );
      ring.position.set(x, topOf(h.terrain) + 0.012, z);
      ring.userData = { kind: "hex", id: h.id, baseGlow: 0.6 };
      this.marks.add(ring);
      this.pickables.push(ring);
    }
    this.setPending(this.pending);
  }
}

// Each hex id's top y.
function hexTops(state: GameState) {
  return new Map(state.hexes.map((h) => [h.id, topOf(h.terrain)]));
}

// A corner sits on the highest hex it touches.
function vertexTop(tops: Map<string, number>, v: Vertex) {
  return Math.max(...v.hexes.map((id) => tops.get(id) ?? 0));
}

// An edge sits on the higher of the (one or two) hexes its two corners share.
function edgeTop(tops: Map<string, number>, a: Vertex, b: Vertex) {
  const shared = a.hexes.filter((id) => b.hexes.includes(id));
  return Math.max(...(shared.length ? shared : a.hexes).map((id) => tops.get(id) ?? 0));
}

// The hexes as a land look is given them.
const landHexes = (state: GameState): readonly LandHex[] =>
  Object.freeze(state.hexes.map((h) => Object.freeze({ id: h.id, terrain: h.terrain, q: h.q, r: h.r, ...worldOfHex(h), y: TILE_Y, ...(h.veiled && { veiled: true as const }) })));

// Everything buildLand draws: each hex's terrain and token, and the corners that hold a dock.
function landKey(state: GameState) {
  const hexes = state.hexes.map((h) => `${h.id}:${h.veiled ? "fog" : `${h.terrain}:${h.pip ?? ""}`}`).join(",");
  const docks = state.vertices.filter((v) => v.harbor).map((v) => v.id).join(",");
  return `${hexes}|${docks}`;
}

// The chrome a tap cannot pass through, one box per child of the shell, in canvas pixels. An element that takes pointer
// events catches taps across its whole box, so it is its own box and nothing more (clipped overflow and sr-only text do not
// count), even when a decorative child inside it (absolute or fixed, pointer-events: none: a flash, a fade) lets taps through.
// An element that lets taps through is only the union of what is inside it, and so is a taking element with such an in-flow
// child, since that child is what gives it its size: the chat dock measures as its button and not as the 288 px preview list.
function solidRects(shell: Element, canvas: Element): Rect[] {
  const base = canvas.getBoundingClientRect();
  const local = (el: Element): Rect => {
    const r = el.getBoundingClientRect();
    return { left: r.left - base.left, top: r.top - base.top, right: r.right - base.left, bottom: r.bottom - base.top };
  };
  const join = (a: Rect | null, b: Rect | null): Rect | null =>
    !a ? b : !b ? a : { left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) };
  const box = (el: Element): { r: Rect | null; porous: boolean } => {
    if (el === canvas || el.hasAttribute("data-board-overlay")) return { r: null, porous: false };
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return { r: null, porous: false };
    const kids = [...el.children].map(box);
    let u: Rect | null = null;
    for (const k of kids) u = join(u, k.r);
    if (cs.pointerEvents === "none") return { r: u, porous: cs.position !== "absolute" && cs.position !== "fixed" };
    // A taking element whose only parts let taps through is still itself a target: its own box.
    if (kids.some((k) => k.porous)) return { r: u ?? local(el), porous: true };
    return { r: local(el), porous: false };
  };
  return [...shell.children].map((k) => box(k).r).filter((r): r is Rect => r !== null);
}

// True inside a region that scrolls on its own (the chat log, the bottom stack), where Home means "to the top".
function inScroller(el: HTMLElement | null): boolean {
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    const o = getComputedStyle(n).overflowY;
    if ((o === "auto" || o === "scroll") && n.scrollHeight > n.clientHeight) return true;
  }
  return false;
}

// A mesh's own geometry and material (the crystal sea's moved wash).
function dropMesh(m: THREE.Mesh) {
  m.geometry.dispose();
  (m.material as THREE.Material).dispose();
}

function disposeGroup(g: THREE.Group) {
  while (g.children.length) {
    const c = g.children.pop()!;
    c.traverse((o) => {
      if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).dispose();
      const m = o as THREE.Mesh;
      if (!m.geometry?.userData["shared"]) m.geometry?.dispose?.();
      const mat = m.material;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else if (mat && !(mat as THREE.Material).userData?.["shared"]) mat.dispose?.();
    });
  }
}

// The sea: an unlit shader, so the sun cannot paint a hotspot on it. Shallow to deep, a slow ripple, then the fog.
// A calm teal that never competes with the land: the ripple scales the colour by a few percent rather than adding to it
// (an added 0.022 was a third of the deep colour's linear value and drew dark blotches across the whole sea).
function makeWater() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uShallow: { value: new THREE.Color(0x65d8cb) },
      uDeep: { value: new THREE.Color(0x158e9a) },
      uFog: { value: PAPER.clone() },
      uFade: { value: new THREE.Vector2(11, 22) },
    },
    // The circle is local XY; +Z is up after the mesh's rotation. Crests stay at or below y = 0.
    vertexShader: /* glsl */ `

      uniform float uTime;
      varying vec2 vXZ;
      void main() {
        vec3 p = position;
        p.z += sin(p.x * 1.6 + uTime * 0.55) * sin(p.y * 1.25 + uTime * 0.40) * 0.012;
        vec4 world = modelMatrix * vec4(p, 1.0);
        vXZ = world.xz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uShallow;
      uniform vec3 uDeep;
      uniform vec3 uFog;
      uniform vec2 uFade;
      varying vec2 vXZ;
      ${CAUSTIC_GLSL}
      void main() {
        float d = length(vXZ);
        vec3 c = mix(uShallow, uDeep, smoothstep(8.0, 28.0, d));
        vec2 p = vXZ + vec2(sin(vXZ.y * 0.9 + uTime * 0.32), cos(vXZ.x * 0.7 - uTime * 0.25)) * 0.16;
        float ripple = sin(p.x * 2.1 + uTime * 0.45) * sin(p.y * 1.7 - uTime * 0.36);
        float light = caustic(p * 1.7 + vec2(uTime * 0.04, -uTime * 0.025));
        c *= 1.0 + 0.035 * ripple;
        c = mix(c, vec3(0.78, 0.97, 0.92), light * 0.07 * (1.0 - smoothstep(8.0, 20.0, d)));
        c = mix(c, uFog, smoothstep(uFade.x, uFade.y, d));
        gl_FragColor = vec4(c, 0.88);
      }
    `,
  });
}

// The classic island's 19 cells, as setIsle keys a board's.
const CLASSIC_CELLS = hexesInRadius(2).map(({ q, r }) => `${q},${r}`).sort() + "";

// The island's outline: the coastal corners of its hexes in order, each with its outward miter (#130). #1607: any island's,
// with (ox, oz) its middle (mobile-fit's isleShape), which the outward side is judged from; the classic island's is the origin.
function coastLoop(cells: { q: number; r: number }[] = hexesInRadius(2), ox = 0, oz = 0) {
  const pts = new Map<string, { x: number; z: number }>();
  const edges = new Map<string, { a: string; b: string; n: number }>();
  for (const { q, r } of cells) {
    const ids = hexCorners(q, r).map((c) => {
      const id = vertexId(c.x, c.z);
      pts.set(id, c);
      return id;
    });
    for (let i = 0; i < 6; i++) {
      const a = ids[i]!;
      const b = ids[(i + 1) % 6]!;
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      const e = edges.get(key);
      if (e) e.n += 1;
      else edges.set(key, { a, b, n: 1 });
    }
  }
  // An edge is coastal when exactly one hex uses it.
  const next = new Map<string, string[]>();
  for (const e of edges.values()) {
    if (e.n !== 1) continue;
    next.set(e.a, [...(next.get(e.a) ?? []), e.b]);
    next.set(e.b, [...(next.get(e.b) ?? []), e.a]);
  }
  const start = next.keys().next().value!;
  const loop = [start];
  let prev = start;
  let cur = next.get(start)![0]!;
  while (cur !== start) {
    const ns = next.get(cur)!;
    if (ns.length !== 2 || loop.length > next.size) throw new Error("coast walk: the outline forks or does not close");
    loop.push(cur);
    const to = ns[0] === prev ? ns[1]! : ns[0]!;
    prev = cur;
    cur = to;
  }
  if (loop.length !== next.size) throw new Error("coast walk: more than one island");

  // The outward normal of edge p->q: the perpendicular on the side away from the island's middle.
  const normal = (p: { x: number; z: number }, q: { x: number; z: number }) => {
    const dx = q.x - p.x;
    const dz = q.z - p.z;
    const l = Math.hypot(dx, dz);
    let nx = dz / l;
    let nz = -dx / l;
    if (nx * (p.x - ox + q.x - ox) + nz * (p.z - oz + q.z - oz) < 0) {
      nx = -nx;
      nz = -nz;
    }
    return { nx, nz };
  };
  return loop.map((id, i) => {
    const p = pts.get(id)!;
    const a = normal(pts.get(loop[(i + loop.length - 1) % loop.length]!)!, p);
    const b = normal(p, pts.get(loop[(i + 1) % loop.length]!)!);
    let mx = a.nx + b.nx;
    let mz = a.nz + b.nz;
    const ml = Math.hypot(mx, mz);
    mx /= ml;
    mz /= ml;
    if (mx * (p.x - ox) + mz * (p.z - oz) <= 0) throw new Error("coast walk: a miter points into the island");
    // Scale so an offset d along the miter sits d away from both edges.
    const k = 1 / (mx * a.nx + mz * a.nz);
    return { id, x: p.x, z: p.z, mx: mx * k, mz: mz * k };
  });
}

// One flat strip between two offsets from the coast, facing up.
function coastStrip(coast: ReturnType<typeof coastLoop>, inner: number, outer: number) {
  const pos: number[] = [];
  for (const c of coast) pos.push(c.x + c.mx * inner, 0, c.z + c.mz * inner, c.x + c.mx * outer, 0, c.z + c.mz * outer);
  const idx: number[] = [];
  const n = coast.length;
  for (let i = 0; i < n; i++) {
    const a = i * 2;
    const b = ((i + 1) % n) * 2;
    idx.push(a, a + 1, b + 1, a, b + 1, b);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  // The loop's direction is whatever the walk found. Flip the winding if the strip faces down.
  if (geo.attributes["normal"]!.getY(0) < 0) {
    for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2]!, idx[i + 1]!];
    geo.setIndex(idx);
    geo.computeVertexNormals();
  }
  return geo;
}

function hexShape(size: number) {
  const s = new THREE.Shape();
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i - 30);
    const x = size * Math.cos(a);
    const y = size * Math.sin(a);
    if (i === 0) s.moveTo(x, y);
    else s.lineTo(x, y);
  }
  s.closePath();
  return s;
}

function hexRing(outer: number, inner: number) {
  const s = hexShape(outer);
  s.holes.push(hexShape(inner));
  const geo = new THREE.ShapeGeometry(s);
  geo.rotateX(-Math.PI / 2);
  return geo;
}

export function numberToken(n: number) {
  const g = new THREE.Group();
  const hot = n === 6 || n === 8;
  // A cream face on a thin disc whose edge (a ring round the face, and its side) is caramel-dark, or red for 6 and 8: the
  // edge is the contrast on the light caps, the face on the dark ones (docs/design/tokens.md).
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(TOKEN_R, TOKEN_R, TOKEN_H, 40), new THREE.MeshStandardMaterial({ color: hot ? TOKEN_EDGE.hot : TOKEN_EDGE.plain, roughness: 0.6 }));
  disc.castShadow = true;
  g.add(disc);
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.fillStyle = "#fff9f0";
  ctx.beginPath();
  ctx.arc(128, 128, 124, 0, Math.PI * 2);
  ctx.fill();
  const ink = hot ? "#b3261e" : "#1c1916";
  ctx.fillStyle = ink;
  // The numeral fills the face above the pips (#597: about 1.2x the glyph it was, so it still reads on the tilted diorama
  // token); a two-digit one is condensed to the face's chord.
  ctx.font = "bold 192px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const squeeze = Math.min(1, 176 / ctx.measureText(String(n)).width);
  ctx.setTransform(squeeze, 0, 0, 1, 128 * (1 - squeeze), 0);
  ctx.fillText(String(n), 128, 104);
  if (hot) {
    ctx.strokeStyle = ink;
    ctx.lineWidth = 10;
    ctx.lineJoin = "round";
    ctx.strokeText(String(n), 128, 104);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  // Pips r 14 at a 32 px pitch under the numeral (#599: from r 12 at 28, so they stay 2 px on the smaller token).
  const pips = 6 - Math.abs(n - 7);
  const span = (pips - 1) * 32;
  for (let i = 0; i < pips; i++) {
    ctx.beginPath();
    ctx.arc(128 - span / 2 + i * 32, 196, 14, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  const face = new THREE.MeshBasicMaterial({ map: tex });
  // #2342: a material's dispose leaves its map; the face's numeral goes with it, or each new board keeps the last one's.
  face.addEventListener("dispose", () => tex.dispose());
  const label = new THREE.Mesh(new THREE.CircleGeometry(TOKEN_FACE, 40), face);
  label.rotation.x = -Math.PI / 2;
  label.position.y = TOKEN_H / 2 + 0.001;
  g.add(label);
  return g;
}

// Recolour the existing glyph pixels, so late-loading fonts cannot change its shape.
function blackNumberFace(map: THREE.Texture, n: number) {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(map.image as HTMLCanvasElement, 0, 0);
  const image = ctx.getImageData(0, 0, 256, 256);
  const ink = n === 6 || n === 8 ? 38 : 25;
  // Face background derived from (1 - robberHexDim): higher dimming (more black) gives a darker face.
  // 50% dimming -> bg = 50; 25% -> bg = 75; 75% -> bg = 25. Numerals/pips at 255 maintain >= 4.5:1 contrast across all.
  const bg = Math.round(100 * (1 - robberHexDim));
  const fg = 255;
  for (let i = 0; i < image.data.length; i += 4) {
    // Leave transparent pixels outside the circular token boundary untouched.
    if (image.data[i + 3]! === 0) continue;
    const coverage = Math.max(0, Math.min(255, Math.round((249 - image.data[i + 1]!) * 255 / (249 - ink))));
    const val = Math.round(bg + (coverage * (fg - bg)) / 255);
    image.data[i] = image.data[i + 1] = image.data[i + 2] = val;
  }
  ctx.putImageData(image, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

const PIECE_MAT = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55 });
PIECE_MAT.userData["shared"] = true; // disposeGroup leaves it alone

function tint(geo: THREE.BufferGeometry, hex: string) {
  const c = new THREE.Color(hex); // sRGB in, linear out: the same conversion material.color gets
  const a = new Float32Array(geo.attributes["position"]!.count * 3); // every piece geometry has a position
  for (let i = 0; i < a.length; i += 3) c.toArray(a, i);
  geo.setAttribute("color", new THREE.BufferAttribute(a, 3));
  return geo;
}

// A box whose bottom face is at y, centred on (x, z). Non-indexed, because ExtrudeGeometry is non-indexed
// and mergeGeometries refuses to mix the two.
function slab(w: number, h: number, d: number, hex: string, y = 0, x = 0, z = 0) {
  return tint(new THREE.BoxGeometry(w, h, d).toNonIndexed().translate(x, y + h / 2, z), hex);
}

function piece(parts: THREE.BufferGeometry[]) {
  const m = new THREE.Mesh(mergeGeometries(parts), PIECE_MAT);
  m.castShadow = true;
  return m;
}

function makeOutpost(seat: string) {
  const shape = new THREE.Shape();
  shape.moveTo(-0.14, 0);
  shape.lineTo(0.14, 0);
  shape.lineTo(0, 0.12);
  shape.closePath();
  const roof = tint(new THREE.ExtrudeGeometry(shape, { depth: 0.24, bevelEnabled: false }).translate(0, 0.22, -0.12), seat);
  return piece([
    slab(0.48, 0.04, 0.44, RIM.dark),
    slab(0.38, 0.04, 0.34, RIM.light, 0.04),
    slab(0.26, 0.14, 0.22, seat, 0.08),
    roof,
  ]);
}

function makeStronghold(seat: string) {
  const parts = [
    slab(0.54, 0.04, 0.54, RIM.dark),
    slab(0.44, 0.04, 0.44, RIM.light, 0.04),
    slab(0.32, 0.22, 0.32, seat, 0.08),
  ];
  for (const x of [-0.12, 0.12]) for (const z of [-0.12, 0.12]) parts.push(slab(0.08, 0.09, 0.08, seat, 0.3, x, z));
  return piece(parts);
}

type PieceKind = "path" | "outpost" | "stronghold";
const LAND_SOUND = { path: "path_place", outpost: "outpost_place", stronghold: "stronghold_place" } as const;
const LAND_MAX = Math.max(...Object.values(LAND_MS));
// polish.md: --ease-out for a path growing, --ease-snap for what lands (a small overshoot reads as weight).
const easeOut = (u: number) => 1 - (1 - u) ** 5;
const easeSnap = (u: number) => 1 + 2.70158 * (u - 1) ** 3 + 1.70158 * (u - 1) ** 2;

// Drop heights: path 0.04, outpost 0.2, stronghold 0.15. Squash overlay in the last 35% of the animation:
// a damped sine compresses Y and expands XZ, settling to [1,1,1] at u=1 (LAND_MS).
const SQUASH_START = 0.65;
const jellyBounce = (su: number) => Math.exp(-5 * su) * Math.sin(su * Math.PI * 3);

function poseLanding(l: { obj: THREE.Object3D; kind: PieceKind; start: number; restY: number }, now: number) {
  const u = Math.min(1, Math.max(0, (now - l.start) / LAND_MS[LAND_SOUND[l.kind]]));
  const { obj } = l;
  if (u >= 1) {
    obj.position.y = l.restY;
    obj.scale.set(1, 1, 1);
    return;
  }
  const j = u > SQUASH_START ? jellyBounce((u - SQUASH_START) / (1 - SQUASH_START)) : 0;
  const sqY = 1 - 0.22 * j;
  const sqXZ = 1 + 0.11 * j;

  if (l.kind === "path") {
    const gu = Math.min(u / SQUASH_START, 1);
    obj.scale.set(sqXZ, sqY, (0.2 + 0.8 * easeOut(gu)) * sqXZ);
    obj.position.y = l.restY + 0.04 * (1 - easeOut(gu));
  } else if (l.kind === "outpost") {
    obj.position.y = l.restY + 0.2 * (1 - easeSnap(u));
    obj.scale.set(sqXZ, sqY, sqXZ);
  } else {
    const s = 1.05 - 0.05 * easeSnap(u);
    obj.position.y = l.restY + 0.15 * (1 - easeSnap(u));
    obj.scale.set(s * sqXZ, s * sqY, s * sqXZ);
  }
}

function makePath(seat: string, len: number) {
  return piece([
    slab(0.36, 0.03, len, RIM.dark),
    slab(0.26, 0.03, len - 0.06, RIM.light, 0.03),
    slab(0.16, 0.04, len - 0.12, seat, 0.06),
    tint(new THREE.CylinderGeometry(0.12, 0.12, 0.045, 12).toNonIndexed().translate(0, 0.0825, 0), seat),
  ]);
}

function hullShape() {
  const s = new THREE.Shape();
  s.moveTo(0, -0.24); // stern, flat
  s.lineTo(0.09, -0.2);
  s.lineTo(0.09, 0.1);
  s.lineTo(0, 0.26); // bow, pointed
  s.lineTo(-0.09, 0.1);
  s.lineTo(-0.09, -0.2);
  s.closePath();
  return s;
}

const sailTextures = new Map<HarborKind, THREE.CanvasTexture>();

function sailTexture(kind: HarborKind): THREE.CanvasTexture {
  let tex = sailTextures.get(kind);
  if (tex) return tex;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#f4efe4";
  ctx.fillRect(0, 0, 64, 64);
  if (kind !== "any") {
    ctx.fillStyle = PAINT[kind][0]; // the same terrain colour used on the hex sides
    ctx.fillRect(0, 44, 64, 20); // a resource-coloured band along the sail's foot
  }
  ctx.fillStyle = "#1c1915";
  ctx.font = "bold 30px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(kind === "any" ? "3:1" : "2:1", 32, kind === "any" ? 32 : 22);
  tex = new THREE.CanvasTexture(c);
  sailTextures.set(kind, tex);
  return tex;
}

function makeBoat(kind: HarborKind) {
  const g = new THREE.Group();
  const hull = new THREE.Mesh(
    new THREE.ExtrudeGeometry(hullShape(), { depth: 0.09, bevelEnabled: false }),
    new THREE.MeshStandardMaterial({ color: 0x5a3a24, roughness: 0.7 }),
  );
  hull.rotation.x = -Math.PI / 2;
  hull.position.y = 0.045;
  hull.castShadow = true;
  g.add(hull);

  const mast = new THREE.Mesh(
    new THREE.CylinderGeometry(0.012, 0.012, 0.36, 6),
    new THREE.MeshStandardMaterial({ color: 0x3a2a1a }),
  );
  mast.position.y = 0.2;
  g.add(mast);

  const sail = new THREE.Mesh(
    new THREE.PlaneGeometry(0.3, 0.36),
    new THREE.MeshStandardMaterial({
      color: 0xf4efe4,
      map: sailTexture(kind),
      side: THREE.DoubleSide,
      roughness: 0.6,
    }),
  );
  sail.name = "sail";
  sail.position.set(0.04, 0.22, 0);
  g.add(sail);
  return g;
}



// The `?fps` overlay: per half second, the mean interval between drawn frames, the draw's CPU time, how far the GPU finished
// behind the draw (by its fence, read at the next animation frame), the draw calls and triangles of one frame, and the board.
type Fps = ReturnType<typeof makeFps>;
function makeFps(renderer: THREE.WebGLRenderer) {
  const el = document.createElement("div");
  el.style.cssText =
    "position:fixed;right:6px;top:calc(env(safe-area-inset-top) + 64px);z-index:9999;pointer-events:none;font:11px/1.35 ui-monospace,monospace;color:#fff;background:rgba(0,0,0,.6);padding:4px 6px;border-radius:4px;white-space:pre";
  document.body.appendChild(el);
  renderer.info.autoReset = false;
  let last = 0;
  let start = 0;
  let sentAt = 0;
  const acc = { n: 0, gap: 0, cpu: 0, cpuN: 0, gpu: 0, gpuN: 0, shown: 0 };
  return {
    el,
    begin(t0: number) {
      renderer.info.reset();
      start = t0;
      if (last) {
        acc.gap += t0 - last;
        acc.n++;
      }
      last = t0;
    },
    end(stats: JellyStats | null, lite: boolean) {
      const now = performance.now();
      acc.cpu += now - start;
      acc.cpuN++;
      sentAt = now;
      if (now - acc.shown < 500 || !acc.n) return;
      const r = renderer.info.render;
      el.textContent =
        `frame ${(acc.gap / acc.n).toFixed(1)} ms (${(1000 / (acc.gap / acc.n)).toFixed(0)} fps)\n` +
        `cpu ${(acc.cpu / acc.cpuN).toFixed(1)} ms  gpu ~${acc.gpuN ? (acc.gpu / acc.gpuN).toFixed(1) : "-"} ms\n` +
        `draws ${r.calls}  tris ${(r.triangles / 1000).toFixed(0)}k\n` +
        `board ${lite ? "lite" : "full"}${stats ? `  scenes ${stats.drawCalls} draws ${(stats.triangles / 1000).toFixed(0)}k` : "  (building)"}  dpr ${renderer.getPixelRatio()}`;
      Object.assign(acc, { n: 0, gap: 0, cpu: 0, cpuN: 0, gpu: 0, gpuN: 0, shown: now });
    },
    gpu(now: number) {
      if (!sentAt) return;
      acc.gpu += now - sentAt;
      acc.gpuN++;
      sentAt = 0;
    },
  };
}

// CSS --ease-snap is cubic-bezier(0.2, 0.8, 0.2, 1). Invert its x coordinate before evaluating y.
function snapBezier(u: number) {
  let lo = 0, hi = 1;
  for (let i = 0; i < 16; i++) {
    const t = (lo + hi) / 2;
    const x = 0.6 * (1 - t) * t + t ** 3;
    if (x < u) lo = t;
    else hi = t;
  }
  const t = (lo + hi) / 2;
  return 2.4 * (1 - t) ** 2 * t + 3 * (1 - t) * t * t + t ** 3;
}

// #3289: moving frames further apart than this are late, and this many of them are judged together.
const LATE_MS = 24;
const PACE_FRAMES = 120;
// #3289: whether this tab lost its graphics context while drawing sharper (kept for its reloads), or records that it did.
function crispOff(set = false): boolean {
  try {
    if (set) sessionStorage.setItem("emberisle-crisp", "off");
    return sessionStorage.getItem("emberisle-crisp") === "off";
  } catch {
    // Storage blocked: nothing is remembered.
    return false;
  }
}
