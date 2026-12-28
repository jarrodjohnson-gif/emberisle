import { create } from "zustand";
import type { PlayerState } from "@/lib/game/types";
import type { Seat } from "@/lib/net/table";

// The seat's socket dropped and the table is holding it (docs/design/spectator.md "away").
export function seatAway(seats: Seat[], p: PlayerState) {
  return seats.some((s) => s.away && (s.name === p.name || `${s.name} (bot)` === p.name));
}

// #3346: what SeatNews.tsx knows of the seats that left while this page watched: when a bot takes each one (by player id),
// and the words for screen readers, null until it is there to write them.
export const useSeatNews = create<{ said: string | null; botAt: Record<string, number> }>(() => ({ said: null, botAt: {} }));
