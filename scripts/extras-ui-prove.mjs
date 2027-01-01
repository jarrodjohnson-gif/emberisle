// The table extras (docs/design/extras.md) in the page, against a real host with two seeded profiles.
// - Game options: five switches, every one off at first and off again after leaving; one press each, 44 px targets.
// - A practice game with every extra off never asks for their rules or drawing; with them on it deals them, and Play again flies the flag.
// - The tray's line at each size: Open bottle, Pass goods, the hand, the action row and End turn are on screen, 44 px and
//   clear of each other; a bottle is opened and a good passed by pressing; the volcano, flag, bottle and rich soil are drawn.
// - At each size and at large text the tray keeps one height, whoever's turn it is, with a picker, an offer or a discard open.
// - The end of a game of pairs names both winners. Online, the lobby names the extras and the pairs, a rival's card holds the
//   record between the two, and the win that ends a run says so on the win screen.
// Run: npm run extras-ui-prove. SHOTS=<dir> also writes pictures.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
import { chromium } from "./proof-browser.mjs";
import { hostPort as waitForHostPort } from "./proof-host-port.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "emberisle-extras-ui-"));
const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const serverDir = new URL("../server/", import.meta.url);
const env = { ...process.env, PORT: "0", ROOMS_DIR: path.join(dir, "rooms"), PROFILES_DIR: path.join(dir, "profiles"), RESULTS_DIR: path.join(dir, "results"), PROFILES_DEV: "1", SAVE_MS: "20", TURN_MS: "600000", ACT_CAP: "1000", ACT_RATE: "1000" };
let host, vite, browser;
process.on("exit", () => {
  if (host && host.exitCode === null) host.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const ok = (m) => console.log(`ok   ${m}`);

// Two profiles and five recorded games: Tide won three of them, the last two in a row.
const SEED = `
import { randomUUID } from "node:crypto";
import { openProfiles } from "./profiles.mjs";
import { PLAYER_COLORS } from "../src/lib/game/types.ts";
const store = openProfiles(process.env.PROFILES_DIR, { colors: PLAYER_COLORS });
const out = {};
for (const [i, name] of ["Ember", "Tide"].entries()) {
  const made = await store.create({ displayName: name, login: name.toLowerCase() + "-login", pin: "4821", pinConfirm: "4821", color: PLAYER_COLORS[i], catchphrase: "" });
  out[name] = { id: made.profile.profileId, token: made.token };
}
for (const [i, winner] of [1, 0, 0, 1, 1].entries()) {
  const row = (n, k) => ({ pid: "p" + k, seat: k + 1, profileId: out[n].id, name: n, color: PLAYER_COLORS[k], kind: "human", points: k === winner ? 10 : 6, won: k === winner, assisted: false });
  await store.recordOutcome({ v: 1, gameId: randomUUID(), startedAt: 1000 * i + 1, endedAt: 1000 * i + 2, policy: 1, eligible: true, victoryTarget: 10, winner: "p" + winner, players: [row("Ember", 0), row("Tide", 1)] });
}
out.versus = store.versus(out.Ember.id, out.Tide.id);
process.stdout.write(JSON.stringify(out));
`;
const fixture = JSON.parse(readFileSync("docs/design/end-of-game/game.json", "utf8")).mid;
const EXTRAS = ["volcano", "teams", "bottle", "flag", "rivals"];

try {
  const P = JSON.parse(execFileSync(process.execPath, ["--import", "./register.mjs", "--input-type=module", "-e", SEED], { cwd: serverDir, env, encoding: "utf8" }));
  assert.deepEqual(P.versus, { won: 2, lost: 3, streak: -2 });
  host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], { cwd: serverDir, env, stdio: ["ignore", "pipe", "inherit"] });
  const hostPort = await waitForHostPort(host);
  vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
  await vite.listen();
  const url = `http://127.0.0.1:${vite.httpServer.address().port}/?host=${encodeURIComponent(`ws://127.0.0.1:${hostPort}`)}`;
  browser = await chromium.launch({ saved: true, paintBoard: !!process.env.SHOTS });
  const errors = [];
  async function open(w, h, { name = "Ember", token, text = 100, context } = {}) {
    context ??= await browser.newContext({ viewport: { width: w, height: h }, hasTouch: w < 1000, isMobile: w < 1000, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.asked = [];
    page.on("pageerror", (e) => errors.push(`${name} ${w}x${h}: ${e}`));
    page.on("request", (r) => page.asked.push(r.url()));
    await page.addInitScript(({ name, text }) => {
      window.__emberisleSkipIntro = true;
      localStorage.setItem("emberisle-name", name);
      localStorage.setItem("emberisle-jelly", "lite");
      localStorage.setItem("emberisle-first-game-coach", '"done"');
      if (text !== 100) addEventListener("DOMContentLoaded", () => (document.documentElement.style.fontSize = `${text}%`));
    }, { name, text });
    await page.goto(url);
    await page.waitForFunction(() => !!window.__emberisle);
    if (token) await page.evaluate((token) => window.__emberisle.setState({ profile: { credentialForHost: () => token } }), token);
    return page;
  }
  const get = (page, read) => page.evaluate(`(${read})(window.__emberisle.getState())`);
  const shot = (page, name) => SHOTS && page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  const ours = (page) => page.asked.filter((u) => /game\/extras|extras-scene/.test(u));

  // A control's box, whether it is wholly on screen and whether its middle is its own.
  const at = (page, sel) =>
    page.locator(sel).first().evaluate((el) => {
      const r = el.getBoundingClientRect();
      const hit = (y) => el.contains(document.elementFromPoint(r.x + r.width / 2, y));
      return { w: Math.round(r.width), h: Math.round(r.height), clear: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && hit(r.y + r.height / 2) && hit(r.y + 4), whole: el.scrollWidth <= el.clientWidth + 1 };
    });

  // Game options, and a game with every extra off.
  const p = await open(390, 844);
  await p.evaluate(() => window.__emberisle.getState().startAi());
  await p.waitForFunction(() => window.__emberisle.getState().state && window.__isle?.renders > 0);
  await p.waitForTimeout(500);
  assert.equal(await get(p, (s) => s.state.extras), undefined);
  assert.deepEqual(ours(p), [], "a game with every extra off asks for none of their rules or drawing");
  await p.evaluate(() => window.__emberisle.getState().goTitle());
  ok("with every extra off, a game is as before and neither the rules nor the drawing is fetched");

  const toggle = async () => {
    await p.getByText("Game options").click();
    await p.getByTestId("extras-options").waitFor();
  };
  await toggle();
  for (const x of EXTRAS) {
    const box = p.getByTestId(`extra-${x}`);
    assert.equal(await box.isChecked(), false, `${x} is off at first`);
    const size = await box.evaluate((el) => el.getBoundingClientRect().toJSON());
    assert(size.height >= 44 && size.width >= 44, `${x}: ${size.width}x${size.height} px`);
    await box.check();
  }
  // #3491's rows: at every width and text size each name keeps clear of its switch, and nothing runs past the row.
  for (const [w, h, text] of [[320, 568, 200], [320, 568, 100], [1280, 720, 100], [390, 844, 200], [390, 844, 150]]) {
    await p.setViewportSize({ width: w, height: h });
    await p.evaluate((t) => { document.documentElement.style.fontSize = `${t}%`; }, text);
    await p.waitForTimeout(200);
    const bad = await p.locator(".extras-option").evaluateAll((rows) => rows.filter((row) => {
      const range = document.createRange();
      range.selectNode([...row.childNodes].find((n) => n.nodeType === 3));
      const name = range.getBoundingClientRect();
      const rule = row.querySelector(".extras-rule");
      return !name.width || name.left < row.querySelector("svg").getBoundingClientRect().right || name.right > row.querySelector(".extras-switch").getBoundingClientRect().left - 4 || name.bottom > rule.getBoundingClientRect().top + 1 || row.scrollWidth > row.clientWidth;
    }).map((row) => row.textContent.slice(0, 20)));
    assert.deepEqual(bad, [], `${w}x${h} at ${text}%: each extra's name is clear of its icon, switch and rule`);
  }
  await p.evaluate(() => { document.documentElement.style.fontSize = ""; });
  await p.getByTestId("extra-rivals").uncheck();
  await p.getByTestId("extra-volcano").scrollIntoViewIfNeeded();
  await shot(p, "options");
  await p.getByRole("button", { name: "Play with bots" }).click();
  await p.waitForFunction(() => window.__emberisle.getState().state?.extras);
  const dealt = await get(p, (s) => ({ on: s.state.extras.on, teams: s.state.extras.teams, tops: s.state.hexes.filter((h) => h.volcano).length, champion: s.state.extras.champion }));
  assert.deepEqual([...dealt.on].sort(), ["bottle", "flag", "teams", "volcano"]);
  assert.equal(dealt.tops, 1);
  assert.equal(dealt.teams.length, 2);
  assert.equal(dealt.champion, undefined);
  // A reload brings a practice game with extras back, and the bots play on with those rules (#3099).
  await p.waitForFunction(() => sessionStorage.getItem("emberisle-practice"));
  await p.reload();
  await p.waitForFunction(() => window.__emberisle?.getState().state?.extras);
  assert.deepEqual([...(await get(p, (s) => s.state.extras.on))].sort(), ["bottle", "flag", "teams", "volcano"], "a reload keeps the extras");
  const seq = await get(p, (s) => s.state.seq);
  await p.evaluate(() => { const e = window.__emberisle.getState(); if (e.state.current === "p0") e.dispatch({ type: "roll" }); });
  await p.waitForFunction((n) => window.__emberisle.getState().state.seq > n + 1, seq);
  // The end of that game, then Play again.
  await p.evaluate(() => import("/src/components/game/chunks.ts").then((m) => Promise.all([m.winMoment.prefetch(), m.winList.prefetch()])));
  await p.evaluate(() => {
    const e = window.__emberisle;
    const s = structuredClone(e.getState().state);
    const [a, b] = s.extras.teams.find((t) => t.includes("p0"));
    Object.assign(s, { phase: "over", winner: "p0", current: "p0", seq: s.seq + 1, winReason: { trigger: "outpost", points: 17, target: 17 } });
    window.__pair = [a, b];
    // A building each, so the moment has both to ring.
    [a, b].forEach((id, i) => (s.vertices[i * 9].building = { kind: "outpost", playerId: id }));
    e.setState({ state: s, runBots: () => {} });
  });
  // The 2 s before the results (#541) name, ring and count the pair together.
  await p.getByTestId("win-banner").waitFor();
  assert.match(await p.getByTestId("win-banner").innerText(), /^(Ember and .+|.+ and Ember) win\s+17 points/);
  assert.equal(new Set(await p.getByTestId("win-ring").evaluateAll((els) => els.map((el) => el.style.borderColor))).size, 2, "both partners' buildings are ringed");
  await shot(p, "win-moment-pair");
  await p.getByTestId("win-headline").waitFor();
  assert.match(await p.getByTestId("win-headline").innerText(), /^Ember and .+ win$|^.+ and Ember win$/);
  assert.match(await p.getByTestId("win-action").innerText(), /17 points, target 17/);
  const top = await p.getByTestId("win-row").evaluateAll((els) => els.slice(0, 2).map((e) => e.dataset.player));
  assert.deepEqual(top.sort(), (await p.evaluate(() => window.__pair)).sort(), "the winning pair is listed first");
  assert((await at(p, '[data-testid="win-headline"]')).whole, "both winners' names are whole");
  const dots = await p.getByTestId("win-headline").evaluate((el) => [...el.parentElement.children].filter((x) => x !== el).map((x) => getComputedStyle(x).backgroundColor));
  assert.equal(new Set(dots).size, 2, `a dot for each winner: ${dots}`);
  await shot(p, "win-pair");
  await p.getByTestId("win-again").click();
  await p.waitForFunction(() => window.__emberisle.getState().state?.phase !== "over");
  assert.equal(await get(p, (s) => s.state.extras.champion), "p0", "Play again: the last winner flies the flag");
  await p.evaluate(() => window.__emberisle.getState().goTitle());
  await toggle();
  for (const x of EXTRAS) assert.equal(await p.getByTestId(`extra-${x}`).isChecked(), false, `${x} is off again`);
  await p.context().close();
  // The tray has the extras' line from its first frame, however slow its file is: a new game, and pass and play after a reload.
  // Without the file the game still starts, and the line comes on a later turn.
  for (const [how, start] of [["a new game", (e) => e.startAi()], ["pass and play", (e) => e.startHotseat(4)]]) {
    const q = await open(390, 844);
    await q.context().route(/ExtrasRow\.tsx/, async (route) => { await new Promise((r) => setTimeout(r, 1200)); await route.continue(); });
    await q.addInitScript(() => {
      const look = () => {
        const tray = document.querySelector(".hud-tray");
        if (tray) window.__first ??= !!tray.querySelector(".extras-row");
        requestAnimationFrame(look);
      };
      look();
    });
    await q.reload();
    await q.waitForFunction(() => !!window.__emberisle);
    await q.evaluate(`window.__emberisle.setState({ extrasChoice: ["volcano", "teams", "bottle"] }); (${start})(window.__emberisle.getState())`);
    await q.waitForFunction(() => window.__first !== undefined);
    assert.equal(await q.evaluate(() => window.__first), true, `${how}: the line is there on the tray's first frame`);
    await q.waitForFunction(() => sessionStorage.getItem("emberisle-practice"));
    const on = await get(q, (s) => s.state.extras);
    await q.reload();
    await q.waitForFunction(() => window.__first !== undefined);
    assert.equal(await q.evaluate(() => window.__first), true, `${how}, reloaded: the line is there on the tray's first frame`);
    assert.deepEqual((await get(q, (s) => s.state.extras)).teams, on.teams, `${how}: a reload keeps the pairs`);
    assert.deepEqual((await get(q, (s) => s.state.extras)).on, on.on, `${how}: a reload keeps the extras`);
    await q.context().close();
  }
  {
    const q = await open(390, 844);
    let fail = true;
    await q.context().route(/ExtrasRow\.tsx/, (route) => (fail ? route.abort() : route.continue()));
    await q.evaluate(() => { window.__emberisle.setState({ extrasChoice: ["teams"], runBots: () => {} }); window.__emberisle.getState().startAi(); });
    await q.locator(".hud-tray").waitFor();
    await q.waitForTimeout(1500);
    assert.equal(await q.getByTestId("extras-row").count(), 0);
    const bare = await q.evaluate(() => window.__isle.insets().bottom);
    fail = false;
    await q.evaluate(() => { const { state } = window.__emberisle.getState(); window.__emberisle.setState({ state: { ...state, turn: state.turn + 1 } }); });
    await q.getByTestId("extras-row").waitFor();
    // The island makes room for the line when it comes: 44 px and its 10 px gap.
    await q.waitForFunction((was) => getComputedStyle(document.querySelector("canvas").parentElement).getPropertyValue("--hole-bottom") === `${was + 54}px`, bare);
    await q.context().close();
  }
  ok("the tray's line is there from the first frame, also after a reload; if its file fails, it comes on a later turn");
  ok("five switches, each its own, off by default; a pair wins together; Play again flies the flag");

  // The tray's line.
  const put = (page, more = {}) =>
    page.evaluate(({ g, more }) => {
      const s = structuredClone(g);
      const top = s.hexes.find((h) => h.terrain === "waste");
      top.volcano = true;
      s.seq = (window.__seq = (window.__seq ?? g.seq) + 1);
      s.extras = { on: ["volcano", "teams", "bottle", "flag"], champion: "p0", heat: 3, dry: { p0: 2, p1: 0, p2: 1, p3: 4 }, bottles: { p0: 1 }, teams: [["p0", "p2"], ["p1", "p3"]], target: 17 };
      if (more.rich) s.hexes.find((h) => h.pip === 5).rich = true;
      if (more.ash) { s.extras.ash = 3; s.hexes.find((h) => h.pip === 9).ash = true; }
      if (more.other) s.current = more.other === true ? "p1" : more.other;
      if (more.phase) s.phase = more.phase;
      if (more.dry) s.extras.bottles = {};
      if (more.late) {
        for (const team of s.extras.teams) for (const v of s.vertices.filter((x) => x.building?.kind === "outpost" && team.includes(x.building.playerId)).slice(0, 2)) v.building.kind = "stronghold";
        s.extras.heat = 4;
        s.extras.bottles = { p0: 2 };
      }
      if (more.gain) for (const r of ["clay", "grain", "ore"]) s.players.find((x) => x.id === "p0").resources[r] += 2;
      if (more.phase === "roll") s.dice = null;
      if (more.phase === "discard") s.discardNeeded = { p0: 4 };
      const offer = more.offer ? { tradeId: `o${s.seq}`, from: more.offer, fromName: s.players.find((x) => x.id === more.offer).name, give: { ore: 1 }, want: { clay: 1 }, until: null } : null;
      window.__emberisle.setState({ state: s, localId: "p0", mode: "ai", screen: "play", runBots: () => {}, buildMode: "none", banner: null, toast: null, offer, declined: [] });
    }, { g: fixture, more });
  // One tray height all game: whoever's turn it is, whatever it holds, a button or a picker in it or not.
  const steady = async (q, size) => {
    const seen = {};
    for (const [name, more, press] of [
      ["your turn", {}], ["a bottle's goods", {}, "open-bottle"], ["goods to pass", {}, "pass-goods"], ["no bottle", { dry: true }],
      ["your roll", { phase: "roll" }], ["the wayfarer", { phase: "robber" }], ["a discard", { phase: "discard" }], ["an offer of yours", { offer: "p0" }],
      ["another turn", { other: true }], ["another turn, a bottle's goods", { other: true }, "open-bottle"], ["another turn, no bottle", { other: true, dry: true, rich: true }],
      ["another roll", { other: true, phase: "roll" }], ["an offer to you", { other: true, offer: "p1" }],
    ]) {
      await put(q, more);
      if (more.offer) await q.locator(".trade-answers").waitFor();
      if (more.phase === "discard") await q.locator(".discard-pick").waitFor();
      if (press) await q.getByTestId(press).click();
      await q.waitForTimeout(150);
      const { top, bottom } = await q.locator("[data-hud-stack]").evaluate((el) => el.getBoundingClientRect().toJSON());
      seen[name] = `${top.toFixed(0)}..${bottom.toFixed(0)}`;
      if (press) await q.getByTestId("extras-done").click();
    }
    assert.equal(new Set(Object.values(seen)).size, 1, `${size}: one tray height ${JSON.stringify(seen)}`);
    await put(q);
    await q.getByTestId("pass-goods").waitFor();
  };
  for (const [w, h] of [[1280, 720], [390, 844], [844, 390], [320, 568], [568, 320]]) {
    const size = `${w}x${h}`;
    const q = await open(w, h);
    await q.evaluate(async () => {
      window.__emberisle.setState({ extrasChoice: ["volcano", "teams", "bottle", "flag"] });
      window.__emberisle.getState().startAi();
    });
    await q.waitForFunction(() => window.__emberisle.getState().state?.extras);
    await put(q);
    await q.getByTestId("extras-row").waitFor();
    await q.waitForTimeout(400);
    for (const id of ["open-bottle", "pass-goods", "build-open", "end-turn"]) {
      const sel = `[data-testid="${id}"]`;
      if (id === "end-turn" && !(await q.locator(sel).count())) continue;
      const b = await at(q, sel);
      assert(b.w >= 44 && b.h >= 44 && b.clear && b.whole, `${size}: ${id} ${JSON.stringify(b)}`);
    }
    assert.match((await q.getByTestId("extras-team").allTextContents()).join("|"), /8\/17\|.*8\/17/, `${size}: each pair's points`);
    // The island is fitted above the taller tray, as it is above the plain one.
    const [declared, live] = await q.evaluate(() => [window.__isle.insets().bottom, window.__isle.liveInsets().bottom]);
    if (h > w || w > 1000) assert(live <= declared + 1 && live >= declared - 30, `${size}: the tray takes ${live} px, the island leaves ${declared}`);
    assert.equal(await q.getByTestId("pass-goods").innerText(), w < 1000 ? "Give" : "Pass goods", `${size}: never just "Pass"`);
    await shot(q, `row-${size}`);
    await steady(q, size);
    const hand = () => get(q, (s) => s.state.players.map((x) => [x.id, x.resources.clay]));
    const clay = async (id) => Object.fromEntries(await hand())[id];
    const [mine, mates] = [await clay("p0"), await clay("p2")];
    await q.getByTestId("open-bottle").click();
    for (const r of ["timber", "clay", "ore"]) {
      const b = await at(q, `[data-testid="extras-good-${r}"]`);
      assert(b.w >= 44 && b.h >= 44 && b.clear, `${size}: ${r} ${JSON.stringify(b)}`);
    }
    // A good shows how many you hold only where the picker hides the hand.
    const held = await q.locator('[data-testid="extras-good-clay"] .extras-held').isVisible();
    assert.equal(held, !(await q.getByTestId("hand-dock").isVisible()), `${size}: the count shows only without the hand`);
    await q.getByTestId("extras-good-clay").click();
    assert.equal(await clay("p0"), mine + 1, `${size}: the bottle's good is in the hand`);
    assert.equal(await q.getByTestId("open-bottle").count(), 0);
    await q.getByTestId("pass-goods").click();
    await q.getByTestId("extras-good-clay").click();
    await q.getByTestId("extras-good-clay").click();
    assert.deepEqual([await clay("p0"), await clay("p2")], [mine - 1, mates + 2], `${size}: two goods passed`);
    await q.getByTestId("extras-done").click();
    await q.getByTestId("extras-row").waitFor();
    // Another seat's turn: a bottle can still be opened, goods cannot be passed.
    await put(q, { other: true, ash: true, rich: true });
    await q.waitForTimeout(300);
    assert.equal(await q.getByTestId("pass-goods").count(), 0);
    assert((await at(q, '[data-testid="open-bottle"]')).clear, `${size}: Open bottle on another turn`);
    assert.match(await q.getByTestId("extras-ash").textContent(), /Ash 3 rolls/);
    // The picker stays open while the others play on: from roll to main, and on to the next player.
    await put(q, { other: "p1", phase: "roll" });
    await q.getByTestId("open-bottle").click();
    for (const more of [{ other: "p1" }, { other: "p2", phase: "roll" }, { other: "p2" }]) {
      await put(q, more);
      await q.waitForTimeout(200);
      assert(await q.getByTestId("extras-good-clay").isVisible(), `${size}: the picker stays open while ${more.other} plays`);
    }
    await q.getByTestId("extras-done").click();
    await put(q, { other: true, ash: true, rich: true });
    if (w === 1280) {
      await q.waitForFunction(() => window.__isle.scene.getObjectByName("extras")?.children.length === 4);
      const names = await q.evaluate(() => window.__isle.scene.getObjectByName("extras").children.length);
      assert.equal(names, 4, "volcano, rich soil, flag and bottle are drawn");
      await q.evaluate(() => window.__emberisle.getState().goTitle());
      await q.waitForFunction(() => window.__isle.scene.getObjectByName("extras").children.length === 0);
    }
    ok(`${size}: the tray's line, a bottle opened and goods passed`);
    await q.context().close();
  }

  // The smallest phones at large text: every button is in view without a swipe, with the picker open too.
  for (const [w, h] of [[320, 568], [568, 320]]) for (const text of [150, 200]) {
    const size = `${w}x${h} at ${text}%`;
    const q = await open(w, h, { text });
    await q.evaluate(() => {
      window.__emberisle.setState({ extrasChoice: ["volcano", "teams", "bottle", "flag"] });
      window.__emberisle.getState().startAi();
    });
    await q.waitForFunction(() => window.__emberisle.getState().state?.extras);
    await put(q);
    await q.getByTestId("extras-row").waitFor();
    await q.waitForTimeout(400);
    const inView = async (what) => {
      const cut = await q.evaluate(() => [...document.querySelectorAll(".hud-tray button")].filter((e) => e.getClientRects().length).flatMap((e) => {
        const r = e.getBoundingClientRect();
        // A good you hold none of is switched off, and takes no press.
        const shown = [r.top + 3, r.bottom - 3].every((y) => e.disabled ? y > 0 && y < innerHeight : e.contains(document.elementFromPoint(r.left + r.width / 2, y)));
        return shown && r.width >= 44 && r.height >= 44 ? [] : [`${e.textContent} ${JSON.stringify(r)}`];
      }));
      assert.deepEqual(cut, [], `${size}, ${what}`);
      assert(await q.getByRole("button", { name: /End turn/ }).isVisible(), `${size}, ${what}: End turn`);
    };
    await inView("the tray");
    await shot(q, `row-${w}x${h}-${text}`);
    await steady(q, size);
    await q.getByTestId("open-bottle").click();
    await inView("a bottle's goods");
    await shot(q, `pick-${w}x${h}-${text}`);
    // The turn ends with the picker open: it does not come back on your next turn.
    await put(q, { other: true });
    await q.waitForFunction(() => !document.querySelector('[data-testid^="extras-good-"]'));
    await put(q);
    await q.getByTestId("pass-goods").waitFor();
    assert.equal(await q.locator('[data-testid^="extras-good-"]').count(), 0, `${size}: the picker closed with the turn`);
    await q.getByTestId("pass-goods").click();
    await inView("goods to pass");
    ok(`${size}: every button is in view, and the picker closes with the turn`);
    await q.context().close();
  }

  // Late in a game each pair has 10 points or more and you may hold two bottles: every fact is still whole, on your turn and while
  // the +N tabs of a gain are up, and no button is pushed out of view.
  for (const [w, h, text] of [[320, 568, 100], [360, 740, 100], [390, 844, 100], [568, 320, 100], [667, 375, 100], [667, 375, 150], [667, 375, 200], [844, 390, 100]]) {
    const size = `${w}x${h} at ${text}%, late in a game`;
    const q = await open(w, h, text > 100 ? { text } : {});
    await q.evaluate(() => {
      window.__emberisle.setState({ extrasChoice: ["volcano", "teams", "bottle", "flag"] });
      window.__emberisle.getState().startAi();
    });
    await q.waitForFunction(() => window.__emberisle.getState().state?.extras);
    await put(q, { late: true });
    await q.getByTestId("extras-row").waitFor();
    await q.waitForTimeout(400);
    const facts = (what) => q.evaluate(() => {
      const box = document.querySelector(".extras-facts").getBoundingClientRect();
      const tabs = [...document.querySelectorAll(".goods-tab")].map((e) => e.getBoundingClientRect());
      const all = [...document.querySelectorAll('[data-testid="extras-team"], [data-testid="extras-heat"], [data-testid="extras-dry"]')];
      return { n: all.length, tabs: tabs.length, bad: all.flatMap((e) => {
        const r = e.getBoundingClientRect();
        const whole = r.width > 0 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1 && r.left >= box.left - 1 && r.right <= box.right + 1;
        // The last 4 px of a line are below its letters.
        const covered = tabs.some((t) => t.left < r.right && t.right > r.left && t.top < r.bottom - 4 && t.bottom > r.top);
        return whole && !covered ? [] : [`${e.textContent}${whole ? " under a +N tab" : " cut off"}`];
      }) };
    }).then((r) => {
      assert.equal(r.n, 4, `${size}, ${what}: two pairs, the volcano and the dry rolls`);
      assert.deepEqual(r.bad, [], `${size}, ${what}`);
      return r;
    });
    await facts("your turn");
    assert.match((await q.getByTestId("extras-team").allTextContents()).join("|"), /10.*\|.*10/, `${size}: 10 points each`);
    const hidden = await q.evaluate(() => [...document.querySelectorAll(".hud-tray button")].filter((e) => {
      const r = e.getBoundingClientRect();
      return r.width && !e.disabled && ![r.top + 3, r.bottom - 3].every((y) => e.contains(document.elementFromPoint(r.left + r.width / 2, y)));
    }).map((e) => e.textContent));
    assert.deepEqual(hidden, [], `${size}: every button is in view`);
    await put(q, { late: true, gain: true });
    await q.locator(".goods-tab").first().waitFor();
    await q.waitForTimeout(300);
    assert((await facts("goods just gained")).tabs > 0, `${size}: the +N tabs are up`);
    await shot(q, `late-${w}x${h}-${text}`);
    ok(`${size}: every fact is whole and every button in view`);
    await q.context().close();
  }

  // Large text: everything can be reached, and no word is cut.
  const big = await open(390, 844, { text: 200 });
  await big.evaluate(() => {
    window.__emberisle.setState({ extrasChoice: ["volcano", "teams", "bottle", "flag"] });
    window.__emberisle.getState().startAi();
  });
  await big.waitForFunction(() => window.__emberisle.getState().state?.extras);
  await put(big);
  for (const id of ["open-bottle", "pass-goods"]) {
    await big.getByTestId(id).scrollIntoViewIfNeeded();
    const b = await at(big, `[data-testid="${id}"]`);
    assert(b.clear && b.whole, `200% text: ${id} ${JSON.stringify(b)}`);
  }
  await shot(big, "row-390x844-200");
  await steady(big, "390x844 at 200%");
  await big.context().close();
  ok("200% text: both buttons can be reached and read");

  // Online: the lobby, a rival's card, and the win that ends a run.
  const a = await open(390, 844, { token: P.Ember.token });
  await a.evaluate((on) => {
    window.__emberisle.setState({ extrasChoice: on });
    window.__emberisle.getState().hostTable();
  }, EXTRAS);
  await a.waitForFunction(() => window.__emberisle.getState().screen === "lobby" && window.__emberisle.getState().code);
  const code = await get(a, (s) => s.code);
  const b = await open(844, 390, { name: "Tide", token: P.Tide.token });
  await b.evaluate((c) => window.__emberisle.getState().joinTable(c), code);
  await b.getByTestId("lobby-extras").waitFor();
  assert.match(await b.getByTestId("lobby-extras").innerText(), /Extras: Volcano, Two against two, Message in a bottle, Champion's flag, Rivalries\. Pairs need exactly four players\./);
  for (const n of [3, 4]) {
    await a.evaluate(() => window.__emberisle.getState().addBot());
    await a.waitForFunction((n) => window.__emberisle.getState().seats.length === n, n);
  }
  await b.waitForFunction(() => /Ember and Bot.* play Tide and Bot/.test(document.querySelector('[data-testid="lobby-extras"]').textContent));
  for (const [page, size] of [[a, "390x844"], [b, "844x390"]]) {
    assert((await at(page, '[data-testid="lobby-extras"]')).whole, `${size}: the lobby's extras are not cut`);
    await shot(page, `lobby-${size}`);
  }
  for (const [width, height] of [[320, 568], [568, 320], [1280, 720]]) {
    await a.setViewportSize({ width, height });
    await a.waitForTimeout(300);
    for (const sel of ['[data-testid="lobby-extras"]', "text=Leave table"]) {
      await a.locator(sel).first().scrollIntoViewIfNeeded();
      const box = await at(a, sel);
      assert(box.clear && box.whole, `${width}x${height}: ${sel} ${JSON.stringify(box)}`);
    }
    await shot(a, `lobby-${width}x${height}`);
  }
  await a.setViewportSize({ width: 390, height: 844 });
  await a.locator('[data-testid^="lobby-player-"]').first().click();
  await a.getByTestId("rival-record").waitFor();
  assert.deepEqual((await a.getByTestId("rival-record").innerText()).split("\n").filter(Boolean), ["Tide leads you 3 to 2.", "Tide won the last 2."]);
  await shot(a, "rival-card");
  await a.keyboard.press("Escape");
  await b.locator('[data-testid^="lobby-player-"]').first().click();
  await b.getByTestId("rival-record").waitFor();
  assert.deepEqual((await b.getByTestId("rival-record").innerText()).split("\n").filter(Boolean), ["You lead 3 to 2.", "You won the last 2."]);
  await b.keyboard.press("Escape");
  await a.evaluate(() => {
    window.__emberisle.setState({ howTo: true });
  });
  await a.getByTestId("help-volcano").waitFor();
  assert.equal(await a.locator('[data-testid^="help-"]').count(), 5);
  await a.keyboard.press("Escape");
  ok("the lobby names the extras and the pairs, a rival's card holds the record, How to play explains each one on");

  for (const page of [a, b]) await page.evaluate(() => window.__emberisle.getState().setReady(true));
  await a.waitForFunction(() => window.__emberisle.getState().seats.every((s) => s.ready));
  await a.evaluate(() => window.__emberisle.getState().startTable());
  for (const page of [a, b]) await page.waitForFunction(() => window.__emberisle.getState().state?.extras?.teams);
  // The host works the line out (server/extras-prove.mjs); here, that the page shows it.
  await a.evaluate(() => {
    const e = window.__emberisle;
    const s = structuredClone(e.getState().state);
    Object.assign(s, { phase: "over", winner: s.players.find((x) => x.name === "Ember").id, seq: s.seq + 1, winReason: { trigger: "outpost", points: 17, target: 17 } });
    e.setState({ state: s, gameResult: { tracked: true, wins: {}, runEnded: "Ember ended Tide's run of 2 wins between them." } });
  });
  await a.getByTestId("win-run").waitFor();
  assert.equal(await a.getByTestId("win-run").innerText(), "Ember ended Tide's run of 2 wins between them.");
  await shot(a, "win-run");
  ok("the win that ends a run says so");
  assert.deepEqual(errors, []);
  console.log("extras-ui-prove: ok");
} finally {
  await browser?.close();
  await vite?.close();
}
process.exit(0);
