// Living ocean is decoration: bounds, timing, picks, state isolation, pausing and GPU/mesh budget.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const port = Number(process.env.VITE_PORT || 8172);
const vite = await createServer({ server: { host: "127.0.0.1", port, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];
mkdirSync("test-results/jelly", { recursive: true });
// Both freeze checks wait for something NOT to happen, so they keep the original time floor and also need real rendered frames:
// a slow CI machine that draws only a few frames in that time can no longer pass them for free. The 30 s ceiling fails with a clear message.
const quiet = (page, ms, frames) => page.waitForFunction(([ms, frames]) => {
  const w = window.__quiet ||= { t0: performance.now(), n: 0, tick() { w.n++; requestAnimationFrame(w.tick); } };
  if (!w.started) { w.started = true; w.t0 = performance.now(); requestAnimationFrame(w.tick); }
  return performance.now() - w.t0 >= ms && w.n >= frames ? (delete window.__quiet, true) : false;
}, [ms, frames], { polling: 50, timeout: 30_000 });
const settle = page => page.waitForFunction(() => !window.__isle.refitDue && !window.__isle.glide);
try {
  for (const [width, height, phone] of [[1280,720,false],[390,844,true],[844,390,true]]) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: phone, isMobile: phone });
    // The crystal sea (crystal-water.md), whatever the probe would pick on software GL: the visitors ride its waves.
    await context.addInitScript(() => localStorage.setItem("emberisle-water", "crystal"));
    // The full Hex Jelly scenes, where software GL would build the lite board (jelly-board.md).
    await context.addInitScript(() => localStorage.setItem("emberisle-jelly", "full"));
    const page = await context.newPage();
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => m.type() === "error" && errors.push(m.text()));
    await page.goto(`http://127.0.0.1:${port}`);
    await page.getByRole("button", { name: "Pass and play", exact: true }).click();
    await page.waitForFunction(() => window.__isle?.lastState && window.__isle.landReady, null, { timeout: 120_000 });
    await page.evaluate(() => {
      const g = window.__emberisle, state = structuredClone(g.getState().state);
      state.phase = "main"; state.current = state.players[0].id; state.dice = [3,5]; state.seq++;
      state.players.forEach(p => p.resources = { timber:4, clay:3, wool:2, grain:5, ore:2 });
      state.vertices.find(v => v.hexes.length === 3).building = { playerId: state.current, kind: "outpost" };
      g.setState({ state, localId:state.current, banner:null, error:null });
    });
    await settle(page);
    const geometry = await page.evaluate(async () => {
      const r = window.__isle, state = window.__emberisle.getState().state;
      const before = JSON.stringify(state), seq = state.seq;
      const life = r.oceanLife, view = r.oceanViewport();
      const routes = [], observed = new Set();
      let minRadius = Infinity, maxMeshes = 0;
      for (const species of ["dolphin","turtle","whale"]) {
        const lane = life.lane(species, view);
        routes.push({species, fits:!!lane});
        if (!lane) continue; // An oversized visitor waits when the phone has no suitable water lane.
        life.reset(`proof-${species}`);
        life.begin(species, lane);
        for (let age = 0; age <= life.active.duration; age += 0.5) {
          life.active.age = age;
          life.pose(life.active);
          life.group.updateMatrixWorld(true);
          const root = life.creatures[species].root;
          root.traverse(o => {
            if (!o.isMesh) return;
            const a = o.geometry.attributes.position;
            const p = root.position.clone();
            for (let i = 0; i < a.count; i++) {
              p.fromBufferAttribute(a,i).applyMatrix4(o.matrixWorld);
              minRadius = Math.min(minRadius, Math.hypot(p.x,p.z));
            }
          });
          let meshes = 0;
          life.group.traverseVisible(o => { if (o.isMesh) meshes++; });
          maxMeshes = Math.max(maxMeshes, meshes);
        }
      }
      life.reset("scheduled-visits-proof");
      let waitAfterVisit = Infinity;
      for (let i = 0; i < 40_000; i++) {
        const was = life.snapshot().active;
        life.step(0.1, true, () => view);
        const next = life.snapshot();
        if (next.active) observed.add(next.active.species);
        if (was && !next.active) waitAfterVisit = Math.min(waitAfterVisit,next.next);
        if (next.visible > 1) throw new Error("overlapping wildlife visits");
      }
      // A frozen scheduler ends a visit in progress by design (ocean-life.ts step), so the freeze is checked between visits.
      // #1539: the bigger desktop island moved the lanes, and the 40,000th step fell inside a visit.
      for (let i = 0; i < 2000 && life.snapshot().active; i++) life.step(0.1, true, () => view);
      if (life.snapshot().active) throw new Error("a visit never ended");
      const frozen = JSON.stringify(life.snapshot());
      life.step(60,false,() => view);
      const disabledUnchanged = frozen === JSON.stringify(life.snapshot());
      // The island's scenes (jelly-board.ts): how near each kind's things come to its token.
      const clear = Object.values(r.jellyBoard.clearance(0.6)).map(c => c.min);
      const pickable = new Set(r.pickables.flatMap(o => { const nodes=[];o.traverse(n=>nodes.push(n));return nodes; }));
      let visitorPickables=0;
      life.group.traverse(o => { if(pickable.has(o))visitorPickables++; });
      const props = r.scene.getObjectByName("floor-props");
      const floorTris = props.geometry.index ? props.geometry.index.count / 3 : props.geometry.attributes.position.count / 3;
      // #1539: whether the whale has any clear lane here, in either direction (lane() tries one direction at random).
      const W = { radius: 6.9, reach: 1.1, arc: 0.32 };
      let whaleLanes = 0;
      for (const arc of [W.arc, W.arc * 0.6]) for (let i = 0; i < 32; i++) for (const d of [-1, 1]) {
        if ([0, 0.5, 1].every(u => { const a = i * Math.PI / 16 + (u - 0.5) * arc * d; return view(Math.cos(a) * W.radius, Math.sin(a) * W.radius, W.reach); })) whaleLanes++;
      }
      return {whaleLanes, floorTris, water: window.__emberisle.water, seq, stateUnchanged:before===JSON.stringify(state),routes,observed:[...observed],minRadius,maxMeshes,waitAfterVisit,disabledUnchanged,clear,visitorPickables};
    });
    assert.equal(geometry.water?.path, "crystal", `${width}: the crystal sea is on`);
    assert.ok(geometry.floorTris > 0 && geometry.floorTris < 2000, `${width}: sea-floor props under 2k triangles (${geometry.floorTris})`);
    assert.ok(geometry.stateUnchanged, `${width}: ambient events preserve full game state/RNG`);
    assert.ok(geometry.minRadius > 5.65, `${width}: wildlife clears the entire coast, piers and build targets`);
    assert.ok(geometry.maxMeshes <= 4, `${width}: at most four visitor draw meshes`);
    assert.ok(geometry.waitAfterVisit >= 20, `${width}: quiet interval between visits`);
    assert.ok(geometry.disabledUnchanged, `${width}: disabled scheduler does not advance`);
    assert.ok(geometry.observed.length > 0, `${width}: suitable water exists for visits on this viewport`);
    assert.equal(geometry.visitorPickables,0,`${width}: wildlife cannot intercept board picks`);
    assert.ok(geometry.clear.length===6&&geometry.clear.every(m=>m>=0.31),`${width}: the six kinds' scenes are built and clear the tokens (${geometry.clear.map(m=>m.toFixed(3))})`);
    // #1539: the desktop island fills more of the hole, so the whale (the widest visitor) arrives only where it has a clear lane, as on a phone.
    if(!phone) assert.deepEqual(geometry.observed.sort(),geometry.whaleLanes>0?["dolphin","turtle","whale"]:["dolphin","turtle"],`every species with clear water arrives through the random scheduler (whale lanes: ${geometry.whaleLanes})`);

    // Freeze an actual visible visit and all workers, including when the preference flips during motion.
    await page.evaluate(() => {
      const r=window.__isle, life=r.oceanLife;
      life.reset("freeze-proof");
      const lane=life.lane("turtle",r.oceanViewport());
      if(lane) { life.begin("turtle",lane);life.active.age=8;life.pose(life.active); }
      // lane() tries one direction at random, so it can miss: try again, then the dolphin, until a visitor is out.
      for (let i=0;i<40&&!life.active;i++) {
        const kind=i%2?"turtle":"dolphin", clear=life.lane(kind,r.oceanViewport());
        if(clear) { life.begin(kind,clear);life.active.age=8;life.pose(life.active); }
      }
    });
    const out=await page.evaluate(()=>{ const s=window.__isle.oceanLife.snapshot(); return {species:s.active?.species??null,visible:s.visible}; });
    assert.ok(out.species&&out.visible===1,`${width}: a visitor is on screen when reduced motion comes on (${JSON.stringify(out)})`);
    await page.emulateMedia({reducedMotion:"reduce"});
    await page.waitForFunction(()=>window.__isle.wasCalm);
    const snapshot=()=>page.evaluate(()=>{
      const r=window.__isle;
      return JSON.stringify({life:r.oceanLife.snapshot(),scenes:r.jellyT,water:r.water.uniforms.uTime.value});
    });
    const frozen=await snapshot();
    // ocean-life.ts ends a visit when it freezes: nobody stays posed in mid-air.
    const left=await page.evaluate(()=>{ const s=window.__isle.oceanLife.snapshot(); return {active:!!s.active,visible:s.visible}; });
    assert.deepEqual(left,{active:false,visible:0},`${width}: reduced motion sends the ${out.species} off, none left posed`);
    assert.equal(await page.evaluate(()=>window.__isle.motion.value),0,`${width}: reduced motion lays the waves and the breakers flat`);
    await quiet(page, 1250, 30);
    assert.equal(await snapshot(),frozen,`${width}: reduced motion freezes the ocean and the island's scenes`);
    await page.emulateMedia({reducedMotion:"no-preference"});
    await page.waitForFunction(()=>!window.__isle.wasCalm);
    await page.evaluate(()=>{
      Object.defineProperty(document,"hidden",{configurable:true,value:true});
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const hidden=await snapshot();
    await quiet(page, 350, 10);
    assert.equal(await snapshot(),hidden,`${width}: a hidden page freezes ambient activity`);
    await page.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event("visibilitychange"));});
    await page.screenshot({path:`test-results/jelly/${width}-living-ocean.png`,timeout:60_000});
    console.log(`${width}×${height}: game state preserved, clear water lanes, ≤4 animal meshes, random visits, island scenes, hidden/reduced pause`,JSON.stringify(geometry.routes));
    await context.close();
  }
  assert.deepEqual(errors,[],"zero browser/GL errors");
  console.log("jelly-ocean-prove: all checks passed");
} finally {await browser.close();await vite.close();}
