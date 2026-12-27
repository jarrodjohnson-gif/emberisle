// #3289: the Hex Jelly island is sharp up close, and a slow device keeps today's picture and cost. In the browser:
// - a software GPU (CI, and machines with no GPU) keeps a pixel ratio of at most 2 and a target with no multisampling,
//   on the crystal sea too, and starts no probe for a saved Crystal;
// - a real GPU with a saved Crystal times the crystal sea once, as on main (ratio at most 2, no multisampling), and the
//   report stays "saved" with no time. Then, on a 3x phone: frames of 7 ms or less move it to a ratio of 3 with
//   multisampling off; frames up to 16 ms keep the ratio of 2 and draw the scene into a multisampled target (the GPU's own
//   multisampled framebuffer exists after a frame); slower frames change nothing;
// - the simple sea has no multisampling and a phone on it keeps a ratio of 1.5; Crystal again is not timed twice;
// - a 3x phone with nothing saved goes through the probe: quick simple and crystal frames end at 3; 15 ms crystal frames
//   keep the crystal sea at 2 with 4 samples; 20 ms ones keep it at 2 with none; a slow simple sea stays simple at 1.5;
// - on a computer the samples follow the pixel count (4 up to 2.6 million pixels, 2 up to 6 million, none above), and a
//   2x screen never goes above a ratio of 2 however quick it is.
// - the scene always draws into one composer target: the other is never allocated, with samples or without;
// - the crystal stage does not count frames while the island's scenes are still stand-in slabs;
// - while it draws sharper, 120 moving frames with more than half over 24 ms apart end it for good (ratio 2, no
//   multisampling, no new probe); frames on time, half of them late, or idle frames do not;
// - a lost graphics context ends it too, and a reload of the tab stays plain (`emberisle-crisp` in session storage).
// The GPU here is software, so the proof sets `__isle.software = false`, holds each probe stage and writes its frame count
// and time itself.
// Zero console errors. Port from VITE_PORT, default 8173.
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const STEP_MS = 60_000;
const PORT = Number(process.env.VITE_PORT) || 8173;
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();

