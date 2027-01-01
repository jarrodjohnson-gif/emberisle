// The table chat dock and the shared chat box. Design: docs/design/chat.md, and Chat C (#899, docs/design/chat-c/README.md):
// one chat button opens one panel with two tabs, Chat (the log, the six emoji, the composer) and Sounds & stickers.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as KeyEvent, type ReactNode } from "react";
import { MessageSquare, Volume2, VolumeX } from "lucide-react";
import { SeatDot } from "@/components/game/SeatDot";
import { EmojiRow, Emote, setTab, SoundsTab, useMutedSeats, useTalk, type ChatTab, type ReactLine } from "@/components/game/talk";
import { useMomentUp } from "@/components/game/Dice";
import { useGame, type GameLogLine } from "@/lib/game/store";
import type { ChatLine } from "@/lib/net/table";
import { LazyBoundary } from "@/lib/lazy";
import { OPEN_SOUND_EVENT } from "@/lib/sound-settings";
import { cn, composing } from "@/lib/utils";
import { useViewport } from "@/lib/viewport";

export { SeatBubbles } from "@/components/game/talk";

const INPUT_ID = "chat-input";
// A chat line is 14 px text at leading-snug (about 20 px) plus the 4 px gap between lines.
const LINE_PX = 22;
// The Open chat button sets this before the dock opens, and the dock focuses the input once it has (the two are separate components).
const focusNext = { current: false };
// #736 (docs/design/quick-react-tray.md P4A): Escape, Minimize and Close set this as they close the dock, and Open chat takes the
// focus back once it is drawn again. A backdrop tap or the phone's too-short guard closes it without moving the focus.
const focusOpen = { current: false };

// The text after "@name" goes on with the same word, so it was another name. ASCII only: Japanese and Chinese put no space
// after a name.
const goesOn = (after: string) => /^\w/.test(after);

// Text renders only as React children. The mention is found with split() on the literal "@name", never a regex.
// #3199: it lights only for the whole name, and the longest name at the table that fits wins: "@Ember 2" is not Ember.
function Mention({ text, name }: { text: string; name: string }) {
  const seats = useGame((s) => s.seats);
  const parts = text.split(`@${name}`);
  // The host's answer to a look at a table lists seats without names, whatever the type says.
  const longer = seats.filter((s) => s.name !== name && s.name?.startsWith(name)).map((s) => s.name.slice(name.length));
  const mine = (after: string) => !goesOn(after) && !longer.some((rest) => after.startsWith(rest) && !goesOn(after.slice(rest.length)));
  return (
    <>
      {parts.map((part, i) => (
        <span key={i}>
          {i === 0 ? null : mine(part) ? <mark className="rounded bg-accent/25 px-0.5 text-inherit">{`@${name}`}</mark> : `@${name}`}
          {part}
        </span>
      ))}
    </>
  );
}

// A watcher has no name at the table (docs/design/spectator.md), so nothing is a mention of it.
function useMyName() {
  return useGame((s) => (s.spectator ? "" : (s.seats.find((x) => x.id === s.seatId)?.name ?? s.name)));
}

// #3314: the three kinds of row are memo components. The stores keep a line's object for as long as the line lives, so a row
// whose line did not change is not drawn again when another line arrives.
const Line = memo(function Line({ line, me }: { line: ChatLine; me: string }) {
  // A soundboard tap is a light line: the speaker mark and the chip's label, not the "🔊" text the host sends.
  if (line.sound) {
    return (
      <li data-testid="sound-line" className="flex items-center break-words text-sm leading-snug text-zinc-700">
        <SeatDot color={line.color} className="mr-1 size-2" />
        <span className="mr-1 font-medium">{line.name}</span>
        <Volume2 aria-hidden="true" className="mr-0.5 size-3.5 shrink-0" />
        {line.text.replace(/^🔊\s*/, "")}
      </li>
    );
  }
  return (
    <li className="break-words text-sm leading-snug text-zinc-900">
      <SeatDot color={line.color} className="mr-1 size-2 align-baseline" />
      <span className="mr-1 font-medium text-zinc-700">
        {line.name}
      </span>
      {me ? <Mention text={line.text} name={me} /> : line.text}
    </li>
  );
});

