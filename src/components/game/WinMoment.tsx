// #541: the win, staged before the results (WinScreen.tsx) in the room the tray leaves. Three beats of 600 ms or less: the goods
// the winner gathered count up; the winner's buildings are ringed and their award markers flip on; "<name> wins" rises in.
// Law 11 (motion under 320 ms) is relaxed for this one moment (owner, 2026-12-27). A tap, Enter, Space or Escape goes
// straight to the results. Under reduced motion all of it is there at once, still, for the same 2 s.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { RESOURCE_ICON, RESOURCE_PAINT } from "@/components/game/Hand";
import { SeatDot } from "@/components/game/SeatDot";
import { teamOf, totalVP, winLine } from "@/lib/game/rules";
import { useGame } from "@/lib/game/store";
import { RESOURCES } from "@/lib/game/types";
import "./win-moment.css";

const BEAT_MS = 600;
const COUNT_MS = 400;
const END_MS = 2000;
// The banner stays up this long however late it came.
const READ_MS = 500;
// A side inset this wide, with no tray under the island, is the sideways column.
const COLUMN_PX = 200;
const TRAY_PX = 60;

type Box = { left: number; right: number; top: number; bottom: number };
type Isle = { cueBoxes: (ids: readonly string[]) => Box[]; flipAwards: (delay: number) => void };
const isleOf = () => (window as unknown as { __isle?: Isle }).__isle;

export function WinMoment({ onDone }: { onDone: () => void }) {
  const state = useGame((s) => s.state)!;
  const winner = state.players.find((p) => p.id === state.winner)!;
  // The winner alone, or with a partner in a game of pairs: their goods, buildings and points count together.
  const team = teamOf(state, winner.id).map((id) => state.players.find((p) => p.id === id)!);
  const line = team[1] ? winLine(state).replaceAll(" (bot)", "") : winLine(state);
  const [calm] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [beat, setBeat] = useState(calm ? 3 : 1);
  const [count, setCount] = useState(calm ? 1 : 0);
  const root = useRef<HTMLButtonElement>(null);
  const name = useRef<HTMLSpanElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  const start = useRef(performance.now());

  useEffect(() => {
    root.current!.focus({ preventScroll: true });
    let raf = 0;
    if (!calm) {
      isleOf()?.flipAwards(BEAT_MS);
      const step = () => {
        const u = Math.min(1, (performance.now() - start.current) / COUNT_MS);
        setCount(u);
        if (u < 1) raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    }
    // A held key's repeats are the press that won the game, not a skip.
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || !["Enter", " ", "Escape", "Tab"].includes(e.key)) return;
      e.preventDefault();
      done.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKey);
      // A skip leaves the markers whole at once, not turning up behind the results.
      if (!calm) isleOf()?.flipAwards(-BEAT_MS);
    };
  }, [calm]);

  // Each beat sets the next one's timer, against the start: a slow frame neither adds up nor skips the banner.
  useEffect(() => {
    const left = start.current + (beat < 3 ? BEAT_MS * beat : END_MS) - performance.now();
    const timer = setTimeout(() => (beat < 3 ? setBeat(beat + 1) : done.current()), Math.max(left, beat < 3 ? 0 : READ_MS));
    return () => clearTimeout(timer);
  }, [beat]);

  // The dock's side and the rings follow the island: the camera may still be gliding to the hole the last move left.
  useLayoutEffect(() => {
    let raf = 0;
    const place = () => {
      const el = root.current!;
      const css = getComputedStyle(el);
      const hole = (k: string) => parseFloat(css.getPropertyValue(`--hole-${k}`)) || 0;
      const side = hole("bottom") > TRAY_PX ? "" : hole("right") > COLUMN_PX ? "right" : hole("left") > COLUMN_PX ? "left" : "";
      if (el.dataset["side"] !== side) el.dataset["side"] = side;
      const own = el.getBoundingClientRect();
      for (const ring of el.querySelectorAll<HTMLElement>("[data-at]")) {
        const b = isleOf()?.cueBoxes([ring.dataset["at"]!])[0];
        const [x, y] = b ? [(b.left + b.right) / 2 - own.left, (b.top + b.bottom) / 2 - own.top] : [-1, -1];
        // A piece panned under the HUD gets no ring.
        const seen = x > hole("left") && x < own.width - hole("right") && y > hole("top") && y < own.height - hole("bottom");
        ring.style.visibility = seen ? "" : "hidden";
        if (!b || !seen) continue;
        const d = Math.max(b.right - b.left, b.bottom - b.top) * 0.9;
        ring.style.width = ring.style.height = `${d}px`;
        ring.style.transform = `translate(${x - d / 2}px, ${y - d / 2}px)`;
      }
      raf = requestAnimationFrame(place);
    };
    place();
    return () => cancelAnimationFrame(raf);
  }, [beat]);

  // One line where the name allows it: down to half size, then it wraps.
  useLayoutEffect(() => {
    const el = name.current;
    if (!el) return;
    el.style.whiteSpace = "nowrap";
    const fit = el.clientWidth / el.scrollWidth;
    if (fit < 1) el.style.fontSize = `${Math.max(28, Math.floor(56 * fit))}px`;
    if (el.scrollWidth > el.clientWidth) el.style.whiteSpace = "";
  }, [beat]);

  const points = `${state.winReason?.points ?? totalVP(state, winner.id)} points`;
  const dots = (size: string) => team.map((p) => <SeatDot key={p.id} color={p.color} className={size} />);
  return (
    <button ref={root} type="button" data-testid="win-moment" data-press="none" data-beat={beat} className="win-moment" aria-label={`${line}, ${points}. Tap for scores`} onClick={onDone}>
      {beat > 1
        ? state.vertices.map((v) => {
            const owner = team.find((p) => p.id === v.building?.playerId);
            return owner ? <span key={v.id} data-testid="win-ring" data-at={v.id} className="win-moment-ring" style={{ borderColor: owner.color }} /> : null;
          })
        : null}
      <span className="win-moment-dock">
        {beat < 3 ? (
          winner.tally ? (
            <span data-testid="win-tally" className="win-moment-tally">
              {dots("mx-1 size-[14px]")}
              {RESOURCES.map((r) => {
                const Icon = RESOURCE_ICON[r];
                return (
                  <span key={r} className={`win-moment-good ${RESOURCE_PAINT[r]}`}>
                    <Icon aria-hidden />
                    {Math.round(team.reduce((n, p) => n + (p.tally?.earned[r] ?? 0), 0) * count)}
                  </span>
                );
              })}
            </span>
          ) : null
        ) : (
          // #3116: the button's name is these words in this order. The spaces are not drawn: without them the words run together as text.
          <span data-testid="win-banner" className="win-moment-card">
            <span ref={name} className="win-moment-name">{line}</span>{" "}
            <span className="win-moment-line">
              {dots("size-3")}
              {points}
            </span>{" "}
            <span className="win-moment-hint">Tap for scores</span>
          </span>
        )}
      </span>
    </button>
  );
}
