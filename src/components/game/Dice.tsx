// #322: the two dice as faces with pips. The whole row is one image to a screen reader, so it hears
// "Rolled 3 and 4, 7" once instead of three bare numbers.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { create } from "zustand";
import { cn } from "@/lib/utils";
import { useGame } from "@/lib/game/store";

// Cells of a 3x3 grid, row by row from the top left, that hold a pip for each face.
const PIPS: Record<number, number[]> = {
  1: [4],
  2: [2, 6],
  3: [2, 4, 6],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

// `side`: a face of a tumbling die that is not the roll (styles.css .die-side): no test id, no counted pips.
function Die({ value, big, side }: { value: number; big?: boolean; side?: boolean }) {
  return (
    <span
      data-testid={side ? undefined : "die"}
      data-value={side ? undefined : value}
      className={cn(
        "grid grid-cols-3 grid-rows-3 place-items-center border border-control-line bg-surface text-fg",
        side ? "die-side" : "motion-safe:animate-[die-settle_150ms_ease-out]",
        big ? "die-big" : "size-9 rounded-[8px] p-1",
      )}
    >
      {/* value is a die face, 1 to 6, and PIPS has every face. */}
      {PIPS[value]!.map((cell) => (
        <span
          key={cell}
          data-pip={side ? undefined : ""}
          className={cn("rounded-full bg-current", big ? "die-pip" : "size-1.5")}
          style={{ gridRow: Math.floor(cell / 3) + 1, gridColumn: (cell % 3) + 1 }}
        />
      ))}
    </span>
  );
}

// #3234: a die of the roll moment. In the air it is a cube turning onto the rolled face, which is its front all along.
function Tumbler({ value, air }: { value: number; air: boolean }) {
  return (
    <span className="die-spot">
      <span className={cn("die-cube", air && "die-air")}>
        <Die value={value} big />
        {air ? [1, 2, 3, 4, 5, 6].filter((n) => n !== value).map((n) => <Die key={n} value={n} big side />) : null}
      </span>
    </span>
  );
}

// True while the roll moment holds the dice on screen, so the resting row waits for them to land (#440), and the gains
// and the turn moment wait for the centre to be free. `turn`: the turn moment holds or is due to take it, so a bot line
// (#721, BotMoment.tsx) waits. `before`: the person's own dice are in the air (#3234), and this is the game as it was before the
// roll, which the goods, the numbers, the logs and the island go on showing until the dice land.
type Game = ReturnType<typeof useGame.getState>;
export const useMomentUp = create<{ up: boolean; turn?: boolean; news?: boolean; before?: Game | undefined }>(() => ({ up: false }));

const land = () => useMomentUp.setState({ before: undefined });

export function Dice({ values }: { values: [number, number] }) {
  const [rawA = 1, rawB = 1] = Array.isArray(values) ? values : [1, 1];
  const a = Number.isFinite(rawA) ? Math.min(6, Math.max(1, Math.round(rawA))) : 1;
  const b = Number.isFinite(rawB) ? Math.min(6, Math.max(1, Math.round(rawB))) : 1;
  const sum = a + b;
  const up = useMomentUp((s) => s.up);
  return (
    <div
      role="img"
      data-testid="dice-row"
      aria-label={`Rolled ${a} and ${b}, ${sum}`}
      className={cn("flex items-center gap-2 self-start text-sm text-zinc-600", up && "invisible")}
    >
      {/* Keyed by the roll so a new roll remounts the faces and settles again. */}
      <Die key={`a${a}${b}`} value={a} />
      <Die key={`b${a}${b}`} value={b} />
      <span className="tabular-nums">{sum}</span>
    </div>
  );
}

// docs/design/polish.md "Motion": --duration-moment, --duration-base and --ease-out.
const MOMENT_MS = 900;
const SETTLE_MS = 220;
// #3234: the person's own dice are in the air this long (styles.css die-tumble). Design law 11 is relaxed to 600 ms for it alone.
const TUMBLE_MS = 500;
const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";

type Roll = { n: number; dice: [number, number]; said: string; spot: CSSProperties | undefined };
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// #440: each roll is shown once, big, on the clear water by the island (#3234, dice-spot.ts), then shrinks into the resting
// dice row. A roll is `state.rolls` going up
// by exactly one, as the island's glow reads it, so a first load, a reconnect or a jump of several rolls replays nothing;
// practice, bots, hotseat, online seats and watchers all arrive through the same state. Input is never blocked: the moment
// takes no pointer events, and any press or key ends it early. The person's own dice tumble in first, and a press or key then
// lands them at once; everyone else's lie there already, so a bot's turn takes no longer. Reduced motion holds the number, then it simply goes.
// The roll is read out here, once; the banner carries only who gathered what.
export function RollMoment() {
  const state = useGame((s) => s.state);
  const mode = useGame((s) => s.mode);
  const localId = useGame((s) => s.localId);
  const spectator = useGame((s) => s.spectator);
  const rolls = state?.rolls ?? 0;
  const seen = useRef(rolls);
  const [roll, setRoll] = useState<Roll | null>(null);
  const [said, setSaid] = useState<Roll | null>(null);
  const chip = useRef<HTMLDivElement>(null);

  // #3234: as the store takes the roll, before anything draws it, so not even one render shows the goods early.
  useLayoutEffect(() => useGame.subscribe((s, before) => {
    const now = s.state, was = before.state;
    if (now?.dice && was && now.rolls === (was.rolls ?? 0) + 1 && now.seq - was.seq < 2 && !s.spectator && (s.mode === "hotseat" || now.current === s.localId) && !calm()) {
      // Online the host's log lines come ahead of its state, so the log is cut at the roll's own line.
      useMomentUp.setState({ before: { ...before, gameLog: s.gameLog.slice(0, s.gameLog.findLastIndex((l) => / rolled \d+!$/.test(l.text))) } });
    } else if (now !== was) land(); // A newer state is never hidden behind the last roll.
  }), []);
  // Before paint, so the moment shows in the same frame as the dice, not one frame later.
  useLayoutEffect(() => {
    const was = seen.current;
    seen.current = rolls;
    if (rolls === was) return;
    if (rolls !== was + 1 || !state?.dice) {
      land();
      if (rolls < was) {
        setRoll(null);
        setSaid(null);
      }
      return;
    }
    const [rawA = 1, rawB = 1] = state.dice;
    const a = Number.isFinite(rawA) ? Math.min(6, Math.max(1, Math.round(rawA))) : 1;
    const b = Number.isFinite(rawB) ? Math.min(6, Math.max(1, Math.round(rawB))) : 1;
    const you = mode !== "hotseat" && !spectator && state.current === localId;
    const who = you ? "You" : (state.players.find((p) => p.id === state.current)?.name ?? "Someone");
    // Where the island leaves water for them; with no island, or no room, the middle of the screen (styles.css).
    const spot = (window as unknown as { __isle?: { diceStyle?: () => CSSProperties | undefined } }).__isle?.diceStyle?.();
    const next = { n: rolls, dice: [a, b] as [number, number], said: `${who} rolled ${a} and ${b}: ${a + b}.`, spot };
    setRoll(next);
    setSaid(next);
    // #721: in this frame, so a bot line leaves before the roll is painted.
    useMomentUp.setState({ up: true });
  }, [rolls, state, mode, localId, spectator]);

  useEffect(() => {
    if (!roll) return;
    useMomentUp.setState({ up: true });
    let flight: Animation | null = null;
    const end = () => (useMomentUp.getState().before ? land() : setRoll(null));
    const landing = setTimeout(land, TUMBLE_MS);
    // The schedule is the clock's, not the animation's: a slow frame may cut the flight short, never keep the moment up.
    let done: ReturnType<typeof setTimeout> | undefined;
    const hold = setTimeout(() => {
      const el = chip.current;
      const row = document.querySelector('[data-testid="dice-row"]');
      if (!el || !row || calm()) return end();
      // Layout boxes, so an entry scale still running on a slow device does not skew the flight.
      const box = (el.offsetParent ?? document.body).getBoundingClientRect();
      const to = row.getBoundingClientRect();
      const dx = to.left + to.width / 2 - (box.left + el.offsetLeft + el.offsetWidth / 2);
      const dy = to.top + to.height / 2 - (box.top + el.offsetTop + el.offsetHeight / 2);
      const scale = Math.min(to.width / el.offsetWidth, to.height / el.offsetHeight);
      try {
        flight = el.animate([{ transform: "none" }, { transform: `translate(${dx}px, ${dy}px) scale(${scale})` }], {
          duration: SETTLE_MS,
          easing: EASE_OUT,
          fill: "forwards",
        });
      } catch {
        // No flight: the moment still goes on the timer below.
      }
      done = setTimeout(end, SETTLE_MS);
    }, MOMENT_MS);
    const preference = matchMedia("(prefers-reduced-motion: reduce)");
    const stopFlight = () => { if (preference.matches && (flight || useMomentUp.getState().before)) end(); };
    preference.addEventListener("change", stopFlight);
    window.addEventListener("pointerdown", end, true);
    window.addEventListener("keydown", end, true);
    return () => {
      clearTimeout(landing);
      clearTimeout(hold);
      clearTimeout(done);
      flight?.cancel();
      preference.removeEventListener("change", stopFlight);
      window.removeEventListener("pointerdown", end, true);
      window.removeEventListener("keydown", end, true);
      land();
      useMomentUp.setState({ up: false });
    };
  }, [roll]);

  const air = !!useMomentUp((s) => s.before);
  const sum = roll ? roll.dice[0] + roll.dice[1] : 0;
  return (
    <>
      <p data-testid="announce-roll" className="sr-only" aria-live="polite" aria-atomic="true">
        {/* Keyed by the roll, so the same numbers twice in a row are read twice. */}
        {said ? <span key={said.n}>{said.said}</span> : null}
      </p>
      {roll ? (
        <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-30">
          <div
            ref={chip}
            key={roll.n}
            data-testid="roll-moment"
            className={cn("roll-moment motion-safe:animate-[roll-in_220ms_var(--ease-snap)]", air && "roll-air")}
            style={roll.spot}
          >
            <span className="roll-pair">
              <Tumbler value={roll.dice[0]} air={air} />
              <Tumbler value={roll.dice[1]} air={air} />
            </span>
            {/* Not cn: tailwind-merge reads text-display as a colour and would drop it beside the ink. */}
            <span data-testid="roll-sum" className={`roll-sum tabular-nums ${sum === 7 ? "text-danger" : "text-fg"} ${air ? "invisible" : ""}`}>
              {sum}
            </span>
          </div>
        </div>
      ) : null}
    </>
  );
}