// An emote or sticker as a light log line; repeats in a row from the same seat read "×n", as the seat bubble does.
const ReactRow = memo(function ReactRow({ line, count }: { line: ReactLine; count: number }) {
  return (
    <li data-testid="react-line" data-emote={line.emote} className="flex items-center text-sm leading-snug text-zinc-700">
      <SeatDot color={line.color} className="mr-1 size-2" />
      <span className="mr-1 font-medium">{line.name}</span>
      <Emote emote={line.emote} className="inline-flex size-5 shrink-0 items-center justify-center text-base leading-none" />
      {count > 1 ? <span className="ml-1 text-caption font-semibold tabular-nums">×{count}</span> : null}
    </li>
  );
});

const TABS: [ChatTab, string, typeof MessageSquare][] = [
  ["chat", "Chat", MessageSquare],
  ["sounds", "Sounds & stickers", Volume2],
];

// The panel's two tabs (at most two, README), then the dock's own actions (Mute, Minimize) at the right.
// #736 (P4A): the tabs pattern. Only the selected tab is in the Tab order, and Left and Right pick and focus the other tab.
// Each tab is at least 44 px wide (P2A), so "Chat" is too in the 300 px desktop panel.
// #1940: with enlarged text (root font size above 16 px, from a setting or a zoom) the tabs wrap onto a second line and a label stays one line.
// #2175: at 100%, a tab name that cannot fit wraps inside the tab instead of ending in an ellipsis. Below 360 px wide the tabs
// and Close give up some side padding, so "Sounds & stickers" takes two lines inside the 44 px tab, not three.
function Tabs({ actions, testid, dense, narrow }: { actions?: ReactNode; testid?: string | undefined; dense?: boolean | undefined; narrow?: boolean | undefined }) {
  const tab = useTalk((s) => s.tab);
  const list = useRef<HTMLDivElement>(null);
  const enlarged = () => parseFloat(getComputedStyle(document.documentElement).fontSize) > 16;
  const [big, setBig] = useState(enlarged);
  // The tabs are rem-sized, so a text-size change resizes the list.
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBig(enlarged()));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const onKey = (e: KeyEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const i = TABS.findIndex(([id]) => id === tab);
    // The index is taken modulo TABS.length, so it is always a tab.
    const next = TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length]![0];
    setTab(next);
    document.getElementById(`chat-tab-${next}`)?.focus();
  };
  return (
    <div data-testid={testid} className="flex shrink-0 flex-wrap items-center justify-end gap-1">
      <div ref={list} role="tablist" aria-label="Chat panel" className={cn("flex min-w-[calc(4.5rem+44px)] gap-1", big ? "flex-auto flex-wrap" : "flex-1")} onKeyDown={onKey}>
        {TABS.map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`chat-tab-${id}`}
            aria-selected={tab === id}
            aria-controls="chat-tabpanel"
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
            className={cn(
              "flex min-w-[44px] cursor-pointer items-center gap-1 overflow-visible whitespace-normal rounded-control bg-glass px-1.5 text-clip text-left text-sm text-zinc-700 hover:text-zinc-900 max-[359px]:px-1",
              dense ? "h-8" : "h-auto min-h-11",
              (id === "chat" || big) && "shrink-0",
              big && "max-w-full",
              tab === id && "font-semibold text-zinc-900 underline underline-offset-4",
            )}
          >
            {narrow ? null : <Icon aria-hidden="true" className="size-4 shrink-0" />}
            <span className={big ? "whitespace-nowrap" : "min-w-0 overflow-visible whitespace-normal text-clip"}>{label}</span>
          </button>
        ))}
      </div>
      {actions}
    </div>
  );
}

// The main-phase roll line rules.ts writes: "<name> rolled <sum>!", sums 2 to 12 (the roll-off's "rolls a N." is another line).
const ROLL_LINE = /^(.+) rolled (1[0-2]|[2-9])!$/;

