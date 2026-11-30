// #721 (#608): the bot line scheduler. docs/design/bot-action-moments.md, "Centre ownership and timing". Pure: it takes
// #720's moments, keeps at most six lines plus one overflow line per bot, and shows one at a time on the clock it is given.
// - A line fades in 150 ms, holds 900 ms and fades out 200 ms; the next starts only when it ends. Nothing overlaps.
// - Six lines wait or show at once, counting the one on screen. A move after that adds to its bot's one overflow line
//   ("Mira made 3 more moves"), which waits behind that bot's lines and does not count toward the six (owner, #721 7244952998).
// - Nothing expires by age (owner, #608 6533773479). While the centre is taken (a roll, the person's turn stamp, their setup
//   prompt, a gain on their hand) the line on screen ends early and counts as shown; waiting lines stay and play later.
// - A newer epoch (a new deal, a welcome, a rematch) or a reset drops everything; an older epoch's moment is ignored.
import type { BotMoment } from "./bot-moments";

export const LINE_IN_MS = 150;
export const LINE_HOLD_MS = 900;
export const LINE_OUT_MS = 200;
export const LINE_MS = LINE_IN_MS + LINE_HOLD_MS + LINE_OUT_MS;
export const LINE_CAP = 6;

// A line for one moment, or a bot's overflow line when `more` is set (then `text` is empty and `targets` none).
export interface BotLine {
  id: string;
  epoch: number;
  actor: string;
  text: string;
  targets: string[];
  more?: number;
}

export interface BotLineView {
  // The line on screen and when it started, on the queue's clock.
  shown: { line: BotLine; at: number } | null;
  waiting: readonly BotLine[];
}

export interface QueueClock {
  now: () => number;
  after: (fn: () => void, ms: number) => unknown;
  cancel: (timer: unknown) => void;
}

const realClock: QueueClock = {
  now: () => performance.now(),
  after: (fn, ms) => setTimeout(fn, ms),
  cancel: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
};

export const overflowText = (name: string, n: number) => `${name} made ${n} more ${n === 1 ? "move" : "moves"}`;

// Who holds the island's centre. Each one ahead of the bot line takes it at once; the bot line has it only when none does.
export type CentreHolder = "roll" | "turn" | "setup" | "gain" | "bot" | null;
export function centreHolder(c: { roll: boolean; turn: boolean; setup: boolean; gain: boolean; bot: boolean }): CentreHolder {
  if (c.roll) return "roll";
  if (c.turn) return "turn";
  if (c.setup) return "setup";
  if (c.gain) return "gain";
  return c.bot ? "bot" : null;
}

export function createBotMomentQueue(onChange: (view: BotLineView) => void, clock: QueueClock = realClock) {
  let epoch = -1;
  let shown: BotLineView["shown"] = null;
  let waiting: BotLine[] = [];
  let blocked = false;
  let timer: unknown = null;

  const emit = () => onChange({ shown, waiting });
  const stop = () => {
    if (timer !== null) clock.cancel(timer);
    timer = null;
  };
  const lines = () => (shown && shown.line.more === undefined ? 1 : 0) + waiting.filter((l) => l.more === undefined).length;
  const pump = () => {
    if (shown || blocked || !waiting.length) return;
    const [line, ...rest] = waiting;
    waiting = rest;
    shown = { line, at: clock.now() };
    timer = clock.after(() => {
      timer = null;
      shown = null;
      pump();
      emit();
    }, LINE_MS);
  };
  const clear = () => {
    stop();
    shown = null;
    waiting = [];
  };

  return {
    add(m: BotMoment) {
      if (m.epoch < epoch) return;
      if (m.epoch > epoch) {
        clear();
        epoch = m.epoch;
      }
      // An online summary is several changes; any other moment is one move.
      const step = m.kind === "changes" ? (m.count ?? 1) : 1;
      if (waiting.some((l) => l.more !== undefined && l.actor === m.actor)) {
        waiting = waiting.map((l) => (l.more !== undefined && l.actor === m.actor ? { ...l, more: l.more + step } : l));
      } else if (lines() < LINE_CAP) {
        waiting = [...waiting, { id: m.id, epoch: m.epoch, actor: m.actor, text: m.text, targets: m.targets }];
      } else {
        waiting = [...waiting, { id: `${m.id}+`, epoch: m.epoch, actor: m.actor, text: "", targets: [], more: step }];
      }
      pump();
      emit();
    },
    // True while something else holds the centre: the line on screen ends now and counts as shown; the rest wait.
    block(on: boolean) {
      if (blocked === on) return;
      blocked = on;
      if (on && shown) {
        stop();
        shown = null;
      }
      pump();
      emit();
    },
    // A hide, a leave or a test: nothing is kept, and the next moment's epoch starts over.
    reset() {
      clear();
      epoch = -1;
      emit();
    },
    view: (): BotLineView => ({ shown, waiting }),
  };
}

export type BotMomentQueue = ReturnType<typeof createBotMomentQueue>;
