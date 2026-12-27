// #3352: from the phone's default view a stronghold reads apart from an outpost, and the buildings lead, not the paths.
// In a real practice game at 390x844, on the board as drawn. Each piece is drawn alone: the pixels that differ between a
// frame with it and a frame without it are the piece (its shadow is off for both).
// 1. A stronghold's drawn box is at least 1.4 times an outpost's, in height or in width.
// 2. A path that runs up the screen is at most 0.6 of an outpost's width.
// 3. On every land, every seat's outpost, stronghold and path is ringed as docs/design/pieces.md says: its darkest and lightest
//    parts are its dark and cream rims (7:1 apart), and the better of the two stands 3:1 or more from that land.
// Zero console errors. Run: npm run piece-outlines-prove
import assert from "node:assert/strict";
import { createServer } from "vite";
import { chromium } from "./proof-browser.mjs";

const PORT = Number(process.env.VITE_PORT) || 8352;
const STEP_MS = 90_000;
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const errors = [];

let code = 0;
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
  const page = await ctx.newPage();
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__emberisle && window.__isle, null, { timeout: STEP_MS });
  await page.evaluate(() => window.__emberisle.getState().startAi());
  await page.waitForFunction(() => window.__emberisle.getState().state && window.__isle.lastState && window.__isle.landReady, null, { timeout: STEP_MS });
  await page.evaluate(() => window.__emberisle.setState({ runBots: () => {} }));

  // One seat's piece of this kind beside every land, then each drawn alone.
  const measure = (kind, seat) =>
    page.evaluate(async ({ kind, seat }) => {
      const { hexToWorld } = await import("/src/lib/game/hex.ts");
      const isle = window.__isle;
      const st = structuredClone(isle.lastState);
      for (const v of st.vertices) v.building = null;
      for (const e of st.edges) e.path = null;
      st.phase = "main";
      st.seq += 1;
      const mid = new Map(st.hexes.map((h) => [h.id, hexToWorld(h.q, h.r)]));
      const at = new Map(st.vertices.map((v) => [v.id, v]));
      const spots = [];
      const taken = new Set();
      const p = st.players[seat];
      const count = (land) => st.hexes.filter((h) => h.terrain === land).length;
      // The rarest land first, so a neighbour never takes the one waste hex's edges.
      for (const land of [...new Set(st.hexes.map((h) => h.terrain))].sort((a, b) => count(a) - count(b))) {
        for (const h of st.hexes.filter((x) => x.terrain === land)) {
          const m = mid.get(h.id);
          const near = (v) => Math.hypot(v.x - m.x, v.z - m.z) < 1.2;
          // A path that runs up the screen, so its drawn box is its width; a building on any corner.
          const pick = kind === "path"
            ? st.edges.find((e) => !taken.has(e.id) && near(at.get(e.va)) && near(at.get(e.vb)) && Math.abs(at.get(e.va).x - at.get(e.vb).x) < 0.01)
            : st.vertices.find((v) => !taken.has(v.id) && near(v));
          if (!pick) continue;
          taken.add(pick.id);
          if (kind === "path") pick.path = p.id;
          else pick.building = { kind, playerId: p.id };
          spots.push({ key: `${kind === "path" ? "e" : "v"}:${pick.id}`, land, seat: p.name, mid: m });
          break;
        }
      }
      isle.setBoard(st, isle.lastHi, false);

      const src = isle.renderer.domElement;
      const copy = document.createElement("canvas");
      copy.width = src.width;
      copy.height = src.height;
      const g = copy.getContext("2d", { willReadFrequently: true });
      const frame = () => {
        isle.draw();
        g.drawImage(src, 0, 0);
        return g.getImageData(0, 0, copy.width, copy.height).data;
      };
      const lin = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      const lum = (d, i) => 0.2126 * lin(d[i]) + 0.7152 * lin(d[i + 1]) + 0.0722 * lin(d[i + 2]);
      const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

      const all = [...isle.pieces.children];
      for (const o of all) {
        o.visible = false;
        o.castShadow = false;
      }
      const bare = frame();
      return spots.map((s) => {
        const o = all.find((x) => x.userData.key === s.key);
        o.visible = true;
        const d = frame();
        o.visible = false;
        let [x0, x1, y0, y1] = [Infinity, -1, Infinity, -1];
        const lums = [];
        for (let i = 0; i < d.length; i += 4) {
          if (Math.abs(d[i] - bare[i]) + Math.abs(d[i + 1] - bare[i + 1]) + Math.abs(d[i + 2] - bare[i + 2]) < 24) continue;
          const x = (i / 4) % copy.width;
          const y = Math.floor(i / 4 / copy.width);
          x0 = Math.min(x0, x);
          x1 = Math.max(x1, x);
          y0 = Math.min(y0, y);
          y1 = Math.max(y1, y);
          lums.push(lum(d, i));
        }
        // The land beside the piece: a patch of the bare frame, a third of the way from the piece to the hex's middle.
        const q = o.position.clone();
        q.x += (s.mid.x - q.x) * 0.33;
        q.z += (s.mid.z - q.z) * 0.33;
        q.project(isle.camera);
        const cx = Math.round(((q.x + 1) / 2) * copy.width);
        const cy = Math.round(((1 - q.y) / 2) * copy.height);
        const ground = [];
        for (let y = cy - 3; y <= cy + 3; y++) for (let x = cx - 3; x <= cx + 3; x++) ground.push(lum(bare, (y * copy.width + x) * 4));
        const land = mean(ground);
        lums.sort((a, b) => a - b);
        const n = Math.max(1, Math.round(lums.length * 0.08));
        const [dark, light] = [mean(lums.slice(0, n)), mean(lums.slice(-n))];
        return { ...s, w: x1 - x0 + 1, h: y1 - y0 + 1, px: lums.length, rim: Math.max(ratio(dark, land), ratio(light, land)), rims: ratio(dark, light) };
      });
    }, { kind, seat });

  const size = {};
  const weak = [];
  for (const kind of ["outpost", "stronghold", "path"]) {
    const all = [];
    for (let seat = 0; seat < 4; seat++) all.push(...(await measure(kind, seat)));
    assert.equal(new Set(all.map((s) => `${s.land} ${s.seat}`)).size, 24, `${kind}: four seats on six lands`);
    const mean = (k) => all.reduce((n, s) => n + s[k], 0) / all.length;
    size[kind] = { w: mean("w"), h: mean("h") };
    const low = (k) => all.reduce((a, b) => (b[k] < a[k] ? b : a));
    const [land, rims] = [low("rim"), low("rims")];
    console.log(`${kind}: drawn ${size[kind].w.toFixed(1)} x ${size[kind].h.toFixed(1)} px; lowest rim against a land ${land.rim.toFixed(2)} (${land.seat} on ${land.land}), rims ${rims.rims.toFixed(2)} apart (${rims.seat} on ${rims.land})`);
    weak.push(...all.filter((s) => s.rim < 3 || s.rims < 7).map((s) => `${kind} ${s.seat} on ${s.land}: ${s.rim.toFixed(2)}, rims ${s.rims.toFixed(2)}`));
  }
  const { outpost, stronghold, path } = size;
  const taller = stronghold.h / outpost.h;
  const wider = stronghold.w / outpost.w;
  const thin = path.w / outpost.w;
  console.log(`a stronghold is ${taller.toFixed(2)} times an outpost's height, ${wider.toFixed(2)} times its width; a path is ${thin.toFixed(2)} of its width`);
  const fails = [];
  if (Math.max(taller, wider) < 1.4) fails.push(`1. a stronghold is only ${Math.max(taller, wider).toFixed(2)} times an outpost, want 1.4`);
  if (thin > 0.6) fails.push(`2. a path is ${thin.toFixed(2)} of an outpost's width, want at most 0.6`);
  if (weak.length) fails.push(`3. a piece is lost on its land: ${weak.join("; ")}`);
  assert.deepEqual(fails, []);
  assert.deepEqual(errors, [], "console errors");
  console.log("piece-outlines-prove: ok");
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
}
process.exit(code);
