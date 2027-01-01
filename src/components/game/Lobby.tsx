import { useEffect, useRef, useState } from "react";
import { ConnectionStatus } from "@/components/game/ConnectionStatus";
import { NumbersSwitch } from "@/components/game/NumbersSwitch";
import { chunk, LazyBoundary } from "@/lib/lazy";
import { Button } from "@/components/ui/button";
import { useGame } from "@/lib/game/store";
import { ChatBox, SeatBubbles } from "@/components/game/Chat";
import { ExtrasNote } from "@/components/game/chunks";
import type { Seat } from "@/lib/net/table";

const lobby = chunk(() => import("@/components/game/LobbyView"));
const LobbyView = lobby.pick(m => m.LobbyView);
const rules = chunk(() => import("@/components/game/sheets"));
const HowTo = rules.pick(m => m.HowTo);
// #1350: the read-only card for another seat loads when a name is first pressed.
const Card = chunk(() => import("@/components/game/OtherProfileCard")).pick(m => m.OtherProfileCard);
void lobby.prefetch();
export function Lobby() {
  return <LobbyView Numbers={NumbersSwitch} ConnectionStatus={ConnectionStatus} ChatBox={ChatBox} SeatBubbles={SeatBubbles} HowTo={HowTo} SeatName={SeatName} prefetchRules={rules.prefetch} fitCode={fitLobbyCode}><Extras /></LobbyView>;
}

// Which extras this table plays with (docs/design/extras.md); nothing with none.
function Extras() {
  return useGame((s) => s.tableExtras[0]) ? <LazyBoundary failed={null}><ExtrasNote /></LazyBoundary> : null;
}

// #3333: on the title, in the error line's place, when the host refuses a second table: the way back to the first one, or
// its end. A short screen scrolls it into view. Once it goes, focus returns to Host a table, where it came from.
// Close table ends the game for everyone, so it asks once, as Leave table does. Keep it takes the place of the pressed
// button, and its focus, so a double tap or a second Enter keeps the table.
export function HostingCard({ code }: { code: string }) {
  const card = useRef<HTMLDivElement>(null);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    card.current?.scrollIntoView({ block: "nearest" });
  }, [asking]);
  useEffect(() => () => document.querySelector<HTMLElement>("[data-host-table]")?.focus(), []);
  return (
    <div ref={card} data-testid="hosting-card" className="flex scroll-mb-3.5 flex-col gap-2 rounded-[12px] border border-border p-[12px] text-sm text-fg">
      <div role="alert">
        <p className="font-semibold">{asking ? `Close table ${code} for everyone?` : `Your table ${code} is still open`}</p>
        {asking ? null : <p className="text-muted">Closing it ends the game for everyone.</p>}
      </div>
      {/* Equal slots, the same in both states, so no part of the pressed button turns into the Close table that ends the game. */}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,7rem),1fr))] gap-2">
        <Button variant={asking ? "secondary" : "sea"} className="px-1" onClick={() => (asking ? useGame.getState().closeHosted() : useGame.getState().rejoinHosted())}>
          {asking ? "Close table" : "Rejoin"}
        </Button>
        <Button variant={asking ? "sea" : "secondary"} className="px-1" onClick={() => setAsking(!asking)}>
          {asking ? "Keep it" : "Close table"}
        </Button>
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
