import { Suspense, useEffect, useLayoutEffect, useRef } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PRICE_NAME, priceLabel, type Price } from "@/components/game/BuildCost";
import { CostChips } from "@/components/game/CostChips";
import { options, setupReference, SetupReference } from "@/components/game/chunks";
import { pointsToWin } from "@/lib/game/rules";
import { useGame } from "@/lib/game/store";
import { useBackdropClose } from "@/lib/backdrop-close";
import { LazyBoundary } from "@/lib/lazy";
import { useFocusTrap } from "@/lib/focus-trap";
import { COST } from "@/lib/game/types";
import { useMoreBelow } from "@/lib/scroll-fade";
import { washMotion } from "@/lib/sheet-motion";
import { play } from "@/lib/sound";
import { useViewport } from "@/lib/viewport";

const ExtrasHelp = options.pick((m) => m.ExtrasHelp);

// Fetched with this chunk, so the sheet opens whole and does not grow a moment later.
void setupReference.prefetch();

// A modal dialog: focus goes to Close on open and back to whatever opened it on close; Escape and a tap on the backdrop
// close it (see useEscapeDisarm for the order).
export function HowTo({ onClose }: { onClose: () => void }) {
  const phone = useViewport().phone;
  const mode = useGame(s => s.state ? s.state.wayfarerMode ?? "on" : s.screen === "lobby" ? s.tableWayfarerMode : "on");
  const target = useGame(s => s.state ? pointsToWin(s.state) : s.screen === "lobby" ? s.tableVictoryTarget : 10);
  const extras = useGame(s => s.state ? s.state.extras : (s.screen === "lobby" ? s.tableExtras : s.extrasChoice)[0]);
  const [scroller, more] = useMoreBelow();
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const backdrop = useBackdropClose(onClose);
  useLayoutEffect(() => washMotion(dialogRef.current!), []);
  useFocusTrap(dialogRef, true, undefined, useGame.getState().howToOpener);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      play("ui_back");
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="howto-title"
      ref={dialogRef}
      className="help-wash absolute inset-0 z-30 flex items-end justify-center sm:items-center"
      {...backdrop}
    >
      {/* #3343: up to 90 % of the height, so an upright phone shows all of it, and there it starts below the seat strip. */}
      <div className="flex max-h-[min(90dvh,100%)] w-full max-w-md flex-col rounded-sheet bg-surface shadow-[var(--shadow-sheet)] max-sm:portrait:max-h-[min(90dvh,100%-3rem)]">
        <div className="flex shrink-0 items-center justify-between gap-3 px-4 pb-1 pt-4">
          <h2 id="howto-title" className="text-title">How to play</h2>
          <Button variant="ghost" size="icon" className={phone ? "size-11" : undefined} onClick={onClose} aria-label="Close" back>
            <X className="size-4" />
          </Button>
        </div>
        {/* Focusable so the keyboard can scroll it; Close stays above the scroll. #3142: the rules are the one part a page translator
            may change. A line with a value in it is one string: React then replaces the whole line, translated or not. */}
        <div
          role="region"
          translate="yes"
          aria-label="Rules and setup"
          tabIndex={0}
          ref={scroller}
          data-more={more || undefined}
          className="help-scroll min-h-0 flex-1 space-y-2 overflow-y-auto rounded-sheet px-4 pb-4 pt-1 text-[0.9375rem] leading-[1.375rem] text-fg"
        >
          <div>
            <h3 className="inline font-semibold">Goal</h3> <p className="inline">{`Win at ${target} points.`}</p>{" "}
            <p className="inline">An outpost is 1 point, a stronghold 2.</p>
          </div>
          <Suspense fallback={null}>
            <SetupReference mode={mode}>
              <ul className="flex flex-wrap gap-x-4 gap-y-1.5">
                {(Object.keys(COST) as Price[]).map((kind) => (
                  <li key={kind} className="flex flex-wrap items-center gap-x-1.5">
                    <span aria-hidden>{PRICE_NAME[kind]}</span>
                    <span className="sr-only">{priceLabel(kind)}</span>
                    <CostChips kind={kind} />
                  </li>
                ))}
              </ul>
            </SetupReference>
          </Suspense>
          <LazyBoundary failed={null}>{extras ? <ExtrasHelp /> : null}</LazyBoundary>
        </div>
      </div>
    </div>
  );
}
