// #3238: a bot's two-word reaction ("Nice spot.", "Ouch.") in a small white bubble at its own seat: under its cell on the
// seat strip, beside its card on the desktop rail. bot-reactions.ts picks the line from two settled states. This only shows
// it, for 1.5 s (styles.css, .bot-react: 200 ms in, 200 ms out; steady under reduced motion).
// One bubble at a time, at most one in any turn, and none while a sheet is open, the page is hidden, or there is no clear
// room at the seat: the bubble never sits on the island, the turn tray or another control. It listens to the store and
// never writes to it, so no move, timer or log line waits for it. It takes no pointer events and no focus, and screen
// readers skip it: the game log already says what happened.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SeatDot } from "@/components/game/SeatDot";
import { botReaction, type BotReaction as Line } from "@/lib/game/bot-reactions";
import { useGame } from "@/lib/game/store";

export const REACT_MS = 1500;
const GAP = 16;
const EDGE = 8;

type Box = { left: number; right: number; top: number; bottom: number };
const isleOf = () => (window as unknown as { __isle?: { cueBoxes: (targets: readonly string[]) => Box[] } }).__isle;
const meet = (a: Box, b: Box, gap = 0) => a.left < b.right + gap && b.left < a.right + gap && a.top < b.bottom + gap && b.top < a.bottom + gap;
const sheetUp = () => {
  const s = useGame.getState();
  return !!(s.howTo || s.costs || s.tradeOpen || s.menuFor || document.querySelector('[role="dialog"], [role="alertdialog"]'));
};

// Where the bubble goes for this seat, or null when the seat is out of view. The strip's cell has it centred 16 px
// underneath (where a seat's chat bubble hangs), or 8 px when that is all the room there is, slid along under the cell to
// clear whatever is in the way. The rail's card has it 8 px to the right, over the sea. Where none of those is clear of the
// island, the docks' buttons, the tray, the log, the other seats and the Table menu (a sideways phone, the seats over the column, a small
// window), it sits on its own seat for its 1.5 s, and still never on the island or the tray.
type Spot = { left: number; top: number; on?: HTMLElement; width?: number; height?: number };
function place(seat: string, w: number, h: number, fits: (width: number, height: number) => boolean): Spot | null {
  const card = [...document.querySelectorAll<HTMLElement>(`[data-testid="seat-${seat}"], [data-testid="rail-${seat}"]`)].find((el) => el.getClientRects().length);
  if (!card) return null;
  const at = card.getBoundingClientRect();
  const rail = card.dataset["testid"]!.startsWith("rail");
  // A strip that scrolls (large text, six seats) can have this seat out of view: then nothing shows.
  const view = card.closest('[data-testid="seat-strip"]')?.getBoundingClientRect();
  const mid = at.left + at.width / 2;
  if (view && (mid < view.left || mid > view.right)) return null;
  const state = useGame.getState().state;
  const land = isleOf()?.cueBoxes(state?.hexes.map((hex) => hex.id) ?? []) ?? [];
  const boxes = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => !el.contains(card) && !card.contains(el) && el.getClientRects().length).map((el) => el.getBoundingClientRect());
  // The bot, turn and roll lines (`…-moment`), the line about a seat that left, the first-game tip and both banners are among them.
  const fixed = boxes("[data-hud-stack], .hud-utilities > *, [aria-label='Table menu'], [data-testid='gap-log'], [data-dock-inspection], [data-testid$='-moment'], [data-testid='seat-news'], [data-testid='first-game-coach'], [data-testid$='banner']");
  const seats = boxes(".seat-card, .seat-bubble > *");
  const inside = (left: number) => Math.max(EDGE, Math.min(left, innerWidth - EDGE - w));
  const free = (left: number, top: number, gap: number) => {
    const box = { left, top, right: left + w, bottom: top + h };
    return box.left >= EDGE && box.right <= innerWidth - EDGE && box.bottom <= innerHeight - EDGE && !land.some((hex) => meet(box, hex)) && !fixed.some((o) => meet(box, o, 4)) && !seats.some((o) => meet(box, o, gap));
  };
  // Centred under its seat, then further along under the strip, 8 px at a time to either side, while 16 px of it is still
  // under its own seat.
  const slid: number[] = [];
  for (let d = 0; d <= (w + at.width) / 2 - GAP; d += EDGE) slid.push(mid - w / 2 - d, mid - w / 2 + d);
  const tries: [number, number][] = rail
    ? [[at.right + EDGE, at.top + (at.height - h) / 2]]
    : [GAP, EDGE].flatMap((gap) => slid.map((left): [number, number] => [inside(left), at.bottom + gap]));
  for (const [left, top] of tries) if (free(left, top, 4)) return { left, top };
  // On its own seat, exactly the seat's size, so it stands in for the seat, whose own words step aside for the 1.5 s
  // (styles.css, [data-reacting]). There the line keeps its dot and may take two rows, as a seat's name and points do. A
  // line whose words do not fit the seat (four seats across a 320 px phone) does not show at all.
  w = at.width;
  h = at.height;
  return fits(w, h) && free(at.left, at.top, 0) ? { left: at.left, top: at.top, on: card, width: w, height: h } : null;
}

