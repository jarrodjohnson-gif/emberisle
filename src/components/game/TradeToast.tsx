// The ask-the-table offer in the tray (docs/design/one-tray, slice C): the top line says it in one sentence, "Tide: give 1
// wood, get 1 brick", and the action row is No and Yes. The asker reads "You offer 2 sheep for 1 ore", who has said no,
// and Cancel; then the outcome for a moment, where the newest event sits.
// #537: a seat that cannot pay reads "Ember is looking for 2 ore" with Dismiss only.
// #1762 (docs/design/counter-offers.md): Counter sits between No and Yes (beside Dismiss) and opens the counter sheet. The
// sender reads "You counter: give …, get …", "Waiting for Tide" and Take back; the asker reads "Pine counters: give …, get …"
// with No and Yes, the oldest counter first. A refused counter reads "Tide said no" for 2.5 s, then the first offer again.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, X } from "lucide-react";
import { useViewport } from "@/lib/viewport";
import { Button } from "@/components/ui/button";
import { SeatDot } from "@/components/game/SeatDot";
import { bagText } from "@/lib/game/trade";
import { useGame } from "@/lib/game/store";
import { RESOURCES, RESOURCE_LABEL } from "@/lib/game/types";
import type { Bag } from "@/lib/net/table";
import { useTrayFocus } from "@/components/game/tray-focus";
import { chunk, LazyBoundary } from "@/lib/lazy";
import "./trade-panel.css";

const DISMISS_MS = 150;
const counterSheet = chunk(() => import("./CounterSheet"));
const CounterSheet = counterSheet.pick((m) => m.CounterSheet);
const bare = (name: string) => name.replace(/ \(bot\)$/, "");
const calm = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

import { offerLine } from "./offer-line";
export { offerLine } from "./offer-line";

// "Pine said no", "Pine and Tide said no".
// The ask closed the trade sheet and the Trade button gave way to Cancel: if focus fell to the page, Cancel takes it (#378).
const takeFocus = (el: HTMLButtonElement | null) => {
  // The trade sheet hands focus back a few frames after the offer is up; Cancel takes it once focus has left the sheet.
  let tries = 0;
  const settle = () => {
    if (!el?.isConnected || tries++ > 30) return;
    const at = document.activeElement;
    if (at?.closest("[role='dialog']")) return void requestAnimationFrame(settle);
    // The sheet hands focus to the Trade button, which this offer hides, so Cancel takes it unless the player is typing.
    if (!at?.closest("input, textarea, select")) el.focus();
  };
  if (el) requestAnimationFrame(settle);
};

// One short line that never wraps the tray's top line: the name alone (no "(bot)"), or a count once two have answered.
function declinedLine(names: string[]) {
  return names.length > 1 ? `${names.length} said no` : `${names[0]!.replace(/ \(bot\)$/, "")} said no`;
}

