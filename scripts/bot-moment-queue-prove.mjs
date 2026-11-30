// #721 (#608): the bot line scheduler in src/lib/game/bot-moment-queue.ts, on a virtual clock. docs/design/bot-action-moments.md,
// "Centre ownership and timing", with the owner's answers on #608 (6533773479) and #721 (7244952998).
//   1. Timing: 150 ms in, 900 ms hold, 200 ms out; the next line starts exactly when the last ends, never before.
//   2. Six plus overflow: six lines wait or show at once, counting the one on screen. Later moves add to one overflow line
//      per bot, behind that bot's lines and outside the six. Counts are exact, and an online summary counts its changes.
//   3. Nothing expires by age: a minute blocked keeps every waiting line and overflow count, which then play in order.
//   4. Preemption: a roll, the person's turn stamp, their setup prompt or a gain ends the line on screen at once. It counts
//      as shown and never replays; the waiting lines play later.
//   5. Late arrivals while a line shows, while blocked and after an overflow line went up.
//   6. A person's turn start drops nothing, and storage stays bounded: 300 moves by three bots keep at most 6 + 3 entries.
//   7. Epochs: a newer epoch drops the old lines, an older moment is ignored, and a reset clears everything.
//   8. The centre holder: roll, then turn stamp, then setup prompt, then gain, then a bot line.
// Run: npm run bot-moment-queue-prove
import assert from "node:assert/strict";
import { createServer } from "vite";

let checks = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  checks++;
};
const eq = (a, b, msg) => {
  assert.deepEqual(a, b, msg);
  checks++;
};

