import { type CSSProperties, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useGame } from "@/lib/game/store";
import { play } from "@/lib/sound";
import { cn } from "@/lib/utils";

import { chunk, LazyBoundary } from "@/lib/lazy";
const TurnExtensionVote = chunk(() => import("./TurnExtensionVote")).pick((m) => m.TurnExtensionVote);
const extensionVote = (tray = false) => <LazyBoundary failed={null}><TurnExtensionVote tray={tray} /></LazyBoundary>;

// The chip shows only in the last SHOW_MS of the host's window and turns to the accent in the last URGENT_MS (#345).
const SHOW_MS = 30_000;
const URGENT_MS = 10_000;

const clock = (secs: number) => `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;

// The host's turn timer (#344) counted down for the seat it waits on. Online only: practice and hotseat have no timer.
// The number ticks silently; screen readers hear one polite line when the window reaches its last ten seconds.
export function TurnCountdown({ header, tray }: { header?: HTMLElement | null; tray?: boolean }) {
  const timer = useGame((s) => s.turnTimer);
  const state = useGame((s) => s.state);
  const mode = useGame((s) => s.mode);
  const localId = useGame((s) => s.localId);
  const [secs, setSecs] = useState<number | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const at = timer?.at ?? null;
  const player = state?.players.find((p) => p.id === timer?.player);
  const who = !player ? null : player.id === localId ? "You" : player.name;
  const deadline = timer?.deadline ?? null;
  // The number and the cues run off the best clock estimate, which a late push cannot spoil (#1664). It only ever grows within a
  // connection, so a better one moves the count down a little, never up; the chip keeps `at` as its key so it never remounts.
  const skew = useGame((s) => s.clockSkew);
  const diff = (deadline ?? 0) - skew;
  const cueAt = Number.isFinite(diff) ? diff : null;

  useEffect(() => setSaid(null), [at]);
  useEffect(() => {
    if (at === null || cueAt === null) return setSecs(null);
    const tick = () => setSecs(Math.max(0, Math.ceil((cueAt - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [at, cueAt]);

  // #661: only the seat the timer waits on hears it, online. A tick as the count reaches each of 5..1 and a knock at 0, once per
  // value. The cues are timed from the deadline itself, not from the 250 ms read-out above: the host moves the turn on at the
  // deadline, and a read-out could miss the 0. A new `at` (or the turn ending early) clears them. A page that arrives inside
  // the last 5 s ticks for the value it lands on, then goes on from there; it never replays the earlier ones.
  const spectator = useGame((s) => s.spectator);
  const mine = mode === "online" && !spectator && timer?.player === localId;
  // The window the HUD holds now, read by the cleanup below after the render that replaced the old one.
  // The deadline whose knock has played. A resend of the same window brings a new `at` (the skew wobbles), but never a second knock.
  const knockedFor = useRef<number | null>(null);
  // The deadline and the lowest count already ticked for it. A re-arm (the clock estimate improved) clears the pending timers, so
  // a count counts as heard only once it has played, never because it was armed.
  const ticked = useRef<[number, number]>([0, 6]);
  useEffect(() => {
    if (!mine || deadline === null || cueAt === null || mode !== "online" || !state || state.phase === "over") return;
    const tick = (n: number) => {
      const cur = useGame.getState();
      if (cur.mode !== "online" || cur.state?.phase === "over") return;
      const t = ticked.current[0] === deadline ? ticked.current : (ticked.current = [deadline, 6]);
      if (n < t[1]) play("timer_tick", 0.5), (t[1] = n);
    };
    const knock = () => {
      const cur = useGame.getState();
      if (cur.mode !== "online" || cur.state?.phase === "over") return;
      if (knockedFor.current !== deadline) play("timer_final", 0.8);
      knockedFor.current = deadline;
    };
    const left = cueAt - Date.now();
    if (!Number.isFinite(left) || left > 2_147_483_647) return;
    if (left <= 0) return void (left > -1000 && knock());
    if (knockedFor.current === deadline) return;
    // The value the count is on now. A page that lands inside the last 5 s ticks for it, then carries on from there. A re-arm for
    // the same deadline only plays a count that has not played yet.
    const now = Math.ceil(left / 1000);
    if (now <= 5) tick(now);
    const ids = [setTimeout(knock, left)];
    for (let k = Math.min(now, 6) - 1; k >= 1; k--) ids.push(setTimeout(() => tick(k), left - k * 1000));
    return () => {
      ids.forEach(clearTimeout);
      const cur = useGame.getState();
      if (cur.mode !== "online" || cur.state?.phase === "over") return;
      // The host moves the turn on at the deadline, so the next window can arrive before this knock fires, a long way before
      // it when this tab's clock estimate ran late. The window that replaced this one says on the host's own clock whether the
      // deadline had passed when it was sent; that, or being within 400 ms of it here, plays the knock. A turn that ends with
      // time to spare plays nothing, and a deadline that moved later is a new window, not this one's knock.
      const next = cur.turnTimer;
      if (cueAt - Date.now() < 400 || (next && next.deadline !== deadline && next.host >= deadline - 400)) knock();
    };
  }, [mine, cueAt, deadline, mode, state?.phase]);

  const left = secs === null ? null : secs * 1000;
  const urgent = left !== null && left <= URGENT_MS;
  useEffect(() => {
    if (urgent && who && secs && !said) setSaid(`${secs} seconds left for ${who === "You" ? "you" : who}`);
  }, [urgent, who, secs, said]);

  if (mode !== "online" || !state || state.phase === "over") return null;
  const visible = left !== null && left <= SHOW_MS && who;
  // Keep one cue owner mounted while its DOM moves between the desktop header and the phone stack.
  const content = (
    <>
      <div className="flex flex-wrap items-center gap-1">
      {visible ? <p
        key={at}
        data-testid="turn-countdown"
        data-player={player!.id}
        data-seconds={secs}
        // #3149: with the system's forced colours on, --seat draws the seat's colour as a dot (high-contrast.css).
        style={urgent ? undefined : { borderLeftColor: player!.color, "--seat": player!.color } as CSSProperties}
        className={cn(
          "shrink-0 animate-[turn-fade_200ms_ease-out] rounded-[16px] border bg-glass px-3 py-2 text-sm font-medium tabular-nums text-zinc-900 backdrop-blur-md",
          urgent ? "border-accent bg-linear-to-r from-accent/20 to-accent/20" : "border-white/50 border-l-4",
        )}
      >
        <span data-clock-name>{who}: </span>{clock(secs!)}
      </p> : null}
      {extensionVote(tray)}
      </div>
      {visible ? <p aria-live="polite" className="sr-only" data-testid="turn-countdown-live">
        {said}
      </p> : null}
    </>
  );
  return header ? createPortal(content, header) : content;
}
