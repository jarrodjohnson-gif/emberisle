// #3237: a placed piece lands with weight. In a real practice game at 390x844, on Playwright's virtual clock (time moves
// only when the proof moves it, in 16 ms frames, so a slow software-GL frame cannot stretch a landing):
// - an outpost and a path show one white ring, from the frame they touch down and not before; it spreads and fades;
// - each piece is at rest and its ring gone by 600 ms after the pick;
// - a second state push while the piece falls, or while the ring spreads, neither loses the ring nor adds another;
// - bots' pieces get the ring too, and a bot still moves 700 ms after the last move, as on main (within 50 ms);
// - a fresh board (a reconnect) draws no ring;
// - under prefers-reduced-motion the piece is at rest on the first frame, no ring is made, and the knock still plays.
// Zero console errors. Run: npm run landing-ripple-prove
import assert from "node:assert/strict";
import { chromium } from "./proof-browser.mjs";
import { pauseHealthClock } from "./health-clock.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8237;
const STEP_MS = 90_000;
const FRAME = 16;
const BOT_MS = 700; // EmberisleApp's wait before each bot move

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const errors = [];

async function open(options) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, ...options });
  const page = await ctx.newPage();
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.clock.install();
  await page.clock.resume();
  await page.addInitScript(() => {
    window.__plays = [];
    HTMLMediaElement.prototype.play = function () {
      window.__plays.push(new URL(this.src).pathname.replace("/audio/", ""));
      return Promise.resolve();
    };
    // The board as the player sees it now: every ring on it, and any piece asked for by key.
    window.__look = (key) => {
      const isle = window.__isle;
      const rings = isle.scene.getObjectByName("landing-ripple")?.children ?? [];
      const p = isle.pieces.children.find((c) => c.userData.key === key);
      return {
        seq: window.__emberisle.getState().state.seq,
        rings: rings.filter((r) => r.visible).map((r) => ({ size: r.scale.x, opacity: r.material.opacity, x: r.position.x, z: r.position.z })),
        made: rings.length,
        rest: !!p && p.position.y === p.userData.restY && p.scale.x === 1 && p.scale.y === 1 && p.scale.z === 1,
        x: p?.position.x,
        z: p?.position.z,
      };
    };
  });
  return { ctx, page };
}

// Roll off until this seat places its first outpost, with the bots held.
async function toMySetup(page) {
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__emberisle && window.__isle);
  await page.keyboard.press("Shift");
  await page.evaluate(() => window.__emberisle.getState().startAi());
  for (;;) {
    const next = await (
      await page.waitForFunction(
        () => {
          const s = window.__emberisle.getState();
          if (!s.state || !window.__isle.lastState || s.state.current !== s.localId) return false;
          return s.state.phase === "rollOff" ? "roll" : s.state.phase === "setupSettle" ? "mine" : false;
        },
        null,
        { timeout: STEP_MS },
      )
    ).jsonValue();
    if (next === "mine") break;
    await page.evaluate(() => window.__emberisle.getState().dispatch({ type: "roll" }));
    await page.waitForFunction(() => {
      const s = window.__emberisle.getState();
      return s.state.phase !== "rollOff" || s.state.current !== s.localId;
    });
  }
  await page.evaluate(() => {
    window.__bots = window.__emberisle.getState().runBots;
    window.__emberisle.setState({ runBots: () => {} });
  });
  await page.waitForFunction(() => window.__isle.landings.length === 0 && window.__look().made === 0 && window.__isle.landReady, null, { timeout: STEP_MS });
}

const pick = (page, kind) =>
  page.evaluate((kind) => {
    const g = window.__emberisle.getState();
    const id = kind === "outpost" ? g.highlights().vertices[0] : g.highlights().edges[0];
    window.__plays = [];
    if (kind === "outpost") g.pickVertex(id);
    else g.pickEdge(id);
    const key = `${kind === "outpost" ? "v" : "e"}:${id}`;
    return { key, ...window.__look(key) };
  }, kind);

// The same board again under the next sequence number, as an online echo brings, through the store.
const push = (page) =>
  page.evaluate(() => {
    const g = window.__emberisle;
    const { state } = g.getState();
    g.setState({ state: { ...state, seq: state.seq + 1 } });
  });

async function film(page, key, ms, at = {}) {
  const out = [];
  for (let t = FRAME; t <= ms; t += FRAME) {
    await page.clock.runFor(FRAME);
    out.push({ t, ...(await page.evaluate((key) => window.__look(key), key)) });
    await at[t]?.();
  }
  return out;
}