export function BotReaction() {
  const [line, setLine] = useState<(Line & { key: number }) | null>(null);
  const [spot, setSpot] = useState<Spot | null>(null);
  const bubble = useRef<HTMLParagraphElement>(null);
  const down = useRef(() => {});
  const color = useGame((s) => s.state?.players.find((p) => p.id === line?.seat)?.color);

  useEffect(() => {
    let turn = "";
    let up = false;
    let n = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clear = () => {
      clearTimeout(timer);
      up = false;
      setLine(null);
      setSpot(null);
    };
    down.current = clear;
    const stop = useGame.subscribe((s, prev) => {
      if (s.state === prev.state || !s.state || s.screen !== "play") return;
      const next = botReaction(prev.state, s.state);
      const now = `${s.state.seed}|${s.state.turn}|${s.state.current}`;
      if (!next || up || turn === now || document.visibilityState === "hidden" || sheetUp()) return;
      turn = now;
      up = true;
      setSpot(null);
      setLine({ ...next, key: ++n });
      timer = setTimeout(clear, REACT_MS);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, []);

  // Measured before paint, and again when the window changes: a bubble with no clear room is never painted.
  useLayoutEffect(() => {
    if (!line) return;
    const fit = () => {
      const el = bubble.current;
      if (!el) return;
      // Measured as it would be drawn: on its own under a seat, or at the seat's size standing in for it (styles.css,
      // [data-on-seat]). The shape it ends in is set here, not by React, so a second measure starts from a known one.
      const shape = (w?: number, h?: number) => {
        el.toggleAttribute("data-on-seat", !!w);
        el.style.width = w ? `${w}px` : "";
        el.style.height = h ? `${h}px` : "";
      };
      shape();
      const next = place(line.seat, el.offsetWidth, el.offsetHeight, (w, h) => {
        shape(w, h);
        return el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight;
      });
      shape(next?.width, next?.height);
      setSpot((was) => (was && next && was.left === next.left && was.top === next.top && was.on === next.on ? was : next));
    };
    fit();
    window.addEventListener("resize", fit);
    // A sheet that opens over the bubble takes it down within a frame, whichever sheet it is.
    // It also moves clear of a line that comes up after it (a bot's centre line, a banner): measured again every tenth frame.
    let frames = 0;
    let frame = requestAnimationFrame(function watch() {
      if (sheetUp()) return down.current();
      if (++frames % 10 === 0) fit();
      frame = requestAnimationFrame(watch);
    });
    return () => {
      window.removeEventListener("resize", fit);
      cancelAnimationFrame(frame);
    };
  }, [line]);

  const on = spot?.on;
  useLayoutEffect(() => {
    if (!on) return;
    on.dataset["reacting"] = "";
    return () => void delete on.dataset["reacting"];
  }, [on]);

  // Listening, with nothing to say: an empty mark, so a proof can tell the listener is up before it makes a move.
  if (!line || !color) return <span hidden data-testid="bot-react-idle" />;
  return (
    <p
      key={line.key}
      ref={bubble}
      aria-hidden="true"
      data-testid="bot-react"
      data-seat={line.seat}
      data-kind={line.kind}
      className="bot-react"
      style={spot ? { left: spot.left, top: spot.top } : { left: 0, top: 0, visibility: "hidden" }}
    >
      <SeatDot color={color} className="size-2.5" />
      {line.text}
    </p>
  );
}
