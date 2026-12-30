// Jarrod (playtest): "a quick reference card that in-game board comes with." One small sheet: each build with its cost
// chips, what the pieces and the two awards are worth, and the win line, all read from COST and POINTS. Opened from the
// Table menu; focus lands on Close and goes back to the opener; Escape and a tap on the backdrop close it (see
// useEscapeDisarm for the order).
import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PRICE_NAME, priceLabel, type Price } from "@/components/game/BuildCost";
import { CostChips } from "@/components/game/CostChips";
import { GoodsRow } from "@/components/game/GoodsRow";
import { useBackdropClose } from "@/lib/backdrop-close";
import { useFocusTrap } from "@/lib/focus-trap";
import { victoryTarget } from "@/lib/game/rules";
import { covered, holder, useGame } from "@/lib/game/store";
import {
  COST,
  LARGEST_ARMY_MIN,
  LONGEST_PATH_MIN,
  POINTS,
} from "@/lib/game/types";
import { washMotion } from "@/lib/sheet-motion";
import { play } from "@/lib/sound";

const WORTH: [string, number][] = [
  [PRICE_NAME.outpost, POINTS.outpost],
  [PRICE_NAME.stronghold, POINTS.stronghold],
  [`Longest path (${LONGEST_PATH_MIN}+)`, POINTS.longestPath],
  [`Largest army (${LARGEST_ARMY_MIN} wayfarers)`, POINTS.largestArmy],
  ["Points fortune, hidden", POINTS.pointsFortune],
];

export function CostCard({ onClose }: { onClose: () => void }) {
  const target = useGame((s) => victoryTarget(s.state ?? {}));
  // #3262: under the "Pass to" cover no seat's goods show.
  const me = useGame((s) => (s.spectator || covered(s) ? undefined : s.state?.players.find((p) => p.id === (s.mode === "hotseat" ? holder(s.state!) : s.localId))));
  const root = useRef<HTMLDivElement>(null);
  useFocusTrap(root, true, undefined, useGame.getState().costsOpener);
  const backdrop = useBackdropClose(onClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      play("ui_back");
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <div ref={washMotion} className="sheet-wash help-wash absolute inset-0 z-30 flex items-end justify-center sm:items-center" {...backdrop}>
      <div
        ref={root}
        role="dialog"
        aria-modal="true"
        aria-labelledby="costs-title"
        data-testid="cost-card"
        className="flex max-h-[80dvh] w-full max-w-md flex-col overflow-hidden sheet-card"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 px-4 pb-1 pt-4">
          <h2 id="costs-title" className="text-title">
            Costs
          </h2>
          <Button
            variant="ghost"
            className="-mr-[12px] size-11 p-0"
            onClick={onClose}
            aria-label="Close"
            back
          >
            <X className="size-5" />
          </Button>
        </div>
        <GoodsRow me={me} />
        {/* Two columns from 640 px wide, so a sideways phone's 312 px holds it without scrolling. Only this body scrolls; the
            title row with Close and the win line stay put. Focusable so the keyboard can scroll it. */}
        <div
          role="region"
          aria-label="Costs"
          tabIndex={0}
          className="help-scroll min-h-0 overflow-y-auto px-4 pt-2 sm:grid sm:grid-cols-2 sm:gap-x-6"
        >
          <ul className="mt-2 flex flex-col gap-2">
            {(Object.keys(COST) as Price[]).map((kind) => (
              <li
                key={kind}
                data-testid={`cost-row-${kind}`}
                className="flex h-8 items-center justify-between gap-3 text-body"
              >
                {/* The chips are aria-hidden (a row of icons): the read-out carries the same price. */}
                <span aria-hidden>{PRICE_NAME[kind]}</span>
                <span className="sr-only">{priceLabel(kind)}</span>
                <CostChips kind={kind} />
              </li>
            ))}
          </ul>
          <div className="mt-4 sm:mt-2">
            <h3 id="costs-points" className="text-body">
              Points
            </h3>
            <ul aria-labelledby="costs-points" className="mt-1 flex flex-col gap-1 text-caption text-muted">
              {WORTH.map(([what, n]) => (
                <li key={what} data-testid="worth-row" className="flex justify-between gap-3">
                  <span>{what}</span>
                  <span className="tabular-nums text-fg">{n}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
        <p className="shrink-0 px-4 pb-4 pt-3 text-body">Win at {target} points.</p>
      </div>
    </div>
  );
}
