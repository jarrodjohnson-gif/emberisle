// #1762 (docs/design/counter-offers.md): the counter sheet. It is the trade sheet with the title "Counter", started from the
// offer turned to this seat's side, a sentence "To Tide: Give … · Get …", and "Send counter" across the footer in place of
// Ask the table and the bank. Send counter is off, with its reason in a line that always keeps its 20 px, until the terms
// change, both sides hold a good, and this seat holds what it would give. Closing it sends nothing and answers nothing.
// Its own chunk, loaded with the first offer that takes counters, so the trade sheet's chunk does not grow.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useBackdropClose } from "@/lib/backdrop-close";
import { useFocusTrap } from "@/lib/focus-trap";
import { useGame } from "@/lib/game/store";
import { RESOURCES, RESOURCE_LABEL, type Resource } from "@/lib/game/types";
import type { Bag } from "@/lib/net/table";
import { washMotion } from "@/lib/sheet-motion";
import { play } from "@/lib/sound";
import { bagText } from "@/lib/game/trade";
import { chunk, LazyBoundary } from "@/lib/lazy";
import "./trade-panel.css";
import { NeedDots } from "./SeatNeeds";

const Stepper = chunk(() => import("./TradeResource")).pick((m) => m.TradeResource);
const full = (bag: Bag) => Object.fromEntries(RESOURCES.map((r) => [r, bag[r] ?? 0])) as Record<Resource, number>;
const only = (bag: Record<Resource, number>) => Object.fromEntries(RESOURCES.filter((r) => bag[r]).map((r) => [r, bag[r]])) as Bag;

// #3122: the goods of a counter that could not be sent. The sheet goes with its offer when the page notices the drop, so they
// wait here for the same offer at the same table.
let kept: { net: unknown; tradeId: string; give: Record<Resource, number>; want: Record<Resource, number> } | null = null;

export function CounterSheet({ offer, opener, onClose: close }: { offer: { tradeId: string; fromName: string; give: Bag; want: Bag }; opener: HTMLElement; onClose: () => void }) {
  const me = useGame((s) => s.state?.players.find((p) => p.id === s.localId));
  const counterTrade = useGame((s) => s.counterTrade);
  // The offer turned to this seat's side: it gives what the asker wants and gets what the asker gives.
  const [draft] = useState(() => (kept?.net === useGame.getState().net && kept?.tradeId === offer.tradeId ? kept : null));
  const [give, setGive] = useState(() => draft?.give ?? full(offer.want));
  const [want, setWant] = useState(() => draft?.want ?? full(offer.give));
  const onClose = useCallback(() => {
    kept = null;
    close();
  }, [close]);
  const panel = useRef<HTMLElement>(null);
  const whyId = useId();
  const backdrop = useBackdropClose(onClose);
  useFocusTrap(panel, true, '[aria-label="Close"]', opener);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      play("ui_back");
      onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  const shell = document.querySelector("[data-game-shell]");
  if (!me || !shell) return null;

  const to = offer.fromName.replace(/ \(bot\)$/, "");
  const giveText = bagText(give), getText = bagText(want);
  const short = RESOURCES.filter((r) => give[r] > me.resources[r]);
  const why = RESOURCES.every((r) => give[r] === (offer.want[r] ?? 0) && want[r] === (offer.give[r] ?? 0)) ? "Change something first."
    : !giveText || !getText || RESOURCES.some((r) => give[r] && want[r]) ? "Pick what to give and what to get."
    : short.length ? `You need ${short.map((r) => `${give[r] - me.resources[r]} more ${RESOURCE_LABEL[r].toLowerCase()}`).join(", ")}.`
    : null;
  // The asker gives what this seat gets, and gets what this seat gives.
  const send = () => {
    if (why) return;
    if (counterTrade(offer.tradeId, only(want), only(give)) === false) kept = { net: useGame.getState().net, tradeId: offer.tradeId, give, want };
    else onClose();
  };

  return createPortal(
    <div ref={washMotion} className="absolute inset-0 z-50 flex items-end justify-center bg-black/15" {...backdrop}>
      <section ref={panel} role="dialog" aria-modal="true" aria-labelledby="counter-title" data-testid="counter-panel" className="trade-composer">
        <div className="trade-composer-header">
          <h2 id="counter-title" className="trade-title">Counter</h2>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close" back>
            <X className="size-4" />
          </Button>
        </div>

        <div className="trade-composer-scroll" role="region" aria-labelledby="counter-goods-title" tabIndex={0}>
          <h3 id="counter-goods-title" className="sr-only">Trade goods</h3>
          <LazyBoundary failed={<p role="alert">Trade choices could not load.</p>}>
            {(["give", "want"] as const).map((side) => {
              const bag = side === "give" ? give : want;
              return (
                <section key={side} className={`trade-half trade-${side}-row`} data-testid={`trade-${side}-row`} aria-labelledby={`counter-${side}-title`}>
                  <div className="trade-label">
                    <h3 id={`counter-${side}-title`}>{side === "give" ? "Give" : "Get"}</h3>
                    {side === "want" ? <p>dots show who is asking for it</p> : null}
                  </div>
                  <div className="trade-resource-grid">
                    {RESOURCES.map((r) => (
                      <Stepper key={r} resource={r} side={side} owned={me.resources[r]} value={bag[r]}
                        // A seat that cannot pay the offer may still counter: Give starts at the offer's terms and goes no higher than that or the hand.
                        canMore={side === "give" ? give[r] < Math.max(me.resources[r], offer.want[r] ?? 0) && want[r] === 0 : want[r] < 19 && give[r] === 0}
                        onChange={(n) => side === "give" ? setGive({ ...give, [r]: n }) : setWant({ ...want, [r]: n })}
                      >{side === "want" ? <NeedDots kind={r} me={me.id} /> : null}</Stepper>
                    ))}
                  </div>
                </section>
              );
            })}
          </LazyBoundary>
          <p className="trade-sentence counter-sentence" data-testid="counter-preview" aria-live="polite">
            To {to}:{" "}
            {giveText ? <span className="trade-give-text">Give {giveText}</span> : null}
            {giveText && getText ? " · " : null}
            {getText ? <span className="trade-get-text">Get {getText}</span> : null}
          </p>
        </div>

        <footer className="trade-composer-footer counter-footer">
          <Button className="trade-ask" disabled={!!why} aria-describedby={whyId} onClick={send}>Send counter</Button>
          <p id={whyId} className="counter-why" data-testid="counter-why" aria-live="polite">{why}</p>
        </footer>
      </section>
    </div>,
    shell,
  );
}
