import { useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { VictoryTargetSelect } from "@/components/game/VictoryTargetSelect";
import { Button } from "@/components/ui/button";
import { CopyFallback } from "@/components/game/CopyFallback";
import { useCopy } from "@/components/game/CopyText";
import { SeatDot, SeatNo } from "@/components/game/SeatDot";
import { useGame } from "@/lib/game/store";
import type { Seat } from "@/lib/net/table";
import { composing } from "@/lib/utils";
import { chunk, LazyBoundary } from "@/lib/lazy";
import "./lobby.css";

// #1262: this chunk stays out of the index. It loads when Play games is opened; Ruffle mounts only after Play.
const Play = chunk(() => import("@/components/game/LobbyWaitBox")).pick((m) => m.LobbyPlay);

// Your own name is a button; a tap opens an input. Enter or leaving the field saves (the host cleans it and answers with the
// seat list), Escape puts it back. Empty is not sent: the old name stays.
function OwnName({ seat }: { seat: Seat }) {
  const [editing, setEditing] = useState(false);
  // 0 = idle, 1 = editing, 2 = refocus button on return from key submit/cancel
  const phase = useRef(0);
  const { name } = seat;
  const finish = (save: boolean, value: string, byKey = false) => {
    if (phase.current != 1) return;
    phase.current = byKey ? 2 : 0;
    const trimmed = value.trim();
    if (save && trimmed && trimmed != name) useGame.getState().renameSeat(trimmed);
    setEditing(false);
  };
  if (!editing) {
    return (
      <button
        ref={(el) => { if (el && phase.current == 2) { phase.current = 0; el.focus(); } }}
        type="button"
        data-testid="rename-seat"
        aria-label={`Your name is ${name}. Change it`}
        onClick={() => {
          phase.current = 1;
          setEditing(true);
        }}
      >
        {name}
      </button>
    );
  }
  return (
    <input
      data-testid="rename-input"
      aria-label="Your name"
      autoFocus
      defaultValue={name}
      maxLength={16}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => finish(true, e.currentTarget.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (!composing(e) && (e.key == "Enter" || e.key == "Escape")) {
          e.preventDefault();
          finish(e.key == "Enter", e.currentTarget.value, true);
        }
      }}
    />
  );
}

// #3334: at 320x568 the code and the host's Numbers switch fill the header, and a second row would make the card scroll. The
// host has no Invite there; a tap on the code still copies the link. A guest has no switch, so a guest keeps Invite.
const SMALLEST = "(max-width: 340px) and (orientation: portrait)";
// docs/design/calm-screens.md: over 740 px tall, up to four seats are one list of rows (lobby.css, `.rows`, has the same sizes),
// and the caption and connection status sit under the ready count, where they can't read as a fourth tab.
const ROWS = "(min-width: 341px) and (min-height: 741px)";
const watch = (media: string) => (changed: () => void) => {
  const query = matchMedia(media);
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
};
const onSmallest = watch(SMALLEST), onRows = watch(ROWS);

