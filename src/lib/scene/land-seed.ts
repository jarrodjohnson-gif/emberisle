import type { GameState } from "@/lib/game/types";

// #2126: what the props and the shore are seeded from. It is the deal's shape (the hex ids and the docks), and never a hex's
// fog or terrain: a veiled hex that is revealed changes the land key (the renderer must redraw it), but not this seed, so the
// props on every other hex stay where they were. A hex's own terrain still seeds its own props (classic-board.ts), so a
// revealed hex gets its own fresh ones.
export function landSeed(state: Pick<GameState, "hexes" | "vertices">) {
  const hexes = state.hexes.map((h) => h.id).join(",");
  const docks = state.vertices.filter((v) => v.harbor).map((v) => v.id).join(",");
  return `${hexes}|${docks}`;
}
