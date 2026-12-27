// #3147: the invite page works before its 3D library arrives, or without it, and asks no other site for anything.
// Holds the library's request open and uses the page, lets it arrive late, fails it, and plays the story as usual.
// Run: node scripts/invite-offline-prove.mjs   (INVITE_HTML=<file> tests another copy of the page)

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8193;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const URL_ = `${ORIGIN}/invite.html?code=ABCD`;
const LIBRARY = /three[^/]*\.js(\?|$)/;
const ANSWER_MS = 2000;
// The hash the page pinned while the library came from cdnjs: three.js r128, byte for byte.
const R128 = "dLxUelApnYxpLt6K2iomGngnHO83iUvZytA3YjDUCjT0HDOHKXnVYdf3hU4JjM8uEhxf9nD1/ey98U3t2vZ0qQ==";
// Added after the library: keeps where the camera is, and the canvas's opacity and fades, in every frame the scene draws.
const WATCH_CAMERA = `
;(function () {
  var Camera = THREE.PerspectiveCamera;
  window.__shots = [];
  window.__looks = [];
  var canvas = document.getElementById("scene");
  THREE.PerspectiveCamera = function (a, b, c, d) {
    var cam = new Camera(a, b, c, d), look = cam.lookAt;
    cam.lookAt = function () { window.__looks.push([getComputedStyle(canvas).opacity, canvas.getAnimations().map(function (a) { return a.effect.getTiming().duration; }).join()]); window.__shots.push([cam.position.x, cam.position.y, cam.position.z]); return look.apply(cam, arguments); };
    return cam;
  };
})();`;

const failures = [];
async function check(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`FAIL ${name}: ${String(e.message ?? e).split("\n")[0]}`);
  }
}

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});

// Opens the invite. `library` is "held" (no answer until release()), "failed" or "served".
async function open(library) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const seen = { asked: [], errors: [] };
  page.on("request", (r) => seen.asked.push(r.url()));
  page.on("pageerror", (e) => seen.errors.push(String(e)));
  if (process.env.INVITE_HTML) {
    await page.route(/\/invite\.html/, (r) => r.fulfill({ contentType: "text/html", body: readFileSync(process.env.INVITE_HTML, "utf8") }));
  }
  let release;
  const held = new Promise((done) => (release = done));
  await page.route(LIBRARY, async (route) => {
    if (library === "failed") return route.abort();
    if (library === "held") await held;
    try {
      const res = await route.fetch();
      await route.fulfill({ response: res, body: (await res.text()) + WATCH_CAMERA });
    } catch {
      // the page closed, or another site did not answer
    }
  });
  await page.goto(URL_, { waitUntil: "commit" });
  await page.getByText("Tap to follow the lanterns").waitFor();
  return { page, seen, release, close: () => (release(), ctx.close()) };
}
const has = (page, selector) => page.waitForSelector(selector, { state: "attached", timeout: ANSWER_MS });