export function TradeToast() {
  const { phone } = useViewport();
  const chatOpen = useGame((s) => s.chatOpen);
  const aboveChat = phone && chatOpen;
  const offer = useGame((s) => s.offer);
  const declined = useGame((s) => s.declined);
  const outcome = useGame((s) => s.tradeOutcome);
  const takerId = useGame((s) => s.tradeTaker);
  const players = useGame((s) => s.state?.players);
  const localId = useGame((s) => s.localId);
  // A watcher (docs/design/spectator.md) reads the offer and the clock, with no Yes or No.
  const spectator = useGame((s) => s.spectator);
  const answerTrade = useGame((s) => s.answerTrade);
  const cancelTrade = useGame((s) => s.cancelTrade);
  const counters = useGame((s) => s.counters);
  const counterUsed = useGame((s) => s.counterUsed);
  const counterClosed = useGame((s) => s.counterClosed);
  const answerCounter = useGame((s) => s.answerCounter);
  const cancelCounter = useGame((s) => s.cancelCounter);
  // The Counter button that opened the counter sheet, where focus goes back when it closes.
  const [sheet, setSheet] = useState<HTMLElement | null>(null);
  const [refused, setRefused] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const fadeMs = calm() ? 0 : DISMISS_MS;
  const lineId = useId();
  const whyId = useId();
  const dock = useRef<HTMLElement>(null);
  const hadOffer = useRef(false);
  const trayFocus = useTrayFocus();
  // The last offer body, so the dismiss fade shows the card going away instead of an empty one.
  const lastBody = useRef<ReactNode>(null);
  const shown = !!offer && !declined.includes(localId);
  // The sheet loads with the first offer that takes counters; it closes with its offer.
  useEffect(() => {
    if (shown && offer?.counter) counterSheet.prefetch();
    return () => setSheet(null);
  }, [shown, offer?.tradeId]);
  useEffect(() => {
    if (counterClosed?.by !== localId || counterClosed.why !== "no") return;
    setRefused(true);
    const t = window.setTimeout(() => setRefused(false), 2500);
    return () => { window.clearTimeout(t); setRefused(false); };
  }, [counterClosed]);

  useEffect(() => {
    if (shown) {
      hadOffer.current = true;
      setLeaving(false);
      return;
    }
    // The offer is over and its outcome line shows: nothing is left to fade, and the old card must not come back when the line clears.
    if (outcome) {
      trayFocus.restore();
      hadOffer.current = false;
      setLeaving(false);
      return;
    }
    if (!hadOffer.current) return;
    // #537: 150 ms dismiss fade; reduced motion clears at once.
    setLeaving(true);
    const t = window.setTimeout(() => {
      setLeaving(false);
      hadOffer.current = false;
      trayFocus.restore();
    }, fadeMs);
    return () => window.clearTimeout(t);
  }, [shown, outcome, fadeMs]);

  useLayoutEffect(() => {
    const el = dock.current;
    if (!el) return;
    const root = document.documentElement;
    let lastHeight = -1;
    let frame = 0;
    const measure = () => {
      const h = el.getBoundingClientRect().height;
      // Only the card that rides above the phone's open chat takes room from the chat sheet; in the tray it takes none.
      if (aboveChat) root.style.setProperty("--active-offer-height", `${h + 8}px`);
      // #2182: in the tray, the top line's height; a second row makes the tray taller, and the declared island hole follows it.
      else root.style.setProperty("--tray-top-height", `${el.querySelector(".trade-summary")?.clientHeight}px`);
      if (h !== lastHeight) { lastHeight = h; useGame.getState().chromeLanded(); }
    };
    measure();
    // Size writes can resize chat in turn. Leave the observer's delivery before writing them.
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(el);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); root.style.removeProperty("--active-offer-height"); root.style.removeProperty("--tray-top-height"); };
  }, [shown, aboveChat, leaving]);

  // True from the very render after this seat answers, so the card stays mounted and its opacity transition runs (#537).
  const fading = leaving || (hadOffer.current && !shown && !outcome);
  const me = players?.find((p) => p.id === localId);
  if ((!me && !spectator) || (!offer && !outcome && !fading)) return null;
  const name = (id: string) => players?.find((p) => p.id === id)?.name ?? "Someone";

  let body;
  let answering = false;
  let compact = false;
  // This seat's counter is out: Escape answers no offer.
  let sent = false;
  let why: string | null = null;
  if (!offer) {
    if (!fading || outcome) {
      const taker = players?.find((p) => p.id === takerId);
      const ResultIcon = takerId ? Check : X;
      return (
        <p className="trade-result" role="status" data-testid="trade-outcome" data-taker={takerId ?? undefined} data-fade-ms={fadeMs}>
          {taker ? <SeatDot color={taker.color} className="size-2.5" /> : null}
          <ResultIcon aria-hidden="true" className="size-3.5" />{outcome}
        </p>
      );
    }
  } else if (!declined.includes(localId)) {
    // #1507 (owner q1504-offer-hold A): all offers hold until answered; no countdown.
    const asker = offer.from === localId;
    const short = me ? RESOURCES.filter((r) => (offer.want[r] ?? 0) > me.resources[r]) : [];
    answering = !asker && !spectator;
    // #1762: the counter this tray shows instead of the offer: the asker's oldest, or the one this seat sent.
    const counter = asker ? counters[0] : counters.find((c) => c.by === localId);
    sent = answering && !!counter;
    const canCounter = answering && !!offer.counter && !counterUsed.includes(localId);
    compact = answering && !sent && short.length > 0;
    const lack = asker && counter && me ? RESOURCES.filter((r) => (counter.give[r] ?? 0) > me.resources[r]) : [];
    const needs = (bag: Bag, kinds: typeof lack) => `You need ${kinds.map((r) => `${bag[r]! - me!.resources[r]} more ${RESOURCE_LABEL[r].toLowerCase()}`).join(", ")}`;
    // #537: the compact signal drops the visible "Need" line, so keyboard and screen-reader users still get the reason.
    why = compact && me ? `${needs(offer.want, short)} to accept` : lack.length ? needs(counter!.give, lack) : null;
    const seat = (id: string) => players?.find((p) => p.id === id)?.color ?? "transparent";
    // What this seat would give is red and what it would get is green, as on the trade sheet. A counter's bags are the asker's.
    const [mineOut, mineIn] = counter ? (asker ? [counter.give, counter.want] : [counter.want, counter.give]) : [offer.want, offer.give];
    const gives = bagText(mineOut);
    const gets = bagText(mineIn);
    const lead = counter ? (asker ? bare(counter.name) + " counters" : "You counter") : offer.fromName;
    // #2182: upright, a name over 5 letters keeps its first 3 and cuts the rest; a shorter one is never cut (styles.css).
    const who = asker && counter ? bare(counter.name) : "";
    const words = counter || (answering && !compact);
    const line = refused && answering && !sent
      ? `${bare(offer.fromName)} said no`
      : compact
        ? `${offer.fromName} is looking for ${gives}`
        : words
          ? `${lead}: ${gives ? `give ${gives}` : ""}${gives && gets ? ", " : ""}${gets ? `get ${gets}` : ""}`
          : offerLine(asker ? null : offer.fromName, offer.give, offer.want);
    const counterButton = canCounter ? (
      <Button variant="secondary" data-testid="trade-counter" onClick={(e) => setSheet(e.currentTarget)}>Counter</Button>
    ) : null;
    body = (
      <>
        <div className="trade-summary">
          <p id={lineId} className="trade-line" title={line} data-testid={compact ? "trade-demand" : undefined}>
            {asker && !counter ? null : sent ? null : <SeatDot color={seat(counter ? counter.by : offer.from)} className="mr-1.5 size-3 align-[-1px]" />}
            {words && !(refused && !sent && answering) ? (
              <>
                {who && <bdi data-name={who} data-head={who.length > 5 ? who.slice(0, 3) : undefined}><span>{who}</span></bdi>}{who ? " counters" : lead}: {gives ? <b className="trade-give-text">give {gives}</b> : null}
                {gives && gets ? ", " : null}
                {gets ? <b className="trade-get-text">get {gets}</b> : null}
              </>
            ) : line}
          </p>
          {asker && !counter ? (
            <p role="status" className={declined.length ? "trade-wait" : "sr-only"}>
              {declined.length ? declinedLine(declined.map(name)) : "Waiting…"}
            </p>
          ) : null}
        </div>
        {why ? <p id={whyId} className="sr-only" data-testid="trade-why">{why}</p> : null}
        {spectator ? null : (
          <div className="trade-answers">
            {compact ? (
              <>
                <Button variant="secondary" data-testid="trade-dismiss" aria-describedby={whyId} onClick={() => answerTrade(false)}>Dismiss</Button>
                {counterButton}
              </>
            ) : sent ? (
              <>
                <p role="status" className="trade-wait">Waiting for {bare(offer.fromName)}</p>
                <Button ref={takeFocus} variant="secondary" data-testid="trade-take-back" onClick={() => void cancelCounter(offer.tradeId, counter!.counterId)}>Take back</Button>
              </>
            ) : asker && counter ? (
              <>
                <p role="status" className={counters.length > 1 ? "trade-wait" : "sr-only"}>{counters.length > 1 ? `1 of ${counters.length}` : line}</p>
                <Button variant="secondary" onClick={() => void answerCounter(offer.tradeId, counter.counterId, false)}>No</Button>
                <Button className="trade-yes" aria-disabled={lack.length > 0 || undefined} aria-describedby={why ? whyId : undefined}
                  onClick={() => lack.length || void answerCounter(offer.tradeId, counter.counterId, true)}>Yes</Button>
              </>
            ) : asker ? (
              // #1245: a person's offer holds until answered, so the asker can always take it back.
              <Button ref={takeFocus} variant="secondary" data-testid="trade-cancel" onClick={cancelTrade}>Cancel</Button>
            ) : (
              <>
                <Button variant="secondary" onClick={() => answerTrade(false)}>No</Button>
                {counterButton}
                <Button className="trade-yes" onClick={() => answerTrade(true)}>Yes</Button>
              </>
            )}
          </div>
        )}
      </>
    );
  } else if (!fading) {
    // This seat answered; the offer stays open for the others. While `fading`, the last body fades out below (#537).
    return null;
  }

  if (body) lastBody.current = body;
  if (!body && !fading) return null;

  const card = (
    <section
      ref={dock}
      data-testid="trade-toast"
      data-compact={compact || undefined}
      data-leaving={fading || undefined}
      aria-hidden={fading || undefined}
      inert={fading || undefined}
      data-fade-ms={fadeMs}
      className={`trade-dock${aboveChat ? " trade-above-chat" : ""}${fading ? " opacity-0" : " opacity-100"}`}
      style={{ transition: fading ? `opacity ${fadeMs}ms linear` : undefined }}
      role="region"
      aria-label="Trade offer"
      aria-labelledby={offer ? lineId : undefined}
      aria-describedby={why ? whyId : undefined}
      {...trayFocus.props}
      onKeyDown={(e) => { if (answering && !sent && e.key === "Escape") answerTrade(false); }}
    >
      {body ?? lastBody.current}
    </section>
  );
  const shell = document.querySelector("[data-game-shell]");
  return (
    <>
      {aboveChat && shell ? createPortal(card, shell) : card}
      {/* A sibling of the card, so no key or focus in the sheet reaches the tray's handlers. */}
      {sheet && offer ? (
        <LazyBoundary failed={null}>
          <CounterSheet offer={offer} opener={sheet} onClose={() => setSheet(null)} />
        </LazyBoundary>
      ) : null}
    </>
  );
}
