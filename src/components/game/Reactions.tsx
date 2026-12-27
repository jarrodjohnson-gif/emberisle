// #899: the lazy half of Chat C, its own chunk so the online chunk stays in budget: the Sounds & stickers tab and the
// seat bubbles. The online chunk prefetches it as it loads (talk.tsx), so it is in memory long before a bubble is due.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Volume2 } from "lucide-react";
import { CONTROL, Emote, LIFE, reactArrived, sendBoard, sendReaction, untilEmotes, useMutedSeats, useTalk } from "@/components/game/talk";
import { useGame } from "@/lib/game/store";
import type { ChatLine, Reaction } from "@/lib/net/table";
import { play } from "@/lib/sound";
import { cn } from "@/lib/utils";

const SOUNDBOARD: [string, string][] = [
  ["robbed_fah", "Fah"],
  ["sb_wololo", "Wololo"],
  ["sb_win_reaction", "GG!"],
  ["sb_airhorn", "Airhorn"],
  ["sb_quit_touchin", "Quit touchin' me"],
  ["sb_only_wood", "Wood please"],
  ["sb_plump_sheep", "Plump sheep"],
  ["sb_nice_sheep", "Nice sheep"],
  ["sb_sheep_please", "Sheep please"],
  ["sb_grain_please", "Grain please"],
  ["sb_brick_please", "Brick please"],
  ["sb_perfect", "Perfect"],
  ["sb_real_badman", "Real badman"],
  ["sb_gong", "Gong"],
  ["bong", "Bong"],
];

// Tab 2: all fifteen sound chips in a wrapping grid (14 px labels, no sideways scroll), the text presets, then the stickers.
const PRESETS = ["gg", "nice roll", "your turn", "one sec", "ty"];

