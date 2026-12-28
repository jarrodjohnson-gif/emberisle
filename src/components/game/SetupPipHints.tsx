import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useGame } from "@/lib/game/store";
import type { GameState, HexCell, Vertex } from "@/lib/game/types";

// The numbers a legal opening corner pays on (issue #546). Hover on desktop; tap/pending on touch.
// Screen-space tracking uses __isle.screenOf so the board renderer stays untouched.

type IsleApi = { screenOf(id: string): { x: number; y: number } | null; cueBoxes(ids: string[]): { top: number; bottom: number }[] };

// The hint's gap to the corner and to the edge of the screen, in px (#3342).
const GAP = 6;
const EDGE = 12;

function payingNumbers(state: GameState, vertex: Vertex): number[] {
  const byId = new Map(state.hexes.map((h) => [h.id, h]));
  return vertex.hexes
    .map((id) => byId.get(id))
    .filter((h): h is HexCell => !!h && h.terrain !== "waste" && h.pip != null)
    .map((h) => h.pip!)
    .sort((a, b) => a - b);
}

export function SetupPipHints() {
  const state = useGame((s) => s.state);
  const pending = useGame((s) => s.pendingPlace);
  const legalKey = useGame((s) => {
    if (s.screen !== "play" || !s.state || s.state.phase !== "setupSettle") return "";
    const actor = s.mode === "hotseat" ? s.state.current : s.localId;
    if (s.state.current !== actor) return "";
    return s.highlights().vertices.join("\0");
  });
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number; up: number; down: number } | null>(null);
  const hintRef = useRef<HTMLDivElement>(null);

  const opening = legalKey.length > 0;
  const legal = useMemo(() => (legalKey ? legalKey.split("\0") : []), [legalKey]);

  const focusId =
    pending?.kind === "vertex" && legal.includes(pending.id) ? pending.id : hoverId && legal.includes(hoverId) ? hoverId : null;

  useEffect(() => {
    if (!opening || !legal.length) {
      setHoverId(null);
      setAnchor(null);
      return;
    }
    const onMove = (e: PointerEvent) => {
      // Touch uses the pending Place chip; mouse hover drives the hint.
      if (e.pointerType === "touch") return;
      const isle = (window as unknown as { __isle?: IsleApi }).__isle;
      if (!isle) return;
      let best: string | null = null;
      let bestD = 36;
      for (const id of legal) {
        const p = isle.screenOf(id);
        if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
        const d = Math.hypot(p.x - e.clientX, p.y - e.clientY);
        if (d < bestD) {
          bestD = d;
          best = id;
        }
      }
      setHoverId(best);
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => window.removeEventListener("pointermove", onMove);
  }, [opening, legal]);

  useEffect(() => {
    if (!focusId) {
      setAnchor(null);
      return;
    }
    let frame = 0;
    const tick = () => {
      const isle = (window as unknown as { __isle?: IsleApi }).__isle;
      const p = isle?.screenOf(focusId) ?? null;
      // The corner's mark and the outpost a tap shows on it (#3291): the hint stands clear of both.
      const box = isle?.cueBoxes([focusId])[0];
      setAnchor(p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { ...p, up: Math.max(0, p.y - (box?.top ?? p.y)), down: Math.max(0, (box?.bottom ?? p.y) - p.y) } : null);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [focusId]);

  useLayoutEffect(() => {
    const el = hintRef.current;
    if (!el || !anchor) return;
    el.style.left = `${anchor.x}px`;
    el.style.top = `${anchor.y}px`;
    // Above the corner; below it where the screen's top is too near.
    const { width, height } = el.getBoundingClientRect();
    const above = anchor.y - anchor.up - GAP - height;
    const top = above >= EDGE ? above : Math.min(anchor.y + anchor.down + GAP, window.innerHeight - EDGE - height);
    const left = Math.max(EDGE, Math.min(anchor.x - width / 2, window.innerWidth - EDGE - width));
    el.style.marginLeft = `${left - anchor.x}px`;
    el.style.marginTop = `${top - anchor.y}px`;
  }, [anchor]);

  if (!opening || !state || !focusId || !anchor || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)) return null;
  const vertex = state.vertices.find((v) => v.id === focusId);
  if (!vertex) return null;
  const numbers = payingNumbers(state, vertex);
  // Illegal corners never reach here: focusId is always in the current legal set.
  if (!numbers.length) return null;

  return (
    <div
      ref={hintRef}
      data-testid="setup-pip-hint"
      data-vertex={focusId}
      role="status"
      className="pointer-events-none fixed z-30 w-max whitespace-nowrap rounded-control border border-accent/40 bg-surface px-2 py-1 text-sm text-fg shadow-lg"
      style={{ left: anchor.x, top: anchor.y }}
    >
      <span className="text-xs text-muted">Pays on </span>
      <span className="font-medium tabular-nums">{numbers.join(", ")}</span>
    </div>
  );
}
