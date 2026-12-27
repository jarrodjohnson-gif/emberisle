// #3346: a player leaves mid-game, comes back, or a bot takes their seat: one line in the turn moment's place, in a bot
// line's chrome. The host's own words went to the log, behind the closed chat. The facts are the host's `seats` (away) and
// `state` (a player who is now a bot). Only a change this page saw is news: a first load or a rejoin is told nothing, and
// the chip then counts nothing down, because the host does not say when the seat was left.
// The roll moment and "Your turn" have the centre first, and a line that waited says the seconds left when it shows. A bot's
// line gives way to this one (TurnMoment.tsx). Screen readers hear each line as it happens, once, from Announcer.tsx.
import { useEffect, useState } from "react";
import { useMomentUp } from "@/components/game/Dice";
import { SeatDot } from "@/components/game/SeatDot";
import { useSeatNews } from "@/components/game/seat-away";
import { useStage } from "@/components/game/stage";
import { useGame } from "@/lib/game/store";

// The host's GRACE_MS (server/host.mjs): a bot plays a seat left this long.
export const BOT_AFTER_MS = 90_000;
// Up long enough to read two short sentences.
const NEWS_MS = 4000;

type News = { id: number; pid: string; kind: "left" | "back" | "bot"; name: string };

const left = (pid: string) => Math.max(0, Math.ceil(((useSeatNews.getState().botAt[pid] ?? 0) - Date.now()) / 1000));
const words = ({ kind, name, pid }: News) =>
  kind === "left" ? `${name} left. A bot plays their seat in ${left(pid)} s.` : kind === "back" ? `${name} is back` : `A bot now plays for ${name}`;

let ids = 0;

// The lines waiting for the centre, first in front.
function useNews() {
  const [news, setNews] = useState<News[]>([]);
  useEffect(() => {
    useSeatNews.setState({ said: "", botAt: {} });
    const stop = useGame.subscribe((s, was) => {
      if (s.seats === was.seats && s.state === was.state && s.resync === was.resync) return;
      const over = s.state?.phase === "over";
      // Another table or game, or a welcome until its first state: a new start, with nothing to tell. A watcher is sent no
      // seed, so a rematch is also the first state after a game that was over.
      if (s.mode !== "online" || s.resync || was.resync || !s.state || s.state.seed !== was.state?.seed || (was.state?.phase === "over" && !over)) {
        useSeatNews.setState({ said: "", botAt: {} });
        return setNews([]);
      }
      if (over) {
        // No line shows after the win, so from the first seat that changes the log reads the host's own words again.
        useSeatNews.setState(s.seats === was.seats ? { botAt: {} } : { botAt: {}, said: null });
        return setNews([]);
      }
      const botAt = { ...useSeatNews.getState().botAt };
      const fresh: News[] = [];
      const tell = (pid: string, kind: News["kind"], name: string) => fresh.push({ id: ++ids, pid, kind, name });
      if (s.seats !== was.seats)
        for (const seat of s.seats) {
          const pid = seat.player;
          const old = was.seats.find((x) => x.id === seat.id && x.player === pid);
          if (!pid || pid === s.localId || !old || !seat.away === !old.away) continue;
          if (seat.away) botAt[pid] = Date.now() + BOT_AFTER_MS;
          else delete botAt[pid];
          tell(pid, seat.away ? "left" : "back", seat.name);
        }
      if (s.state !== was.state)
        for (const p of s.state.players) {
          if (p.kind !== "bot" || was.state.players.find((x) => x.id === p.id)?.kind !== "human") continue;
          delete botAt[p.id];
          tell(p.id, "bot", p.name.replace(/ \(bot\)$/, ""));
        }
      if (!fresh.length) return;
      useSeatNews.setState({ botAt });
      // With the chat open, its log reads the host's own line instead.
      useSeatNews.setState({ said: s.chatOpen ? "" : fresh.map((n) => words(n).replace(/\.?$/, ".")).join(" ") });
      // A seat's newer line replaces its older one, on screen or waiting.
      setNews((now) => [...now.filter((n) => !fresh.some((f) => f.pid === n.pid)), ...fresh]);
    });
    return () => {
      stop();
      useSeatNews.setState({ said: null, botAt: {} });
    };
  }, []);
  return [news, setNews] as const;
}

export function SeatNews() {
  const [news, setNews] = useNews();
  const free = useMomentUp((s) => !s.up && !s.turn);
  const players = useGame((s) => s.state?.players);
  const line = free ? news[0] : undefined;
  const id = line?.id;
  const stage = useStage<HTMLParagraphElement>(id);
  useEffect(() => {
    if (!id) return;
    useMomentUp.setState({ news: true });
    const t = setTimeout(() => setNews((now) => now.filter((n) => n.id !== id)), NEWS_MS);
    return () => {
      clearTimeout(t);
      useMomentUp.setState({ news: false });
    };
  }, [id, setNews]);
  const player = players?.find((p) => p.id === line?.pid);
  if (!line || !player) return null;
  return (
    <div
      aria-hidden="true"
      className="bot-hole pointer-events-none absolute z-30 flex items-center justify-center"
      style={{ top: "var(--hole-top, 0px)", right: "var(--hole-right, 0px)", bottom: "var(--hole-bottom, 0px)", left: "var(--hole-left, 0px)" }}
    >
      <p key={line.id} ref={stage} data-testid="seat-news" className="bot-stamp seat-news flex items-center gap-2">
        <SeatDot color={player.color} className="bot-stamp-dot" />
        <Words news={line} />
      </p>
    </div>
  );
}

// Said once: the chip keeps the count, so the seconds here do not tick.
function Words({ news }: { news: News }) {
  const [text] = useState(() => words(news));
  return <span>{text}</span>;
}

// The seconds until a bot takes the seat, on its chip.
export function AwayCount({ pid }: { pid: string }) {
  const at = useSeatNews((s) => s.botAt[pid]);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!at) return;
    let t: ReturnType<typeof setTimeout>;
    const next = () => {
      const ms = at - Date.now();
      // Just past the second, so the count never shows one twice.
      if (ms > 0) t = setTimeout(() => (tick((n) => n + 1), next()), (ms % 1000) + 5);
    };
    next();
    return () => clearTimeout(t);
  }, [at]);
  return at ? <span data-testid="away-count" aria-hidden="true" className="away-count ml-0.5 shrink-0 text-caption tabular-nums">{left(pid)} s</span> : null;
}