// A game log line (#305): a muted system row, no speaker. A roll line (#687) has its sum in the number tokens' red on 6 and 8,
// and your own roll in green with the name bold, so it does not rest on colour alone. Only the online table lists the log (the dock),
// and a watcher has no seat, so no roll is its own. `mine` is this seat's player name ("" for a watcher), worked out once by the
// list that renders the rows, so no row subscribes to the store.
const LogRow = memo(function LogRow({ line, mine }: { line: GameLogLine; mine: string }) {
  const roll = ROLL_LINE.exec(line.text);
  if (roll) {
    const own = mine !== "" && roll[1] === mine;
    const sum = Number(roll[2]);
    return (
      <li data-testid="log-row" data-roll={sum} data-own={own ? "true" : undefined} className={cn("break-words text-sm leading-snug", own ? "text-gain" : "text-zinc-700")}>
        <span data-testid="log-roll-name" className={own ? "font-bold" : undefined}>{roll[1]}</span> rolled{" "}
        <span data-testid="log-roll-sum" className={sum === 6 || sum === 8 ? "text-danger" : undefined}>{sum}</span>!
      </li>
    );
  }
  return (
    <li data-testid="log-row" className="break-words text-sm leading-snug text-zinc-700">
      {line.text}
    </li>
  );
});

// #3314: a game line has no id, so its row is keyed by a number given to its object the first time the list sees it. The
// store keeps that object while the line is in the log (appendLog), so when the oldest line drops off a full log, every other
// row keeps its key and its place. Keyed by position, each row took the next line's text.
const logKeys = new WeakMap<GameLogLine, number>();
let logSeq = 0;
const logKey = (line: GameLogLine) => logKeys.get(line) ?? (logKeys.set(line, ++logSeq), logSeq);

