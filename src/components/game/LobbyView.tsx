import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { VictoryTargetSelect } from "@/components/game/VictoryTargetSelect";
import { Button } from "@/components/ui/button";
import { CopyFallback, useCopy } from "@/components/game/CopyText";
import { SeatDot, SeatNo } from "@/components/game/SeatDot";
import { useGame } from "@/lib/game/store";
import type { Seat } from "@/lib/net/table";
import { chunk, LazyBoundary } from "@/lib/lazy";
import "./lobby.css";

// #1262: this chunk stays out of the index. It loads when Play games is opened; Ruffle mounts only after Play.
const Play = chunk(() => import("@/components/game/LobbyWaitBox")).pick((m) => m.LobbyPlay);

// Your own name is a button; a tap opens an input. Enter or leaving the field saves (the host cleans it and answers with the
// seat list), Escape puts it back. Empty is not sent: the old name stays.
function OwnName({ seat }: { seat: Seat }) {
  const [editing, setEditing] = useState(false);
  const done = useRef(false);
  const refocus = useRef(false);
  const finish = (save: boolean, value: string, byKey = false) => {
    if (done.current) return;
    done.current = true;
    refocus.current = byKey;
    const trimmed = value.trim();
    if (save && trimmed && trimmed != seat.name) useGame.getState().renameSeat(trimmed);
    setEditing(false);
  };
  if (!editing) {
    return (
      <button
        ref={(el) => { if (el && refocus.current) { refocus.current = false; el.focus(); } }}
        type="button"
        data-testid="rename-seat"
        aria-label={`Your name is ${seat.name}. Change it`}
        onClick={() => {
          done.current = false;
          setEditing(true);
        }}
      >
        {seat.name}
      </button>
    );
  }
  return (
    <input
      data-testid="rename-input"
      aria-label="Your name"
      autoFocus
      defaultValue={seat.name}
      maxLength={16}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => finish(true, e.currentTarget.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key == "Enter" || e.key == "Escape") {
          e.preventDefault();
          finish(e.key == "Enter", e.currentTarget.value, true);
        }
      }}
    />
  );
}

