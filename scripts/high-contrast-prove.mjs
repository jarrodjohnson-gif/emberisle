// #3149: with Windows contrast themes on ("forced colors"), who is which colour and what is a button can still be seen. At
// 390x844, 844x390 and 1280x720, in a dark and a light theme, on the title, the lobby (with chat), a turn, another seat's turn
// (with its countdown), Build, Trade, the Table menu, the Sound sheet and the results:
// - every seat's dot, the chosen colour's included, has that seat's own fill, and a ring in the text colour, which shows on the theme's black or white;
//   the dot before the turn line and the countdown too;
// - every goods tile keeps its fill;
// - every button has an edge on all four sides, at least 3:1 against the theme's ground; a chosen one is 3 px thick (a sliding switch
//   fills its track instead), a
//   switched-off one is dashed, and Tab puts a 3 px outline round the focused one;
// - the dice's pips and the sliding switches' knobs show, and only the track of a switch that is on is filled;
// - words outside the goods tiles are in one of the theme's own colours.
// #3246: beside the seat strip (956x440 with a mouse), at 100% and 200% text, the countdown's dot is painted level with the middle of
// the name after it (within 1 px), and round.
// With the setting off (390x844), no dot has the new ring and no button the new edge. Zero console errors.
// `--pictures <dir>` writes a PNG per screen; `--sizes` and `--themes dark,light,off` narrow the run.
// Run: npm run high-contrast-prove
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "./proof-browser.mjs";
import { hostPort as waitForHostPort } from "./proof-host-port.mjs";
import { createServer } from "vite";

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const pictures = arg("--pictures");
if (pictures) mkdirSync(pictures, { recursive: true });
const SIZES = (arg("--sizes") ?? "390x844,844x390,1280x720").split(",").map((s) => s.split("x").map(Number));
const THEMES = arg("--themes")?.split(",");
const GOODS = { timber: "rgb(47, 106, 79)", clay: "rgb(184, 83, 61)", wool: "rgb(178, 206, 128)", grain: "rgb(227, 196, 98)", ore: "rgb(99, 116, 138)" };

let rooms, host, vite, browser;
process.on("exit", () => {
  if (host && host.exitCode === null && host.signalCode === null) host.kill("SIGKILL");
  if (rooms) rmSync(rooms, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));

const settled = (page) => page.waitForFunction(() => document.fonts.status === "loaded"
  && document.getAnimations().every((a) => !(a.timeline instanceof DocumentTimeline) || a.effect?.getComputedTiming().iterations === Infinity || a.playState !== "running"), null, { timeout: 10000 });

// Every mark, goods tile, button and word on screen, as the browser paints it. `themed` lists the theme's own text colours.
const read = (goods) => {
  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).opacity !== "0";
  const probe = document.createElement("i");
  probe.style.forcedColorAdjust = "none";
  document.body.append(probe);
  const rgb = (c) => { probe.style.color = ""; probe.style.color = c; return getComputedStyle(probe).color; };
  const label = (el) => (el.getAttribute("aria-label") || el.closest("button, li, p, tr")?.textContent || el.textContent || el.tagName).replace(/\s+/g, " ").trim().slice(0, 40);
  const ink = rgb("CanvasText");
  const marks = [...document.querySelectorAll('span.rounded-full[aria-hidden="true"][style*="background"], .trade-need-dot')].filter((d) => shown(d) && !["transparent", "none", ""].includes(d.style.background)).map((d) => {
    const cs = getComputedStyle(d);
    return { label: label(d), want: rgb(d.style.backgroundColor), got: cs.backgroundColor, ringed: cs.outlineStyle === "solid" && parseFloat(cs.outlineWidth) >= 1 && cs.outlineColor === ink };
  });
  // The turn line and the countdown name the seat's colour in --seat and draw it as a dot before the text.
  for (const p of [...document.querySelectorAll('[style*="--seat"]')].filter(shown)) {
    const cs = getComputedStyle(p, "::before");
    marks.push({ label: label(p), want: rgb(p.style.getPropertyValue("--seat")), got: cs.content === "none" ? "no dot" : cs.backgroundColor, ringed: cs.boxShadow.startsWith(ink), line: true });
  }
  const tiles = Object.keys(goods).flatMap((g) => [...document.querySelectorAll(`.bg-${g}`)].filter(shown).map((t) => ({ g, got: getComputedStyle(t).backgroundColor })));
  const buttons = [...document.querySelectorAll("button")].filter(shown).map((b) => {
    const cs = getComputedStyle(b);
    return {
      label: label(b), edges: ["Top", "Right", "Bottom", "Left"].map((s) => ({ w: parseFloat(cs[`border${s}Width`]), style: cs[`border${s}Style`], color: cs[`border${s}Color`] })),
      chosen: b.getAttribute("role") !== "switch" && ["aria-checked", "aria-pressed", "aria-selected"].some((a) => b.getAttribute(a) === "true"), off: b.disabled || b.getAttribute("aria-disabled") === "true",
    };
  });
  const themed = ["CanvasText", "LinkText", "VisitedText", "ButtonText", "FieldText", "GrayText", "HighlightText"].map(rgb);
  const words = [...document.querySelectorAll("body *")].filter((el) => shown(el) && !(el instanceof SVGElement) && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && !el.closest(Object.keys(goods).map((g) => `.bg-${g}`).join(",")) && getComputedStyle(el).forcedColorAdjust !== "none" && !["SCRIPT", "STYLE"].includes(el.tagName))
    .map((el) => ({ label: label(el), color: getComputedStyle(el).color })).filter((t) => !themed.includes(t.color));
  const canvas = rgb("Canvas");
  const pips = [...document.querySelectorAll("[data-pip]")].filter(shown).map((p) => getComputedStyle(p).backgroundColor);
  // A sliding switch: its knob against its track.
  const switches = [...document.querySelectorAll('[role="switch"]')].filter(shown).map((b) => ({ label: label(b), track: getComputedStyle(b.lastElementChild).backgroundColor, knob: getComputedStyle(b.lastElementChild, "::after").backgroundColor,
    on: b.getAttribute("aria-checked") === "true", filled: [...b.children].slice(0, -1).some((c) => !/, 0\)$/.test(getComputedStyle(c).backgroundColor)) }));
  const chosenDots = [...document.querySelectorAll('[role="radio"][aria-checked="true"] > .seat-mark')].filter(shown).length;
  const highlight = rgb("Highlight");
  probe.remove();
  return { marks, tiles, buttons, words, canvas, pips, switches, chosenDots, highlight };
};