export function SoundsTab({ dense }: { dense?: boolean | undefined }) {
  const resting = useTalk((s) => s.resting);
  const cooling = useTalk((s) => s.cooling);
  const [stickers, setStickers] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    void untilEmotes(() => live).then((m) => m && live && setStickers(Object.keys(m.EMOTES)));
    return () => {
      live = false;
    };
  }, []);
  return (
    <div data-testid="sounds-tab" className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
      <p className="flex items-baseline justify-between text-caption text-zinc-700">
        <span>Sounds · everyone hears</span>
        <span>one every 3 s</span>
      </p>
      <div role="group" aria-label="Sounds" data-testid="soundboard" className="flex flex-wrap gap-1">
        {SOUNDBOARD.map(([id, label]) => (
          <button
            key={id}
            type="button"
            disabled={resting}
            aria-label={`Play sound ${label}`}
            onClick={() => sendBoard(id)}
            className={cn("inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-control bg-glass px-2 text-sm text-zinc-700 hover:text-zinc-900 disabled:cursor-default disabled:opacity-50", dense ? "h-8" : "h-11")}
          >
            <Volume2 aria-hidden="true" className="size-4" />
            {label}
          </button>
        ))}
      </div>
      {/* Owner decision (#918): the text presets stay, as one row under the sounds. A tap sends the line as a chat message. */}
      <div role="group" aria-label="Quick lines" data-testid="presets" className="mt-1 flex flex-wrap gap-1">
        {PRESETS.map((line) => (
          <button
            key={line}
            type="button"
            onClick={() => useGame.getState().sendChat(line)}
            className={cn("inline-flex min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-control bg-glass px-2 text-sm text-zinc-700 hover:text-zinc-900", dense ? "h-8" : "h-11")}
          >
            {line}
          </button>
        ))}
      </div>
      {stickers.length ? (
        <>
          <p className="mt-1 text-caption text-zinc-700">Stickers · silent</p>
          <div role="group" aria-label="Stickers" data-testid="stickers" className="flex flex-wrap gap-1">
            {stickers.map((id) => (
              <button
                key={id}
                type="button"
                aria-label={`React ${id}`}
                disabled={cooling}
                className={cn(CONTROL, dense && "size-8")}
                onPointerDown={() => play("ui_click")}
                onClick={() => sendReaction(id)}
              >
                {/* #1363: owner on #1364, "a little bigger": 36 px (28 px dense) in the unchanged 44 px (32 px) button. */}
                <Emote emote={id} once className={dense ? "size-7" : "size-9"} />
              </button>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

type Bubble =
  | { kind: "react"; key: string; at: number; reaction: Reaction; count: number }
  | { kind: "sound" | "chat"; key: string; at: number; line: ChatLine };

// Where the bubble hangs. Rail: to the right of the desktop card, over the sea. Strip: under the phone cell, below the hidden
// points hint. Lobby: in the row, between the name and the status, so it can never sit on the name (#847).
type BubbleAt = "rail" | "strip" | "lobby";
const PLACE: Record<BubbleAt, string> = {
  rail: "absolute left-full top-1/2 z-30 ml-2 -translate-y-1/2",
  strip: "absolute left-1/2 top-full z-30 mt-4 -translate-x-1/2",
  lobby: "relative",
};
const TAIL: Record<BubbleAt, string> = {
  rail: "-left-1 top-1/2 -translate-y-1/2",
  strip: "-top-1 left-1/2 -translate-x-1/2",
  lobby: "hidden",
};

// #2867: upright with large text the bubble is wider than the screen and runs under Open chat, with no room below that row
// above the turn tray. It takes the free space beside Open chat and wraps onto more lines, tighter than usual. It hangs
// where it did, below a goods tag, unless it would reach under the tray: then it rises as far as it needs.
const BESIDE = ["px-[8px]", "leading-[1.2]", "[&>.line-clamp-2]:line-clamp-6"];
function besideChat(element: HTMLElement) {
  const outer = element.parentElement!;
  outer.style.marginTop = element.style.maxWidth = element.style.minWidth = "";
  element.classList.remove(...BESIDE);
  if (parseFloat(getComputedStyle(document.documentElement).fontSize) <= 16 || !matchMedia("(orientation: portrait)").matches) return;
  const rect = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
  const right = (rect(".hud-utilities")?.left ?? innerWidth) - 8;
  element.classList.add(...BESIDE);
  // A sticker's picture loads after this runs: hold its room now, so it is not placed as an empty bubble.
  if (outer.dataset["seatBubble"] === "react") element.style.minWidth = "calc(2rem + 16px)";
  element.style.maxWidth = `${right - 8}px`;
  const over = element.getBoundingClientRect().bottom + 4 - (rect(".hud-tray")?.top ?? innerHeight);
  if (over > 0) outer.style.marginTop = `${parseFloat(getComputedStyle(outer).marginTop) - over}px`;
  const cell = outer.parentElement!.getBoundingClientRect();
  return { right, cell: cell.left + cell.width / 2 };
}

function SeatBubble({ bubble, at, shift }: { bubble: Bubble; at: BubbleAt; shift?: number | undefined }) {
  const inner = useRef<HTMLDivElement>(null);
  const life = LIFE[bubble.kind];
  useLayoutEffect(() => {
    const preference = matchMedia("(prefers-reduced-motion: reduce)");
    let animation: Animation | undefined;
    const animate = () => {
      animation?.cancel();
      const element = inner.current;
      if (!element) return;
      // Keep the whole bubble 8 px inside the viewport: a phone's end cell would otherwise push it off the edge.
      element.style.left = "0px";
      const fit = at === "strip" ? besideChat(element) : undefined;
      const box = element.getBoundingClientRect();
      const shiftBy = Math.max(8 - box.left, Math.min(0, (fit?.right ?? innerWidth - 8) - box.right));
      element.style.left = `${shiftBy}px`;
      // The tail still points at the speaker's cell when the bubble has been pushed along.
      const tail = element.querySelector<HTMLElement>(":scope > [aria-hidden]")!;
      tail.style.left = fit ? `clamp(12px, calc(50% + ${fit.cell - box.left - shiftBy - box.width / 2}px), calc(100% - 12px))` : "";
      // Reduced motion: the bubble appears and goes with no movement and no fade.
      if (preference.matches) return;
      animation = element.animate(
        [
          { opacity: 0 },
          { opacity: 1, offset: 0.08 },
          { opacity: 1, offset: 0.8 },
          { opacity: 0 },
        ],
        { duration: life, fill: "forwards" },
      );
      // A repeat restarts the clock: the bubble lives from the newest arrival in its group.
      animation.currentTime = Math.max(0, Date.now() - bubble.at);
    };
    animate();
    preference.addEventListener("change", animate);
    window.addEventListener("resize", animate);
    return () => {
      animation?.cancel();
      preference.removeEventListener("change", animate);
      window.removeEventListener("resize", animate);
    };
  }, [bubble.key, bubble.at, at, life, shift]);
  const testid = bubble.kind === "react" ? "reaction" : bubble.kind === "sound" ? "sound-bubble" : "chat-bubble";
  const big = at === "rail";
  return (
    <div
      data-testid={testid}
      data-seat-bubble={bubble.kind}
      data-emote={bubble.kind === "react" ? bubble.reaction.emote : undefined}
      data-sound={bubble.kind === "sound" ? bubble.line.sound : undefined}
      className={cn("seat-bubble pointer-events-none", PLACE[at])}
    >
      <div
        ref={inner}
        className="relative flex w-max max-w-48 items-center gap-1 rounded-chip bg-glass px-2 py-1 text-sm text-zinc-900 shadow-[var(--shadow-control)] backdrop-blur-md"
      >
        <span aria-hidden="true" className={cn("absolute size-2 rotate-45 bg-inherit", TAIL[at])} />
        {bubble.kind === "react" ? (
          <>
            <Emote emote={bubble.reaction.emote} className={cn("flex items-center justify-center", big ? "size-12 text-4xl" : "size-8 text-2xl")} />
            {bubble.count > 1 ? (
              <span data-testid="reaction-count" className="text-caption font-semibold tabular-nums text-zinc-700">
                ×{bubble.count}
              </span>
            ) : null}
          </>
        ) : bubble.kind === "sound" ? (
          <span className="flex flex-col">
            <span className="flex items-center gap-1 font-medium">
              <Volume2 aria-hidden="true" className="size-4 text-zinc-700" />
              {bubble.line.text.replace(/^🔊\s*/, "")}
            </span>
            <span className="mt-0.5 h-0.5 w-full rounded-full bg-zinc-700/30" />
          </span>
        ) : (
          <span className="line-clamp-2 break-words">{bubble.line.text}</span>
        )}
      </div>
    </div>
  );
}

// The newest live bubble for one seat: a reaction (repeats coalesce as ×n), a sound, or, while this viewer's chat panel is
// closed in a game, a chat line from another seat. A muted seat shows none.
export function SeatBubbles({ by, id, at }: { by: "player" | "seat"; id: string; at: BubbleAt }) {
  const reactions = useGame((s) => s.reactions);
  const chat = useGame((s) => s.chat);
  const code = useGame((s) => s.code);
  const me = useGame((s) => s.seatId);
  const chatClosed = useGame((s) => s.screen === "play" && !s.chatOpen);
  const arrived = useTalk((s) => s.arrived);
  const { muted } = useMutedSeats(code);
  const [, tick] = useState(0);
  const now = Date.now();
  const mine = (x: { seat: string; player: string | null }) => (by === "player" ? x.player : x.seat) === id && !muted.has(x.seat);

  let newest: Bubble | undefined;
  const pick = (b: Bubble) => { if (!newest || b.at >= newest.at) newest = b; };
  const counts = new Map<string, number>();
  for (const reaction of reactions) {
    if (!mine(reaction)) continue;
    const count = (counts.get(reaction.emote) ?? 0) + 1;
    counts.set(reaction.emote, count);
    pick({ kind: "react", key: `r${reaction.emote}`, at: reactArrived.get(reaction) ?? 0, reaction, count });
  }
  for (const line of chat) {
    const t = arrived.get(line.id);
    if (t === undefined || !mine(line)) continue;
    const kind = line.sound ? "sound" : "chat";
    if (kind === "chat" && (!chatClosed || line.seat === me)) continue;
    if (now < t + LIFE[kind]) pick({ kind, key: `l${line.id}`, at: t, line });
  }
  const wakeAt = newest && newest.kind !== "react" ? newest.at + LIFE[newest.kind] : 0;

  // Re-render when the newest line bubble runs out (reactions leave the store on their own).
  useEffect(() => {
    if (!wakeAt) return;
    const timer = setTimeout(() => tick((n) => n + 1), Math.max(16, wakeAt - Date.now() + 16));
    return () => clearTimeout(timer);
  }, [wakeAt]);

  const out = useOutside(at === "strip" && newest ? id : undefined);
  if (!newest) return null;
  const bubble = <SeatBubble key={newest.key} bubble={newest} at={at} shift={out?.left} />;
  // #2173: a scrolling strip clips its cards, so the bubble hangs from a stand-in for the card, outside the scroller.
  return out ? createPortal(
    <div className="seat-bubble-anchor pointer-events-none absolute top-0 h-11" data-tagged={out.tagged || undefined} style={{ left: out.left, width: out.width }}>{bubble}</div>,
    out.strip,
  ) : bubble;
}

// While a strip seat's row scrolls (SeatRail.tsx marks it `data-scroll`): the strip, and the seat's box inside it.
function useOutside(id?: string) {
  const [out, setOut] = useState<{ strip: HTMLElement; left: number; width: number; tagged: boolean }>();
  useLayoutEffect(() => {
    const card = id && document.querySelector<HTMLElement>(`.seat-card[data-testid="seat-${id}"]`);
    if (!card) return;
    const row = card.parentElement!;
    const sync = () => setOut(row.dataset["scroll"] ? { strip: row.parentElement!, left: card.offsetLeft - row.scrollLeft, width: card.offsetWidth, tagged: !!card.querySelector(".seat-public-gains") } : undefined);
    sync();
    const size = new ResizeObserver(sync);
    size.observe(card);
    const change = new MutationObserver(sync);
    change.observe(row, { attributeFilter: ["data-scroll"], childList: true, subtree: true });
    row.addEventListener("scroll", sync, { passive: true });
    return () => {
      size.disconnect();
      change.disconnect();
      row.removeEventListener("scroll", sync);
      setOut(undefined);
    };
  }, [id]);
  return out;
}
