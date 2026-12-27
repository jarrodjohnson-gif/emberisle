// #3262: pass and play hands the device round, so a seat's goods and fortunes wait under this cover until that seat says it has
// the device (Jarrod's pick, 2026-12-27: every new turn, and after a reload). The tray keeps its rows, hidden (styles.css,
// .pass-cover), so it keeps its size, and it stays blank until this chunk is here.
import { useLayoutEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { SeatDot } from "@/components/game/SeatDot";
import { holder, useGame } from "@/lib/game/store";
import type { PlayerState } from "@/lib/game/types";

// The second tap of a double tap on End turn must not open the next seat's hand.
const DOUBLE_TAP_MS = 400;

export function PassCover({ player }: { player: PlayerState }) {
  const root = useRef<HTMLElement>(null);
  const since = useRef(0);
  useLayoutEffect(() => {
    since.current = performance.now();
    // A tray the last seat had scrolled starts at its top, where the cover is.
    root.current!.parentElement!.scrollTop = 0;
  }, []);
  return (
    <section ref={root} className="pass-cover" data-testid="pass-cover" aria-label={`Pass to ${player.name}`}>
      <p className="flex max-w-full items-center gap-[8px] text-[length:min(1.25rem,24px)]/[1.3] font-semibold">
        <SeatDot color={player.color} className="size-[14px]" />
        <span className="min-w-0 break-words">Pass to {player.name}</span>
      </p>
      <p className="max-w-full break-words text-[15px] leading-5 text-muted">{player.name}, tap when you're ready.</p>
      <Button
        size="lg"
        variant="primary"
        className="w-full max-w-[280px]"
        onClick={(e) => {
          // A press from the keyboard or a screen reader has no click count.
          if (e.detail && performance.now() - since.current < DOUBLE_TAP_MS) return;
          useGame.setState((s) => ({ seen: holder(s.state!) }));
        }}
      >
        Show my hand
      </Button>
    </section>
  );
}
