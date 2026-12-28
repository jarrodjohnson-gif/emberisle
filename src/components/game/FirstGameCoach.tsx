import { useEffect, useRef, useState } from "react";
import { useGame } from "@/lib/game/store";
import { legalRoads, legalSettle } from "@/lib/game/rules";
import { COST, RESOURCES, type GameState } from "@/lib/game/types";
import { cn } from "@/lib/utils";

const KEY = "emberisle-first-game-coach";
type Progress = {
  game: string;
  actor: string;
  setup: boolean;
  roll: boolean;
  goal?: boolean; // The win tip, due at the second roll: false once that roll passed without it, true once seen.
  path: boolean;
  outpost: boolean;
  seven: boolean;
};
type Saved = Progress | "done" | null;
let memory: Saved = null;
function read(): Saved {
  try { const raw = localStorage.getItem(KEY); return raw === null ? memory : JSON.parse(raw) as Saved; }
  catch { return memory; }
}
function save(value: Saved) {
  memory = value;
  try { localStorage.setItem(KEY, JSON.stringify(value)); } catch { /* Tips still work without storage. */ }
}
const signature = (s: GameState) => `${s.seed}:${s.hexes.map((h) => `${h.terrain}${h.pip ?? ""}`).join()}`;
const paths = (s: GameState, id: string) => s.edges.filter((e) => e.path === id).length;
const homes = (s: GameState, id: string) => s.vertices.filter((v) => v.building?.playerId === id).length;

// One browser's first practice table, including reconnects. Progress records real placements, never an armed button.
// #3342: the tips come as the game needs them, and a seven may come at any time or never, so they carry no count. `data-step` is
// the lesson a tip belongs to: 1 the opening (#546, with the live number hints), 2 the rolls, 3 building, trading and the seven.
export function FirstGameCoach({ className, hidden }: { className?: string; hidden?: boolean }) {
  const state = useGame((s) => s.state);
  const mode = useGame((s) => s.mode);
  const spectator = useGame((s) => s.spectator);
  const pendingSteal = useGame((s) => s.pendingSteal);
  const [progress, setProgress] = useState<Saved>(read);
  const skipped = useRef(false);
  const goalShown = useRef(false);
  useEffect(() => {
    let previous: GameState | null = null;
    let saved = read();
    const update = () => {
      const store = useGame.getState();
      const next = store.state;
      // Coach is practice-only (#546); hotseat and online never see it.
      if (!next || store.mode !== "ai" || store.spectator || saved === "done" || skipped.current) return;
      const actor = store.localId;
      if (!actor || next.players.find((p) => p.id === actor)?.kind !== "human") return;
      let p: Saved = saved;
      if (!p) p = { game: signature(next), actor, setup: false, roll: false, path: false, outpost: false, seven: false };
      if (p.game !== signature(next) || next.phase === "over") p = "done";
      else {
        p = { ...p };
        const before = previous;
        if (before && before.current === p.actor) {
          // Both opening outposts finish the setup lesson; the first alone keeps the tip up.
          if (before.phase === "setupSettle" && homes(next, p.actor) > homes(before, p.actor) && homes(next, p.actor) >= 2) p.setup = true;
          if (before.phase === "roll" && (next.rolls ?? 0) > (before.rolls ?? 0)) {
            // Where "While you waited" kept the win tip away, it comes after the roll.
            if (p.roll && !p.goal) p.goal = goalShown.current;
            p.roll = true;
          }
          if (before.phase === "main" && next.current !== p.actor && p.goal === false) p.goal = goalShown.current;
          if (before.phase === "main") {
            if (paths(next, p.actor) > paths(before, p.actor)) p.path = true;
            if (p.path && homes(next, p.actor) > homes(before, p.actor)) p.outpost = true;
          }
          if (before.phase === "robber" && next.phase === "main" && before.dice?.reduce((a, b) => a + b, 0) === 7) p.seven = true;
        }
        // A reconnect can begin after setup or after the first roll.
        if (!["rollOff", "setupSettle", "setupRoad"].includes(next.phase)) p.setup = true;
        if (next.current === p.actor && ["main", "discard", "robber"].includes(next.phase)) p.roll = true;
        if (p.outpost && (p.seven || next.wayfarerMode === "off")) p = "done";
      }
      previous = next;
      if (JSON.stringify(p) !== JSON.stringify(saved)) {
        saved = p;
        save(p);
        setProgress(p);
      }
    };
    update();
    return useGame.subscribe(update);
  }, []);

  if (mode !== "ai" || !state || spectator || !progress || progress === "done" || progress.game !== signature(state) || state.current !== progress.actor) return null;
  const me = state.players.find((p) => p.id === progress.actor);
  if (!me?.resources) return null;
  const affords = (kind: "path" | "outpost") => RESOURCES.every((r) => me.resources[r] >= (COST[kind][r] ?? 0));
  let step = 3;
  let text = "";
  const setupPhase = state.phase === "setupSettle" || state.phase === "setupRoad";
  if (!progress.setup && setupPhase) {
    step = 1;
    text = homes(state, me.id) === 0 ? "Place an outpost. Hexes with a 6 or an 8 pay most often."
      : state.phase === "setupRoad" ? "Place a path from your outpost. Drag the island to turn it."
      : "Place your second outpost. Its hexes each pay 1 good now.";
  } else if ((state.phase === "roll" && !(progress.roll && progress.goal)) || (state.phase === "main" && progress.goal === false)) {
    step = 2;
    text = progress.roll ? `First to ${state.victoryTarget ?? 10} points wins. An outpost is 1, a stronghold 2.` : "Roll. Anyone's roll pays you if it's one of your numbers.";
  } else if (!progress.seven && state.phase === "robber" && state.wayfarerMode !== "off" && state.dice?.reduce((a, b) => a + b, 0) === 7) {
    text = pendingSteal ? "Pick who to take 1 good from." : "On a 7, move the wayfarer: block a hex, take 1 good.";
  } else if (state.phase === "main" && !progress.outpost) {
    // The next build is a path, then an outpost: short of its goods, ready to build it, or out of corners for it.
    if (!affords(progress.path ? "outpost" : "path")) text = "Short of goods? Open Trade, or end your turn.";
    else if (!progress.path) text = me.pathsLeft > 0 && legalRoads(state, me.id, false).length ? "You can afford a path. Open Build." : "";
    else if (me.outpostsLeft > 0) text = legalSettle(state, me.id, false).length ? "You can afford an outpost. Open Build." : "No free corner yet. Build another path to reach one.";
  }
  if (!text || hidden) return null;
  if (step === 2 && progress.roll) goalShown.current = true;
  return (
    <div data-testid="first-game-coach" data-board-overlay data-step={step} data-steps="3" data-setup-lesson={step === 1 ? "pips" : undefined} className={cn("pointer-events-none rounded-control border border-accent/40 bg-surface px-3 py-1 text-sm text-fg", className)}>
      <p role="status" className="inline"><span className="text-xs text-muted">Tip · </span>{text}</p>{" "}
      {/* The tip lets taps through to the island; only Skip takes them. Its 44 px target reaches past its line, so it adds no height. */}
      <span data-coach-skip-slot>
        <button type="button" className="pointer-events-auto -mt-3 -mb-3 inline-flex min-h-11 min-w-11 items-center whitespace-nowrap text-xs font-semibold text-accent" onClick={() => { skipped.current = true; save("done"); setProgress("done"); }}>Skip tips</button>
      </span>
    </div>
  );
}