const contrast = (a, b) => {
  const lum = (c) => c.match(/[\d.]+/g).slice(0, 3).map((v) => +v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
};

const errors = [];
const problems = [];
let code = 0;
try {
  rooms = mkdtempSync(path.join(tmpdir(), "emberisle-3149-rooms-"));
  host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL("../server/", import.meta.url),
    env: { ...process.env, PORT: "0", OPEN_CAP: "100", ROOMS_DIR: rooms, PROFILES_DIR: path.join(rooms, "profiles"), RESULTS_DIR: `${rooms}/results` },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const port = await waitForHostPort(host);
  vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
  await vite.listen();
  const url = `http://127.0.0.1:${vite.httpServer.address().port}/?host=ws://127.0.0.1:${port}`;
  browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

  for (const [width, height] of SIZES) {
    // One game per size; each screen is read in every theme before the next.
    const themes = THEMES ?? (width === 390 ? ["dark", "light", "off"] : ["dark", "light"]);
    const size = `${width}x${height}`;
    const touch = width < 1000;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, reducedMotion: "reduce" });
    const page = await context.newPage();
    const wear = (theme) => page.emulateMedia({ reducedMotion: "reduce", forcedColors: theme === "off" ? "none" : "active", colorScheme: theme === "dark" ? "dark" : "light" });
    await wear(themes[0]);
    page.on("pageerror", (e) => errors.push(`${size}: ${e}`));
    page.on("console", (m) => { if (m.type() === "error") errors.push(`${size}: ${m.text()}`); });
    await page.addInitScript(() => localStorage.setItem("emberisle-name", "Jarrod"));
    await page.goto(url);
    await page.waitForFunction(() => !!window.__emberisle);

    // `seats`: how many different seat colours the screen must show. `goods`: whether it draws goods tiles.
    const checkIn = async (theme, name, { seats = 0, goods = false, line = 0, chosenDot = false, switchOn = false } = {}) => {
      const tag = `${size}-${theme}`;
      await wear(theme);
      await page.evaluate(() => document.activeElement?.blur());
      await page.mouse.move(0, 0);
      await settled(page);
      if (pictures) await page.screenshot({ path: `${pictures}/${tag}-${name}.png`, timeout: 120000 });
      const s = await page.evaluate(read, GOODS);
      const bad = (what) => problems.push(`${tag} ${name}: ${what}`);
      if (new Set(s.marks.map((m) => m.want)).size < seats) bad(`shows ${new Set(s.marks.map((m) => m.want)).size} seat colours, not ${seats}`);
      if (s.marks.filter((m) => m.line).length < line) bad(`${s.marks.filter((m) => m.line).length} lines carry a seat's colour, not ${line}`);
      if (goods && !s.tiles.length) bad("no goods tile to read");
      if (!s.buttons.length) bad("no button to read");
      if (chosenDot && !s.chosenDots) bad("no chosen colour to read");
      if (switchOn && !s.switches.some((w) => w.on)) bad("no switch is on");
      if (theme === "off") {
        for (const m of s.marks) if (m.got !== m.want && !m.line) bad(`"${m.label}" dot is ${m.got}, not ${m.want}`); else if (m.ringed && !m.line) bad(`"${m.label}" dot has the high contrast ring`);
        for (const b of s.buttons) if (b.edges.every((e) => e.style === "dashed") || b.edges.every((e) => e.w === 3)) bad(`button "${b.label}" has a high contrast edge`);
        return console.log(`${tag} ${name}: unchanged (${s.marks.length} seat marks, ${s.buttons.length} buttons)`);
      }
      for (const m of s.marks) {
        if (m.got !== m.want) bad(`"${m.label}" dot is ${m.got}, not ${m.want}`);
        if (!m.ringed) bad(`"${m.label}" dot has no ring in the text colour`);
      }
      for (const t of s.tiles) if (t.got !== GOODS[t.g]) bad(`${t.g} tile is ${t.got}, not ${GOODS[t.g]}`);
      if (s.pips.some((p) => contrast(p, s.canvas) < 3)) bad(`the dice's pips are ${s.pips[0]} on ${s.canvas}`);
      for (const w of s.switches) if (contrast(w.knob, /, 0\)$/.test(w.track) ? s.canvas : w.track) < 3) bad(`switch "${w.label}" has a ${w.knob} knob on ${w.track}`);
      for (const w of s.switches) if (w.on !== (w.track === s.highlight)) bad(`switch "${w.label}" is ${w.on ? "on" : "off"} with a ${w.track} track, and Highlight is ${s.highlight}`); else if (w.filled) bad(`switch "${w.label}" fills more than its track`);
      for (const b of s.buttons) {
        const weak = b.edges.find((e) => e.w < 1 || e.style === "none" || contrast(e.color, s.canvas) < 3);
        if (weak) bad(`button "${b.label}" has no visible edge (${weak.w}px ${weak.style} ${weak.color})`);
        else if (b.off !== b.edges.every((e) => e.style === "dashed")) bad(`button "${b.label}" is ${b.off ? "" : "not "}switched off, and its edge does not say so`);
        else if (!b.off && b.chosen !== b.edges.every((e) => e.w === 3)) bad(`button "${b.label}" is ${b.chosen ? "" : "not "}chosen, and its edge does not say so`);
      }
      for (const t of s.words) bad(`"${t.label}" is written in ${t.color}, not a theme colour`);
      console.log(`${tag} ${name}: ${s.marks.length} seat marks, ${s.tiles.length} goods tiles, ${s.buttons.length} buttons (${s.buttons.filter((b) => b.chosen).length} chosen, ${s.buttons.filter((b) => b.off).length} off)`);
    };

    const check = async (name, wanted) => { for (const theme of themes) await checkIn(theme, name, wanted); };

    await page.getByRole("button", { name: "Play with bots", exact: true }).waitFor();
    await page.evaluate(() => { for (const d of document.querySelectorAll("details")) d.open = true; });
    for (const theme of themes.filter((t) => t !== "off")) {
      const tag = `${size}-${theme}`;
      await wear(theme);
      let focused = 0;
      for (let i = 0; i < 8; i++) {
        await page.keyboard.press("Tab");
        const f = await page.evaluate(() => { const el = document.activeElement; if (!el?.matches("button:focus-visible")) return null; const cs = getComputedStyle(el); return { label: el.textContent.trim() || el.getAttribute("aria-label"), outline: `${cs.outlineWidth} ${cs.outlineStyle}` }; });
        if (!f) continue;
        focused++;
        if (f.outline !== "3px solid") problems.push(`${tag} title: focus on "${f.label}" is ${f.outline}, not 3px solid`);
      }
      if (focused < 3) problems.push(`${tag} title: Tab reached ${focused} buttons, not 3`);
      await page.evaluate(() => document.activeElement?.blur());
    }
    await page.getByRole("radio", { name: "Dune", exact: true }).first().click();
    await check("title", { seats: 4, chosenDot: true });

    await page.evaluate(() => window.__emberisle.getState().hostTable());
    await page.getByTestId("lobby-card").waitFor();
    for (let n = 2; n <= 4; n++) {
      await page.getByTestId("add-bot").first().click();
      await page.waitForFunction((n) => window.__emberisle.getState().seats.length === n, n);
    }
    await page.evaluate(() => {
      const seats = window.__emberisle.getState().seats;
      window.__emberisle.setState({ chat: seats.map((s, i) => ({ id: i + 1, seat: s.id, player: null, name: s.name, color: s.color, text: `hello from ${s.name}`, at: Date.now() + i })) });
    });
    await page.getByTestId("chat-log").locator("li").nth(3).waitFor();
    await page.getByTestId("lobby-numbers").click();
    await page.locator('[data-testid="lobby-numbers"][aria-checked="true"]').waitFor();
    await check("lobby-chat", { seats: 4, switchOn: true });
    await page.getByRole("button", { name: "Leave table", exact: true }).click();
    await page.getByRole("button", { name: "Play with bots", exact: true }).waitFor();

    await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
    await page.waitForFunction(() => window.__emberisle.getState().state);
    await page.evaluate(async () => {
      const game = window.__emberisle;
      const { createGame } = await import("/src/lib/game/board.ts");
      const st = createGame({ seed: 20261107, humans: [{ name: "Jarrod" }, { name: "Josh" }, { name: "Mira" }, { name: "Finn" }], bots: 0 });
      const land = st.vertices.filter((v) => v.hexes.length >= 2);
      const step = Math.floor(land.length / 8);
      st.players.forEach((p, i) => {
        p.resources = { timber: 2, clay: 1, wool: 3, grain: 1, ore: 2 };
        p.hidden = { knight: 1, road: 1, plenty: 1, monopoly: 1, vp: 0 };
        for (let k = 0; k < 2; k++) {
          const v = land[(i * 2 + k) * step];
          v.building = { playerId: p.id, kind: k ? "stronghold" : "outpost" };
          const e = st.edges.find((e) => (e.va === v.id || e.vb === v.id) && !e.path);
          if (e) e.path = p.id;
        }
      });
      st.log = ["Jarrod laid a path."];
      st.phase = "main";
      st.current = st.players[0].id;
      st.dice = [3, 5];
      st.seq++;
      game.setState({ state: st, localId: st.current, mode: "ai", buildMode: "none", banner: null, error: null, synced: game.getState().synced + 1 });
    });
    await page.getByTestId("fortunes-button").waitFor();
    await check("turn", { seats: 4 });
    // Josh's turn online, with 40 s left on his clock.
    await page.evaluate(() => {
      const game = window.__emberisle;
      const st = structuredClone(game.getState().state);
      st.current = st.players[1].id;
      st.seq++;
      game.setState({ state: st, mode: "online", banner: null, clockSkew: 0, turnTimer: { player: st.current, deadline: Date.now() + 40000, at: Date.now() } });
    });
    await page.getByTestId("turn-countdown").waitFor();
    await check("other-turn", { seats: 4, line: 2 });
    await page.evaluate(() => {
      const game = window.__emberisle;
      const st = structuredClone(game.getState().state);
      st.current = st.players[0].id;
      st.seq++;
      game.setState({ state: st, mode: "ai", turnTimer: null });
    });
    await page.getByTestId("build-open").click();
    await page.getByTestId("build-list").waitFor();
    await check("build", { goods: true });
    await page.keyboard.press("Escape");
    await page.getByTestId("build-list").waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Trade", exact: true }).click();
    await page.getByTestId("trade-panel").waitFor();
    await check("trade");
    await page.keyboard.press("Escape");
    await page.getByTestId("trade-panel").waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Table menu", exact: true }).click();
    await page.getByTestId("table-menu").waitFor();
    await check("menu");
    await page.getByTestId("sound-entry").click();
    await page.getByTestId("sound-sheet").waitFor();
    await check("sound", { switchOn: true });
    await page.keyboard.press("Escape");
    await page.evaluate(() => {
      const game = window.__emberisle;
      const st = structuredClone(game.getState().state);
      st.phase = "over";
      st.winner = st.players[2].id;
      st.seq++;
      game.setState({ state: st });
    });
    await page.getByTestId("win-screen").waitFor();
    await page.getByTestId("win-table-wrap").locator("span.rounded-full").nth(3).waitFor();
    await check("results", { seats: 4 });
    await context.close();
  }

  // #3246: in a short mouse window the countdown sits beside the seat strip, as a flex row.
  {
    const context = await browser.newContext({ viewport: { width: 956, height: 440 }, deviceScaleFactor: 2, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(`956x440: ${e}`));
    page.on("console", (m) => { if (m.type() === "error") errors.push(`956x440: ${m.text()}`); });
    await page.emulateMedia({ reducedMotion: "reduce", forcedColors: "active", colorScheme: "dark" });
    await page.goto(url);
    await page.waitForFunction(() => !!window.__emberisle);
    await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
    await page.waitForFunction(() => window.__emberisle.getState().state);
    for (const theme of (THEMES ?? ["dark", "light"]).filter((t) => t !== "off")) for (const text of [100, 200]) {
      const tag = `956x440-${theme} countdown beside the strip, ${text}% text`;
      await page.emulateMedia({ reducedMotion: "reduce", forcedColors: "active", colorScheme: theme });
      await page.evaluate(async (text) => {
        document.documentElement.style.fontSize = `${text}%`;
        const game = window.__emberisle;
        const { createGame } = await import("/src/lib/game/board.ts");
        // A long name leaves the dot no room to spare.
        const st = createGame({ seed: 20261107, humans: [{ name: "Jarrod" }, { name: "Bartholomew" }, { name: "Mira" }, { name: "Finn" }], bots: 0 });
        st.phase = "main";
        st.dice = [3, 5];
        st.current = st.players[1].id;
        st.seq = game.getState().state.seq + 1;
        game.setState({ state: st, localId: st.players[0].id, mode: "online", banner: null, clockSkew: 0, turnTimer: { player: st.current, deadline: Date.now() + 40000, at: Date.now() } });
      }, text);
      const chip = page.locator('.hud-header > div:has(> [data-testid="seat-strip"]) [data-testid="turn-countdown"]');
      await chip.waitFor();
      await settled(page);
      if (pictures) await page.screenshot({ path: `${pictures}/956x440-${theme}-countdown-${text}.png`, timeout: 120000 });
      const at = await chip.evaluate((p) => {
        const name = document.createRange();
        name.selectNodeContents(p.querySelector("[data-clock-name]"));
        const line = name.getClientRects()[0];
        const box = p.getBoundingClientRect();
        return { clip: { x: box.x, y: box.y, width: line.x - box.x, height: box.height }, middle: line.y + line.height / 2 - box.y, seat: p.style.getPropertyValue("--seat") };
      });
      const shot = (await page.screenshot({ clip: at.clip, timeout: 120000 })).toString("base64");
      // The dot has no box to ask for, so its middle comes from the rows painted in the seat's colour.
      const dot = await page.evaluate(async ([shot, seat, height]) => {
        const img = new Image();
        img.src = `data:image/png;base64,${shot}`;
        await img.decode();
        const ctx = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height + 1 }).getContext("2d");
        ctx.drawImage(img, 0, 0);
        ctx.fillStyle = seat;
        ctx.fillRect(0, img.height, 1, 1);
        const want = ctx.getImageData(0, img.height, 1, 1).data;
        const { data } = ctx.getImageData(0, 0, img.width, img.height);
        const rows = [], cols = [];
        for (let i = 0; i < data.length; i += 4) if ([0, 1, 2].every((c) => Math.abs(data[i + c] - want[c]) < 5)) { rows.push(Math.floor(i / 4 / img.width)); cols.push((i / 4) % img.width); }
        const px = height / img.height;
        return rows.length ? { middle: ((rows[0] + rows.at(-1) + 1) / 2) * px, high: (rows.at(-1) - rows[0] + 1) * px, wide: (Math.max(...cols) - Math.min(...cols) + 1) * px } : null;
      }, [shot, at.seat, at.clip.height]);
      if (!dot) { problems.push(`${tag}: no dot in the seat's colour`); continue; }
      if (Math.abs(dot.middle - at.middle) > 1) problems.push(`${tag}: the dot's middle is ${(dot.middle - at.middle).toFixed(1)} px from the middle of its line`);
      if (dot.wide !== dot.high) problems.push(`${tag}: the dot is ${dot.wide} px wide and ${dot.high} px high, not round`);
      console.log(`${tag}: dot ${dot.middle.toFixed(1)} px down and ${dot.wide}x${dot.high} px, its line's middle ${at.middle.toFixed(1)} px`);
    }
    await context.close();
  }
  assert.deepEqual(problems, [], `high-contrast: ${problems.length} problems`);
  assert.deepEqual(errors, [], "zero console errors");
  console.log("high-contrast-prove: ok");
} catch (e) {
  console.error(problems.length ? `${problems.length} problems\n${problems.join("\n")}` : e);
  console.error(errors.join("\n"));
  code = 1;
} finally {
  await browser?.close();
  await vite?.close();
  // The host saves its rooms as it stops, so the temp folder goes only once it has exited.
  if (host && host.exitCode === null) { host.kill(); await once(host, "exit"); }
}
process.exit(code);
