// #3445: a bot's turn ends as its last move lands, so "Bot passed for …" would take that move's line at once, from the tray
// and from screen readers. While another bot is on the move the line before it stays until that bot's own news; when your
// turn comes it stays for the usual pause first. The Game log keeps every line.
import { useEffect, useMemo, useReducer } from "react";
import { useGame, type GameLogLine } from "@/lib/game/store";

export function useBotNews(log: GameLogLine[]): GameLogLine[] {
  const ai = useGame((s) => s.mode === "ai");
  const yours = useGame((s) => s.state?.current === s.localId);
  const bots = useGame((s) => s.state?.players.find((p) => p.id === s.state?.current)?.kind === "bot");
  const [tick, redraw] = useReducer((n: number) => n + 1, 0);
  const move = log.at(-2);
  const passed = ai && !!move && !!log.at(-1)?.text.startsWith("Bot passed for ");
  const left = passed && yours ? move.at + 700 - Date.now() : 0;
  useEffect(() => {
    if (left <= 0) return;
    const t = setTimeout(redraw, left);
    return () => clearTimeout(t);
  }, [left, tick]);
  const held = passed && (bots || left > 0);
  // The same array until something changes: the Announcer compares it.
  return useMemo(() => (held ? log.slice(0, -1) : log), [held, log]);
}
