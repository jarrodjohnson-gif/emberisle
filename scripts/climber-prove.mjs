// #966: the ore climber starts at the foot when the match starts, climbs, and reaches the summit (or falls).
// Sample at fixed board ages (not wall-clock waits). Title/lobby hold age at 0; reduced motion holds still.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const port = Number(process.env.VITE_PORT) || 8196;
const outDir = "test-results/climber";
mkdirSync(outDir, { recursive: true });

const vite = await createServer({ server: { host: "127.0.0.1", port, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});

const errors = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : " " + JSON.stringify(detail)}`);
  if (!ok) errors.push(name);
};

const climberAt = () =>
  page.evaluate(() => {
    const jelly = window.__isle.jellyBoard;
    if (!jelly) return null;
    const tile = [...jelly.byHex.values()].find((e) => e.k.kind === "ore")?.k.tile;
    if (!tile) return null;
    let c = null;
    tile.group.traverse((o) => {
      if (o.userData?.ref === "climber") c = o;
    });
    if (!c) return null;
    const p0 = tile.layout.peaks[0];
    const baseY = 0.29; // block + typical ground; only used for relative climb
    return {
      age: jelly.age(),
      envAge: tile.env.age ?? null,
      titleMode: window.__isle.titleMode,
      dist: +Math.hypot(c.position.x - p0.x, c.position.z - p0.z).toFixed(4),
      y: +c.position.y.toFixed(4),
      scaleY: +c.scale.y.toFixed(4),
      sit: c.scale.y < 1,
      peakR: +p0.r.toFixed(4),
      peakH: +p0.h.toFixed(4),
      baseY,
    };
  });

// Wait until the board's own clock (seconds, advanced by the renderer's frames) has run `seconds` past now. The checks that follow
// prove the climber does NOT move while that clock runs, so the wait is on the clock, not on wall time.
const clockRuns = async (seconds) => {
  const from = await page.evaluate(() => window.__isle.jellyBoard.t);
  await page.waitForFunction(([from, seconds]) => window.__isle.jellyBoard.t >= from + seconds, [from, seconds], { timeout: 15_000, polling: 50 });
};

let page;
// Pin only createGame's synchronous seed draw; input, renderer time and story updates remain native.
const seedHotseat = async () => {
  // A phone's optional motor initializes before App mounts; DOMContentLoaded can precede the store publication.
  await page.waitForFunction(() => typeof window.__emberisle?.getState().startHotseat === "function", null, { timeout: 30_000 });
  await page.evaluate(() => {
    const store = window.__emberisle;
    const start = store.getState().startHotseat;
    let nextSeed = 676;
    store.setState({ startHotseat(count) {
      const random = Math.random;
      const seed = nextSeed++;
      Math.random = () => seed / 1e9;
      try { start(count); } finally { Math.random = random; }
    } });
  });
};
// Record inside the first natural update of a fresh board, before slow screenshot/GL work can delay the browser poll.
const nextBoard = async (start) => {
  await page.evaluate(() => {
    const previous = window.__isle.jellyBoard;
    const proto = Object.getPrototypeOf(previous);
    const update = proto.update;
    const probe = window.__climberNext = { proto, update, sample: null };
    proto.update = function (t, all = false, snap = false, holdAge = false) {
      const result = update.call(this, t, all, snap, holdAge);
      if (this !== previous && !all && !snap && !holdAge && !probe.sample) {
        const tile = [...this.byHex.values()].find((e) => e.k.kind === "ore").k.tile;
        let climber;
        tile.group.traverse((o) => { if (o.userData?.ref === "climber") climber = o; });
        const peak = tile.layout.peaks[0];
        probe.sample = { age: this.age(), envAge: tile.env.age, newBoard: this !== previous,
          dist: Math.hypot(climber.position.x - peak.x, climber.position.z - peak.z),
          sit: climber.scale.y < 1, peakR: peak.r, seed: window.__emberisle.getState().state.seed };
      }
      return result;
    };
  });
  try {
    await start();
    await page.waitForFunction(() => window.__climberNext.sample, null, { timeout: 180_000 });
    return await page.evaluate(() => window.__climberNext.sample);
  } finally {
    await page.evaluate(() => {
      const probe = window.__climberNext;
      probe.proto.update = probe.update;
      delete window.__climberNext;
    });
  }
};
const screenshotAge = async (age, viewport) => {
  await page.evaluate((age) => {
    const isle = window.__isle;
    isle.renderer.setAnimationLoop(null);
    isle.jellyBoard.setAge(age);
    isle.draw();
    const gl = isle.renderer.getContext();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  }, age);
  try {
    const actual = await climberAt();
    check(`screenshot ${viewport}: rendered age ${age}`, actual && actual.age === age && actual.envAge === age, actual);
    await page.screenshot({ path: `${outDir}/play-age${age}-${viewport}.png` });
  } finally {
    await page.evaluate(() => {
      const isle = window.__isle;
      isle.renderer.setAnimationLoop(isle.tick);
      isle.wake();
    });
  }
};
try {
  // --- Title: age stays 0 even as the renderer clock runs ---
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    await ctx.addInitScript(() => {
      localStorage.setItem("emberisle-jelly", "full");
      localStorage.setItem("emberisle-water", "simple");
    });
    page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForFunction(() => window.__isle?.landReady && window.__isle.jellyBoard, null, { timeout: 180_000 });
    await clockRuns(2.5);
    const title = await climberAt();
    check("title: board age stays 0", title && title.age === 0 && title.envAge === 0, title);
    check("title: climber at the foot (not on the summit)", title && title.dist > title.peakR * 1.5 && !title.sit, title);
    await page.screenshot({ path: `${outDir}/title-1280x720.png` });
    await ctx.close();
  }

  // --- First game: sample fixed ages ---
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    await ctx.addInitScript(() => {
      localStorage.setItem("emberisle-jelly", "full");
      localStorage.setItem("emberisle-water", "simple");
    });
    page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${port}/`);
    await seedHotseat();
    await page.getByRole("button", { name: "Pass and play", exact: true }).click();
    await page.waitForFunction(
      () => window.__emberisle.getState().screen === "play" && window.__isle?.landReady && window.__isle.jellyBoard && !window.__isle.titleMode,
      null,
      { timeout: 180_000 },
    );
    // Let a live play frame start t0, then sample via setAge (desk: fixed ages, not wall waits).
    await page.waitForFunction(() => window.__isle.jellyBoard.age() >= 0 && !window.__isle.titleMode);
    await page.waitForTimeout(200);
    const liveStart = await climberAt();
    await page.waitForTimeout(21_000);
    const liveLater = await climberAt();
    check("first game: natural clock advances over at least 20s", liveStart && liveLater && liveLater.age - liveStart.age >= 20, { liveStart, liveLater });
    check("first game: climber naturally leaves the foot and moves up the flank", liveStart && liveLater && liveLater.y > liveStart.y + 0.05 && liveLater.dist < liveStart.dist - 0.05, { liveStart, liveLater });

    const samples = await page.evaluate(() => {
      const jelly = window.__isle.jellyBoard;
      const tile = [...jelly.byHex.values()].find((e) => e.k.kind === "ore").k.tile;
      const p0 = tile.layout.peaks[0];
      const read = () => {
        let c = null;
        tile.group.traverse((o) => {
          if (o.userData?.ref === "climber") c = o;
        });
        return {
          age: jelly.age(),
          dist: +Math.hypot(c.position.x - p0.x, c.position.z - p0.z).toFixed(4),
          y: +c.position.y.toFixed(4),
          sit: c.scale.y < 1,
          peakR: p0.r,
        };
      };
      const out = {};
      for (const a of [0, 4, 20, 100, 160, 800]) {
        jelly.setAge(a);
        out[a] = read();
      }
      return out;
    });
    console.log("ages", JSON.stringify(samples));
    check("age 0: at the foot", samples[0].dist > samples[0].peakR * 1.5 && !samples[0].sit, samples[0]);
    check("age 4: still in gear-out near the foot", samples[4].dist > samples[4].peakR && !samples[4].sit, samples[4]);
    check(
      "age 20: climbing (higher and closer than age 0)",
      samples[20].y > samples[0].y + 0.05 && samples[20].dist < samples[0].dist - 0.05 && !samples[20].sit,
      { a0: samples[0], a20: samples[20] },
    );
    // Age 100: mid-climb or gearing after a fall — never sitting on the summit yet.
    check("age 100: not sitting on the summit", !samples[100].sit, samples[100]);
    // Age 160: either on the summit (sit) or mid/late climb / fall recovery — must have left the foot.
    const late = samples[160];
    check(
      "age 160: left the foot (summit, climb, or fall)",
      late.sit || late.dist < late.peakR * 1.2 || late.y > samples[0].y + 0.15,
      late,
    );
    // If the seeded story reaches the top by 160s without a late fall, he sits.
    if (late.sit) check("age 160: on the summit when seated", late.dist < 0.05, late);
    // The seed is fixed (676: he reaches the top at the first try), so age 160 has one right answer: 8 s of gear and a 150 s climb are over.
    check("age 160: this seed's climber sits on the summit", late.sit && late.dist < 0.05, late);
    check("age 800: all seeded retries have ended on the summit", samples[800].sit && samples[800].dist < 0.05, samples[800]);

    await screenshotAge(4, "1280x720");
    await screenshotAge(160, "1280x720");

    // Rematch / new deal: a fresh island, climber story restarts at age 0.
    const afterRematch = await nextBoard(() => page.evaluate(() => window.__emberisle.getState().startHotseat(4)));
    check("rematch: new board and next fixed seed", afterRematch.newBoard && afterRematch.seed === 677, afterRematch);
    check("rematch: natural age below 2s at the foot on a new board", afterRematch.age >= 0 && afterRematch.age < 2 && afterRematch.dist > afterRematch.peakR * 1.5 && !afterRematch.sit, afterRematch);

    await ctx.close();
  }

  // --- Phone viewport screenshots at two ages ---
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await ctx.addInitScript(() => {
      localStorage.setItem("emberisle-jelly", "full");
      localStorage.setItem("emberisle-water", "simple");
    });
    page = await ctx.newPage();
    await page.goto(`http://127.0.0.1:${port}/`);
    await seedHotseat();
    await page.getByRole("button", { name: "Pass and play", exact: true }).click();
    await page.waitForFunction(() => window.__isle?.landReady && window.__isle.jellyBoard && !window.__isle.titleMode, null, { timeout: 180_000 });
    await screenshotAge(4, "390x844");
    await screenshotAge(160, "390x844");
    await ctx.close();
  }

  // --- Board built after the lobby: start age when play begins, not when the demo aged ---
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    await ctx.addInitScript(() => {
      localStorage.setItem("emberisle-jelly", "full");
      localStorage.setItem("emberisle-water", "simple");
    });
    page = await ctx.newPage();
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForFunction(() => window.__isle?.landReady && window.__isle.jellyBoard, null, { timeout: 180_000 });
    // Linger longer than the allowed initial play age, so a clock started on the title fails.
    await clockRuns(4);
    const lingered = await climberAt();
    check("lobby/title linger: still age 0 at the foot", lingered && lingered.age === 0 && !lingered.sit && lingered.dist > lingered.peakR, lingered);
    await seedHotseat();
    const justPlay = await nextBoard(() => page.getByRole("button", { name: "Pass and play", exact: true }).click());
    check("after lobby: a newly built board uses the fixed seed", justPlay.newBoard && justPlay.seed === 676, justPlay);
    check(
      "after lobby: natural play age below 2s, excluding the 4s title linger",
      justPlay.age >= 0 && justPlay.age < 2 && !justPlay.sit && justPlay.dist > justPlay.peakR,
      justPlay,
    );
    await ctx.close();
  }

  // --- #976: the climb reads as climbing (rope, hands and feet in turn), and a fall ends at the foot, inside the hex ---
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    await ctx.addInitScript(() => {
      localStorage.setItem("emberisle-jelly", "full");
      localStorage.setItem("emberisle-water", "simple");
    });
    page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForFunction(() => typeof window.__emberisle?.getState().startHotseat === "function", null, { timeout: 30_000 });
    // Seed 677: this island's first climber falls (seed 676's reaches the top first time).
    await page.evaluate(() => {
      const random = Math.random;
      Math.random = () => 677 / 1e9;
      try { window.__emberisle.getState().startHotseat(4); } finally { Math.random = random; }
    });
    await page.waitForFunction(() => window.__emberisle.getState().screen === "play" && window.__isle?.landReady && window.__isle.jellyBoard && !window.__isle.titleMode, null, { timeout: 180_000 });
    const story = await page.evaluate(() => {
      const jelly = window.__isle.jellyBoard;
      const tile = [...jelly.byHex.values()].find((e) => e.k.kind === "ore").k.tile;
      const p0 = tile.layout.peaks[0];
      const find = (ref) => { const out = []; tile.group.traverse((o) => { if (o.userData?.ref === ref) out.push(o); }); return out; };
      const [rope] = find("climber-rope");
      const [stake] = find("climber-stake");
      const arms = find("climber-arm");
      const read = (a) => {
        jelly.setAge(a);
        return { rope: !!rope?.visible, ropeLen: rope ? +rope.scale.y.toFixed(4) : 0, arms: arms.map((o) => +o.rotation.z.toFixed(3)) };
      };
      // The first fall: the first age (1 s steps) at which a skeleton lies on the ground.
      let fall = -1, bones = null;
      for (let a = 0; a <= 600 && fall < 0; a++) {
        jelly.setAge(a);
        const shown = find("skeleton").filter((o) => o.visible);
        if (shown.length) (fall = a), (bones = shown[0].position);
      }
      // The hex is a flat-sided hexagon of inradius CORNER_R * sqrt(3) / 2 = 0.97 around the tile's centre.
      const hexDist = (x, z) => Math.max(Math.abs(x), Math.abs(0.5 * x + (Math.sqrt(3) / 2) * z), Math.abs(0.5 * x - (Math.sqrt(3) / 2) * z));
      return {
        stake: !!stake?.visible,
        arms: arms.length,
        a20: read(20), a214: read(21.4), a4: read(4), a160: read(160),
        fall,
        land: bones && { fromPeak: +Math.hypot(bones.x - p0.x, bones.z - p0.z).toFixed(4), hexDist: +hexDist(bones.x, bones.z).toFixed(4), peakR: +p0.r.toFixed(4) },
      };
    });
    console.log("976", JSON.stringify(story));
    check("976: the stake stands at the foot of the face", story.stake, story);
    check("976: the climber has two arms on their own pivots", story.arms === 2, story.arms);
    check("976: climbing at age 20, he is roped to the stake", story.a20.rope && story.a20.ropeLen > 0.05, story.a20);
    check("976: during gear-out (age 4) the rope is still coiled", !story.a4.rope, story.a4);
    check(
      "976: hands in turn, the reaching arm swaps from one step (1.4 s) to the next",
      story.a20.arms[0] !== story.a20.arms[1] && Math.sign(story.a20.arms[0] - story.a20.arms[1]) !== Math.sign(story.a214.arms[0] - story.a214.arms[1]),
      { a20: story.a20.arms, a214: story.a214.arms },
    );
    check("976: seed 677's climber falls", story.fall > 0, story.fall);
    check("976: the fall ends inside the hex", story.land && story.land.hexDist < 0.97, story.land);
    // At the base of the peak: within two of its radii of its centre (the old landing, by the pack, was 0.71 here).
    check("976: the fall ends at the base of the peak, not out across the hex", story.land && story.land.fromPeak < story.land.peakR * 2, story.land);
    await ctx.close();
  }

  // --- Reduced motion: holds still at the foot ---
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: "reduce" });
    await ctx.addInitScript(() => {
      localStorage.setItem("emberisle-jelly", "full");
      localStorage.setItem("emberisle-water", "simple");
    });
    page = await ctx.newPage();
    await page.goto(`http://127.0.0.1:${port}/`);
    await seedHotseat();
    await page.getByRole("button", { name: "Pass and play", exact: true }).click();
    await page.waitForFunction(() => window.__isle?.landReady && window.__isle.jellyBoard && window.__isle.wasCalm, null, { timeout: 180_000 });
    const a = await climberAt();
    // Kept on purpose: this proves nothing moves. Under reduced motion the board clock is stopped, so there is no state to wait on.
    await page.waitForTimeout(2000);
    const b = await climberAt();
    check("reduced motion: age stays 0", a && a.age === 0 && b && b.age === 0, { a, b });
    check("reduced motion: holds at the foot", a && b && a.dist === b.dist && !a.sit && !b.sit, { a, b });
    await ctx.close();
  }

  assert.equal(errors.length, 0, `climber-prove failed: ${errors.join("; ")}`);
  console.log("climber-prove: ok");
} finally {
  await browser.close();
  await vite.close();
}