export function LobbyView({ Numbers, ConnectionStatus, ChatBox, SeatBubbles, HowTo, SeatName, prefetchRules, fitCode }: { Numbers: () => ReactNode; ConnectionStatus: typeof import("./ConnectionStatus").ConnectionStatus; ChatBox: typeof import("./Chat").ChatBox; SeatBubbles: typeof import("./Chat").SeatBubbles; HowTo: typeof import("./HowTo").HowTo; SeatName: (props: { seat?: Seat }) => ReactNode; prefetchRules: () => Promise<boolean>; fitCode: (el: HTMLElement, code: string) => void }) {
  const g = useGame.getState();
  const wayfarer = useGame(s => s.tableWayfarerMode);
  // #2120: a fog table says so beside the wayfarer, for the host and every guest.
  const fog = useGame(s => s.tableFog) === "on";
  const rule = fog ? `${wayfarer} · Fog on` : wayfarer;
  // A fog caption has one place to break, after the dot, whatever the font: every other space in it is a no-break space.
  const caption = fog ? `Wayfarer ${rule}` : `Wayfarer ${rule}`;
  const code = useGame(s => s.code);
  const seats = useGame(s => s.seats);
  const seatId = useGame(s => s.seatId);
  const storeHost = useGame(s => s.isHost);
  const error = useGame(s => s.error);
  const target = useGame(s => s.tableVictoryTarget);
  const howTo = useGame(s => s.howTo);
  const [games, setGames] = useState(false);
  // #1263: a table-mate's tic-tac-toe invite is a badge on the tab, never a popup.
  const invited = useGame(s => s.ttt?.game?.status == "invited" && s.ttt.game.o == s.seatId);
  const [open, setOpen] = useState(false);
  // #1611: an expanded table seats five or six, numbered; a classic one three or four.
  const six = useGame(s => s.tableVariant);
  const most = six ? 6 : 4;
  const me = seats.find(s => s.id == seatId);
  const isHost = me?.host ?? storeHost;
  const readyCount = seats.filter(s => s.ready).length;
  const missing = most - 1 - seats.length;
  const canStart = isHost && missing <= 0 && seats.length <= most && readyCount == seats.length;
  const status = missing > 0 ? `Need ${missing} more player${missing - 1 ? "s" : ""}` : readyCount == seats.length ? "All ready" : `${readyCount} of ${seats.length} ready`;
  const { state: copied, copy } = useCopy<"link">(code);
  const fallback = <CopyFallback state={copied} label="Join link" />;
  const codeElement = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    // The host issues four-character codes. Preserve longer display fixtures unchanged.
    const el = codeElement.current!;
    el.style.fontSize = "";
    if (code.length != 4) return;
    const observer = new ResizeObserver(() => fitCode(el, code));
    observer.observe(el.parentElement!);
    return () => observer.disconnect();
  }, [code, copied, fitCode]);
  const joinLink = () => {
    const host = new URLSearchParams(location.search).get("host");
    return `${location.origin}${location.pathname}?code=${code}${host ? `&host=${encodeURIComponent(host)}` : ""}`;
  };
  const pick = (play: boolean) => {
    setGames(play);
    if (!play) setOpen(false);
  };
  // #1430: Table and Play games are tabs. Left and Right switch between them; only the picked tab is in the Tab order.
  const tabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key != "ArrowLeft" && e.key != "ArrowRight") return;
    e.preventDefault();
    pick(!games);
    (e.currentTarget.children[+!games] as HTMLElement).focus();
  };

  return (
    <>
      <div data-testid="lobby-card" className={open ? "lobby-layout lg" : "lobby-layout"}>
        <div className="lobby-cover lobby-layout-cover">
          <div className="lobby-header">
            {/* #1430: the code is the copy button. A tap copies the join link, and the code fades to a small "Copied" in place. */}
            <button type="button" className="lobby-code" data-copied={copied?.ok || undefined} aria-label={`Table code ${[...code].join(" ")}. Copy link`} onClick={() => copy("link", joinLink())}>
              <span ref={codeElement} data-testid="table-code" className="font-display">{code}</span>
              <span>Copied</span>
            </button>
            {/* #1750, answer A: the caption sits here when code, caption and Numbers fit one row; else in the tab row. CSS picks one. */}
            <span className="lobby-head-rule">Wayfarer {rule}</span>
            <Numbers />
          </div>
          {copied && !copied.ok ? <div className="lobby-copy-fallback">{fallback}</div> : fallback}
          <div className="lobby-rules">
            <div className="lm" role="tablist" aria-label="Lobby" onKeyDown={tabKey}>
              <button type="button" role="tab" aria-selected={!games} tabIndex={games ? -1 : 0} onClick={() => pick(false)}>Table</button>
              <button type="button" role="tab" aria-selected={games} tabIndex={games ? 0 : -1} aria-label={invited ? "Play games, 1 invite" : undefined} onClick={() => pick(true)}><span>Play games</span>{invited ? <b className="lb" aria-hidden={true}>1</b> : null}</button>
            </div>
            <Button variant="outline" className="px-2" onPointerEnter={prefetchRules} onFocus={prefetchRules} onClick={e => g.setHowTo(true, e.currentTarget)}>How to play</Button>
            <div className="lobby-rule-status">
              <span data-testid="lobby-caption" data-fog={fog || undefined} className="max-w-full truncate">{caption}</span>
              <ConnectionStatus />
            </div>
          </div>
          {games ? <LazyBoundary failed={<Button variant="outline" onClick={() => setGames(false)}>Close</Button>}><Play onGame={setOpen} /></LazyBoundary> : (
          <>
          <ul data-testid="lobby-players" className="lobby-players">
            {[...Array(most).keys()].map(i => {
              const s = seats[i];
              return (
                <li key={i} data-testid={s ? `lobby-seat-${s.id}` : undefined} className="lobby-player">
                  <SeatDot color={s?.color ?? ""} className="dot" />
                  <span data-testid="lobby-name" className="lobby-name">
                    <SeatNo n={six && i + 1} />
                    {s?.id == seatId ? <OwnName seat={s} /> : <SeatName seat={s} />}
                    {s?.host ? <span data-testid="host-tag" className="sr-only"> · host</span> : null}
                  </span>
                  <span className="lobby-player-status">{s ? `${s.host ? "Host · " : ""}${s.bot ? "Bot" : s.away ? "Away" : s.ready ? "Ready" : "Waiting"}` : ""}</span>
                  {s ? <span className="lobby-bubble"><LazyBoundary failed={null}><SeatBubbles by="seat" id={s.id} at="lobby" /></LazyBoundary></span> : null}
                  {s?.bot && isHost ? <Button variant="outline" data-testid="remove-bot" aria-label={`Remove ${s.name}`} onClick={() => g.removeBot(s.id)}><svg aria-hidden={true} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round"><path d="M3 3l10 10M13 3L3 13" /></svg></Button> : null}
                  {!s && isHost ? <Button variant="outline" data-testid="add-bot" onClick={g.addBot}>Add bot</Button> : null}
                </li>
              );
            })}
          </ul>
          <div data-testid="lobby-chat" className="lobby-chat-panel">
            <ChatBox className="flex-1" rows={6} />
          </div>
          </>
          )}
          <div data-testid="lobby-actions" className="lobby-actions">
            <div className="lobby-summary">
              <p id="lobby-status" data-testid="lobby-status" aria-live="polite">{error ?? status}</p>
              <VictoryTargetSelect value={target} onChange={(isHost && g.setVictoryTarget) as typeof g.setVictoryTarget | undefined} />
            </div>
            <div className="lobby-action-buttons">
              <Button variant="outline" onClick={() => g.setReady(!me?.ready)}>{me?.ready ? "Cancel ready" : "Ready"}</Button>
              {isHost && (!six || canStart) ? <Button variant="sea" disabled={!canStart} aria-describedby="lobby-status" onClick={() => { pick(false); g.startTable(); }}>Start</Button> : null}
              <Button variant="ghost" onClick={g.goTitle}>Leave table</Button>
            </div>
          </div>
        </div>
      </div>
      {howTo ? <LazyBoundary failed={<Button variant="outline" onClick={() => g.setHowTo(false)}>Close</Button>}><HowTo onClose={() => g.setHowTo(false)} /></LazyBoundary> : null}
    </>
  );
}
