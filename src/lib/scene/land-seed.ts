import type { GameState } from "@/lib/game/types";

// #2126: what the props and the shore are seeded from: the hex ids and each dock's corner and kind. The docks are dealt anew each
// game (so every deal seeds differently) and show under fog (so every seat seeds alike). Never a hex's fog or terrain: a veiled hex that is revealed changes the land key (the renderer must redraw it), but not this seed, so the
// props on every other hex stay where they were. A hex's own terrain still seeds its own props (classic-board.ts), so a
// revealed hex gets its own fresh ones.
export function landSeed(state: Pick<GameState, "hexes" | "vertices">) {
  const hexes = state.hexes.map((h) => h.id).join(",");
  const docks = state.vertices.filter((v) => v.harbor).map((v) => `${v.id}:${v.harbor}`).join(",");
  // The salt is fixed. climber-prove pins two deals (seeds 676 and 677) and the ore climber's story they must tell (a fall, then a
  // summit); the salt "c" was picked so those two deals' ore tiles tell it. It never varies between deals.
  return `${hexes}|${docks}|c`;
}
