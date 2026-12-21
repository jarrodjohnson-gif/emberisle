// #237: the wayfarer stands beside the token (#633: on the waste, its centre), hops (not slides), and the target hexes wear a band. Checks from docs/design/wayfarer.md.
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8092;
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();

const errors = [];
const fails = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : " " + JSON.stringify(detail)}`);
  if (!ok) fails.push(name);
};

// 5. Contrast: WCAG 2 relative luminance, the same formula docs/design/pieces.md uses.
const lum = (hex) => {
  const c = [16, 8, 0].map((s) => ((hex >> s) & 255) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
check("contrast #2b2420 on #f4ead6 >= 10", contrast(0x2b2420, 0xf4ead6) >= 10, contrast(0x2b2420, 0xf4ead6).toFixed(2));

const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage({ viewport: { width: 640, height: 400 } });
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.getByRole("button", { name: "Play with bots", exact: true }).click();

  const setup = await page.evaluate(async () => {
    const g = window.__emberisle;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 400; i++) {
      const s = g.getState();
      const st = s.state;
      if (st.phase !== "setupSettle" && st.phase !== "setupRoad") return st.phase;
      if (st.current === s.localId) {
        const hi = s.highlights();
        if (st.phase === "setupSettle") s.pickVertex(hi.vertices[0]);
        else s.pickEdge(hi.edges[0]);
      }
      await sleep(100);
    }
    return "stuck";
  });
  check("setup finished", setup !== "stuck", setup);

  // topOf lives in the renderer module; import it through vite so the proof does not copy its constants.
  const probe = async (fn, arg) => page.evaluate(fn, arg);
  await page.evaluate(async () => {
    window.__topOf = (await import("/src/lib/scene/isle-renderer.ts")).topOf;
    window.__worldOfHex = (await import("/src/lib/game/board.ts")).worldOfHex;
    // Where he stands (#633): the waste's centre (no token there); on a numbered hex beside the token, 0.43 to its left as the
    // camera looks (azimuth DIORAMA_AZIMUTH), on the scene's ground there (the flat cap until the scenes are in).
    const az = (await import("/src/lib/scene/mobile-fit.ts")).DIORAMA_AZIMUTH;
    window.__spot = (h) => {
      const w = window.__worldOfHex(h);
      if (h.pip === null) return { x: w.x, y: window.__topOf(h.terrain), z: w.z };
      const [dx, dz] = [-Math.cos(az) * 0.43, Math.sin(az) * 0.43];
      const g = window.__isle.jellyBoard?.groundAt(h.id, dx, dz);
      return { x: w.x + dx, y: Number.isFinite(g) ? g : window.__topOf(h.terrain), z: w.z + dz };
    };
  });
  // Positive wait (was a fixed 1500 ms): until the render loop has gone idle (the board has stopped moving, so ground heights are
  // final) and the wayfarer stands on his spot with no walk running, the state check 1 reads.
  await page
    .waitForFunction(
      () => {
        const st = window.__emberisle.getState().state;
        const w = window.__spot(st.hexes.find((x) => x.id === st.robberHex));
        const p = window.__isle.wayfarer.position;
        return performance.now() > window.__isle.busyUntil && !window.__isle.walk && Math.abs(p.y - w.y) <= 0.001 && Math.abs(p.x - w.x) <= 0.001 && Math.abs(p.z - w.z) <= 0.001;
      },
      null,
      { timeout: 10000 },
    )
    .catch(() => {});

  // 1. On his spot (the first board puts him on the wastes, which have no token, so the centre of the cap).
  const on = await probe(() => {
    const isle = window.__isle;
    const st = window.__emberisle.getState().state;
    const h = st.hexes.find((x) => x.id === st.robberHex);
    const w = window.__spot(h);
    const p = isle.wayfarer.position;
    return { dy: p.y - w.y, dx: p.x - w.x, dz: p.z - w.z, walking: !!isle.walk };
  });
  check("1 on his spot", !on.walking && Math.abs(on.dy) <= 0.001 && Math.abs(on.dx) <= 0.001 && Math.abs(on.dz) <= 0.001, on);

  // 2. Hops, not a slide: move the robber to a hex two hexes away in a straight line.
  const hop = await probe(async () => {
    const g = window.__emberisle;
    const isle = window.__isle;
    const st = structuredClone(g.getState().state);
    const from = st.hexes.find((x) => x.id === st.robberHex);
    const fw = window.__worldOfHex(from);
    const to = st.hexes.find((x) => {
      const w = window.__worldOfHex(x);
      return Math.abs(Math.hypot(w.x - fw.x, w.z - fw.z) - 2 * 1.12 * Math.sqrt(3)) < 0.05;
    });
    const face = window.__spot(to).y;
    // Software GL renders ~7 frames a second, too few to see a 300 ms hop. Run the renderer's own tick on a virtual clock in 50 ms steps.
    let vt = isle.clock.getElapsed();
    isle.clock.getElapsed = () => vt;
    // The virtual clock stands for "now", so no real time has passed since its last frame (startWalk adds that gap).
    isle.lastFrame = performance.now();
    st.robberHex = to.id;
    st.seq += 1;
    g.setState({ state: st, pendingSteal: null, error: null });
    // Each sample's height over the straight line from where he stood to the new face: the walk eases height and ground
    // together, so the fraction of the ground covered is the fraction of the rise (the two faces can differ by a token's lift).
    const stood = isle.wayfarer.position.clone();
    const tw = window.__spot(to);
    const ys = [];
    // Virtual frames must complete real GPU work and yield so WebGL can expose its fence status. Pause the automatic
    // callback while we supply frames, as the old synchronous fixture implicitly did; keep the native fence check.
    // #2078: Chrome's gl.finish() only flushes, so the 3000 ms bound timed the GPU's own work. A one-pixel readPixels
    // waits for every queued draw, however long the GPU takes; the bound then covers only how long WebGL takes to report
    // a fence it has already passed (#2077's fix in payout-flight-prove).
    const frame = async () => {
      const gl = isle.renderer.getContext();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      const until = performance.now() + 3000;
      while (isle.gpuBehind()) {
        if (performance.now() > until) throw new Error("virtual wayfarer GPU fence did not complete");
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      isle.wake();
      const before = isle.renders;
      isle.tick();
      if (isle.renders !== before + 1) throw new Error("virtual wayfarer frame did not draw after real GPU completion");
    };
    window.__wayfarerFrame = frame;
    isle.renderer.setAnimationLoop(null);
    let rises = 0;
    try {
      for (let ms = 0; ms < 700; ms += 50) {
        vt += 0.05;
        await frame();
        const p = isle.wayfarer.position;
        const e = Math.hypot(p.x - stood.x, p.z - stood.z) / Math.hypot(tw.x - stood.x, tw.z - stood.z);
        ys.push(p.y - (stood.y + (face - stood.y) * e));
      }
      for (let i = 1; i < ys.length; i++) if (ys[i - 1] <= 0.2 && ys[i] > 0.2) rises++;
      for (let ms = 700; ms < 1000; ms += 50) {
        vt += 0.05;
        await frame();
      }
    } finally {
      delete isle.clock.getElapsed;
      isle.renderer.setAnimationLoop(isle.tick);
    }
    const w = window.__spot(to);
    const p = isle.wayfarer.position;
    return { rises, max: Math.max(...ys), samples: ys.length, dy: p.y - face, dx: p.x - w.x, dz: p.z - w.z };
  });
  check("2 two hops in 700 ms", hop.rises >= 2, { rises: hop.rises, max: +hop.max.toFixed(3), samples: hop.samples });
  check("2 lands on his new spot (beside the token)", Math.abs(hop.dy) <= 0.001 && Math.abs(hop.dx) <= 0.001 && Math.abs(hop.dz) <= 0.001, hop);

  // 3 and 4. Rings on every legal hex, above the cap.
  const rings = await probe(async () => {
    const g = window.__emberisle;
    const st = structuredClone(g.getState().state);
    st.phase = "robber";
    st.current = g.getState().localId;
    st.discardNeeded = {};
    st.seq += 1;
    g.setState({ state: st, pendingSteal: null, error: null });
    // Positive wait (was a fixed 500 ms): until a ring stands on every legal hex, the state check 3 reads; 10 s ceiling.
    for (let i = 0; i < 200; i++) {
      const hs = g.getState().highlights().hexes;
      const ms = window.__isle.marks.children.filter((m) => m.userData.kind === "hex");
      if (hs.length > 0 && ms.length === hs.length) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const s = g.getState();
    const legal = s.highlights().hexes;
    const marks = window.__isle.marks.children.filter((m) => m.userData.kind === "hex");
    const cur = s.state.hexes.find((h) => h.id === s.state.robberHex);
    return {
      legal: legal.length,
      rings: marks.length,
      hasOwn: marks.some((m) => m.userData.id === s.state.robberHex),
      offsets: marks.map((m) => m.position.y - window.__topOf(s.state.hexes.find((h) => h.id === m.userData.id).terrain)),
      cur: cur.id,
    };
  });
  check("3 a ring on every legal hex, none on the wayfarer's", rings.legal > 0 && rings.rings === rings.legal && !rings.hasOwn, { legal: rings.legal, rings: rings.rings, hasOwn: rings.hasOwn });
  check("4 every ring 0.012 above its cap", rings.offsets.length > 0 && rings.offsets.every((o) => Math.abs(o - 0.012) <= 0.0005), rings.offsets.map((o) => +o.toFixed(4)));

  // #2078: a virtual frame whose GPU work outlasts the 3000 ms fence wait. In Chrome gl.finish() only flushes, so the wait
  // timed the GPU itself. One render's GPU time sizes a queue of about 6 s, the frame fence goes behind it, and the next
  // virtual frame must still complete, slower than the fence wait.
  const slow = await probe(async () => {
    const isle = window.__isle;
    const gl = isle.renderer.getContext();
    const drain = () => {
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      return isle.gpuBehind();
    };
    // Off screen, so no canvas commit holds the page's main thread until the GPU catches up.
    const queue = (n) => {
      isle.renderer.setRenderTarget(isle.composer.renderTarget1);
      for (let i = 0; i < n; i++) isle.renderer.render(isle.scene, isle.camera);
      isle.renderer.setRenderTarget(null);
    };
    isle.renderer.setAnimationLoop(null);
    try {
      drain();
      let t = performance.now();
      queue(20);
      drain();
      const per = Math.max(1, (performance.now() - t) / 20);
      const n = Math.min(2000, Math.ceil(6000 / per));
      queue(n);
      isle.fenceFrame();
      t = performance.now();
      let stuck = null;
      await window.__wayfarerFrame().catch((e) => (stuck = String(e?.message ?? e)));
      return { n, per: Math.round(per), took: Math.round(performance.now() - t), stuck };
    } finally {
      isle.renderer.setAnimationLoop(isle.tick);
    }
  });
  check(`5 a virtual frame behind ${slow.n} queued renders (${slow.per} ms each) completes in ${slow.took} ms`, !slow.stuck && slow.took > 3000, slow.stuck ?? undefined);

  check("no console errors", errors.length === 0, errors);
} finally {
  await browser.close();
  await vite.close();
}
if (fails.length) {
  console.error("wayfarer-prove failed:", fails.join("; "));
  process.exit(1);
}
console.log("wayfarer-prove ok");