const errors = [];
const fails = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : " " + JSON.stringify(detail)}`);
  if (!ok) fails.push(name);
};

const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

// A table in play (the probe only counts frames there), on the lite board a software GPU builds.
async function open(width, height, dpr, touch, water) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, ...(touch ? { isMobile: true, hasTouch: true } : {}) });
  if (water) await ctx.addInitScript((w) => localStorage.setItem("emberisle-water", w), water);
  const page = await ctx.newPage();
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__isle?.renders > 0, null, { timeout: STEP_MS });
  await page.evaluate(() => window.__emberisle.getState().startHotseat(3));
  await page.waitForFunction(() => window.__isle.lastState && window.__emberisle.getState().water, null, { timeout: STEP_MS });
  return page;
}

// What the renderer draws with now, after one more frame at it.
const read = (page) =>
  page.evaluate(async () => {
    const isle = window.__isle;
    const r0 = isle.renders;
    await new Promise((res) => {
      const poll = () => (isle.renders > r0 ? res() : (isle.wake(), setTimeout(poll, 50)));
      poll();
    });
    const c = isle.composer;
    // The scene pass draws into the composer's read buffer.
    const gpu = isle.renderer.properties.get(c.readBuffer);
    const w = window.__emberisle.getState().water;
    return {
      ratio: isle.renderer.getPixelRatio(),
      samples: [c.renderTarget1.samples, c.renderTarget2.samples],
      multisampled: Boolean(gpu.__webglMultisampledFramebuffer),
      // Which of the composer's two targets the GPU holds.
      held: [c.renderTarget1, c.renderTarget2].map((t) => Boolean(isle.renderer.properties.get(t).__webglFramebuffer)),
      plain: isle.plain,
      width: isle.renderer.domElement.width,
      path: isle.waterPath,
      crispMs: isle.crispMs,
      probe: isle.probe ? isle.probe.stage : null,
      source: w.source,
      ms: w.ms,
    };
  });

// A real GPU: the same page, told its GPU is not software, with the sea asked for again.
const realGpu = (page, choice, keepPlain = false) =>
  page.evaluate(([choice, keepPlain]) => {
    const isle = window.__isle;
    // Every probe stage starts on hold (a frame count far below zero), so a real, slow frame never ends it before `finish` does.
    if (!Object.getOwnPropertyDescriptor(isle, "probe")?.set) {
      let held = isle.probe;
      Object.defineProperty(isle, "probe", {
        get: () => held,
        set: (v) => {
          if (v) v.frames = -1e9;
          held = v;
        },
      });
    }
    isle.software = false;
    if (!keepPlain) isle.plain = false;
    Object.assign(isle.pace, { n: 0, late: 0, streak: false, lost: false });
    isle.probed = null;
    isle.crispMs = null;
    isle.waterSet = false;
    isle.setWaterChoice(choice);
  }, [choice, keepPlain]);

// Frames the loop would draw, `gaps` ms after one another: moving ones (asked for with no gap) or idle ones.
const pace = (page, gaps, moving) =>
  page.evaluate(
    ([gaps, moving]) => {
      const isle = window.__isle;
      Object.assign(isle.pace, { n: 0, late: 0, streak: false });
      // The loop's own clock is put back after, or it would wait out the made-up time before it draws again.
      const real = isle.lastFrame;
      let t = performance.now();
      for (const g of gaps) {
        isle.lastFrame = t;
        t += g;
        isle.watchPace(t, moving);
      }
      isle.lastFrame = real;
    },
    [gaps, moving],
  );
const many = (n, f) => Array.from({ length: n }, (_, i) => f(i));

// Ends the running probe stage with frames of `ms` each: a hundred thousand counted frames, so the real frame it adds changes nothing.
const finish = async (page, stage, ms) => {
  await page.waitForFunction((stage) => window.__isle.probe?.stage === stage, stage, { timeout: STEP_MS });
  await page.evaluate(
    ([stage, ms]) => {
      const p = window.__isle.probe;
      p.frames = 100000 + (stage === "simple" ? 5 : 3);
      p.ms = ms * 100000;
    },
    [stage, ms],
  );
  await page.waitForFunction(
    (stage) => {
      window.__isle.wake();
      return window.__isle.probe?.stage !== stage || window.__isle.probe.frames < 100000;
    },
    stage,
    { timeout: STEP_MS, polling: 100 },
  );
};

try {
  const none = (s) => s.samples[0] === 0 && s.samples[1] === 0 && !s.multisampled;
  const four = (s) => s.samples[0] === 4 && s.samples[1] === 4 && s.multisampled;
  // --- A software GPU keeps today's picture.
  {
    const page = await open(390, 844, 3, true, "crystal");
    const s = await read(page);
    check("software GPU, saved Crystal on a 3x phone: ratio 2, no multisampling, no probe", s.ratio === 2 && none(s) && s.probe === null && s.crispMs === null && s.path === "crystal", s);

    // --- A real GPU, saved Crystal, quick frames: the full ratio.
    await realGpu(page, "crystal");
    const timing = await read(page);
    check("real GPU, saved Crystal on a 3x phone: timed as on main (ratio 2, no multisampling)", timing.ratio === 2 && none(timing) && timing.probe === "crystal" && timing.width === 780, timing);
    await finish(page, "crystal", 7);
    const fine = await read(page);
    check("7 ms frames: ratio 3, multisampling off, the report still saved", fine.ratio === 3 && none(fine) && fine.width === 1170 && fine.crispMs === 7 && fine.probe === null && fine.source === "saved" && fine.ms === null && fine.path === "crystal", fine);

    // The simple sea, chosen: a phone's 1.5 and no multisampling, as on main.
    await page.evaluate(() => window.__emberisle.getState().setWaterChoice("simple"));
    const simple = await read(page);
    check("the simple sea on a phone: ratio 1.5, no multisampling", simple.ratio === 1.5 && none(simple) && simple.path === "simple", simple);
    // Back to Crystal: already timed, so straight to 3 with no second probe.
    await page.evaluate(() => window.__emberisle.getState().setWaterChoice("crystal"));
    const again = await read(page);
    check("Crystal again: ratio 3 at once, no second probe", again.ratio === 3 && again.probe === null && none(again) && again.path === "crystal", again);
    await page.context().close();
  }

  // --- Saved Crystal, slower frames: today's ratio, smooth edges while there is time to spare.
  {
    const page = await open(390, 844, 3, true, "crystal");
    await realGpu(page, "crystal");
    await finish(page, "crystal", 7.2);
    const s = await read(page);
    check("7.2 ms frames: stays at ratio 2, with 4 samples", s.ratio === 2 && four(s) && s.width === 780 && s.probe === null && s.path === "crystal", s);
    check("only one composer target is ever allocated", s.held[0] !== s.held[1], s.held);

    // --- It steps back down when moving frames run late, and only then.
    await pace(page, many(121, () => 10), true);
    const onTime = await read(page);
    check("121 moving frames 10 ms apart: still 4 samples", four(onTime) && onTime.plain === false, onTime);
    await pace(page, many(121, (i) => (i % 2 ? 30 : 10)), true);
    const half = await read(page);
    check("half of the moving frames late: still 4 samples", four(half) && half.plain === false, half);
    await pace(page, many(400, () => 83), false);
    const idle = await read(page);
    check("400 idle frames 83 ms apart: still 4 samples", four(idle) && idle.plain === false, idle);
    await pace(page, many(121, (i) => (i % 3 ? 30 : 10)), true);
    const late = await read(page);
    check("two in three moving frames late: no multisampling from then on", late.ratio === 2 && none(late) && late.plain === true && late.path === "crystal" && late.source === "saved", late);
    await page.evaluate(() => window.__emberisle.getState().setWaterChoice("simple"));
    await page.evaluate(() => window.__emberisle.getState().setWaterChoice("crystal"));
    const stays = await read(page);
    check("Crystal chosen again after that: still plain, no new probe", stays.ratio === 2 && none(stays) && stays.probe === null && stays.plain === true, stays);

    await realGpu(page, "crystal");
    await finish(page, "crystal", 5);
    const three = await read(page);
    check("5 ms frames: ratio 3", three.ratio === 3 && none(three) && three.width === 1170, three);
    await pace(page, many(121, () => 30), true);
    const back = await read(page);
    check("late moving frames at ratio 3: back to ratio 2, no multisampling", back.ratio === 2 && none(back) && back.width === 780 && back.plain === true, back);

    // --- The stand-in slabs are not timed.
    await realGpu(page, "crystal");
    await page.evaluate(() => {
      const isle = window.__isle;
      isle.__shown = isle.landState.displayed;
      isle.landState.displayed = null;
      Object.assign(isle.probe, { frames: 100003, ms: 500000 });
    });
    await page.evaluate(async () => {
      const isle = window.__isle;
      const r0 = isle.renders;
      await new Promise((res) => {
        const poll = () => (isle.renders >= r0 + 3 ? res() : (isle.wake(), setTimeout(poll, 50)));
        poll();
      });
    });
    const standIn = await read(page);
    check("the crystal stage waits while the scenes are stand-ins", standIn.probe === "crystal" && standIn.crispMs === null && none(standIn), standIn);
    await page.evaluate(() => (window.__isle.landState.displayed = window.__isle.__shown));
    await page.waitForFunction(() => (window.__isle.wake(), !window.__isle.probe), null, { timeout: STEP_MS, polling: 100 });
    const shown = await read(page);
    check("and counts once they are in", shown.crispMs === 5 && shown.ratio === 3, shown);

    await realGpu(page, "crystal");
    await finish(page, "crystal", 16);
    const edge = await read(page);
    check("16 ms frames: ratio 2 with 4 samples", edge.ratio === 2 && four(edge), edge);
    await realGpu(page, "crystal");
    await finish(page, "crystal", 16.2);
    const slow = await read(page);
    check("16.2 ms frames: ratio 2 and no multisampling, as on main", slow.ratio === 2 && none(slow) && slow.width === 780 && slow.path === "crystal" && slow.source === "saved", slow);
    await page.context().close();
  }

  // --- A lost graphics context ends the sharper drawing, for this tab's reloads too.
  {
    const page = await open(390, 844, 3, true, "crystal");
    await realGpu(page, "crystal");
    await finish(page, "crystal", 10);
    const sharp = await read(page);
    check("before the loss: 4 samples", four(sharp), sharp);
    await page.evaluate(async () => {
      const isle = window.__isle;
      // Kept for the way back: a lost context hands out no extensions.
      const ext = (window.__lose = isle.renderer.getContext().getExtension("WEBGL_lose_context"));
      ext.loseContext();
      // The loop goes on while the context is gone, and sees it.
      await new Promise((res) => {
        const poll = () => (isle.pace.lost ? res() : (isle.wake(), setTimeout(poll, 50)));
        poll();
      });
    });
    const gone = await page.evaluate(() => ({ plain: window.__isle.plain, saved: sessionStorage.getItem("emberisle-crisp") }));
    check("a lost context: plain at once, remembered for the tab", gone.plain === true && gone.saved === "off", gone);
    // The next frame drawn once the context is back sets the plain ratio and samples. (On main the loop does not draw again
    // after a lost context, so the proof calls that frame's check itself.)
    const after = await page.evaluate(async () => {
      const isle = window.__isle;
      window.__lose.restoreContext();
      await new Promise((res) => {
        const poll = () => (isle.renderer.getContext().isContextLost() ? setTimeout(poll, 50) : res());
        poll();
      });
      isle.watchPace(performance.now(), false);
      return { ratio: isle.renderer.getPixelRatio(), samples: [isle.composer.renderTarget1.samples, isle.composer.renderTarget2.samples], lost: isle.pace.lost };
    });
    check("the context back: ratio 2, no samples", after.ratio === 2 && after.samples[0] === 0 && after.samples[1] === 0 && after.lost === false, after);
    await page.reload();
    await page.waitForFunction(() => window.__isle?.renders > 0, null, { timeout: STEP_MS });
    await page.evaluate(() => window.__emberisle.getState().startHotseat(3));
    await page.waitForFunction(() => window.__isle.lastState && window.__emberisle.getState().water, null, { timeout: STEP_MS });
    await realGpu(page, "crystal", true);
    const reloaded = await read(page);
    check("the tab reloaded: plain from the start, no probe", reloaded.plain === true && reloaded.probe === null && reloaded.ratio === 2 && none(reloaded), reloaded);
    await page.context().close();
  }

  // --- Nothing saved: the probe decides the sea, then the sharpness.
  {
    const page = await open(390, 844, 3, true, null);
    await page.waitForFunction(() => (window.__isle.wake(), !window.__isle.probe), null, { timeout: STEP_MS, polling: 100 });
    const soft = await read(page);
    check("software GPU, nothing saved: ratio at most 2, no multisampling", soft.ratio <= 2 && none(soft), soft);
    await realGpu(page, null);
    await finish(page, "simple", 4);
    const mid0 = await read(page);
    check("probe, crystal stage: timed as on main (ratio 2, no multisampling)", mid0.probe === "crystal" && mid0.ratio === 2 && none(mid0), mid0);
    await finish(page, "crystal", 6);
    const quick = await read(page);
    check("probe, quick frames: crystal sea at ratio 3", quick.path === "crystal" && quick.ratio === 3 && none(quick) && quick.source === "probe" && quick.ms === 6 && quick.probe === null, quick);

    await realGpu(page, null);
    await finish(page, "simple", 4);
    await finish(page, "crystal", 15);
    const mid = await read(page);
    check("probe, 15 ms crystal frames: crystal sea at ratio 2 with 4 samples", mid.path === "crystal" && mid.ratio === 2 && four(mid) && mid.source === "probe", mid);

    await realGpu(page, null);
    await finish(page, "simple", 4);
    await finish(page, "crystal", 20);
    const late = await read(page);
    check("probe, 20 ms crystal frames: crystal sea at ratio 2 and no multisampling, as on main", late.path === "crystal" && late.ratio === 2 && none(late), late);

    await realGpu(page, null);
    await finish(page, "simple", 4);
    await finish(page, "crystal", 23);
    const over = await read(page);
    check("probe, 23 ms crystal frames: the simple sea, ratio 1.5, as on main", over.path === "simple" && over.ratio === 1.5 && none(over), over);

    await realGpu(page, null);
    await finish(page, "simple", 30);
    const slow = await read(page);
    check("probe, slow simple frames: simple sea, ratio 1.5, no multisampling, as on main", slow.path === "simple" && slow.ratio === 1.5 && none(slow) && slow.crispMs === null && slow.probe === null, slow);
    await page.context().close();
  }

  // --- A computer: samples follow the pixel count, and a 2x screen stays at 2.
  {
    const page = await open(1280, 720, 1, false, "crystal");
    await realGpu(page, "crystal");
    const before = await read(page);
    check("1280x720 at 1x, saved Crystal: timed with no multisampling", before.probe === "crystal" && none(before), before);
    await finish(page, "crystal", 10);
    const one = await read(page);
    check("1280x720 at 1x (0.9 million pixels): 4 samples", one.ratio === 1 && four(one) && one.probe === null, one);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.waitForFunction(() => window.__isle.renderer.domElement.width === 1920, null, { timeout: STEP_MS });
    const two = await read(page);
    check("1920x1080 at 1x (2.1 million pixels): 4 samples", four(two), two);
    await page.context().close();

    const retina = await open(1280, 720, 2, false, "crystal");
    await realGpu(retina, "crystal");
    await finish(retina, "crystal", 3);
    const r = await read(retina);
    check("1280x720 at 2x (3.7 million pixels), 3 ms frames: ratio 2, 2 samples", r.ratio === 2 && r.samples[0] === 2 && r.samples[1] === 2 && r.multisampled && r.probe === null, r);
    await retina.setViewportSize({ width: 1920, height: 1080 });
    await retina.waitForFunction(() => window.__isle.renderer.domElement.width === 3840, null, { timeout: STEP_MS });
    const big = await read(retina);
    check("1920x1080 at 2x (8.3 million pixels): no multisampling", none(big), big);
    await retina.context().close();
  }
  check("no console errors", errors.length === 0, errors);
} catch (e) {
  console.error("sharp-island-prove failed:", e);
  fails.push("exception");
}
await browser.close();
await vite.close();
if (fails.length) {
  console.log(`\n${fails.length} failed: ${fails.join(", ")}`);
  process.exit(1);
}
console.log("\nsharp-island-prove: all checks passed");
