// #3262: pass and play hands the device round, so a seat's goods and fortunes wait under this cover until that seat says it has
// the device (Jarrod's pick, 2026-12-27: every new turn, and after a reload). The tray keeps its rows, hidden (styles.css,
// .pass-cover), so it keeps its size. It is in the index, not a chunk: a hand must never wait on the network to be covered.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { SeatDot } from "@/components/game/SeatDot";
import { holder, useGame } from "@/lib/game/store";
import type { PlayerState } from "@/lib/game/types";

// The second tap of a double tap on End turn must not open the next seat's hand.
const DOUBLE_TAP_MS = 400;

// A tray the last seat had scrolled starts at its top, where the cover is.
const toTop = (el: HTMLElement | null) => {
  if (el) el.parentElement!.scrollTop = 0;
};

export function PassCover({ player: { name, color } }: { player: PlayerState }) {
  const [since] = useState(() => performance.now());
  const title = `Pass to ${name}`;
  return (
    <section ref={toTop} className="pass-cover" data-testid="pass-cover" aria-label={title}>
      <p>
        <SeatDot color={color} />
        <span>{title}</span>
      </p>
      <p>{name}, tap when you're ready.</p>
      <Button
        size="lg"
        variant="primary"
        onClick={(e) => {
          // A press from the keyboard or a screen reader has no click count.
          if (e.detail && performance.now() - since < DOUBLE_TAP_MS) return;
          useGame.setState((s) => ({ seen: holder(s.state!) }));
        }}
      >
        Show my hand
      </Button>
    </section>
  );
}