let code = 0;
try {
  {
    const { ctx, page } = await open({});
    await toMySetup(page);
    await pauseHealthClock(page);

    for (const [kind, land, repeat] of [["outpost", 280, 96], ["path", 220, 320]]) {
      const first = await pick(page, kind);
      assert.equal(first.rest, false, `${kind}: starts above its spot`);
      const shots = await film(page, first.key, 640, { [repeat]: () => push(page) });
      const seen = shots.filter((s) => s.rings.length);
      assert.ok(seen.length >= 10, `${kind}: a ring shows for ${seen.length} frames`);
      assert.ok(shots.every((s) => s.rings.length <= 1 && s.made <= 1), `${kind}: one ring, also after a repeated state`);
      assert.ok(seen[0].t >= land && seen[0].t <= land + 2 * FRAME, `${kind}: the ring starts at ${seen[0].t} ms, touchdown is ${land} ms`);
      assert.ok(seen.every((s, i) => !i || s.t - seen[i - 1].t === FRAME), `${kind}: the ring is never interrupted`);
      assert.ok(seen.every((s, i) => !i || (s.rings[0].size > seen[i - 1].rings[0].size && s.rings[0].opacity < seen[i - 1].rings[0].opacity)), `${kind}: the ring only spreads and fades`);
      assert.ok(seen.at(-1).rings[0].opacity < 0.2, `${kind}: faded to ${seen.at(-1).rings[0].opacity.toFixed(2)} on its last frame`);
      assert.ok(seen.every((s) => s.rings[0].x === s.x && s.rings[0].z === s.z), `${kind}: the ring is centred on the piece`);
      assert.ok(shots.filter((s) => s.t >= land + FRAME).every((s) => s.rest), `${kind}: at rest from touchdown`);
      const by600 = shots.filter((s) => s.t >= 600);
      assert.ok(by600.length && by600.every((s) => s.rest && s.made === 0), `${kind}: at rest and the ring gone by 600 ms`);
      console.log(`${kind}: ring ${seen[0].t}-${seen.at(-1).t} ms, size ${seen[0].rings[0].size.toFixed(2)} to ${seen.at(-1).rings[0].size.toFixed(2)}; at rest and ring gone at ${by600[0].t} ms`);
    }

    // A second round of placements, if this seat goes last, so the next move is a bot's.
    for (;;) {
      const phase = await page.evaluate(() => {
        const s = window.__emberisle.getState();
        return s.state.current === s.localId ? s.state.phase : "bot";
      });
      if (phase === "bot") break;
      await pick(page, phase === "setupSettle" ? "outpost" : "path");
      await page.clock.runFor(704);
    }

    // Bots: the real loop again. Each move comes 700 ms after the last one, and each piece has its ring.
    await page.evaluate(() => window.__emberisle.setState({ runBots: window.__bots }));
    let last = await page.evaluate(() => window.__look().seq);
    let since = null;
    let ringed = false;
    const gaps = [];
    for (let t = 0; t < 6000 && gaps.length < 3; t += FRAME) {
      await page.clock.runFor(FRAME);
      const now = await page.evaluate(() => {
        const s = window.__emberisle.getState();
        return { ...window.__look(), mine: s.state.current === s.localId };
      });
      ringed ||= now.rings.length === 1;
      if (now.seq === last) continue;
      if (since !== null) {
        assert.ok(ringed, "a bot's piece shows its ring before the bot's next move");
        gaps.push(t - since);
      }
      since = t;
      last = now.seq;
      ringed = false;
      if (now.mine) break;
    }
    assert.ok(gaps.length >= 1, "a bot made two moves in a row");
    assert.ok(gaps.every((g) => Math.abs(g - BOT_MS) <= 50), `bot moves ${gaps.join(", ")} ms apart, ${BOT_MS} on main`);
    console.log(`bots: moves ${gaps.join(", ")} ms apart, each piece with its ring`);

    // A reconnect's first board ends a ring in flight and draws none.
    await page.evaluate(() => window.__emberisle.setState({ runBots: () => {} }));
    await page.clock.runFor(704);
    const fresh = await page.evaluate(() => {
      const isle = window.__isle;
      const add = () => {
        const st = structuredClone(isle.lastState);
        st.vertices.find((v) => !v.building).building = { kind: "outpost", playerId: st.players[0].id };
        st.seq += 1;
        return st;
      };
      isle.setBoard(add(), isle.lastHi, false);
      const live = window.__look().made;
      const st = add();
      isle.lastSeq = -1;
      isle.setBoard(st, isle.lastHi, false);
      return { live, fresh: window.__look().made };
    });
    assert.deepEqual(fresh, { live: 1, fresh: 0 }, "a fresh board draws no ring");
    console.log("fresh board: no ring");
    await ctx.close();
  }

  {
    const { ctx, page } = await open({ reducedMotion: "reduce" });
    await toMySetup(page);
    await pauseHealthClock(page);
    for (const [kind, file] of [["outpost", "drop_003.wav"], ["path", "drop_002.wav"]]) {
      const first = await pick(page, kind);
      assert.ok(first.rest && first.made === 0, `reduced motion: ${kind} at rest on the first frame, no ring`);
      const shots = await film(page, first.key, 640);
      assert.ok(shots.every((s) => s.rest && s.made === 0), `reduced motion: ${kind} never moves or rings`);
      assert.ok((await page.evaluate(() => window.__plays)).includes(file), `reduced motion: the ${kind}'s knock still plays`);
    }
    console.log("reduced motion: at rest on the first frame, no ring, the knock plays");
    await ctx.close();
  }

  assert.deepEqual(errors, [], "console errors");
  console.log("landing-ripple-prove: ok");
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
}
process.exit(code);
