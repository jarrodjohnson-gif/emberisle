import { useEffect, useRef, useState } from "react";
import { IsleRenderer } from "@/lib/scene/isle-renderer";
import { robberyTap, useGame } from "@/lib/game/store";
import type { PublicRobbery } from "@/lib/game/robbery";
import { useMomentUp } from "@/components/game/Dice";
import { demoBoard } from "@/lib/game/board";
import type { GameState } from "@/lib/game/types";
import type { DockTarget } from "@/components/scene/DockInspection";

import { boot, chunk, LazyBoundary } from "@/lib/lazy";
const DockInspection = chunk(() => import("@/components/scene/DockInspection")).pick((m) => m.default);

// One dealt island for the life of the page, shown behind the title and the lobby. It is never in the store.
let demo: GameState | null = null;
// Shared across mounts. A useRef would reset on the new instance, so the old clear could not see it.
let boardEpoch = 0;

export default function IslandCanvas() {
  const ref = useRef<HTMLCanvasElement>(null);
  const [docks, setDocks] = useState<DockTarget[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  // #3111: a canvas whose context never comes back is spent; the second one, with its own renderer, is the last try.
  const [spare, setSpare] = useState(false);
  const carried = useRef<ReturnType<IsleRenderer["carry"]> | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    // #1281: with no 3D view there is nothing more for the loading screen to wait for.
    const gaveUp = () => (boot.drawn = boot.scenes = boot.shore = true);
    let renderer: IsleRenderer;
    try {
      renderer = new IsleRenderer(
        canvas,
        (kind, id) => {
          const g = useGame.getState();
          g.setPendingPlace(null);
          if (kind === "hex") g.pickHex(id);
          if (kind === "vertex") g.pickVertex(id);
          if (kind === "edge") g.pickEdge(id);
        },
        (sel) => useGame.getState().setPendingPlace(sel),
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const isWebGL = Boolean(e && typeof e === "object" && (e as { isWebGL?: boolean }).isWebGL) || /webgl/i.test(msg);
      console.error(isWebGL ? "WebGL creation failed; 3D view unavailable:" : "Renderer init failed; 3D view failed to start:", e);
      setFallback((current) => current ?? (isWebGL ? "3D view unavailable" : "3D view failed to start"));
      gaveUp();
      return;
    }
    if (carried.current) renderer.adopt(carried.current);
    carried.current = null;
    const epoch = ++boardEpoch;
    // The clear is a microtask, so a remount's effect can take the next epoch first. A stale clear must not wipe that load.
    const publishFail = (error: string | null) => {
      if (epoch !== boardEpoch) return;
      if (error || useGame.getState().boardFail) useGame.setState({ boardFail: error ? { text: error, retry: () => renderer.retryLandLook() } : null });
    };
    renderer.onDocks = setDocks;
    renderer.onDock = (id) => {
      const s = useGame.getState();
      if (s.screen !== "play" || s.buildMode !== "none" || !s.state || !["roll", "main", "over"].includes(s.state.phase)) return false;
      setSelected((selected) => selected === id ? null : id);
      return true;
    };
    (window as unknown as { __isle: IsleRenderer }).__isle = renderer;
    // Reported from inside sync (and later by the probe), so the store update waits for sync to finish.
    renderer.onWater = (water) => queueMicrotask(() => useGame.setState({ water }));
    renderer.onView = (playView) => queueMicrotask(() => useGame.setState({ playView }));
    // Only a change of the failure reaches the store; a land report with none leaves the store, and so the sync, alone.
    renderer.onLand = ({ error }) => queueMicrotask(() => publishFail(error));
    let look: "jelly" | "classic" = "jelly";
    let action = "";
    let chrome = "";
    let failed = false;
    let unsub: () => void = () => {};
    const fail = (e: unknown) => {
      if (failed) return;
      failed = true;
      unsub();
      console.error("Renderer sync failed; 3D view unavailable:", e);
      setFallback("3D view unavailable");
      gaveUp();
      renderer.dispose();
    };

    renderer.onGone = () => {
      if (spare) return fail(new Error("the graphics context was lost and did not come back"));
      console.warn("The graphics context did not come back; making a new renderer.");
      carried.current = renderer.carry();
      setSpare(true);
    };

    const sync = () => {
      if (failed) return;
      const s = useGame.getState();
      renderer.setWaterChoice(s.waterChoice);
      renderer.setPlayView(s.viewChoice);
      renderer.setControlsSide(s.controlsSide);
      renderer.setHeadOverColumn(s.headOverColumn);
      if (s.boardLook !== look) renderer.setLandLook((look = s.boardLook));
      // The GPU probe waits for a settled client: the title with nothing dialling, or play with its first state.
      renderer.setSettled(!s.restoring && ((s.screen === "title" && !s.net) || (s.screen === "play" && !!s.state)));
      renderer.setTitleMode(s.screen !== "play");
      // The chat dock and the trade sheet change the hole the HUD leaves without the game moving; chromeSeq counts the
      // commits that land one of them from a chunk that was still loading when its flag flipped (#488).
      const nextChrome = `${s.chatOpen}|${s.tradeOpen}|${s.offer?.tradeId ?? ""}|${s.declined.join(",")}|${s.tradeOutcome}|${s.chromeSeq}`;
      if (nextChrome !== chrome) renderer.remeasure();
      chrome = nextChrome;
      // A new state that drops the pending mark from the legal set, or changes what a tap would do, clears it.
      const hi = s.highlights();
      const pp = s.pendingPlace;
      const nextAction = `${s.state?.phase}|${s.buildMode}`;
      const actionChanged = nextAction !== action;
      action = nextAction;
      renderer.setPending(pp);
      renderer.setOneTap(s.buildMode === "stronghold");
      renderer.setArmed(s.buildMode !== "none");
      if (pp && (actionChanged || ![...hi.vertices, ...hi.edges, ...hi.hexes].includes(pp.id))) {
        s.setPendingPlace(null);
        return;
      }
      // #1923: the payout flights' session; a change cancels them and makes the next roll state a silent baseline.
      renderer.setFlightSession(`${s.screen}|${s.mode}|${s.spectator}|${s.synced}|${s.mode === "hotseat" ? s.state?.current : s.localId}`);
      if (s.state) {
        const actor =
          s.mode === "hotseat" ? s.state.current : s.localId;
        const mine = s.state.current === actor || s.state.phase === "discard";
        renderer.setBoard(s.state, s.highlights(), mine && s.screen === "play", s.mode === "hotseat" ? true : s.spectator ? undefined : s.localId);
      } else if (s.screen === "title" || s.screen === "lobby") {
        demo ??= demoBoard();
        renderer.setBoard(demo, { vertices: [], edges: [], hexes: [] }, false);
      }
    };
    try {
      sync();
    } catch (e) {
      fail(e);
      return;
    }
    const unsubGame = useGame.subscribe(() => {
      try {
        sync();
      } catch (e) {
        fail(e);
      }
    });
    renderer.setMomentUp(useMomentUp.getState().up);
    const unsubMoment = useMomentUp.subscribe((m) => renderer.setMomentUp(m.up, !!m.before));
    // #1926: a committed local theft sends Bruno's rat (practice and hotseat only; the store sends none online).
    const onRobbery = (r: PublicRobbery) => void renderer.robbery(r);
    robberyTap.on = onRobbery;
    unsub = () => {
      unsubGame();
      unsubMoment();
      if (robberyTap.on === onRobbery) robberyTap.on = undefined;
    };
    return () => {
      unsub();
      if (!failed) renderer.dispose();
      queueMicrotask(() => publishFail(null));
    };
  }, [spare]);

  return <>
    <canvas key={String(spare)} ref={ref} className="absolute inset-0 h-full w-full" />
    {fallback && (
      <div data-testid="canvas-fallback" className="absolute inset-0 flex items-center justify-center bg-bg p-6 text-center select-none pointer-events-none">
        <p className="text-sm text-muted">{fallback}</p>
      </div>
    )}
    {docks.length > 0 && <LazyBoundary retryKey={selected ?? ""} failed={null}><DockInspection docks={docks} selected={selected} setSelected={setSelected} /></LazyBoundary>}
  </>;
}
