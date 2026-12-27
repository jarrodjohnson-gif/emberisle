// Owner card 2026-12-01 ("Which look should the space above the controls use?", B online, A with bots; issue #2018): on a
// sideways phone tall enough to leave room over the control column (the iPhone Duo's inner screen), that room shows the game.
// With bots or pass and play it is this log card: the newest lines at the foot, the oldest fading out at the top, and See all
// for the full log sheet (GameLog.tsx). Online it is the table chat instead (Chat.tsx, GapChat). Hud.tsx mounts it only when the
// room is tall enough (GapRoom). Its own chunk (chunks.ts), so the first load stays as it was.
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useMomentUp } from "@/components/game/Dice";
import { GameLog, online } from "@/components/game/chunks";
import { turnsOf } from "@/components/game/log-turns";
import { SeatDot } from "@/components/game/SeatDot";
import { useGame } from "@/lib/game/store";
import { LazyBoundary } from "@/lib/lazy";

// The newest turns, in the log sheet's own shape (a seat's name with its roll, then what happened); the card shows what fits.
const TURNS = 3;
// The table chat, from the online chunk the table already loaded (Chat.tsx).
const GapChat = online.pick((m) => m.GapChat);

export function GapLog() {
  const now = useGame((s) => s.gameLog);
  // #3234: a roll whose dice are still in the air is not told here yet.
  const log = useMomentUp((s) => s.before)?.gameLog ?? now;
  const [open, setOpen] = useState<HTMLElement | null>(null);
  const players = useGame((s) => s.state?.players);
  const turns = turnsOf(log).slice(0, TURNS).reverse();
  return (
    <section aria-label="Game log" data-testid="gap-log" className="gap-card">
      {/* #2929: See all and its margins are in px (44 px at every text size). In rem it was 88 px at 200% text and left the lines 24 px. */}
      <div className="flex shrink-0 items-center justify-between">
        <h2 className="text-caption font-semibold text-muted">Game log</h2>
        <Button variant="ghost" size="sm" data-testid="gap-log-all" className="-mr-[8px] h-[44px] min-w-[44px] px-[8px] text-caption" onClick={(e) => setOpen(e.currentTarget)}>
          See all
        </Button>
      </div>
      <ol className="gap-lines" aria-label="Newest turns, newest last">
        {turns.map((t, i) => (
          <li key={i}>
            {t.name ? (
              <div className="flex items-center gap-1.5 font-semibold text-fg">
                <SeatDot color={players?.find((p) => p.name === t.name)?.color ?? "transparent"} className="size-2.5" />
                {t.name}
                {t.sum ? <span aria-label={`rolled ${t.sum}`} className={`ml-auto tabular-nums ${t.sum === 6 || t.sum === 8 ? "text-danger" : ""}`}>{t.sum}</span> : null}
              </div>
            ) : null}
            {t.lines.map((line, j) => <p key={j} className="text-zinc-700">{line}</p>)}
          </li>
        ))}
      </ol>
      {open ? (
        <LazyBoundary failed={null}>
          <GameLog opener={open} onClose={() => setOpen(null)} />
        </LazyBoundary>
      ) : null}
    </section>
  );
}

// The room over the column (Hud.tsx mounts it in the column): it takes what the column leaves, and when that is at least
// ROOM_MIN tall (the Duo's inner screen; a phone's column leaves next to none) shows the chat online, while its dock is shut so
// the page never has two chat inputs, and the log card otherwise. Measured, so a short phone mounts neither.
const ROOM_MIN = 140;
export function GapRoom() {
  const online = useGame((s) => s.mode === "online");
  const chatOpen = useGame((s) => s.chatOpen);
  const ref = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState(false);
  useEffect(() => {
    const el = ref.current!;
    const observer = new ResizeObserver(() => setTall(el.clientHeight >= ROOM_MIN));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={ref} data-testid="hud-above" className="hud-above">
      {tall && !(online && chatOpen) ? online ? <LazyBoundary failed={null}><GapChat /></LazyBoundary> : <GapLog /> : null}
    </div>
  );
}