const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "error" });
try {
  const q = await vite.ssrLoadModule("/src/lib/game/bot-moment-queue.ts");
  const { createBotMomentQueue, centreHolder, overflowText, LINE_IN_MS, LINE_HOLD_MS, LINE_OUT_MS, LINE_MS, LINE_CAP } = q;

  // A virtual clock: timers fire only when the proof moves time on, in due order.
  function virtual() {
    let t = 0;
    let n = 0;
    const timers = new Map();
    return {
      now: () => t,
      after: (fn, ms) => (timers.set(++n, { at: t + ms, fn }), n),
      cancel: (id) => timers.delete(id),
      pending: () => timers.size,
      to(at) {
        for (;;) {
          const due = [...timers.entries()].filter(([, v]) => v.at <= at).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
          if (!due) break;
          timers.delete(due[0]);
          t = due[1].at;
          due[1].fn();
        }
        t = at;
      },
    };
  }

  // One queue on a virtual clock, with every line start and end recorded.
  function rig() {
    const clock = virtual();
    const log = [];
    let up = null;
    const queue = createBotMomentQueue((view) => {
      const id = view.shown?.line.id ?? null;
      if (id === up) return;
      if (up) log.push({ end: up, at: clock.now() });
      if (id) log.push({ start: id, at: view.shown.at, line: view.shown.line });
      up = id;
    }, clock);
    let seq = 0;
    const add = (actor, extra = {}) => {
      const id = `${extra.epoch ?? 1}-${++seq}`;
      queue.add({ id, epoch: 1, actor, at: clock.now(), source: "practice-action", kind: "path", text: `${actor} lays a path`, targets: [`e${seq}`], ordered: true, ...extra });
      return id;
    };
    const starts = () => log.filter((e) => e.start);
    return { clock, log, queue, add, starts };
  }

  // 1. Timing.
  eq([LINE_IN_MS, LINE_HOLD_MS, LINE_OUT_MS, LINE_MS, LINE_CAP], [150, 900, 200, 1250, 6], "150/900/200 ms, 1250 ms a line, cap six");
  {
    const r = rig();
    r.clock.to(1000);
    const a = r.add("Mira");
    const b = r.add("Finn");
    eq(r.queue.view().shown, { line: r.queue.view().shown.line, at: 1000 }, "the first line starts the moment it arrives");
    eq(r.queue.view().shown.line.id, a, "first in, first shown");
    r.clock.to(1000 + 1249);
    eq(r.queue.view().shown.line.id, a, "still the first line at 1249 ms");
    r.clock.to(1000 + 1250);
    eq(r.queue.view().shown?.line.id, b, "the second line starts at exactly 1250 ms");
    eq(r.queue.view().shown.at, 2250, "its clock starts when the first ends");
    r.clock.to(2250 + 1250);
    eq(r.queue.view().shown, null, "nothing shows after the last line ends");
    eq(r.clock.pending(), 0, "no timer is left behind");
    const starts = r.starts().map((e) => e.at);
    for (let i = 1; i < starts.length; i++) ok(starts[i] - starts[i - 1] >= 1250, "no two lines overlap");
    ok(starts[1] - starts[0] >= 700, "start spacing is at least the parent's 700 ms");
  }

  // 2. Six plus overflow.
  {
    const r = rig();
    for (let i = 0; i < 9; i++) r.add("Mira");
    const v = r.queue.view();
    const lines = (v.shown ? [v.shown.line] : []).concat(v.waiting).filter((l) => l.more === undefined);
    eq(lines.length, 6, "six lines wait or show at once, counting the one on screen");
    eq(v.waiting.length, 6, "five waiting lines and one overflow line");
    eq(v.waiting.at(-1).more, 3, "the three later moves are one overflow line of 3");
    eq(v.waiting.at(-1).actor, "Mira", "the overflow line is Mira's");
    eq(overflowText("Mira", 3), "Mira made 3 more moves", "the overflow wording");
    eq(overflowText("Finn", 1), "Finn made 1 more move", "one more move, singular");
    // Another bot's moves overflow into its own line; a summary counts its changes.
    r.add("Finn");
    r.add("Finn", { kind: "changes", count: 4, ordered: false, targets: [], text: "Finn makes 4 changes" });
    const w = r.queue.view().waiting;
    eq(w.filter((l) => l.more !== undefined).map((l) => [l.actor, l.more]), [["Mira", 3], ["Finn", 5]], "one overflow line per bot, counts exact");
    // Mira's next move joins her overflow line: it never jumps ahead of the moves already summed.
    r.clock.to(1250);
    r.add("Mira");
    eq(r.queue.view().waiting.find((l) => l.actor === "Mira" && l.more !== undefined).more, 4, "a move after the overflow joins it, even with room");
    eq(r.queue.view().waiting.filter((l) => l.more === undefined).length, 4, "the freed place is not used out of order");
    // Everything plays: six lines, then Mira's overflow, then Finn's.
    r.clock.to(100_000);
    const shown = r.starts().map((e) => (e.line.more === undefined ? e.line.actor : `${e.line.actor}+${e.line.more}`));
    eq(shown, ["Mira", "Mira", "Mira", "Mira", "Mira", "Mira", "Mira+4", "Finn+5"], "every line and overflow line shows once, in order");
  }

  // 3. Nothing expires by age.
  {
    const r = rig();
    r.queue.block(true);
    for (let i = 0; i < 8; i++) r.add(i % 2 ? "Finn" : "Mira");
    r.clock.to(60_000);
    eq(r.queue.view().shown, null, "nothing shows while blocked");
    eq(r.queue.view().waiting.length, 8, "a minute later all six lines and both overflow lines still wait");
    eq(r.queue.view().waiting.filter((l) => l.more !== undefined).map((l) => l.more), [1, 1], "the overflow counts are kept");
    r.queue.block(false);
    eq(r.queue.view().shown?.at, 60_000, "the first line starts as the centre frees");
    r.clock.to(60_000 + 8 * 1250);
    eq(r.starts().length, 8, "all eight play after the wait");
    eq(r.starts().map((e) => e.at), [0, 1, 2, 3, 4, 5, 6, 7].map((i) => 60_000 + i * 1250), "each at exact 1250 ms steps");
  }

  // 4. Preemption.
  {
    const r = rig();
    const a = r.add("Mira");
    const b = r.add("Finn");
    r.clock.to(400);
    r.queue.block(true);
    eq(r.queue.view().shown, null, "the line on screen ends at once when the centre is taken");
    eq(r.log.find((e) => e.end === a)?.at, 400, "it ended at 400 ms, not at 1250");
    eq(r.queue.view().waiting.map((l) => l.id), [b], "the waiting line stays");
    eq(r.clock.pending(), 0, "the ended line leaves no timer");
    r.clock.to(5000);
    r.queue.block(false);
    eq(r.queue.view().shown?.line.id, b, "the waiting line plays when the centre frees");
    r.clock.to(20_000);
    eq(r.starts().filter((e) => e.start === a).length, 1, "the ended line counts as shown and never replays");
    r.queue.block(false);
    eq(r.starts().length, 2, "a repeated free changes nothing");
  }

  // 5. Late arrivals.
  {
    const r = rig();
    r.add("Mira");
    r.clock.to(600);
    const late = r.add("Finn");
    r.clock.to(1250);
    eq(r.queue.view().shown?.line.id, late, "a line arriving mid-line starts when that line ends");
    r.queue.block(true);
    const blockedLate = r.add("Jules");
    r.clock.to(9000);
    eq(r.queue.view().waiting.map((l) => l.id), [blockedLate], "a line arriving while blocked waits");
    r.queue.block(false);
    r.clock.to(9000 + 1250);
    // An overflow line on screen, then a move by the same bot: it becomes a fresh line after it.
    for (let i = 0; i < 7; i++) r.add("Mira");
    r.clock.to(9000 + 1250 + 6 * 1250 + 10);
    eq(r.queue.view().shown?.line.more, 1, "Mira's overflow line is on screen");
    const after = r.add("Mira");
    eq(r.queue.view().waiting.map((l) => [l.id, l.more]), [[after, undefined]], "her next move waits as its own line");
  }

  // 6. A person's turn start, and bounded storage.
  {
    const r = rig();
    const actors = ["Mira", "Finn", "Jules"];
    for (let i = 0; i < 6; i++) r.add(actors[i % 3]);
    r.clock.to(300);
    r.queue.block(true); // the person's turn stamp takes the centre
    for (let i = 0; i < 300; i++) r.add(actors[i % 3]);
    const w = r.queue.view().waiting;
    ok(w.length <= LINE_CAP + actors.length, `storage stays bounded: ${w.length} entries for 306 moves`);
    // The ended line freed one place: the five that waited, one new line, and the other 299 moves in overflow lines.
    eq(w.filter((l) => l.more === undefined).length, 6, "the five waiting lines are kept, and the freed place is used once");
    eq(w.filter((l) => l.more !== undefined).reduce((n, l) => n + l.more, 0), 299, "the other 299 moves are counted once");
    r.queue.block(false);
    r.clock.to(1_000_000);
    eq(r.starts().length, 1 + 6 + 3, "the ended line, six lines and three overflow lines all show");
  }

  // 7. Epochs and reset.
  {
    const r = rig();
    r.add("Mira");
    r.add("Finn");
    r.queue.add({ id: "2-1", epoch: 2, actor: "Jules", at: 0, source: "practice-action", kind: "path", text: "Jules lays a path", targets: [], ordered: true });
    eq(r.queue.view().shown?.line.id, "2-1", "a newer epoch drops the old lines and shows its own");
    eq(r.queue.view().waiting.length, 0, "nothing from the old epoch waits");
    r.add("Mira", { epoch: 1 });
    eq(r.queue.view().waiting.length, 0, "an older epoch's moment is ignored");
    r.queue.reset();
    eq([r.queue.view().shown, r.queue.view().waiting.length, r.clock.pending()], [null, 0, 0], "a reset clears lines and timers");
    r.add("Mira");
    ok(r.queue.view().shown, "after a reset the next epoch starts over");
  }

  // 8. The centre holder.
  const none = { roll: false, turn: false, setup: false, gain: false, bot: false };
  eq(centreHolder(none), null, "nobody holds a free centre");
  eq(centreHolder({ ...none, bot: true }), "bot", "a bot line holds it when nothing else wants it");
  eq(centreHolder({ ...none, bot: true, gain: true }), "gain", "a gain on the hand takes it from the bot");
  eq(centreHolder({ ...none, bot: true, gain: true, setup: true }), "setup", "a setup prompt comes before a gain");
  eq(centreHolder({ ...none, bot: true, setup: true, turn: true }), "turn", "the turn stamp comes before the setup prompt");
  eq(centreHolder({ roll: true, turn: true, setup: true, gain: true, bot: true }), "roll", "the roll moment comes first");
} finally {
  await vite.close();
}
console.log(`bot-moment-queue-prove: ${checks} checks passed`);
