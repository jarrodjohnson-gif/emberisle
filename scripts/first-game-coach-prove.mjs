// Fresh practice profile: real setup/roll and legal canvas placements; fixtures supply main-phase hands and a seven.
// Run: CHROMIUM_PATH=/usr/bin/chromium node scripts/first-game-coach-prove.mjs (VITE_PORT defaults to 8443).
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

let stage = "start";
const enter = (next) => { stage = next; console.log(`stage: ${next}`); };
const watchdog = setTimeout(() => { console.error(`FAIL first-game-coach-prove exceeded 180 seconds at ${stage}`); process.exit(1); }, 180_000);

const port = Number(process.env.VITE_PORT) || 8443;
const key = "emberisle-first-game-coach";
const vite = await createServer({ server: { host: "127.0.0.1", port, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ paintBoard: false, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];
// Notes when the coach is in the page, card or no card: it reads its saved place in its effect, once it is in the page. Its first
// read, as React renders it, doesn't count: that render may still be thrown away.
const watchMount = (context) => context.addInitScript((key) => {
  Error.stackTraceLimit = 30;
  const get = Storage.prototype.getItem;
  Storage.prototype.getItem = function (name) {
    if (name === key && !/mountState/.test(new Error().stack)) window.__coachMounted = true;
    return get.call(this, name);
  };
}, key);
// The coach cards on screen at this player's first outpost, the first place a new game shows one (it says nothing in the roll-off).
const coachAtSetup = async (page) => {
  await page.evaluate(async () => {
    const g = window.__emberisle;
    const s = structuredClone(g.getState().state);
    s.phase = "setupSettle";
    s.current = g.getState().localId;
    g.setState({ state: s, banner: null });
  });
  await page.locator("[data-hud-stack]").waitFor();
  // Until the coach has mounted, its card is still loading, not left out.
  await page.waitForFunction(() => window.__coachMounted);
  await page.evaluate(async () => { for (let i = 0; i < 10; i++) await new Promise((r) => requestAnimationFrame(() => setTimeout(r))); });
  return page.getByTestId("first-game-coach").count();
};
let code = 0;
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await watchMount(context);
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForFunction(() => window.__emberisle);
  await page.getByRole("button", { name: "Play with bots", exact: true }).click();
  await page.getByTestId("seat-strip").waitFor();
  enter("roll-off");
  const rollOffStrip = await page.evaluate(() => {
    const slot = document.querySelector("[data-coach-skip-slot]");
    const names = [...document.querySelectorAll('[data-testid="seat-strip"] [data-testid="seat-name"]')]
      .filter((el) => el.getClientRects().length && getComputedStyle(el).position !== "absolute");
    return {
      phase: window.__emberisle.getState().state.phase,
      slotWidth: slot?.getBoundingClientRect().width ?? 0,
      cut: names.filter((el) => el.scrollWidth > el.clientWidth || el.parentElement.scrollWidth > el.parentElement.clientWidth).map((el) => el.textContent),
    };
  });
  assert.deepEqual(rollOffStrip, { phase: "rollOff", slotWidth: 0, cut: [] }, "inactive Skip leaves roll-off seat names their full width");
  const coach = page.getByTestId("first-game-coach");
  const clearBanner = () => page.evaluate(() => window.__emberisle.setState({ banner: null }));
  const step = async (n, text) => {
    await clearBanner();
    await coach.waitFor();
    assert.equal(await coach.getAttribute("data-step"), String(n));
    assert.equal(await coach.getAttribute("data-steps"), "3");
    assert.match(await coach.innerText(), text);
    assert.equal(await coach.evaluate((el) => getComputedStyle(el).pointerEvents), "none");
    assert.equal(await page.locator("canvas").evaluate((el) => getComputedStyle(el).pointerEvents), "auto");
  };
  // Resolves once every given board id has held the same screen spot (to half a pixel) for 20 drawn frames in a row, 10 s ceiling.
  let holdCalls = 0;
  const holdsStill = (ids) => page.waitForFunction(({ ids, call }) => {
    // Each call starts a fresh count, so a retry in tapMark settles again instead of inheriting the last call's.
    if (window.__holdStill?.call !== call) window.__holdStill = { call, key: "", n: 0 };
    const st = window.__holdStill;
    const key = JSON.stringify(ids.map((id) => { const p = window.__isle.screenOf(id); return p && [Math.round(p.x * 2), Math.round(p.y * 2)]; }));
    st.n = key === st.key ? st.n + 1 : 0;
    st.key = key;
    return st.n >= 20;
  }, { ids, call: ++holdCalls }, { polling: "raf", timeout: 10_000 });
  const tapMark = async (id) => {
    await page.waitForFunction((id) => window.__isle?.screenOf(id), id);
    await holdsStill(await page.evaluate(() => { const hi = window.__emberisle.getState().highlights(); return [...hi.vertices, ...hi.edges, ...hi.hexes]; }));
    const covered = await page.evaluate(() => {
      const hi = window.__emberisle.getState().highlights();
      return [...hi.vertices, ...hi.edges, ...hi.hexes].flatMap((id) => {
        const p = window.__isle.screenOf(id);
        return !p || document.elementFromPoint(p.x, p.y)?.tagName === "CANVAS" ? [] : [id];
      });
    });
    assert.deepEqual(covered, [], "every currently legal highlighted target receives canvas input while the tip is shown");
    for (let attempt = 0; attempt < 5; attempt++) {
      // Wait for the camera to stop gliding, then project its actual board mark.
      await holdsStill([id]);
      const spot = await page.evaluate((id) => window.__isle.screenOf(id), id);
      const canvas = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, spot);
      assert.equal(canvas, "CANVAS", `coach leaves legal mark ${id} exposed`);
      await page.touchscreen.tap(spot.x, spot.y);
      if (await page.getByTestId("place-chip").isVisible()) {
        await page.getByTestId("place-chip").click();
        return;
      }
    }
    throw Error(`legal canvas tap ${id} never selected`);
  };
  // The bots use their ordinary practice timers; only the human's picks are driven here.
  for (let i = 0; i < 400; i++) {
    const s = await page.evaluate(() => { const g = window.__emberisle.getState(); return { phase: g.state.phase, mine: g.state.current === g.localId }; });
    if (s.phase !== "rollOff" && s.mine) break;
    if (s.phase === "rollOff" && s.mine) await page.getByRole("button", { name: "Roll", exact: true }).click();
    await page.waitForTimeout(100);
  }
  enter("tip 1 pips");
  await step(1, /^Tip · Place an outpost\. Hexes with a 6 or an 8 pay most often\./);
  assert.equal(await coach.getAttribute("data-setup-lesson"), "pips");
  // Live pip hint on a legal corner: hover lists exactly adjacent producing pips; illegal ids never appear.
  {
    const sample = await page.evaluate(() => {
      const g = window.__emberisle.getState();
      const legal = new Set(g.highlights().vertices);
      const state = g.state;
      const byId = new Map(state.hexes.map((h) => [h.id, h]));
      const pipsOf = (vid) => {
        const v = state.vertices.find((x) => x.id === vid);
        return v.hexes.map((id) => byId.get(id)).filter((h) => h && h.terrain !== "waste" && h.pip != null)
          .map((h) => h.pip).sort((a, b) => a - b);
      };
      const id = [...legal][0];
      const spot = window.__isle.screenOf(id);
      return { id, spot, pips: pipsOf(id), illegal: state.vertices.find((v) => !legal.has(v.id))?.id ?? null };
    });
    await page.mouse.move(sample.spot.x, sample.spot.y);
    const hint = page.getByTestId("setup-pip-hint");
    await hint.waitFor();
    assert.equal(await hint.getAttribute("data-vertex"), sample.id);
    assert.equal((await hint.innerText()).replace(/\s+/g, " ").trim(), `Pays on ${sample.pips.join(", ")}`);
    // Leave every legal mark (36 px hover radius) before asserting no hint.
    await page.evaluate(() => {
      const legal = window.__emberisle.getState().highlights().vertices;
      const spots = legal.map((id) => window.__isle.screenOf(id)).filter(Boolean);
      let x = 8, y = 8;
      for (let n = 0; n < 40; n++) {
        const far = spots.every((p) => Math.hypot(p.x - x, p.y - y) > 48);
        if (far) { window.__pipHintAway = { x, y }; return; }
        x = 20 + (n * 37) % 350; y = 80 + (n * 53) % 700;
      }
      window.__pipHintAway = { x: 8, y: 8 };
    });
    const away = await page.evaluate(() => window.__pipHintAway);
    await page.mouse.move(away.x, away.y);
    await hint.waitFor({ state: "detached", timeout: 10_000 });
    assert.equal(await hint.count(), 0, "pip hints clear when the pointer leaves legal corners");
    // An illegal corner under the pointer must not invent a hint either.
    if (sample.illegal) {
      const cleared = await page.evaluate((id) => {
        const p = window.__isle.screenOf(id);
        if (!p) return true;
        const legal = window.__emberisle.getState().highlights().vertices;
        const nearLegal = legal.some((lid) => {
          const q = window.__isle.screenOf(lid);
          return q && Math.hypot(q.x - p.x, q.y - p.y) < 48;
        });
        return nearLegal ? "skip" : { x: p.x, y: p.y };
      }, sample.illegal);
      if (cleared !== "skip" && cleared !== true) {
        await page.mouse.move(cleared.x, cleared.y);
        await page.waitForTimeout(100);
        assert.equal(await hint.count(), 0, "illegal corners never show a pip hint");
      }
    }
    // The corner above is often too close to a legal one to try, so set an outpost down: its own corner and the ones beside it are
    // then illegal, and it stands clear of every legal corner. The table is put back afterwards.
    const taken = await page.evaluate(() => {
      const g = window.__emberisle;
      const before = g.getState().state;
      const at = (id) => window.__isle.screenOf(id);
      const reach = (id) => { const p = at(id); return Math.min(...g.getState().highlights().vertices.map((v) => { const q = at(v); return Math.hypot(q.x - p.x, q.y - p.y); })); };
      const rival = before.players.find((p) => p.id !== before.current).id;
      window.__beforeTaken = before;
      for (const id of g.getState().highlights().vertices) {
        const p = at(id);
        if (document.elementFromPoint(p.x, p.y)?.tagName !== "CANVAS") continue;
        const s = structuredClone(before);
        s.vertices.find((v) => v.id === id).building = { playerId: rival, kind: "outpost" };
        g.setState({ state: s });
        if (reach(id) > 40) return { id, x: p.x, y: p.y, reach: reach(id) };
        g.setState({ state: before });
      }
      return null;
    });
    assert.ok(taken, "a taken corner stands more than 40 px from every legal one");
    await page.mouse.move(taken.x, taken.y);
    await page.waitForTimeout(200);
    assert.equal(await hint.count(), 0, `a taken corner shows no pip hint (${JSON.stringify(taken)})`);
    await page.evaluate(() => window.__emberisle.setState({ state: window.__beforeTaken }));
    await page.mouse.move(taken.x + 1, taken.y);
    await hint.waitFor();
    assert.equal(await hint.getAttribute("data-vertex"), taken.id, "the same corner shows its hint once it is free again");
    await page.mouse.move(sample.spot.x, sample.spot.y);
    await hint.waitFor();
  }
  for (const viewport of [{ width: 320, height: 568 }, { width: 360, height: 640 }, { width: 844, height: 390 }, { width: 390, height: 844 }]) {
    enter(`header viewport ${viewport.width}x${viewport.height}`);
    await page.setViewportSize(viewport);
    // The header has laid out for this size and its controls have stopped moving for 20 drawn frames.
    await page.waitForFunction((w) => {
      const st = (window.__headStill ??= { key: "", n: 0 });
      const key = innerWidth === w ? JSON.stringify([...document.querySelectorAll('header [data-menu-trigger], header [aria-label="Table menu"], [data-coach-skip-slot] button')].map((el) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 2)); })) : "";
      st.n = key && key === st.key ? st.n + 1 : 0;
      st.key = key;
      return st.n >= 20;
    }, viewport.width, { polling: "raf", timeout: 10_000 });
    const headerControls = await page.evaluate(() => [...document.querySelectorAll('header [data-menu-trigger], header [aria-label="Table menu"], [data-coach-skip-slot] button')].map((el) => {
      const r = el.getBoundingClientRect(); return { name: el.textContent.trim(), x: r.x, y: r.y, w: r.width, h: r.height };
    }));
    assert.equal(headerControls.length, 6, "four seats, Skip and menu stay available");
    for (const a of headerControls) {
      assert.ok(a.w >= 44 && a.h >= 44 && a.x >= 0 && a.x + a.w <= viewport.width, `${viewport.width}: ${a.name} remains a visible 44px target`);
      for (const b of headerControls) if (a !== b) assert.ok(a.x + a.w <= b.x + 0.5 || b.x + b.w <= a.x + 0.5 || a.y + a.h <= b.y || b.y + b.h <= a.y, "header targets do not overlap");
    }
    const holeUnchanged = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="first-game-coach"]');
      const before = JSON.stringify(window.__isle.liveInsets()); el.style.display = "none";
      const after = JSON.stringify(window.__isle.liveInsets()); el.style.display = "";
      return before === after;
    });
    assert.ok(holeUnchanged, "pointer-transparent coach text leaves board insets unchanged");
  }
  // Skip sits inside the tip (#3342), one press after the menu, and one press back.
  await page.getByRole("button", { name: "Table menu", exact: true }).focus();
  await page.keyboard.press("Tab");
  assert.ok(await page.getByRole("button", { name: "Skip tips" }).evaluate((el) => el === document.activeElement), "keyboard Tab reaches Skip from the menu");
  await page.keyboard.press("Shift+Tab");
  assert.ok(await page.getByRole("button", { name: "Table menu", exact: true }).evaluate((el) => el === document.activeElement), "keyboard Shift+Tab goes back from Skip to the menu");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  assert.ok(!(await page.getByRole("button", { name: "Skip tips" }).evaluate((el) => el === document.activeElement)), "keyboard Tab goes on past Skip");
  await page.getByRole("button", { name: "Table menu", exact: true }).focus();
  mkdirSync("test-results", { recursive: true });
  await page.screenshot({ path: "test-results/first-game-coach-setup-390.png" });
  const firstCorner = await page.evaluate(() => {
    const rect = document.querySelector('[data-coach-skip-slot] button').getBoundingClientRect();
    const distance = (id) => { const p = window.__isle.screenOf(id); return Math.hypot(p.x - (rect.x + rect.width / 2), p.y - (rect.y + rect.height / 2)); };
    return window.__emberisle.getState().highlights().vertices.toSorted((a, b) => distance(a) - distance(b))[0];
  });
  await tapMark(firstCorner);
  await page.waitForFunction(() => window.__emberisle.getState().state.phase === "setupRoad");
  enter("second outpost");
  await step(1, /^Tip · Place a path from your outpost\. Drag the island to turn it\./);
  assert.equal(await coach.getAttribute("data-steps"), "3", "setup lesson stays inside tip 1; no fourth coach step");
  // Finish the human's second outpost (and bots) until the first roll; tip 1 ends only after both outposts.
  for (let i = 0; i < 600; i++) {
    const phase = await page.evaluate(() => {
      const g = window.__emberisle.getState();
      const s = g.state;
      if (s.current === g.localId && s.phase === "setupSettle") g.pickVertex(g.highlights().vertices[0]);
      if (s.current === g.localId && s.phase === "setupRoad") g.pickEdge(g.highlights().edges[0]);
      return s.phase === "roll" && s.current === g.localId ? "ready" : s.phase;
    });
    if (phase === "ready") break;
    await page.waitForTimeout(100);
  }
  assert.equal(await page.evaluate(() => {
    const g = window.__emberisle.getState();
    return g.state.vertices.filter((v) => v.building?.playerId === g.localId).length;
  }), 2, "both opening outposts are placed before the setup tip leaves");
  enter("first roll");
  await step(2, /^Tip · Roll\. Anyone's roll pays you if it's one of your numbers\./);
  assert.equal(await page.getByTestId("setup-pip-hint").count(), 0, "pip hints end with opening placement");
  // Keep this first roll non-seven: the later contextual case must still be the first seven.
  // rollDie consumes one Uint32 draw per die. Restore crypto immediately after those two draws.
  await page.evaluate(() => {
    const original = crypto.getRandomValues;
    const fixture = window.__coachDiceFixture = { draws: 0, restored: false };
    window.__restoreCoachDice = () => { crypto.getRandomValues = original; fixture.restored = true; };
    crypto.getRandomValues = function (values) {
      if (values instanceof Uint32Array && values.length === 1 && fixture.draws < 2) {
        values[0] = [1, 2][fixture.draws++];
        if (fixture.draws === 2) window.__restoreCoachDice();
        return values;
      }
      return original.call(this, values);
    };
  });
  try {
    await page.getByRole("button", { name: "Roll", exact: true }).click();
  } finally {
    await page.evaluate(() => window.__restoreCoachDice());
  }
  await page.waitForFunction(() => window.__emberisle.getState().state.phase !== "roll");
  const firstRoll = await page.evaluate(() => ({ ...window.__coachDiceFixture, dice: window.__emberisle.getState().state.dice }));
  assert.deepEqual(firstRoll, { draws: 2, restored: true, dice: [2, 3] }, "the real Roll click consumes both fixture draws and restores crypto");
  // Record the real post-setup board, then supply an explicit, balanced main-phase hand fixture.
  // Find a currently legal path which opens a currently legal outpost. No production rules are replaced.
  const plan = await page.evaluate(async () => {
    const { applyAction, legalRoads, legalSettle } = await import("/src/lib/game/rules.ts");
    const g = window.__emberisle;
    const st = structuredClone(g.getState().state);
    st.phase = "main"; st.current = g.getState().localId; st.discardNeeded = {}; st.dice = [2, 3];
    const p = st.players.find((p) => p.id === st.current);
    // An isolated owned corner and one setup path make the path-to-outpost lesson deterministic.
    // This changes only this proof's board fixture, then both builds use normal game actions.
    for (const v of st.vertices) v.building = null;
    for (const e of st.edges) e.path = null;
    const base = st.vertices.find((v) => v.hexes.length === 3);
    base.building = { playerId: p.id, kind: "outpost" };
    st.edges.find((e) => e.va === base.id || e.vb === base.id).path = p.id;
    p.pathsLeft = 14; p.outpostsLeft = 4;
    for (const r of ["timber", "clay", "wool", "grain", "ore"]) { st.bank[r] += p.resources[r] - 5; p.resources[r] = 5; }
    let choice;
    for (const id of legalRoads(st, p.id, false)) {
      const result = applyAction(st, p.id, { type: "buildPath", edgeId: id });
      if (!result.error && legalSettle(result.state, p.id, false).length) { choice = { edge: id, vertex: legalSettle(result.state, p.id, false)[0] }; break; }
    }
    if (!choice) throw Error("setup fixture has no path-to-outpost progression");
    g.setState({ state: st, banner: null, pendingSteal: null, buildMode: "none" });
    return choice;
  });
  await step(3, /^Tip · You can afford a path\. Open Build\./);
  const mainFixture = await page.evaluate(() => structuredClone(window.__emberisle.getState().state));
  await page.evaluate(() => { const g = window.__emberisle; const s = structuredClone(g.getState().state); const p = s.players.find((p) => p.id === s.current); for (const r in p.resources) { s.bank[r] += p.resources[r]; p.resources[r] = 0; } g.setState({ state: s }); });
  await step(3, /^Tip · Short of goods\? Open Trade, or end your turn\./);
  assert.doesNotMatch(await coach.innerText(), /Build a path first|Now place an outpost/);
  assert.doesNotMatch(await coach.innerText(), /You can afford/, "nor by the new words (#3342)");
  await page.evaluate((s) => window.__emberisle.setState({ state: s }), mainFixture);
  await step(3, /^Tip · You can afford a path\. Open Build\./);
  await page.getByTestId("build-open").click(); // #1539: the builds are rows in the Build list
  await page.getByTestId("build-path").click();
  await step(3, /^Tip · You can afford a path\. Open Build\./);
  await tapMark(plan.edge);
  await step(3, /^Tip · You can afford an outpost\. Open Build\./);
  await page.screenshot({ path: "test-results/first-game-coach-outpost-390.png" });
  await page.getByTestId("build-open").click(); // #1539: the builds are rows in the Build list
  await page.getByTestId("build-outpost").click();
  await tapMark(plan.vertex);
  await clearBanner();
  assert.equal(await coach.count(), 0, "path and outpost finish within step three");
  // A first seven after both builds still teaches the wayfarer. Discards and off-mode never urge an illegal move.
  enter("the seven");
  await page.evaluate(() => { const g = window.__emberisle; const s = structuredClone(g.getState().state); s.phase = "discard"; s.dice = [3, 4]; s.discardNeeded = { [s.current]: 1 }; g.setState({ state: s, banner: null }); });
  assert.equal(await coach.count(), 0, "no wayfarer instruction during discards");
  await page.evaluate(() => { const g = window.__emberisle; const s = structuredClone(g.getState().state); s.phase = "robber"; s.discardNeeded = {}; g.setState({ state: s }); });
  await step(3, /^Tip · On a 7, move the wayfarer: block a hex, take 1 good\./);
  const robberFixture = await page.evaluate(() => structuredClone(window.__emberisle.getState().state));
  await page.evaluate(() => { const g = window.__emberisle; const s = structuredClone(g.getState().state); s.wayfarerMode = "off"; g.setState({ state: s }); });
  assert.equal(await coach.count(), 0);
  // Off-mode completed the lesson; restore this point as a reload of the still-active first game to exercise actual wayfarer input.
  await page.evaluate(({ s, key }) => { const progress = { game: `${s.seed}:${s.hexes.map((h) => `${h.terrain}${h.pip ?? ""}`).join()}`, actor: s.current, setup: true, roll: true, path: true, outpost: true, seven: false }; localStorage.setItem(key, JSON.stringify(progress)); window.__savedCoachBoard = s; }, { s: robberFixture, key });
  await page.reload();
  await page.waitForFunction(() => window.__emberisle);
  await page.evaluate((s) => window.__emberisle.setState({ state: s, screen: "play", mode: "ai", localId: s.current }), robberFixture);
  await step(3, /move the wayfarer/);
  const land = await page.evaluate(() => { const s = window.__emberisle.getState().state; return s.hexes.find((h) => h.id !== s.robberHex).id; });
  await tapMark(land);
  const victim = page.getByRole("group", { name: "The wayfarer takes a card" });
  if (await victim.isVisible()) await victim.getByRole("button").first().click();
  await page.waitForFunction(() => window.__emberisle.getState().state.phase === "main");
  await clearBanner();
  assert.equal(await coach.count(), 0);
  assert.equal(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key), "done", "all three steps and first seven complete permanently");
  // Finish through a legal winning upgrade, then start another practice game.
  enter("finish");
  const win = await page.evaluate(async () => {
    const { COST } = await import("/src/lib/game/types.ts");
    const g = window.__emberisle; const s = structuredClone(g.getState().state); const p = s.players.find((p) => p.id === s.current);
    s.victoryTarget = 7; p.hidden.vp = 5; p.resources.grain = COST.stronghold.grain; p.resources.ore = COST.stronghold.ore;
    const v = s.vertices.find((v) => v.building?.playerId === p.id && v.building.kind === "outpost");
    g.setState({ state: s }); return g.getState().dispatch({ type: "buildStronghold", vertexId: v.id });
  });
  assert.equal(win.ok, true);
  await page.waitForFunction(() => window.__emberisle.getState().state.phase === "over");
  enter("second game");
  await page.evaluate(() => { window.__emberisle.getState().goTitle(); window.__emberisle.getState().startAi(); });
  await clearBanner();
  assert.equal(await coach.count(), 0, "second practice game has no coach");
  assert.equal(await coachAtSetup(page), 0, "the second practice game has no coach at its first outpost either");
  enter("reload");
  await page.reload();
  await page.waitForFunction(() => window.__emberisle);
  await page.evaluate(() => window.__emberisle.getState().startAi());
  assert.equal(await coach.count(), 0, "completion survives browser reload");
  assert.equal(await coachAtSetup(page), 0, "nor has the game after a reload");
  await context.close();

  // Independent first profile: Skip stays permanent after state changes, a new game and reload.
  enter("Skip");
  const skipContext = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await watchMount(skipContext);
  const skipPage = await skipContext.newPage();
  await skipPage.goto(`http://127.0.0.1:${port}/`);
  await skipPage.waitForFunction(() => window.__emberisle);
  await skipPage.evaluate(async () => {
    const g = window.__emberisle; g.getState().startAi(); const s = structuredClone(g.getState().state); s.phase = "setupSettle"; s.current = g.getState().localId; g.setState({ state: s, banner: null });
  });
  assert.equal(await coachAtSetup(skipPage), 1, "a fresh profile has the coach at its first outpost");
  await skipPage.getByRole("button", { name: "Skip tips" }).click();
  await skipPage.evaluate(() => { const g = window.__emberisle.getState(); g.pickVertex(g.highlights().vertices[0]); });
  assert.equal(await skipPage.getByTestId("first-game-coach").count(), 0);
  assert.equal(await skipPage.evaluate((key) => JSON.parse(localStorage.getItem(key)), key), "done");
  await skipPage.reload(); await skipPage.waitForFunction(() => window.__emberisle);
  await skipPage.evaluate(() => window.__emberisle.getState().startAi());
  assert.equal(await skipPage.getByTestId("first-game-coach").count(), 0);
  assert.equal(await coachAtSetup(skipPage), 0, "Skip holds at the first outpost of a new game after a reload");
  await skipContext.close();

  // #2174: on a sideways phone at 100%, 150% and 200% text the card is hidden, with its Skip button, or at least 160 px wide, inside
  // the screen and over no button but its own Skip. The dock targets on the island are left out. The card stands in the column at
  // every phase (#3342); an open offer takes the column's top, and the tip with it, until it is settled.
  enter("tip card at large text");
  const textContext = await browser.newContext({ viewport: { width: 568, height: 320 }, hasTouch: true, isMobile: true });
  const textPage = await textContext.newPage();
  textPage.setDefaultTimeout(30000);
  textPage.on("pageerror", (e) => errors.push(String(e)));
  textPage.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await textPage.goto(`http://127.0.0.1:${port}/`);
  await textPage.waitForFunction(() => window.__emberisle);
  await textPage.evaluate(() => window.__emberisle.getState().startAi());
  const cardFails = [];
  // The last pass has the player's own offer open: its answer rows take the column's gap out of the layout.
  for (const [phase, n, offer] of [["setupSettle", 1], ["roll", 2], ["main", 3], ["main", 3, "offer"]]) {
    // The step changes while the last size's card may be hidden, so the next 100% card also shows that the tips moved on.
    await textPage.evaluate(({ phase, offer }) => {
      const g = window.__emberisle; const s = structuredClone(g.getState().state);
      s.phase = phase; s.current = g.getState().localId; s.dice = phase === "main" ? [2, 3] : null;
      g.setState({ state: s, banner: null, declined: [], offer: offer ? { tradeId: "coach", from: s.current, fromName: "You", give: { wool: 1 }, want: { ore: 1 }, until: Date.now() + 600_000 } : null });
    }, { phase, offer });
    if (offer) await textPage.getByTestId("trade-cancel").waitFor();
    for (const [width, height] of [[568, 320], [667, 375], [852, 393]]) for (const scale of [1, 1.5, 2]) {
      await textPage.setViewportSize({ width, height });
      await textPage.evaluate((scale) => { document.documentElement.style.fontSize = `${16 * scale}px`; window.__cardStill = null; }, scale);
      await textPage.waitForFunction(({ width, step }) => {
        const card = document.querySelector('[data-testid="first-game-coach"]');
        if (innerWidth !== width || card?.dataset.step !== step) return false;
        const st = (window.__cardStill ??= { key: "", n: 0 });
        const key = JSON.stringify([card, ...document.querySelectorAll("button")].map((el) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); }));
        st.n = key === st.key ? st.n + 1 : 0;
        st.key = key;
        return st.n >= 10;
      }, { width, step: String(n) }, { polling: "raf" });
      const m = await textPage.evaluate(() => {
        const card = document.querySelector('[data-testid="first-game-coach"]');
        const r = card.getBoundingClientRect();
        const covered = [...document.querySelectorAll('button, a[href], input, select, textarea, [role="button"], [tabindex]:not([tabindex="-1"])')]
          .filter((el) => el.checkVisibility({ visibilityProperty: true }) && !el.closest(".sr-only, [data-dock-inspection], [data-coach-skip-slot]"))
          .filter((el) => { const b = el.getBoundingClientRect(); return b.left < r.right - 0.5 && b.right > r.left + 0.5 && b.top < r.bottom - 0.5 && b.bottom > r.top + 0.5; })
          .map((el) => el.getAttribute("aria-label") || el.textContent.trim());
        return {
          shown: card.checkVisibility(), x: r.x, y: r.y, w: r.width, h: r.height, covered,
          inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
          skipButtons: [...document.querySelectorAll("[data-coach-skip-slot] button")].filter((el) => el.checkVisibility()).length,
        };
      });
      const tag = `${width}x${height} at ${scale * 100}%, tip ${n}${offer ? " with an offer" : ""}`;
      console.log(`${tag}: ${m.shown ? `${[m.x, m.y, m.w, m.h].map((v) => +v.toFixed(1))}` : "hidden"}, Skip ${m.skipButtons}`);
      const card = (ok, what) => { if (!ok) { cardFails.push(`${tag}: ${what}`); console.error(`FAIL ${tag}: ${what} ${JSON.stringify(m)}`); } };
      card(!m.shown || (m.w >= 160 && m.inside), "the card is hidden, or at least 160 px wide and inside the screen");
      card(!m.shown || m.covered.length === 0, "the card covers no button");
      card(m.skipButtons === (m.shown ? 1 : 0), "Skip tips is there exactly when the card is");
      if (scale === 1) {
        card(offer ? !m.shown : m.shown && m.x === 22 && m.w === 240, "the 100% card keeps its place and width in the column");
      }
      if (scale === 1.5 && !offer && (n === 1 || width === 852)) card(m.shown, "the card stays where it has the room");
    }
  }
  assert.deepEqual(cardFails, [], "the tip card at large text");
  await textContext.close();

  // #3342, #3362: every tip, word for word, on an upright phone, a small sideways phone and a desktop with a mouse. No tip or number
  // hint counts, says "pips" or says "tap"; sideways no tip lies over a hex; the number hint stands clear of its corner and 12 px
  // inside the screen, at every free corner.
  enter("every tip's words and place");
  const WORDS = [
    "Place an outpost. Hexes with a 6 or an 8 pay most often.",
    "Place a path from your outpost. Drag the island to turn it.",
    "Place your second outpost. Its hexes each pay 1 good now.",
    "Roll. Anyone's roll pays you if it's one of your numbers.",
    "First to 10 points wins. An outpost is 1, a stronghold 2.",
    "You can afford a path. Open Build.",
    "You can afford an outpost. Open Build.",
    "No free corner yet. Build another path to reach one.",
    "Short of goods? Open Trade, or end your turn.",
    "On a 7, move the wayfarer: block a hex, take 1 good.",
    "Pick who to take 1 good from.",
  ];
  await Promise.all([[390, 844, true], [568, 320, true], [1440, 900, false]].map(async ([width, height, touch]) => {
    const tag = `${width}x${height}`;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForFunction(() => window.__emberisle);
    // One table for all: two outposts and paths a seat, and a tip's own moment made from it.
    await page.evaluate(async (key) => {
      const { legalRoads, legalSettle } = await import("/src/lib/game/rules.ts");
      const g = window.__emberisle;
      g.getState().startAi();
      const me = g.getState().localId;
      const s = structuredClone(g.getState().state);
      Object.assign(s, { current: me, dice: null, rolls: 0, turn: 1, wayfarerMode: "on", rollOff: null, setupIndex: 0 });
      const put = (id) => {
        const spots = legalSettle(s, id, true), at = spots[Math.floor(spots.length * 0.4)];
        s.vertices.find((v) => v.id === at).building = { playerId: id, kind: "outpost" };
        s.edges.find((e) => !e.path && (e.va === at || e.vb === at)).path = id;
      };
      const bots = s.players.filter((p) => p.id !== me);
      for (const b of bots) { put(b.id); put(b.id); b.resources = { timber: 1, clay: 1, wool: 1, grain: 1, ore: 1 }; }
      const empty = structuredClone(s);
      put(me);
      const one = structuredClone(s);
      put(me);
      const goods = (n, over) => {
        const q = structuredClone(s);
        q.players.find((p) => p.id === me).resources = { timber: n, clay: n, wool: n, grain: n, ore: n };
        return Object.assign(q, over);
      };
      const main = { phase: "main", dice: [5, 5], rolls: 1 }, seven = { phase: "robber", dice: [3, 4], rolls: 1 };
      const reach = legalRoads(goods(5, main), me, false).find((id) => {
        const q = goods(5, main);
        q.edges.find((e) => e.id === id).path = me;
        return legalSettle(q, me, false).length;
      });
      const reached = goods(3, main);
      reached.edges.find((e) => e.id === reach).path = me;
      const tables = [{ ...empty, phase: "setupSettle" }, { ...one, phase: "setupRoad" }, { ...one, phase: "setupSettle" }, goods(1, { phase: "roll" }),
        goods(1, { phase: "roll", rolls: 4 }), goods(3, main), reached, goods(3, main), goods(0, main), goods(2, seven), goods(2, seven)];
      const game = `${s.seed}:${s.hexes.map((h) => `${h.terrain}${h.pip ?? ""}`).join()}`;
      window.__tip = async (i) => {
        // Off the table and back, so the coach starts again from this saved place.
        g.setState({ screen: "title", state: null });
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
        localStorage.setItem(key, JSON.stringify({ game, actor: me, setup: i > 2, roll: i > 3, goal: i > 4, path: i === 6 || i === 7, outpost: false, seven: false }));
        g.setState({ screen: "play", mode: "ai", localId: me, spectator: false, state: structuredClone(tables[i]), banner: null, pendingPlace: null,
          pendingSteal: i === 10 ? { hexId: s.hexes[0].id, kind: "moveRobber", targets: bots.slice(0, 2).map((b) => b.id) } : null });
      };
    }, key);
    const words = [];
    for (let i = 0; i < WORDS.length; i++) {
      await page.evaluate((i) => window.__tip(i), i);
      await page.getByTestId("first-game-coach").waitFor();
      // A banner of the table's own hides the tip and reads for a while; the tip is what is looked at here.
      await page.waitForFunction(() => {
        const s = window.__emberisle.getState(), card = document.querySelector('[data-testid="first-game-coach"]'), isle = window.__isle;
        if (s.banner) window.__emberisle.setState({ banner: null });
        const boxes = isle && card ? isle.cueBoxes(s.state.hexes.map((h) => h.id)) : [];
        const r = card?.getBoundingClientRect();
        const now = JSON.stringify([r, boxes[0], boxes.at(-1)]);
        const st = (window.__tipStill ??= { now: "", n: 0 });
        st.n = r && boxes.length && now === st.now ? st.n + 1 : 0;
        st.now = now;
        return st.n >= 8;
      }, null, { polling: "raf" });
      const m = await page.evaluate(() => {
        const card = document.querySelector('[data-testid="first-game-coach"]'), r = card.getBoundingClientRect(), st = window.__emberisle.getState().state;
        const skip = card.querySelector("[data-coach-skip-slot] button").getBoundingClientRect();
        return {
          says: card.querySelector("p").textContent, target: [skip.width, skip.height], inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
          hexes: window.__isle.cueBoxes(st.hexes.map((h) => h.id)).filter((b) => b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top).length,
        };
      });
      words.push(m.says);
      assert.ok(m.inside && m.target.every((v) => v >= 44), `${tag} tip ${i + 1}: inside the screen, with a 44 px Skip ${JSON.stringify(m)}`);
      if (width > height && touch) assert.equal(m.hexes, 0, `${tag} tip ${i + 1}: over no hex`);
      if (i === 5 || i === 6) {
        // Choosing a spot: a tip over the island leaves it free, and comes back after; the column's tip stays.
        const arm = async (mode) => {
          await page.evaluate((mode) => window.__emberisle.getState().setBuildMode(mode), mode);
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r))));
          return page.getByTestId("first-game-coach").evaluate((el) => {
            const shown = { checkOpacity: true, checkVisibilityCSS: true };
            window.__tipCard = window.__tipCard?.isConnected ? window.__tipCard : el;
            return [el.checkVisibility(shown), el.querySelector("button").checkVisibility(shown), el === window.__tipCard, JSON.stringify(el.getBoundingClientRect())];
          });
        };
        const [was, armed, after] = [await arm("none"), await arm(i === 5 ? "path" : "outpost"), await arm("none")], column = width > height && touch;
        assert.deepEqual(armed.slice(0, 3), [column, column, true], `${tag} tip ${i + 1}: goes from sight while a build is armed, unless it is in the column`);
        assert.deepEqual([was, after], [[true, true, true, was[3]], was], `${tag} tip ${i + 1}: comes back as the same element, so it is not read out again, in the same place`);
      }
      if (i === 0 || i === 2) {
        const chips = await page.evaluate(async () => {
          const g = window.__emberisle, out = [];
          for (const id of g.getState().highlights().vertices) {
            g.setState({ pendingPlace: { kind: "vertex", id } });
            let el;
            // Its place follows the corner a frame behind.
            for (let n = 0, held = 0; n < 60 && held < 3; n++) {
              await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
              el = document.querySelector('[data-testid="setup-pip-hint"]');
              held = el?.dataset.vertex === id ? held + 1 : 0;
            }
            const r = el?.getBoundingClientRect(), c = window.__isle.cueBoxes([id])[0];
            const land = g.getState().state.vertices.find((v) => v.id === id).hexes.map((h) => g.getState().state.hexes.find((x) => x.id === h)).filter((h) => h?.pip);
            out.push({ id, says: el?.textContent, want: land.length ? `Pays on ${land.map((h) => h.pip).sort((a, b) => a - b).join(", ")}` : undefined,
              edge: r ? Math.min(r.left, r.top, innerWidth - r.right, innerHeight - r.bottom) : null,
              onCorner: !!r && r.left < c.right && r.right > c.left && r.top < c.bottom && r.bottom > c.top });
          }
          g.setState({ pendingPlace: null });
          return out;
        });
        assert.ok(chips.length > 20, `${tag}: the number hint is read at every free corner (${chips.length})`);
        assert.deepEqual(chips.filter((c) => c.says !== c.want), [], `${tag}: the hint names the corner's numbers, lowest first`);
        assert.deepEqual(chips.filter((c) => c.onCorner), [], `${tag}: the hint stands clear of its corner`);
        assert.deepEqual(chips.filter((c) => c.edge !== null && c.edge < 11.5), [], `${tag}: the hint keeps 12 px from the screen's edge`);
      }
    }
    assert.deepEqual(words, WORDS.map((w) => `Tip · ${w}`), `${tag}: the tips, word for word`);
    // On the smallest phone the tip lies low over the island: a tap on the legal spot nearest to Skip is still the island's.
    if (width === 390) {
      await page.setViewportSize({ width: 320, height: 568 });
      for (const [i, mode] of [[5, "path"], [6, "outpost"], [9, "none"]]) {
        await page.evaluate((i) => window.__tip(i), i);
        await page.getByTestId("first-game-coach").filter({ hasText: WORDS[i] }).waitFor();
        await page.waitForFunction(() => !window.__emberisle.getState().banner && !document.querySelector('[data-testid="roll-moment"]'));
        const skip = await page.getByRole("button", { name: "Skip tips" }).boundingBox();
        await page.evaluate(({ mode, k }) => {
          const g = window.__emberisle, s = structuredClone(g.getState().state), isle = window.__isle;
          if (mode === "path") {
            // The person's outpost stands at the free corner nearest to Skip, so its paths are right beside the button.
            const far = (v) => { const p = isle.screenOf(v.id); return Math.hypot(p.x - k.x - k.width / 2, p.y - k.y); };
            const free = s.vertices.filter((v) => !v.building && s.edges.every((e) => !e.path || (e.va !== v.id && e.vb !== v.id)));
            free.sort((a, b) => far(a) - far(b))[0].building = { playerId: s.current, kind: "outpost" };
            g.setState({ state: s });
          }
          window.__still = undefined;
          g.getState().setBuildMode(mode);
        }, { mode, k: skip });
        const near = await (await page.waitForFunction((k) => {
          const h = window.__emberisle.getState().highlights(), isle = window.__isle;
          const spots = [...h.vertices, ...h.edges, ...h.hexes].map((id) => ({ id, ...isle.screenOf(id) }));
          const now = JSON.stringify(spots), st = (window.__still ??= { now: "", n: 0 });
          st.n = spots.length && now === st.now ? st.n + 1 : 0;
          st.now = now;
          if (st.n < 8) return null;
          for (const p of spots) p.far = Math.round(Math.hypot(Math.max(k.x - p.x, 0, p.x - k.x - k.width), Math.max(k.y - p.y, 0, p.y - k.y - k.height)));
          return spots.sort((a, b) => a.far - b.far)[0];
        }, skip, { polling: "raf" })).jsonValue();
        if (mode === "path") assert.ok(near.far <= 12, `320x568 tip ${i + 1}: a legal path is right beside Skip (${near.far} px)`);
        await page.touchscreen.tap(near.x, near.y);
        const got = await page.waitForFunction(({ id, key }) => {
          const g = window.__emberisle.getState();
          return localStorage.getItem(key) === '"done"' ? "Skip" : g.pendingPlace?.id === id || g.state.robberHex === id ? "spot" : null;
        }, { id: near.id, key }, { timeout: 10_000 }).then((h) => h.jsonValue(), () => "nothing");
        assert.equal(got, "spot", `320x568 tip ${i + 1}: a tap ${near.far} px from Skip picks the island's spot`);
        console.log(`320x568 tip ${i + 1}: a tap ${near.far} px from Skip picks the island's spot`);
      }
    }
    // On a sideways phone the wayfarer tip takes the place of the "rolled 7!" line, so the dice row must be what shows the 7.
    if (width > height && touch) for (const [w, h] of [[890, 626], [678, 466], [568, 320]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.evaluate(() => window.__tip(4));
      await page.getByTestId("first-game-coach").filter({ hasText: WORDS[4] }).waitFor();
      // The person's own roll comes up 7, over the one that was in the row.
      await page.evaluate(() => {
        const g = window.__emberisle, s = structuredClone(g.getState().state);
        g.setState({ state: Object.assign(s, { phase: "robber", dice: [3, 4], rolls: s.rolls + 1, seq: s.seq + 1, discardNeeded: {} }) });
      });
      await page.getByTestId("first-game-coach").filter({ hasText: WORDS[9] }).waitFor();
      await page.waitForFunction(() => !document.querySelector('[data-testid="roll-moment"]') && !window.__emberisle.getState().banner);
      const seen = await page.evaluate(() => {
        const row = document.querySelector('[data-testid="dice-row"]');
        const dice = [...(row?.querySelectorAll('[data-testid="die"]') ?? [])];
        // Each die is whole on the screen, clear of the tip (which taps pass through), and nothing lies over it.
        const card = document.querySelector('[data-testid="first-game-coach"]'), c = card.getBoundingClientRect();
        const clear = dice.filter((d) => {
          const r = d.getBoundingClientRect(), at = document.elementsFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2)[0];
          return r.width > 8 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && row.contains(at) &&
            !(r.left < c.right && r.right > c.left && r.top < c.bottom && r.bottom > c.top);
        });
        return { faces: dice.map((d) => Number(d.dataset.value)), clear: clear.length, visible: row?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ?? false,
          tip: card.textContent };
      });
      assert.ok(seen.tip?.includes(WORDS[9]) && seen.visible && seen.clear === 2 && seen.faces.join() === "3,4", `${w}x${h}: the dice row shows the 7 while the wayfarer tip is up ${JSON.stringify(seen)}`);
    }
    assert.deepEqual(words.filter((w) => /\d+ of \d+|\bpips?\b|\btap/i.test(w)), [], `${tag}: no tip counts, says pips or says tap`);
    await context.close();
    console.log(`${tag}: ${words.length} tips word for word, ${touch && width > height ? "none over a hex, " : ""}the number hint clear of its corner and the edge`);
  }));
  assert.deepEqual(errors, [], "browser errors");
  console.log("first-game-coach-prove: PASS — three steps, legal canvas taps, affordable path → outpost, contextual seven, completion/finish/second game/reload, permanent Skip");
} catch (e) { console.error(e); code = 1; }
finally { clearTimeout(watchdog); await browser.close(); await vite.close(); }
process.exit(code);
