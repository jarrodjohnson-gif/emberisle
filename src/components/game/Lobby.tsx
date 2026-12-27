import { useEffect, useRef, useState } from "react";
import { ConnectionStatus } from "@/components/game/ConnectionStatus";
import { NumbersSwitch } from "@/components/game/NumbersSwitch";
import { chunk, LazyBoundary } from "@/lib/lazy";
import { Button } from "@/components/ui/button";
import { useGame } from "@/lib/game/store";
import { ChatBox, SeatBubbles } from "@/components/game/Chat";
import type { Seat } from "@/lib/net/table";

const lobby = chunk(() => import("@/components/game/LobbyView"));
const LobbyView = lobby.pick(m => m.LobbyView);
const rules = chunk(() => import("@/components/game/sheets"));
const HowTo = rules.pick(m => m.HowTo);
// #1350: the read-only card for another seat loads when a name is first pressed.
const Card = chunk(() => import("@/components/game/OtherProfileCard")).pick(m => m.OtherProfileCard);
void lobby.prefetch();
export function Lobby() {
  return <LobbyView Numbers={NumbersSwitch} ConnectionStatus={ConnectionStatus} ChatBox={ChatBox} SeatBubbles={SeatBubbles} HowTo={HowTo} SeatName={SeatName} prefetchRules={rules.prefetch} fitCode={fitLobbyCode} />;
}

// #3333: on the title, in the error line's place, when the host refuses a second table: the way back to the first one, or
// its end. A short screen scrolls it into view. Once it goes, focus returns to Host a table, where it came from.
export function HostingCard({ code }: { code: string }) {
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    card.current?.scrollIntoView({ block: "nearest" });
    return () => document.querySelector<HTMLElement>("[data-host-table]")?.focus();
  }, []);
  return (
    <div ref={card} data-testid="hosting-card" className="flex flex-col gap-2 rounded-[12px] border border-border p-3 text-sm text-fg">
      <div role="alert">
        <p className="font-semibold">Your table {code} is still open</p>
        <p className="text-muted">Closing it ends the game for everyone.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="sea" className="min-w-fit flex-1" onClick={() => useGame.getState().rejoinHosted()}>Rejoin</Button>
        <Button variant="secondary" className="min-w-fit flex-1" onClick={() => useGame.getState().closeHosted()}>Close table</Button>
      </div>
    </div>
  );
}

// Fits host-issued code text; the view owns observation and cleanup.
function fitLobbyCode(el: HTMLElement, code: string) {
  if (el.textContent !== code) return;
  el.style.fontSize = "";
  const style = getComputedStyle(el);
  const range = document.createRange();
  range.selectNodeContents(el);
  const width = range.getBoundingClientRect().width, available = el.getBoundingClientRect().width;
  if (width <= available) return;
  const tracking = (parseFloat(style.letterSpacing) || 0) * 4;
  el.style.fontSize = `${parseFloat(style.fontSize) * (available - tracking) / (width - tracking)}px`;
}

// #1350: another player's name is a button that opens their card. A bot or an empty seat stays plain text. The card
// belongs to one seat and one profile: when either changes under it, it is gone.
function SeatName({ seat }: { seat?: Seat | undefined }) {
  const [open, setOpen] = useState<{ el: HTMLElement; key: string }>();
  const key = seat && !seat.bot ? `${seat.id}:${seat.profile?.profileId ?? ""}` : "";
  useEffect(() => {
    if (open && open.key !== key) setOpen(undefined);
  }, [open, key]);
  if (!seat || seat.bot) return <span className="truncate">{seat ? seat.name : "Empty"}</span>;
  return (
    <>
      <button type="button" data-testid={`lobby-player-${seat.id}`} onClick={e => setOpen({ el: e.currentTarget, key })}>{seat.name}</button>
      {open?.key === key ? <LazyBoundary failed={null}><Card seat={seat} opener={open.el} onClose={() => setOpen(undefined)} /></LazyBoundary> : null}
    </>
  );
}
