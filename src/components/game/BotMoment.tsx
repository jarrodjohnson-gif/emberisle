// #721 (#608): a bot's line in the middle of the island ("Mira lays a path"), one at a time. docs/design/bot-action-moments.md,
// "Centre ownership and timing". #720's feed (bot-moments.ts) captures, bot-moment-queue.ts paces and caps, and this shows the
// queue's one line on screen. It sits in the turn moment's place and chrome (stage.ts), takes no pointer events, never takes
// focus, and is hidden from screen readers: the game log stays the one record of the move.
// The centre goes, in order, to the roll moment, the person's turn stamp, their setup prompt and a gain on their hand
// (centreHolder). The bot line has it only when none of those does: it reads the same flags, never a free-looking slot.
// A hide, a leave or the end of the game clears everything; the next deal or welcome starts a new epoch.
// Reduced motion keeps the 1250 ms but shows the line steady, with no fade (styles.css, .bot-stamp).
// #723: the board cue under a line's targets (bot-cues.ts) lasts exactly as long as the line, and the line moves clear of its
// targets on screen (stage.ts). Lines are silent: the store's
// state sounds still play each move as it lands, in practice and online.
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { SeatDot } from "@/components/game/SeatDot";
import { useMomentUp } from "@/components/game/Dice";
import { useStage } from "@/components/game/stage";
import { listenBotMoments } from "@/lib/game/bot-moments";
import { centreHolder, createBotMomentQueue, LINE_MS, overflowText, type BotLineView } from "@/lib/game/bot-moment-queue";
import { commitTap, useGame } from "@/lib/game/store";
import { RESOURCES } from "@/lib/game/types";

// The hand's gain cue: Hand.tsx holds +N on the card for 2500 ms and fades it over 500 ms.
const GAIN_MS = 3000;

// True for GAIN_MS after this seat's hand grows: the same count change that lights a card's +N (Hand.tsx useResourceFlashes).
// A change of seat or a new welcome is a new baseline, not a gain.
function useGainUp() {
  const before = useMomentUp((s) => s.before);
  const hand = useGame((now) => {
    const s = before ?? now;
    const me = s.state?.players.find((p) => p.id === (s.mode === "hotseat" ? s.state?.current : s.localId));
    return me?.resources ? `${me.id}|${s.synced}|${RESOURCES.reduce((n, r) => n + me.resources[r], 0)}` : "";
  });
  const [last, setLast] = useState(hand);
  const [until, setUntil] = useState(0);
  if (last !== hand) {
    const [id, synced, n] = last.split("|");
    const [id2, synced2, n2] = hand.split("|");
    setLast(hand);
    if (id && id === id2 && synced === synced2 && Number(n2) > Number(n)) setUntil(performance.now() + GAIN_MS);
  }
  useEffect(() => {
    if (!until) return;
    const t = setTimeout(() => setUntil(0), Math.max(0, until - performance.now()));
    return () => clearTimeout(t);
  }, [until]);
  return until > 0;
}

type Box = { left: number; right: number; top: number; bottom: number };
// The board renderer (IslandCanvas.tsx puts it on the window), when there is one: its cue layer and its targets' screen boxes.
const isleOf = () =>
  (window as unknown as { __isle?: { cueTargets: (epoch: number, actor: string, targets: readonly string[], until: number) => number; cueBoxes: (targets: readonly string[]) => Box[] } }).__isle;

// #723: a line whose box at top `at` comes within 8 px of its targets' boxes on screen goes 12 px above the topmost target, or
// 12 px below the lowest when that is not free (useStage's bands: inside the hole, clear of the HUD). Neither free: it stays.
const clearOf = (targets: readonly string[]) => (at: number, line: DOMRect, fits: (top: number) => boolean): [number, string] | void => {
  const boxes = isleOf()?.cueBoxes(targets) ?? [];
  if (!boxes.some((r) => r.left - 8 < line.right && r.right + 8 > line.left && r.top - 8 < at + line.height && r.bottom + 8 > at)) return;
  const above = Math.min(...boxes.map((r) => r.top)) - 12 - line.height;
  const below = Math.max(...boxes.map((r) => r.bottom)) + 12;
  if (fits(above)) return [above, "above"];
  if (fits(below)) return [below, "below"];
};

export function BotMoment() {
  const [view, setView] = useState<BotLineView>({ shown: null, waiting: [] });
  const queue = useMemo(() => createBotMomentQueue(setView), []);
  const roll = useMomentUp((s) => s.up);
  const turn = useMomentUp((s) => !!(s.turn || s.news));
  const setup = useGame((s) => {
    const st = s.state;
    return !!st && !s.spectator && st.phase.startsWith("setup") && st.current === (s.mode === "hotseat" ? st.current : s.localId);
  });
  const over = useGame((s) => s.state?.phase === "over");
  const gain = useGainUp();
  const players = useGame((s) => s.state?.players);

  useEffect(() => {
    const { feed, stop } = listenBotMoments(queue.add, commitTap);
    const hide = () => {
      if (document.visibilityState !== "hidden") return;
      feed.reset();
      queue.reset();
    };
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      stop();
      queue.reset();
    };
  }, [queue]);
  // Before paint, so a line never shares a frame with the moment that took the centre.
  useLayoutEffect(() => queue.block(centreHolder({ roll, turn, setup, gain, bot: true }) !== "bot"), [queue, roll, turn, setup, gain]);
  useLayoutEffect(() => { if (over) queue.reset(); }, [queue, over]);
  // #723: the board cue (#722) lives exactly as long as the line on screen, and goes with it however it ends.
  const shown = view.shown;
  useLayoutEffect(() => {
    const isle = isleOf();
    if (!shown) return;
    const { epoch, actor, targets } = shown.line;
    isle?.cueTargets(epoch, actor, targets, shown.at + LINE_MS);
    return () => void isle?.cueTargets(epoch, "", [], 0);
  }, [shown]);

  const line = shown?.line;
  const stage = useStage<HTMLParagraphElement>(line?.id, clearOf(line?.targets ?? []));
  const player = players?.find((p) => p.id === line?.actor);
  if (!line || !player) return null;
  const name = player.name.replace(/ \(bot\)$/i, "");
  return (
    <div
      aria-hidden="true"
      className="bot-hole pointer-events-none absolute z-30 flex items-center justify-center"
      style={{ top: "var(--hole-top, 0px)", right: "var(--hole-right, 0px)", bottom: "var(--hole-bottom, 0px)", left: "var(--hole-left, 0px)" }}
    >
      <p key={line.id} ref={stage} data-testid="bot-moment" data-line={line.id} className="bot-stamp flex items-center gap-2">
        <SeatDot color={player.color} className="bot-stamp-dot" />
        {line.more === undefined ? line.text : overflowText(name, line.more)}
      </p>
    </div>
  );
}
