// #3178: the shared piece shapes (#3048) stay on the graphics card between moves, and leave it with the renderer. In the browser
// at 390x844, on a six-seat board with 78 pieces:
// 1. a state change with no new piece sends under 100 KB to the card, and so does one more path (it was several MB: every shape again);
// 2. opening and closing a second board ten times leaves no listener of a closed renderer on any shape, and the first board, which
//    shares the shapes, sends them again and goes on;
// 3. a lost graphics context leaves none either, for shapes in play or not, and the shapes are sent again after the return.
// three keeps one "dispose" listener on a shape for each renderer that has it on the card, so listeners count the copies.
// Run: npm run piece-upload-prove. Port from VITE_PORT, default 8471.
import assert from "node:assert/strict";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8471;
const LIMIT = 100 * 1024;
const OPENS = 10;

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true, hmr: false }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
let code = 0;
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(60_000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() => {
    window.__sent = 0;
    const P = WebGL2RenderingContext.prototype;
    for (const [name, at] of [["bufferData", 1], ["bufferSubData", 2]]) {
      const real = P[name];
      P[name] = function (...a) {
        window.__sent += a[at]?.byteLength ?? 0;
        return real.apply(this, a);
      };
    }
  });
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__emberisle && window.__isle?.landReady);

  await page.evaluate(() => {
    const G = window.__emberisle;
    const until = async (ok, what) => {
      for (const t0 = performance.now(); !ok(); ) {
        if (performance.now() - t0 > 60_000) throw new Error(`no ${what} in 60 s`);
        await new Promise((r) => requestAnimationFrame(r));
      }
    };
    const drawn = (isle, n = 2) => {
      const from = isle.renders;
      return until(() => isle.renders >= from + n, "new frame");
    };
    window.__t = {
      until, drawn,
      // Puts a board up, and gives the bytes sent until two frames have drawn it.
      show: async (state) => {
        window.__sent = 0;
        G.setState({ state });
        if (window.__isle.lastState !== state) throw new Error("the board did not take the state");
        await drawn(window.__isle);
        return window.__sent;
      },
      shapes: (isle) => [...new Set(isle.pieces.children.map((m) => m.geometry))],
      copies: (shapes) => shapes.map((g) => g._listeners?.dispose?.length ?? 0),
    };
  });
  await page.evaluate(() => {
    const G = window.__emberisle;
    G.setState({ runBots() {}, seatCount: 6 });
    G.getState().startAi();
  });
  await page.waitForFunction(() => window.__emberisle.getState().state && window.__isle.landReady && window.__isle.lastState === window.__emberisle.getState().state);

  // Eight paths, three outposts and two strongholds a seat.
  const first = await page.evaluate(async () => {
    await __t.drawn(__isle);
    const s = __emberisle.getState().state;
    const seats = s.players.map((p) => p.id);
    window.__late = {
      ...s, seq: s.seq + 1,
      edges: s.edges.map((e, i) => ({ ...e, path: i < seats.length * 8 ? seats[i % seats.length] : null })),
      vertices: s.vertices.map((v, i) => ({ ...v, building: i < seats.length * 5 ? { playerId: seats[i % seats.length], kind: i < seats.length * 3 ? "outpost" : "stronghold" } : null })),
    };
    const sent = await __t.show(__late);
    // The landings have run out.
    await __t.until(() => !__isle.landings.length, "end of the landings");
    window.__shapes = __t.shapes(__isle);
    return { sent, seats: seats.length, pieces: __isle.pieces.children.length, shapes: __shapes.length, copies: __t.copies(__shapes) };
  });
  assert.equal(first.seats, 6, "six seats");
  assert.equal(first.pieces, 78, "78 pieces on the board");
  assert.equal(first.shapes, 18, "one shape per seat and kind");
  assert.ok(first.sent > 10 * LIMIT, `the count sees the shapes go to the card the first time (${first.sent} bytes)`);
  assert.deepEqual(first.copies, Array(18).fill(1), "each shape is on the card once");

  const moves = await page.evaluate(async () => {
    const out = [];
    for (let i = 0; i < 5; i++) {
      const s = __emberisle.getState().state;
      out.push(await __t.show({ ...s, seq: s.seq + 1 }));
    }
    const s = __emberisle.getState().state;
    const free = s.edges.find((e) => !e.path);
    const path = await __t.show({ ...s, seq: s.seq + 1, edges: s.edges.map((e) => (e === free ? { ...e, path: s.players[0].id } : e)) });
    const pieces = __isle.pieces.children.length;
    await __t.show(__late);
    return { out, path, pieces };
  });
  console.log(`     sent to the card: ${first.sent} bytes with the first 78 pieces, then ${moves.out.join(", ")} for a change with no new piece, ${moves.path} with one more path`);
  for (const b of moves.out) assert.ok(b < LIMIT, `a change with no new piece sends under ${LIMIT} bytes: ${b}`);
  assert.equal(moves.pieces, 79, "the new path is on the board");
  assert.ok(moves.path < LIMIT, `one more path sends under ${LIMIT} bytes: ${moves.path}`);
  console.log("ok   a move sends no piece shape again");

  const opens = await page.evaluate(async (n) => {
    const main = await fetch("/src/main.tsx").then((r) => r.text());
    const dep = (name) => main.match(new RegExp(`from\\s+["'](/node_modules/\\.vite/deps/${name}\\.js[^"']*)["']`))?.[1] ?? `/node_modules/.vite/deps/${name}.js`;
    const React = (await import(dep("react"))).default;
    const { createRoot } = (await import(dep("react-dom_client"))).default;
    const IslandCanvas = (await import("/src/components/scene/IslandCanvas.tsx")).default;
    const firstIsle = window.__isle;
    const rows = [];
    for (let i = 0; i < n; i++) {
      const div = document.createElement("div");
      document.body.appendChild(div);
      const root = createRoot(div);
      const before = window.__isle;
      root.render(React.createElement(IslandCanvas));
      await __t.until(() => window.__isle !== before, "second board");
      const second = window.__isle;
      await __t.until(() => Math.min(...__t.copies(__shapes)) === 2, "second board's pieces");
      const shared = __t.shapes(second).every((g) => __shapes.includes(g));
      root.unmount();
      await __t.until(() => second.stopped, "end of the second board");
      div.remove();
      // The first board draws on: it sends the shapes again, and it alone holds them.
      firstIsle.wake();
      await __t.drawn(firstIsle);
      rows.push({ shared, copies: __t.copies(__shapes) });
    }
    window.__isle = firstIsle;
    return rows;
  }, OPENS);
  opens.forEach((o, i) => {
    assert.ok(o.shared, `open ${i + 1}: both boards draw the same shapes`);
    assert.deepEqual(o.copies, Array(18).fill(1), `close ${i + 1}: only the first board holds the shapes`);
  });
  console.log(`ok   ${OPENS} boards opened and closed leave nothing on the 18 shapes, and the first board draws on`);

  const loss = await page.evaluate(async () => {
    const isle = window.__isle;
    // Strongholds go out of play, so three has shapes on the card that no mesh holds.
    await __t.show({ ...__late, seq: __late.seq + 1, vertices: __late.vertices.map((v) => (v.building?.kind === "stronghold" ? { ...v, building: null } : v)) });
    const shown = __t.shapes(isle).length;
    const gl = isle.renderer.getContext();
    const ext = gl.getExtension("WEBGL_lose_context");
    const heard = (type) => new Promise((r) => gl.canvas.addEventListener(type, r, { once: true }));
    const rows = [];
    for (let i = 0; i < 3; i++) {
      const lost = heard("webglcontextlost");
      ext.loseContext();
      await lost;
      const gone = __t.copies(__shapes);
      // A browser takes no return while it is still telling the page of the loss.
      await new Promise((r) => setTimeout(r, 50));
      const back = heard("webglcontextrestored");
      ext.restoreContext();
      await back;
      // A frame drawn on the lost context can leave a fence that never ends; #3111 mends that.
      isle.dropFence();
      isle.wake();
      await __t.drawn(isle);
      rows.push({ gone, copies: __t.copies(__t.shapes(isle)) });
    }
    const sent = await __t.show({ ...__late, seq: __late.seq + 2 });
    return { shown, rows, sent, copies: __t.copies(__shapes) };
  });
  assert.equal(loss.shown, 12, "the strongholds are out of play");
  loss.rows.forEach((r, i) => {
    assert.deepEqual(r.gone, Array(18).fill(0), `loss ${i + 1}: nothing is left on a shape`);
    assert.deepEqual(r.copies, Array(12).fill(1), `return ${i + 1}: the pieces are on the card again, once`);
  });
  assert.deepEqual(loss.copies, Array(18).fill(1), "the strongholds come back into play, once each");
  console.log("ok   three lost contexts leave nothing behind, and the pieces are sent again");

  assert.deepEqual(errors, [], "page errors");
  console.log("piece-upload-prove: PASS");
} catch (e) {
  console.error(e.message ?? e);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
}
process.exit(code);