// The panel: the two tabs, then the Chat tab (the log, the six emoji and the input) or the Sounds & stickers tab.
// `onEscape` is the dock's minimize; `actions` are the dock's Mute and Minimize, in the tab row.
// `game` (the in-game dock, not the Lobby) always lists the game log in with the chat (#899: no filter; Copy log is in the Table menu).
// `minRows`: the log keeps at least that many lines, whatever else is squeezed (the page scrolls instead).
// `bare`: no emoji row (the card over a sideways column, GapChat, which has room only for the lines and the input).
export function ChatBox({ rows, minRows = 0, game, dense, narrow, bare, onEscape, actions, headerTestId, className }: { rows: number; minRows?: number; game?: boolean; dense?: boolean; narrow?: boolean; bare?: boolean; onEscape?: () => void; actions?: ReactNode; headerTestId?: string; className?: string }) {
  const chat = useGame((s) => s.chat);
  const logNow = useGame((s) => s.gameLog);
  // #3234: a roll whose dice are still in the air is not told here yet.
  const gameLog = useMomentUp((s) => s.before)?.gameLog ?? logNow;
  const code = useGame((s) => s.code);
  const draft = useGame((s) => s.chatDraft);
  const setDraft = useGame((s) => s.setChatDraft);
  const sendChat = useGame((s) => s.sendChat);
  const spectator = useGame((s) => s.spectator);
  // The local player's name at the table, for the roll rows' own-roll test (a watcher has none).
  const mine = useGame((s) => (s.spectator ? "" : (s.state?.players.find((p) => p.id === s.localId)?.name ?? "")));
  const reactLog = useTalk((s) => s.reactLog);
  // A watcher sends nothing, so it has the log alone: no tabs (docs/design/spectator.md).
  const tab = useTalk((s) => (spectator ? "chat" : s.tab));
  const { muted } = useMutedSeats(code);
  const me = useMyName();
  const log = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  // Reflow at either dimension can scroll the log before its resize observer repins it.
  const pinnedSize = useRef({ width: 0, height: 0 });
  const withLog = game;
  // The mute hook hands back a new set at every draw, so the list below goes by what is in it.
  const mutedKey = [...muted].join();

  useEffect(() => {
    const el = log.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, [chat, gameLog, reactLog, withLog, tab]);

  // A layout change (the sheet settling, the keyboard) resizes the log; the newest line stays in view unless the reader scrolled up.
  useEffect(() => {
    const el = log.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    pinnedSize.current = { width: el.clientWidth, height: el.clientHeight };
    const observer = new ResizeObserver(() => {
      pinnedSize.current = { width: el.clientWidth, height: el.clientHeight };
      if (stuck.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [tab]);

  const send = () => {
    const text = draft.trim();
    if (!text) return;
    sendChat(text);
    setDraft("");
  };

  // Chat, reaction and game lines in the order this browser saw them (every `at` stamp is its own clock, store.ts). The
  // sort is stable, so each kind keeps its own order when stamps tie. Reactions in a row from one seat fold into one "×n" line.
  // #3314: the list is worked out again only when a line, the mute list or a name changes, so a typed letter (the draft is
  // this component's too) leaves it and every row alone.
  type Row = { at: number; node: ReactNode } | { at: number; react: ReactLine; count: number };
  const rowsShown = useMemo(() => {
    const lines: Row[] = [];
    for (const line of chat) if (!muted.has(line.seat)) lines.push({ at: line.at, node: <Line key={`c${line.id}`} line={line} me={me} /> });
    for (const line of reactLog) if (!muted.has(line.seat)) lines.push({ at: line.at, react: line, count: 1 });
    if (withLog) for (const line of gameLog) lines.push({ at: line.at, node: <LogRow key={`g${logKey(line)}`} line={line} mine={mine} /> });
    lines.sort((x, y) => x.at - y.at);
    const shown: Row[] = [];
    for (const row of lines) {
      const prev = shown.at(-1);
      if ("react" in row && prev && "react" in prev && prev.react.seat === row.react.seat && prev.react.emote === row.react.emote) prev.count++;
      else shown.push(row);
    }
    return shown;
  }, [chat, reactLog, gameLog, withLog, mutedKey, me, mine]);

  // #736 (P4A): Escape anywhere in the panel closes the panel (the dock's `onEscape`) and does nothing else: an armed build stays
  // armed (escape-disarm.ts stands aside for this panel), and no layer behind it hears the key. In the lobby, which has no
  // dock to close, Escape only leaves the input, as before.
  const onKey = (e: KeyEvent<HTMLDivElement>) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    if (onEscape) onEscape();
    else if (e.target instanceof HTMLInputElement) e.target.blur();
  };

  return (
    <div data-chat-panel="" className={cn("flex min-h-0 flex-col gap-2", className)} onKeyDown={onKey}>
      {spectator ? (
        <div data-testid={headerTestId} className="flex shrink-0 items-center justify-between">
          <h2 className="text-sm font-medium">Table chat</h2>
          {actions}
        </div>
      ) : (
        <Tabs actions={actions} testid={headerTestId} dense={dense} narrow={narrow} />
      )}
      {tab === "sounds" ? (
        // #2281: as the log does with `minRows`, the phone sheet's panel keeps 6rem (a full row of sounds under its caption) and the sheet scrolls.
        <div id="chat-tabpanel" role="tabpanel" aria-labelledby="chat-tab-sounds" className={cn("flex flex-1 flex-col", minRows ? "min-h-24" : "min-h-0")}>
          <LazyBoundary failed={null}>
            <SoundsTab dense={dense} />
          </LazyBoundary>
        </div>
      ) : (
        <div id="chat-tabpanel" role={spectator ? undefined : "tabpanel"} aria-labelledby={spectator ? undefined : "chat-tab-chat"} className="flex min-h-0 flex-1 flex-col gap-2">
          {/* #3116: the scroller is the live log and the list sits inside it. A ul with role="log" is no list, so its lines were no list items. */}
          <div
            ref={log}
            data-testid="chat-log"
            role="log"
            aria-label="Chat"
            tabIndex={0}
            onScroll={(e) => {
              const el = e.currentTarget;
              if (el.clientWidth !== pinnedSize.current.width || el.clientHeight !== pinnedSize.current.height) return;
              stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
            }}
            className="min-h-0 overflow-y-auto"
            style={{ height: rows * LINE_PX, minHeight: minRows * LINE_PX, flex: "1 1 auto" }}
          >
            <ul className="flex flex-col gap-1">
              {rowsShown.map((row) => ("react" in row ? <ReactRow key={`r${row.react.id}`} line={row.react} count={row.count} /> : row.node))}
            </ul>
          </div>
          {spectator ? (
            // Read-only (docs/design/spectator.md): the log stays; the emoji and input are this one line.
            <p data-testid="chat-readonly" className="shrink-0 text-xs text-zinc-700">
              Watching. Chat is read-only.
            </p>
          ) : (
            <>
              {bare ? null : <EmojiRow keys={game} dense={dense} />}
              <div className="flex shrink-0 gap-1">
                <input
                  id={INPUT_ID}
                  value={draft}
                  maxLength={200}
                  placeholder="Say something…"
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    // Typing reaches nothing else (keys 1-6, Enter). Escape goes on to the panel's own handler above.
                    if (e.key !== "Escape") e.stopPropagation();
                    if (e.key === "Enter" && !composing(e)) send();
                  }}
                  className="h-11 min-w-0 flex-1 rounded-control bg-glass px-2 text-sm text-zinc-900 placeholder:text-zinc-700"
                />
                <button
                  type="button"
                  data-press="silent"
                  onClick={send}
                  className="h-11 min-w-11 cursor-pointer rounded-control bg-fg px-3 text-sm font-medium text-bg"
                >
                  Send
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// Owner card 2026-12-01 (#2018, B online): on a sideways phone tall enough to leave room over the control column (the iPhone
// Duo's inner screen), the table chat sits there, as the dock lists it (the game log in with the chat). Hud.tsx mounts it only
// while the dock is shut, so the page never has two chat inputs.
export function GapChat() {
  const setGapChat = useGame((s) => s.setGapChat);
  useEffect(() => {
    setGapChat(true);
    return () => setGapChat(false);
  }, [setGapChat]);
  return (
    <section aria-label="Table chat" data-testid="gap-chat" className="gap-card">
      <ChatBox rows={2} game narrow bare className="flex-1" headerTestId="gap-chat-header" />
    </section>
  );
}

// #736 (P2A): 44 px wide in the desktop panel too, not 40.
function MuteMenu({ above = false }: { above?: boolean }) {
  const seats = useGame((s) => s.seats);
  const seatId = useGame((s) => s.seatId);
  const code = useGame((s) => s.code);
  const { muted, toggle } = useMutedSeats(code);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  // ChatDock only mounts the menu at an online table.
  const targets = seats.filter((seat) => seat.id !== seatId && seat.name);
  const rowClass = "min-h-[44px] shrink-0 cursor-pointer rounded-control bg-glass px-3 text-left text-sm text-zinc-700 wrap-anywhere hover:text-zinc-900";

  // #2023: the list opens on the side of the toggle with more room (the phone dock prefers above) and is never taller than that
  // room. A list that cannot fit scrolls inside itself and a cut row shows there is more.
  useLayoutEffect(() => {
    if (!open || !root.current) return;
    const [button, panel] = root.current.children as unknown as [HTMLButtonElement, HTMLDivElement];
    const { style } = panel;
    const place = () => {
      const { top, right: anchor, bottom } = button.getBoundingClientRect();
      const css = getComputedStyle(panel);
      const gap = parseFloat(css.marginTop);
      const sheet = panel.closest('[data-testid=chat-sheet]');
      const edge = sheet ? getComputedStyle(sheet) : css;
      const left = Math.max(12, parseFloat(edge.paddingLeft));
      const right = innerWidth - Math.max(12, parseFloat(edge.paddingRight));
      const available = right - left + "px";
      style.maxWidth = available;
      style.minWidth = `min(10rem,${available})`;
      style.right = anchor - Math.max(left + panel.offsetWidth, Math.min(anchor, right)) + "px";
      // A spilling sheet clips everything above its own top edge.
      const roomAbove = top - gap - (!above && sheet ? sheet.getBoundingClientRect().top : parseFloat(css.getPropertyValue("--mute-top")) || 0);
      const roomBelow = innerHeight - bottom - gap - parseFloat(edge.paddingBottom);
      const natural = panel.scrollHeight;
      const room = Math.min(220, Math.max(roomAbove, roomBelow, 0));
      const fits = Math.min(room, natural);
      const useAbove = above ? roomAbove >= fits : roomBelow < fits;
      let maxHeight = room;
      if (natural > room) {
        // Leave the first row whole. The extra 2 px keeps the ordinary 44 px rows' cut at the same height.
        for (const row of [...panel.children].slice(1) as HTMLElement[]) {
          const cut = row.offsetTop + row.offsetHeight / 2 + 2;
          if (cut > room) break;
          maxHeight = cut;
        }
      }
      style.top = useAbove ? "" : "100%";
      style.bottom = useAbove ? "100%" : "";
      style.maxHeight = maxHeight + "px";
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  });


  // Outside the chat panel, Escape closes only this list. Inside it, ChatBox closes the whole dock (#736, P4A).
  useEffect(() => {
    if (!open) return;
    const back = () => (root.current?.firstElementChild as HTMLElement | null)?.focus();
    // The press moves focus after pointerdown (on touch, at its click), so focus goes back once that press clicks,
    // and only if it left focus nowhere. A press that starts a pan has no click, and the next press drops the wait.
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (root.current?.contains(t)) return;
      setOpen(false);
      let live = true;
      window.addEventListener("pointerdown", () => (live = false), { capture: true, once: true });
      window.addEventListener("click", () => live && document.activeElement === document.body && back(), { capture: true, once: true });
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("[data-chat-panel]")) return;
      e.stopPropagation();
      setOpen(false);
      back();
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);


  if (!targets.length) return null;

  return (
    <div className="relative" ref={root}>
      <button
        type="button"
        data-testid="chat-mute-toggle"
        aria-label="Mute players"
        aria-expanded={open}
        aria-controls="chat-mute-panel"
        title="Mute players"
        onClick={() => setOpen((value) => !value)}
        className="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-control bg-glass text-zinc-700 hover:text-zinc-900"
      >
        {/* Icon only, so the two tabs fit beside it; its name and title say what it does. */}
        <VolumeX className="size-4" />
      </button>
      {open ? (
        <div
          id="chat-mute-panel"
          data-testid="chat-mute-panel"
          role="group"
          aria-label="Mute players"
          className="absolute z-40 mt-2 mb-2 flex w-max scroll-py-2 flex-col gap-1 overflow-y-auto rounded-chip bg-glass p-2 shadow-[0_8px_32px_rgb(28_25_21/0.18)] backdrop-blur-md [--mute-top:env(safe-area-inset-top)]"
        >
          {targets.map((seat) => {
            const isMuted = muted.has(seat.id);
            const action = isMuted ? "Unmute" : "Mute";
            return (
              <button
                key={seat.id}
                type="button"
                data-testid={`chat-mute-seat-${seat.id}`}
                aria-pressed={isMuted}
                onClick={() => toggle(seat.id)}
                className={rowClass}
              >
                {`${action} ${seat.name}`}
              </button>
            );
          })}
          <button
            type="button"
            data-testid="chat-mute-sound"
            onClick={() => {
              setOpen(false);
              window.dispatchEvent(new Event(OPEN_SOUND_EVENT));
            }}
            className={rowClass}
          >
            Sound
          </button>
        </div>
      ) : null}
    </div>
  );
}

// The store's unread count, less the lines from seats this browser has muted (they are hidden in the chat too).
function useUnmutedUnread() {
  const unreadTotal = useGame((s) => s.unread);
  const open = useGame((s) => s.chatOpen);
  const chat = useGame((s) => s.chat);
  const seatId = useGame((s) => s.seatId);
  const code = useGame((s) => s.code);
  const { muted } = useMutedSeats(code);
  if (open || unreadTotal <= 0) return 0;
  let seen = 0;
  let unmuted = 0;
  for (let i = chat.length - 1; i >= 0 && seen < unreadTotal; i--) {
    const line = chat[i]!;
    if (line.seat === seatId) continue;
    seen++;
    if (!muted.has(line.seat)) unmuted++;
  }
  return unmuted;
}

// The two table buttons, in the top row beside the Table menu (Hud's header). They sit in that row's flow, so they keep the same
// 44 px place on every phone and turn, and the seat strip beside them in a sideways phone gives way to them.
export function ChatControls() {
  const mode = useGame((s) => s.mode);
  const open = useGame((s) => s.chatOpen);
  const unread = useUnmutedUnread();
  const setOpen = useGame((s) => s.setChatOpen);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open || !focusOpen.current) return;
    focusOpen.current = false;
    button.current?.focus();
  }, [open]);
  if (mode !== "online") return null;
  const openButton = (
    <button
      ref={button}
      type="button"
      aria-label={unread ? `Open chat, ${unread} unread` : "Open chat"}
      onClick={() => {
        focusNext.current = true;
        setOpen(true);
      }}
      className="pointer-events-auto relative flex size-11 cursor-pointer items-center justify-center rounded-control bg-glass text-zinc-700 backdrop-blur-md hover:text-zinc-900"
    >
      <MessageSquare className="size-5" />
      {unread > 0 ? (
        <span
          data-testid="chat-unread"
          className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-xs font-medium text-white"
        >
          {unread}
        </span>
      ) : null}
    </button>
  );

  // Chat C: this is the one button. The emoji, the sounds and the stickers are inside the panel it opens.
  return open ? null : openButton;
}

export function ChatDock() {
  const sheet = useRef<HTMLElement>(null);
  const choiceOpen = useGame((s) => (!!s.offer && !s.declined.includes(s.localId)) || !!s.pendingSteal);
  const [keyboardInset, setKeyboardInset] = useState(0);
  const mode = useGame((s) => s.mode);
  const open = useGame((s) => s.chatOpen);
  const setOpen = useGame((s) => s.setChatOpen);
  const { phone } = useViewport();
  // #2255: the sheet scrolls only while its content is taller than it (large text). At other times nothing clips the Mute list.
  const [spill, setSpill] = useState(false);
  const tab = useTalk((s) => s.tab);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!phone || !open || !viewport) return;
    let last = -1;
    const update = () => {
      const inset = Math.max(0, Math.round(innerHeight - viewport.height - viewport.offsetTop));
      if (inset === last) return;
      last = inset;
      setKeyboardInset(inset);
      document.documentElement.style.setProperty("--keyboard-inset", `${inset}px`);
      useGame.getState().chromeLanded();
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      document.documentElement.style.removeProperty("--keyboard-inset");
      setKeyboardInset(0);
    };
  }, [phone, open]);

  useEffect(() => {
    const el = sheet.current;
    if (!phone || !open || !el) return;
    let settled: ReturnType<typeof setTimeout>;
    let frame = 0;
    const fit = () => {
      setSpill(el.scrollHeight > el.clientHeight + 1);
      clearTimeout(settled);
      cancelAnimationFrame(frame);
      // Rotation and keyboard resize land in several frames. Only a stable, unusable height minimizes chat.
      // #2972: the timer can end after a turn but before its resize event, with the upright prompt's height still in use. That event
      // comes before the next animation frame, so waiting for one lets fit() start over instead of closing the chat.
      settled = setTimeout(() => {
        frame = requestAnimationFrame(() => {
          if (el.isConnected && el.getBoundingClientRect().height < 128) setOpen(false);
        });
      }, 1000);
    };
    window.addEventListener("resize", fit);
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    observer.observe(el.firstElementChild!.firstElementChild!);
    return () => {
      window.removeEventListener("resize", fit);
      observer.disconnect();
      clearTimeout(settled);
      cancelAnimationFrame(frame);
    };
  }, [phone, open, setOpen, tab]);

  // #899: the sheet normally leaves a 40 px band for the seat bubbles under the strip (styles.css --chat-sheet-height). While
  // the keyboard is up, or an offer or a steal prompt shares the screen, it gives that band back so the input and the choice
  // both still fit (and the usability guard above never minimizes the chat on a short phone).
  const tight = phone && open && (keyboardInset > 0 || choiceOpen);
  useEffect(() => {
    if (!tight) return;
    document.documentElement.style.setProperty("--chat-bubble-band", "0px");
    return () => {
      document.documentElement.style.removeProperty("--chat-bubble-band");
    };
  }, [tight]);

  // A remembered open dock must not cover the hand bar when Play starts on a phone. The stored value stays for desktop.
  useEffect(() => {
    if (phone) useGame.setState({ chatOpen: false });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useGame.getState();
      // A pending placement owns Enter (PlaceChip confirms it); the chat waits.
      if (e.key !== "Enter" || s.mode !== "online" || s.pendingPlace || s.howTo || s.costs || s.tradeOpen || s.menuFor) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest("button, a, summary, [role=button], [role=radio], [role=tab], [role=menuitem], input, select, textarea, [contenteditable]")) return;
      e.preventDefault();
      focusNext.current = true;
      useGame.getState().setChatOpen(true);
      document.getElementById(INPUT_ID)?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    // A close that Open chat never answered (it was not drawn) must not pull the focus on a later backdrop close.
    if (open) focusOpen.current = false;
    if (open && focusNext.current) {
      focusNext.current = false;
      document.getElementById(INPUT_ID)?.focus();
    }
  }, [open]);

  if (mode !== "online") return null;

  const close = () => {
    focusOpen.current = true;
    setOpen(false);
  };
  const minimize = (
    <button
      type="button"
      aria-label="Close chat"
      onClick={close}
      className={cn("flex h-11 min-w-11 cursor-pointer items-center justify-center gap-1 rounded-control bg-glass text-zinc-700 hover:text-zinc-900", phone && open && "px-3 text-sm max-[359px]:px-2")}
    >
      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide lucide-minus size-4" aria-hidden="true"><path d="M5 12h14" /></svg>
      {phone && open ? <span>Close</span> : null}
    </button>
  );
  // On a phone the open dock is a bottom sheet. The backdrop catches the tap that closes it, so that tap never reaches the board.
  if (phone && open) {
    return (
      <>
        <div data-testid="chat-backdrop" className="fixed inset-0 z-20" onClick={() => setOpen(false)} />
        <section
          ref={sheet}
          aria-label="Table chat"
          data-testid="chat-sheet"
          data-keyboard-open={keyboardInset > 0 || undefined}
          data-choice-open={choiceOpen || undefined}
          className="fixed inset-x-0 bottom-0 z-30 flex flex-col gap-2 rounded-t-sheet bg-glass px-safe pl-[max(12px,env(safe-area-inset-left))]! pr-[max(12px,env(safe-area-inset-right))]! pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur-md"
          style={{ height: "var(--chat-sheet-height)", overflowY: spill ? "auto" : undefined, bottom: "var(--keyboard-inset, 0px)" }}
        >
          <ChatBox
            className="flex-1"
            rows={4}
            minRows={tight ? 0 : 2}
            game
            onEscape={close}
            headerTestId="chat-sheet-header"
            actions={
              <div className="flex shrink-0 items-center gap-1">
                <MuteMenu above={!spill} />
                {minimize}
              </div>
            }
          />
        </section>
      </>
    );
  }

  // Closed, only the button shows, in the top row (ChatControls) with its unread badge; a new line bubbles at its sender's seat
  // instead (#899). Open, the panel sits at the top right, clear of the seat rail at the left. It is 300 px, inside the 312 px
  // right rail the island keeps clear (mobile-fit.ts), with 8 px sides so the six 44 px emoji fit; the tabs drop their icons.
  if (!open) return null;

  return (
    <div className={cn("absolute right-safe z-20", phone ? "bottom-[184px]" : "top-16")}>
      <section
        aria-label="Table chat"
        className="flex w-[18.75rem] max-w-[calc(100vw-1.5rem)] flex-col gap-2 rounded-chip bg-glass px-2 py-3 backdrop-blur-md"
        style={{ maxHeight: "min(360px, 50vh)" }}
      >
        <ChatBox
          rows={6}
          game
          narrow
          onEscape={close}
          actions={
            <div className="flex shrink-0 items-center gap-1">
              <MuteMenu />
              {minimize}
            </div>
          }
        />
      </section>
    </div>
  );
}
