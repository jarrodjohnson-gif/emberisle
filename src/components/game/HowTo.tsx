import { Suspense, useEffect, useRef } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { wayfarerRules } from "@/lib/game/fortunes";
import { pointsToWin } from "@/lib/game/rules";
import { useGame } from "@/lib/game/store";
import { useBackdropClose } from "@/lib/backdrop-close";
import { LazyBoundary } from "@/lib/lazy";
import { useFocusTrap } from "@/lib/focus-trap";
import { play } from "@/lib/sound";
import { options, SetupReference } from "@/components/game/chunks";
import { useViewport } from "@/lib/viewport";

const ExtrasHelp = options.pick((m) => m.ExtrasHelp);

// A modal dialog: focus goes to Close on open and back to whatever opened it on close; Escape and a tap on the backdrop
// close it (see useEscapeDisarm for the order).
export function HowTo({ onClose }: { onClose: () => void }) {
  const phone = useViewport().phone;
  const mode = useGame(s => s.state?.wayfarerMode ?? "on");
  const target = useGame(s => s.state ? pointsToWin(s.state) : s.screen === "lobby" ? s.tableVictoryTarget : 10);
  const extras = useGame(s => s.state ? s.state.extras : (s.screen === "lobby" ? s.tableExtras : s.extrasChoice)[0]);
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const backdrop = useBackdropClose(onClose);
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
      <div className="flex max-h-[80dvh] w-full max-w-md flex-col rounded-sheet bg-surface shadow-[var(--shadow-sheet)]">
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
          className="help-scroll min-h-0 flex-1 space-y-3 overflow-y-auto rounded-sheet px-4 pb-4 pt-2 text-[0.9375rem] leading-[1.375rem] text-fg"
        >
          <p>{`Win at ${target} points.`}</p>
          <p>{`Each turn: roll. Matching numbers pay goods from tiles you touch. ${wayfarerRules(mode)}`}</p>
          <p>Build paths (wood + brick), outposts (wood, brick, sheep, wheat), strongholds (three wheat, two stone). Fortunes cost sheep, wheat, stone.</p>
          <p>Outposts score 1, strongholds 2. Longest path of five and largest army of three wayfarer cards score 2 more. Docks cut bank trade to 3:1 or 2:1.</p>
          <LazyBoundary failed={null}>{extras ? <ExtrasHelp /> : null}</LazyBoundary>
          <p>Drag to orbit the isle. Tap glowing corners and paths to build.</p>
          <Suspense fallback={null}><SetupReference /></Suspense>
        </div>
      </div>
    </div>
  );
}