try {
  await check("the library is three.js r128, unchanged", () => {
    const got = createHash("sha512").update(readFileSync("public/vendor/three-r128.min.js")).digest("base64");
    assert.equal(got, R128);
  });

  await check("library held: a tap starts the story within 2 s", async () => {
    const t = await open("held");
    try {
      await t.page.tap("#begin");
      await has(t.page, "#p-hello:not(.on)");
      await t.page.waitForSelector("#p-ask.on", { timeout: 10_000 });
      assert.equal(await t.page.evaluate(() => typeof window.THREE), "undefined", "the library must still be held");
    } finally {
      await t.close();
    }
  });

  await check("library held: Skip to map answers within 2 s, then Join table opens the table within 2 s", async () => {
    const t = await open("held");
    try {
      await t.page.tap("#skip");
      await has(t.page, "#skip.gone");
      await t.page.waitForSelector("#p-reveal.on", { timeout: 10_000 });
      assert.equal(await t.page.evaluate(() => typeof window.THREE), "undefined", "the library must still be held");
      await t.page.tap("#join");
      await t.page.waitForURL(`${ORIGIN}/?code=ABCD&play=1`, { waitUntil: "commit", timeout: ANSWER_MS });
    } finally {
      await t.close();
    }
  });

  await check("library late: the scene fades in on the map, and the guest stays on the map step", async () => {
    const t = await open("held");
    try {
      await t.page.tap("#skip");
      await has(t.page, "#skip.gone");
      // The camera's two moves to the map take 3.6 s. The library arrives after both would have ended.
      await t.page.evaluate(() => (window.__skipped = performance.now()));
      await t.page.waitForSelector("#p-reveal.on", { timeout: 10_000 });
      await t.page.waitForFunction(() => performance.now() - window.__skipped > 4000, null, { timeout: 10_000 });
      await t.page.evaluate(() => {
        window.__left = false;
        const panel = document.getElementById("p-reveal");
        new MutationObserver(() => (window.__left ||= !panel.classList.contains("on"))).observe(panel, { attributes: true });
      });
      t.release();
      await t.page.waitForFunction(() => window.__shots?.length >= 3, null, { timeout: 20_000 });
      // The camera sways up to 0.25 where it rests. Any move between steps is far longer.
      const { shots, looks, left } = await t.page.evaluate(() => ({ shots: window.__shots, looks: window.__looks, left: window.__left }));
      assert.deepEqual([looks[0][0], looks[1][1]], ["0", "450"], "a late scene must fade in over 450 ms from its first frame");
      await t.page.waitForFunction(() => getComputedStyle(document.getElementById("scene")).opacity === "1", null, { timeout: 10_000 });
      const [x, y, z] = shots[0];
      assert.ok(y > 15 && z > 10 && Math.abs(x) < 0.3, `the first frame must show the map from above, camera at ${shots[0]}`);
      for (const s of shots) assert.ok(Math.hypot(s[0] - x, s[1] - y, s[2] - z) < 0.6, `the camera must not travel: ${shots[0]} to ${s}`);
      assert.equal(left, false, "the map step must stay on");
      assert.deepEqual(t.seen.errors, []);
    } finally {
      await t.close();
    }
  });

  await check("library just after a second tap: the scene opens from the question step, not the title", async () => {
    const t = await open("held");
    try {
      await t.page.tap("#begin");
      await has(t.page, "#p-hello:not(.on)");
      // The camera's move to the question takes 2.8 s. The second tap comes after it would have ended.
      await t.page.evaluate(() => (window.__begun = performance.now()));
      await t.page.waitForSelector("#p-ask.on", { timeout: 10_000 });
      await t.page.waitForFunction(() => performance.now() - window.__begun > 3200, null, { timeout: 10_000 });
      await t.page.tap("#yes");
      t.release();
      await t.page.waitForFunction(() => window.__shots?.length > 0, null, { timeout: 20_000 });
      // The title rests at z 62 and the question at z 37. From the question the camera only moves nearer.
      const first = await t.page.evaluate(() => window.__shots[0]);
      assert.ok(first[2] < 38, `the first frame must be at the question or past it, camera at ${first}`);
      assert.deepEqual(t.seen.errors, []);
    } finally {
      await t.close();
    }
  });

  await check("library failed: the story still runs to Join table", async () => {
    const t = await open("failed");
    try {
      await t.page.tap("#begin");
      await t.page.waitForSelector("#p-ask.on", { timeout: 10_000 });
      await t.page.tap("#yes");
      await t.page.waitForSelector("#p-reveal.on", { timeout: 10_000 });
      assert.deepEqual(t.seen.errors, []);
    } finally {
      await t.close();
    }
  });

  await check("library served: the scene draws, and the page asks no other site for anything", async () => {
    const t = await open("served");
    const askNoOther = () => {
      const others = t.seen.asked.filter((u) => !/^(data|blob):/.test(u) && new URL(u).origin !== ORIGIN);
      assert.deepEqual(others, [], `requests to other sites: ${others}`);
    };
    try {
      askNoOther();
      await t.page.tap("#begin");
      await t.page.waitForSelector("#p-ask.on", { timeout: 10_000 });
      await t.page.tap("#yes");
      await t.page.waitForSelector("#p-reveal.on", { timeout: 10_000 });
      askNoOther();
      await t.page.waitForFunction(() => window.__shots?.length > 0, null, { timeout: 20_000 });
      assert.ok(t.seen.asked.some((u) => LIBRARY.test(u)), "the page must ask for the library");
      assert.deepEqual(t.seen.errors, []);
    } finally {
      await t.close();
    }
  });
} finally {
  await browser.close();
  await vite.close();
}
if (failures.length) {
  console.log(`FAIL invite-offline-prove: ${failures.length} failed`);
  process.exit(1);
}
console.log("PASS invite-offline-prove");