export function LobbyView({ Numbers, ConnectionStatus, ChatBox, SeatBubbles, HowTo, SeatName, prefetchRules, fitCode, children }: { Numbers: () => ReactNode; ConnectionStatus: typeof import("./ConnectionStatus").ConnectionStatus; ChatBox: typeof import("./Chat").ChatBox; SeatBubbles: typeof import("./Chat").SeatBubbles; HowTo: typeof import("./HowTo").HowTo; SeatName: (props: { seat?: Seat | undefined }) => ReactNode; prefetchRules: () => Promise<boolean>; fitCode: (el: HTMLElement, code: string) => void; children: ReactNode }) {
  const g = useGame();
  const { tableWayfarerMode: wayfarer, code, seats, seatId, isHost: storeHost, error, tableVictoryTarget: target, howTo, ttt, tableVariant: six } = g;
  // #2120: a fog table says so beside the wayfarer, for the host and every guest.
  // A fog caption has one place to break, after the dot, whatever the font: every other space in it is a no-break space.
  const fog = g.tableFog == "on";
  const rule = fog ? `Wayfarer ${wayfarer} · Fog on` : `Wayfarer ${wayfarer}`;
  const [games, setGames] = useState(false);
  // #1263: a table-mate's tic-tac-toe invite is a badge on the tab, never a popup.
  const invited = ttt?.game?.status == "invited" && ttt.game.o == seatId;
  const [open, setOpen] = useState(false);
  // #1611: an expanded table seats five or six, numbered; a classic one three or four.
  const most = six ? 6 : 4;
  const me = seats.find(s => s.id == seatId);
  const ready = me?.ready;
  const isHost = me?.host ?? storeHost;
  const n = seats.length;
  const readyCount = seats.filter(s => s.ready).length;
  const allReady = readyCount == n;
  const missing = most - 1 - n;
  const canStart = isHost && missing <= 0 && n <= most && allReady;
  const status = missing > 0 ? `Need ${missing} more player${missing - 1 ? "s" : ""}` : allReady ? "All ready" : `${readyCount} of ${n} ready`;
  const smallest = useSyncExternalStore(onSmallest, () => matchMedia(SMALLEST).matches);
  const rows = useSyncExternalStore(onRows, () => matchMedia(ROWS).matches) && !six;
  const { state: copied, copy } = useCopy<"link" | "invite">(code);
  const invite = copied?.ok && copied.what == "invite";
  const fallback = <CopyFallback state={copied} label="Join link" done={invite ? "Link copied" : undefined} />;
  const caption = (
    <div className="lobby-rule-status">
      <span data-testid="lobby-caption" data-fog={fog || undefined} className="max-w-full truncate">{rule}</span>
      <ConnectionStatus />
    </div>
  );
  const joinLink = () => {
    const host = new URLSearchParams(location.search).get("host");
    return `${location.origin}${location.pathname}?code=${code}${host ? `&host=${encodeURIComponent(host)}` : ""}`;
  };
  // #3334: the share sheet where there is one, else a copy. Closing the sheet is not an error; a sheet that can't open copies.
  // A quick second tap finds the first sheet still opening (InvalidStateError), so it does nothing.
  const shared = useRef(0);
  const share = () => {
    const url = joinLink();
    const copyIt = () => copy("invite", url, 2000);
    if (!navigator.share) return copyIt();
    const again = Date.now() - shared.current < 1000;
    shared.current = Date.now();
    navigator.share({ text: "Join my Emberisle table", url }).catch((e) => e?.name == "AbortError" || (again && e?.name == "InvalidStateError") || copyIt());
  };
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
  const pick = (play: boolean) => {
    setGames(play);
    if (!play) setOpen(false);
  };
  const closeHowTo = () => g.setHowTo(false);
  // #1430: Table and Play games are tabs. Left and Right switch between them; only the picked tab is in the Tab order.
  const tabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key != "ArrowLeft" && e.key != "ArrowRight") return;
    e.preventDefault();
    pick(!games);
    (e.currentTarget.children[+!games] as HTMLElement).focus();
  };

  return (
    <>
      <div data-testid="lobby-card" className={`lobby-layout${rows ? " rows" : ""}${open ? " lg" : ""}`}>
        <div className="lobby-cover lobby-layout-cover">
          <div className="lobby-header">
            {/* #1430: the code is the copy button. A tap copies the join link, and the code fades to a small "Copied" in place. */}
            <button type="button" id="lobby-code" aria-labelledby="lobby-code lobby-code-text" className="lobby-code" data-copied={(copied?.ok && !invite) || undefined} aria-label={`Table code ${[...code].join(" ")}. Copy link`} onClick={() => copy("link", joinLink())}>
              <span ref={codeElement} id="lobby-code-text" data-testid="table-code" className="font-display">{code}</span>
              <i className="lobby-copy" aria-hidden={true} />
              <span>Copied</span>
            </button>
            {/* #3334: Jarrod's pick, 2026-12-27; pale grey since 2026-12-28, so Start is the one filled button. "Link copied" shows in the button's own box, so nothing moves. */}
            {!(smallest && isHost) && <Button variant="ghost" className="lobby-invite" data-copied={invite || undefined} aria-label="Invite" onClick={share}>
              <span>Invite</span>
              <span>Link copied</span>
            </Button>}
            {/* #1750, answer A: the caption sits here when code, caption and Numbers fit one row; else in the tab row. CSS picks one. */}
            {!rows && <span className="lobby-head-rule">{rule}</span>}
            <Numbers />
          </div>
          {copied && !copied.ok ? <div className="lobby-copy-fallback">{fallback}</div> : fallback}
          <div className="lobby-rules">
            <div className="lm" role="tablist" aria-label="Lobby" onKeyDown={tabKey}>
              <button type="button" role="tab" aria-selected={!games} tabIndex={games ? -1 : 0} onClick={() => pick(false)}>Table</button>
              <button type="button" role="tab" aria-selected={games} tabIndex={games ? 0 : -1} aria-label={invited ? "Play games, 1 invite" : undefined} onClick={() => pick(true)}><span>Play games</span>{invited && <b className="lb" aria-hidden={true}>1</b>}</button>
            </div>
            <Button variant="outline" className="px-2" onPointerEnter={prefetchRules} onFocus={prefetchRules} onClick={e => g.setHowTo(true, e.currentTarget)}>How to play</Button>
            {!rows && caption}
          </div>
          {games ? <LazyBoundary failed={<Button variant="outline" onClick={() => setGames(false)}>Close</Button>}><Play onGame={setOpen} status={status} /></LazyBoundary> : (
          <>
          <ul data-testid="lobby-players" className="lobby-players">
            {[...Array(most).keys()].map(i => {
              const s = seats[i];
              return (
                <li key={i} data-testid={s && `lobby-seat-${s.id}`} className="lobby-player">
                  <SeatDot color={s?.color ?? ""} className="dot" />
                  <span data-testid="lobby-name" className="lobby-name">
                    <SeatNo n={six && i + 1} />
                    {s?.id == seatId ? <OwnName seat={s} /> : <SeatName seat={s} />}
                    {s?.host && <span data-testid="host-tag" className="sr-only"> · host</span>}
                  </span>
                  <span className="lobby-player-status">{s && `${s.host ? "Host · " : ""}${s.bot ? "Bot" : s.away ? "Away" : s.ready ? "Ready" : "Waiting"}`}</span>
                  {s && <span className="lobby-bubble"><LazyBoundary failed={null}><SeatBubbles by="seat" id={s.id} at="lobby" /></LazyBoundary></span>}
                  {s?.bot && isHost && <Button variant="outline" data-testid="remove-bot" aria-label={`Remove ${s.name}`} onClick={() => g.removeBot(s.id)}><svg aria-hidden={true} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round"><path d="M3 3l10 10M13 3L3 13" /></svg></Button>}
                  {!s && isHost && <Button variant="outline" data-testid="add-bot" onClick={g.addBot}>Add bot</Button>}
                </li>
              );
            })}
          </ul>
          <div data-testid="lobby-chat" className="lobby-chat-panel">
            <ChatBox className="flex-1" rows={6} />
          </div>
          </>
          )}
          {children}
          <div data-testid="lobby-actions" className="lobby-actions">
            <div className="lobby-summary">
              <p id="lobby-status" data-testid="lobby-status" aria-live="polite">{error ?? status}</p>
              {rows && caption}
              <VictoryTargetSelect value={target} onChange={(isHost && g.setVictoryTarget) as typeof g.setVictoryTarget | undefined} />
            </div>
            <div className="lobby-action-buttons">
              {/* One filled button, the next step: Ready until you are, then Start for the host (docs/design/calm-screens.md). */}
              <Button variant={ready ? "ghost" : "primary"} className={ready ? "lobby-quiet" : undefined} onClick={() => g.setReady(!ready)}>{ready ? "Cancel ready" : "Ready"}</Button>
              {isHost && (!six || canStart) && <Button variant="primary" disabled={!canStart} aria-describedby="lobby-status" onClick={() => { pick(false); g.startTable(); }}>Start</Button>}
              <Button variant="ghost" onClick={g.goTitle}>Leave table</Button>
            </div>
          </div>
        </div>
      </div>
      {howTo && <LazyBoundary failed={<Button variant="outline" onClick={closeHowTo}>Close</Button>}><HowTo onClose={closeHowTo} /></LazyBoundary>}
    </>
  );
}
