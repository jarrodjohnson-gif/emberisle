// #2849: at 150% and 200% text on a small sideways phone, no waiting-room control or label overlaps another or is cut; what
// does not fit is reached by scrolling. A real host and two guests, touch + mobile, no safe-area insets (#2606).
// Run: npm run lobby-large-text-prove
// #2968: the Play games tab from 125% to 200% text on upright phones, the unfolded Duo and larger screens: the same checks,
// and the card never scrolls sideways. 466x678 has the Duo's 44 px side insets. Run: npm run lobby-large-text-upright-prove
// #2998: the Play games tab at 175% and 200% text on upright and Duo screens 700 px tall or less: only Ready, Start and Leave
// table stay pinned, and the status line and "Win at" scroll with the card. Run: npm run lobby-large-text-pinned-prove
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const out = resolve(process.env.LOBBY_LARGE_TEXT_OUT || "test-results/lobby-large-text-prove");
mkdirSync(out, { recursive: true });
// Two 16-letter names, the longest a seat holds (#2898 review).
const HOST = "Maximiliana Wood", GUEST = "Bartholomeus Fox";
const SIZES = [[568, 320], [667, 375], [956, 440]]; // 956x440: the owner's phone on its side
const SCALES = [1.5, 1.75, 2];
const STATES = ["Table", "Sounds", "Play", "picker", "invite", "tictactoe", "stacker"];
// #2968. One table, resized: [width, height, left and right safe-area inset].
const UPRIGHT = process.argv[2] === "upright";
const UPRIGHT_SIZES = [[320, 568], [390, 844], [440, 956], [466, 678, 44], [626, 890], [890, 626], [1180, 820], [1280, 720]];
const UPRIGHT_SCALES = [1.25, 1.5, 1.75, 2];
// #2998. The host alone, one table resized.
const PINNED = process.argv[2] === "pinned";
const PINNED_SIZES = [[320, 568], [466, 678, 44], [890, 626]];
const PINNED_SCALES = [1.75, 2];
const rooms = mkdtempSync(join(tmpdir(), "emberisle-lobby-large-text-"));
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL("../server/", import.meta.url),
  env: { ...process.env, PORT: "0", ROOMS_DIR: rooms, RESULTS_DIR: join(rooms, "results"), PROFILES_DIR: join(rooms, "profiles") },
});
const failures = [], errors = [];
let vite, browser, cases = 0;
try {
  const port = await new Promise((done, fail) => {
    host.on("error", fail);
    host.stdout.on("data", data => { const m = String(data).match(/listening (\d+)/); if (m) done(Number(m[1])); });
    host.on("exit", code => fail(new Error(`host exited ${code}`)));
  });
  // Scan every source file first, so a chunk that loads late (Play games) never makes Vite reload the page mid-run.
  vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, optimizeDeps: { entries: ["index.html", "src/**/*.{ts,tsx}"] }, logLevel: "error" });
  await vite.listen();
  const url = `http://127.0.0.1:${vite.httpServer.address().port}/?host=ws://127.0.0.1:${port}`;
  browser = await chromium.launch({ paintBoard: !!process.env.LOBBY_LARGE_TEXT_OUT, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  for (const [width, height] of PINNED ? [PINNED_SIZES[0]] : UPRIGHT ? [UPRIGHT_SIZES[1]] : SIZES) {
    const contexts = [];
    const client = async name => {
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
      contexts.push(context);
      await context.addInitScript(name => {
        localStorage.setItem("emberisle-name", name);
        localStorage.setItem("emberisle-water", "simple");
      }, name);
      const page = await context.newPage();
      page.on("pageerror", error => errors.push(String(error)));
      page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
      await page.goto(url);
      await page.waitForFunction(() => window.__emberisle, null, { timeout: 60_000 });
      return page;
    };
    const page = await client(HOST);
    await page.evaluate(() => window.__emberisle.getState().hostTable());
    await page.getByTestId("lobby-card").waitFor({ timeout: 60_000 });
    if (PINNED) {
      await pinnedBar(page);
      for (const context of contexts) await context.close();
      continue;
    }
    const code = (await page.getByTestId("table-code").textContent()).trim();
    let josh;
    for (const name of [GUEST, "Sam"]) {
      const guest = await client(name);
      if (name === GUEST) josh = guest;
      await guest.evaluate(code => window.__emberisle.getState().joinTable(code), code);
      await guest.getByTestId("lobby-card").waitFor({ timeout: 60_000 });
    }
    await page.waitForFunction(() => window.__emberisle.getState().seats.length === 3);
    const insets = UPRIGHT && await page.context().newCDPSession(page);
    const upright = async name => {
      for (const [w, h, side = 0] of UPRIGHT_SIZES) {
        await page.setViewportSize({ width: w, height: h });
        await insets.send("Emulation.setSafeAreaInsetsOverride", { insets: side ? { left: side, right: side } : {} });
        for (const scale of UPRIGHT_SCALES) {
          await page.evaluate(size => { document.documentElement.style.fontSize = `${size}px`; }, 16 * scale);
          await page.evaluate(() => document.fonts.ready);
          await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
          const tag = `${w}x${h}-${scale * 100}-${name}`;
          await page.evaluate(() => { document.querySelector(".lobby-cover").scrollTop = 0; });
          await page.screenshot({ path: join(out, `${tag}.png`) });
          const found = await page.evaluate(measure);
          const wide = await page.evaluate(() => { const c = document.querySelector(".lobby-cover"); return c.scrollWidth - c.clientWidth; });
          if (wide > 0) found.push(`the card scrolls ${wide} px sideways`);
          for (const message of found) { failures.push(`${tag}: ${message}`); console.error(`FAIL ${tag}: ${message}`); }
          cases++;
        }
      }
    };
    const check = UPRIGHT ? upright : async name => {
      for (const scale of SCALES) {
        await page.evaluate(size => { document.documentElement.style.fontSize = `${size}px`; }, 16 * scale);
        await page.evaluate(() => document.fonts.ready);
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        const tag = `${width}x${height}-${scale * 100}-${name}`;
        await page.evaluate(() => { document.querySelector(".lobby-cover").scrollTop = 0; });
        await page.screenshot({ path: join(out, `${tag}.png`) });
        const found = await page.evaluate(measure);
        for (const message of found) { failures.push(`${tag}: ${message}`); console.error(`FAIL ${tag}: ${message}`); }
        await page.evaluate(() => { const c = document.querySelector(".lobby-cover"); c.scrollTop = c.scrollHeight; });
        await page.screenshot({ path: join(out, `${tag}-end.png`) });
        if (name === "Table") {
          await page.evaluate(() => document.querySelector(".lobby-player").scrollIntoView({ block: "start" }));
          await page.screenshot({ path: join(out, `${tag}-seats.png`) });
        }
        await page.evaluate(() => { document.querySelector(".lobby-cover").scrollTop = 0; });
        cases++;
      }
    };
    if (!UPRIGHT) {
      await check("Table");
      await page.getByRole("tab", { name: "Sounds & stickers" }).click();
      await page.getByTestId("soundboard").waitFor();
      await check("Sounds");
      await page.getByRole("tab", { name: "Chat" }).click();
    }

    // The Play games tab: the shelf, then every state of its two games.
    await page.getByRole("tab", { name: "Play games" }).click();
    await page.getByText("While you wait").waitFor();
    await check("Play");
    const tile = page.getByTestId("ttt-tile");
    await tile.getByRole("button", { name: "Play", exact: true }).click();
    await tile.getByRole("button", { name: GUEST }).waitFor();
    await check("picker");
    await tile.getByRole("button", { name: "Cancel" }).click();
    await josh.getByRole("tab", { name: "Play games" }).click();
    await josh.getByTestId("ttt-tile").getByRole("button", { name: "Play", exact: true }).click();
    await josh.getByTestId("ttt-tile").getByRole("button", { name: HOST }).click();
    await tile.getByRole("button", { name: "No" }).waitFor();
    await check("invite");
    if (!UPRIGHT) await badge(page, width, height);
    await tile.getByRole("button", { name: "Play", exact: true }).click();
    await page.getByTestId("ttt").waitFor();
    // Click Open only when it is there. A missing button used to wait out the timeout, then swallow the error.
    const board = josh.getByTestId("ttt");
    const open = josh.getByTestId("ttt-tile").getByRole("button", { name: "Open" });
    await board.or(open).waitFor();
    if (await open.count()) await open.click();
    await board.waitFor();
    // Whoever starts takes the top row and wins: "Play again" and "Quit game" are both up, the widest state.
    const first = await page.evaluate(() => { const s = window.__emberisle.getState(); return s.ttt.game.turn === s.seatId; }) ? [page, josh] : [josh, page];
    for (const [i, cell] of [0, 3, 1, 4, 2].entries()) {
      await first[i % 2].getByTestId("ttt").getByRole("button", { name: new RegExp(`^Square ${cell + 1}(,|$)`) }).click();
      for (const p of [page, josh]) await p.waitForFunction(n => window.__emberisle.getState().ttt?.game?.board[n] !== ".", cell);
    }
    await page.getByTestId("ttt").getByRole("button", { name: "Play again" }).waitFor();
    await check("tictactoe");
    await page.getByTestId("ttt").getByRole("button", { name: "Quit game" }).click();
    await page.getByTestId("ttt-tile").waitFor();
    await page.getByRole("button", { name: /Sandwich Stacker/ }).or(page.locator(".lt").getByRole("button", { name: "Play" })).first().click();
    await page.getByTestId("lobby-wait").waitFor();
    await page.waitForFunction(() => document.querySelector('[data-testid="lobby-wait-status"]').textContent !== "Loading…", null, { timeout: 60_000 });
    assert.equal(await page.getByTestId("lobby-wait-status").textContent(), "Hold to move.", "Sandwich Stacker loaded");
    await check("stacker");
    for (const context of contexts) await context.close();
  }
  if (PINNED) assert.equal(cases, PINNED_SIZES.length * PINNED_SCALES.length, "every pinned size and text size is measured");
  else
  if (UPRIGHT) assert.equal(cases, UPRIGHT_SIZES.length * UPRIGHT_SCALES.length * STATES.slice(2).length, "every upright size, text size and Play games state is measured");
  else
  assert.equal(cases, SIZES.length * SCALES.length * STATES.length, "every size, text size and state is measured");
  assert.deepEqual(errors, [], "no console or page errors");
  assert.equal(failures.length, 0, `${failures.length} waiting-room overlap/cut failures; evidence: ${out}`);
  console.log(`lobby-large-text-prove: PASS (${cases} cases)`);
} finally {
  await browser?.close();
  await vite?.close();
  if (host.exitCode === null && host.signalCode === null) {
    const exited = new Promise((done) => host.once("exit", done));
    const timer = setTimeout(() => host.kill("SIGKILL"), 5000).unref();
    host.kill();
    await exited;
    clearTimeout(timer);
  }
  rmSync(rooms, { recursive: true, force: true });
  rmSync(`${rooms}.bak`, { recursive: true, force: true });
}

// #2998: scrolls the card and sees what moves with it. The status line and "Win at" must, and the button row must not.
async function pinnedBar(page) {
  const insets = await page.context().newCDPSession(page);
  await page.getByRole("tab", { name: "Play games" }).click();
  await page.getByText("While you wait").waitFor();
  await page.getByTestId("ttt-tile").waitFor(); // its own chunk: arriving late, it moves everything below it
  for (const [w, h, side = 0] of PINNED_SIZES) {
    await page.setViewportSize({ width: w, height: h });
    await insets.send("Emulation.setSafeAreaInsetsOverride", { insets: side ? { left: side, right: side } : {} });
    for (const scale of PINNED_SCALES) {
      await page.evaluate(size => { document.documentElement.style.fontSize = `${size}px`; }, 16 * scale);
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      const tag = `${w}x${h}-${scale * 100}-pinned`;
      await page.evaluate(() => { document.querySelector(".lobby-cover").scrollTop = 0; });
      await page.screenshot({ path: join(out, `${tag}.png`) });
      const found = await page.evaluate(async () => {
        const cover = document.querySelector(".lobby-cover");
        const tops = () => ['[data-testid="lobby-status"]', ".lobby-summary > :last-child", ".lobby-action-buttons"]
          .map(s => document.querySelector(s).getBoundingClientRect().top);
        const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        cover.scrollTop = 0;
        await frame();
        const before = tops();
        cover.scrollTop = 40;
        await frame();
        const by = cover.scrollTop, after = tops();
        cover.scrollTop = 0;
        const bad = [];
        if (by < 1) return ["the card does not scroll"];
        for (const [i, what] of ["the status line", '"Win at"'].entries()) {
          const moved = before[i] - after[i];
          if (Math.abs(moved - by) > 1) bad.push(`${what} moved ${Math.round(moved)} px when the card scrolled ${Math.round(by)} px`);
        }
        if (Math.abs(before[2] - after[2]) > 1) bad.push(`the button row moved ${Math.round(before[2] - after[2])} px with the card`);
        return bad;
      });
      for (const message of found) { failures.push(`${tag}: ${message}`); console.error(`FAIL ${tag}: ${message}`); }
      cases++;
    }
  }
}

// #2931: while an invite waits, its "1" badge covers none of "Play games", on either tab, at 100% text too. 844x390 is where the
// three one-line tabs are tightest at 100%: the tab row stays one row there, and Table keeps a 44 px target.
async function badge(page, width, height) {
  for (const [w, h] of [[width, height], [844, 390]]) {
    await page.setViewportSize({ width: w, height: h });
    for (const scale of [1, ...SCALES]) {
      for (const tab of ["Table", /Play games/]) {
        await page.getByRole("tab", { name: tab, exact: true }).click();
        await page.evaluate(size => { document.documentElement.style.fontSize = `${size}px`; }, 16 * scale);
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        const found = await page.evaluate(() => {
          const mark = document.querySelector(".lobby-layout .lb").getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(document.querySelector(".lobby-layout .lb").previousElementSibling);
          const covered = [...text.getClientRects()].some(r => Math.min(r.right, mark.right) > Math.max(r.left, mark.left) && Math.min(r.bottom, mark.bottom) > Math.max(r.top, mark.top));
          const list = document.querySelector(".lobby-layout .lm").getBoundingClientRect();
          const how = document.querySelector(".lobby-rules > button").getBoundingClientRect();
          // #2967: the badge grows with the digit, so the "1" stays inside it at every text size.
          const digit = document.createRange();
          digit.selectNodeContents(document.querySelector(".lobby-layout .lb"));
          const d = digit.getBoundingClientRect();
          const spilled = d.top < mark.top - 0.5 || d.bottom > mark.bottom + 0.5 || d.left < mark.left - 0.5 || d.right > mark.right + 0.5;
          return { covered, spilled, oneRow: how.top < list.bottom - 1, table: document.querySelector(".lobby-layout .lm button").getBoundingClientRect().width };
        });
        const tag = `${w}x${h}-${scale * 100}-badge-${tab === "Table" ? "Table" : "Play"}`;
        const fail = message => { failures.push(`${tag}: ${message}`); console.error(`FAIL ${tag}: ${message}`); };
        if (found.covered) fail(`the invite badge covers "Play games"`);
        if (found.spilled) fail("the invite badge's digit leaves the badge");
        if (w === 844 && scale === 1 && !found.oneRow) fail("the tab row wraps");
        if (found.table < 44) fail(`the Table tab is ${found.table} px wide`);
      }
    }
  }
  await page.setViewportSize({ width, height });
}

// Runs in the page. Returns one line per control or label that overlaps another, is cut, or cannot be scrolled into view.
async function measure() {
  const root = document.querySelector(".lobby-layout"), cover = document.querySelector(".lobby-cover"), bad = [];
  const frame = () => new Promise(done => requestAnimationFrame(done));
  const faded = e => { for (let a = e; a && a !== root; a = a.parentElement) if (Number(getComputedStyle(a).opacity) === 0) return true; return false; };
  const shown = e => e.getClientRects().length > 0 && getComputedStyle(e).visibility === "visible"
    && !e.closest('.sr-only, [aria-hidden="true"]') && !faded(e); // the hidden "Copied" sits under the code
  const name = e => e.getAttribute("aria-label") || e.getAttribute("placeholder") || e.textContent.trim() || e.tagName;
  const overlap = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
  // The part that stays put while the card scrolls. It covers what is under it, so it is compared only with itself.
  const pinned = e => { for (let a = e; a && a !== cover; a = a.parentElement) if (getComputedStyle(a).position === "sticky" && getComputedStyle(a).display !== "contents") return true; return false; };
  // A scrolling list hides what is scrolled out of it: compare only the part that can be seen.
  const seen = (e, box, own) => {
    let { left, top, right, bottom } = box;
    for (let a = own ? e : e.parentElement; a && a !== cover; a = a.parentElement) {
      const css = getComputedStyle(a), r = a.getBoundingClientRect();
      if (css.overflowX !== "visible") { left = Math.max(left, r.left); right = Math.min(right, r.right); }
      if (css.overflowY !== "visible") { top = Math.max(top, r.top); bottom = Math.min(bottom, r.bottom); }
    }
    return { left, top, right, bottom };
  };
  const controls = [...root.querySelectorAll('button, input, [role="tab"]')].filter(shown);
  const labels = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node; (node = walker.nextNode());) {
    const element = node.parentElement;
    if (!node.textContent.trim() || !shown(element)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    labels.push({ element, text: node.textContent.trim(), lines: [...range.getClientRects()] });
  }
  const boxes = [
    ...controls.map(e => ({ e, what: name(e), lines: [e.getBoundingClientRect()] })),
    ...labels.map(l => ({ e: l.element, what: l.text, lines: l.lines, own: true })), // a label is also cut by its own box
  ];
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) {
    if (a.e.contains(b.e) || b.e.contains(a.e) || pinned(a.e) !== pinned(b.e)) continue;
    if (a.lines.some(x => b.lines.some(y => overlap(seen(a.e, x, a.own), seen(b.e, y, b.own))))) bad.push(`"${a.what}" overlaps "${b.what}"`);
  }
  for (const l of labels) {
    // A player's name may end in "…" (as at 100%); nothing else may.
    if (l.element.matches(".lobby-name > button") && getComputedStyle(l.element).textOverflow === "ellipsis") continue;
    // Cut: an ellipsis, or a box that hides part of its own text (sideways always; up and down unless it scrolls).
    for (let a = l.element; a && a !== cover; a = a.parentElement) {
      const css = getComputedStyle(a), r = a.getBoundingClientRect();
      const hidesX = ["hidden", "clip"].includes(css.overflowX), hidesY = ["hidden", "clip"].includes(css.overflowY);
      if ((hidesX && l.lines.some(x => x.left < r.left - 1 || x.right > r.right + 1))
        || (hidesY && l.lines.some(x => x.top < r.top - 1 || x.bottom > r.bottom + 1))) { bad.push(`"${l.text}" is cut`); break; }
    }
  }
  // A reaction's emoji stays inside its own button, so it never runs into its neighbour.
  for (const e of controls.filter(e => e.matches('[data-testid="emoji-row"] button'))) {
    const range = document.createRange();
    range.selectNodeContents(e);
    const box = e.getBoundingClientRect(), r = range.getBoundingClientRect();
    if (r.left < box.left - 1 || r.right > box.right + 1) bad.push(`the emoji of "${name(e)}" is wider than its button`);
  }
  // The reactions sit side by side: at most three rows, never one tall column.
  const reactions = controls.filter(e => e.matches('[data-testid="emoji-row"] button'));
  const rows = new Set(reactions.map(e => Math.round(e.getBoundingClientRect().top))).size;
  if (rows > 3) bad.push(`the reactions take ${rows} rows`);
  for (const card of root.querySelectorAll(".lobby-player")) {
    const box = card.getBoundingClientRect();
    for (const e of card.querySelectorAll(".lobby-name, .lobby-name > *, .lobby-player-status")) {
      const r = e.getBoundingClientRect();
      if (shown(e) && (r.left < box.left - 1 || r.right > box.right + 1)) bad.push(`"${name(e)}" runs ${Math.round(Math.max(box.left - r.left, r.right - box.right))} px out of its seat card`);
      // The status text stays above the card's bottom border.
      if (shown(e) && e.matches(".lobby-player-status") && (r.top < box.top - 1 || r.bottom > box.bottom + 1)) bad.push(`"${name(e)}" runs out of the bottom of its seat card`);
    }
  }
  for (const input of controls.filter(e => e.placeholder)) {
    const css = getComputedStyle(input), pen = document.createElement("canvas").getContext("2d");
    pen.font = `${css.fontWeight} ${getComputedStyle(input, "::placeholder").fontSize} ${css.fontFamily}`;
    const room = input.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
    if (pen.measureText(input.placeholder).width > room + 0.5) bad.push(`placeholder "${input.placeholder}" is cut (${Math.round(pen.measureText(input.placeholder).width)} in ${room} px)`);
  }
  // Reached: scrolled to the middle, its centre is on top and inside the card.
  for (const [e, what] of [...controls.map(e => [e, name(e)]), ...labels.map(l => [l.element, l.text])]) {
    e.scrollIntoView({ block: "center", inline: "nearest" });
    await frame();
    const range = document.createRange();
    range.selectNodeContents(e);
    const r = e.matches("input, button") ? e.getBoundingClientRect() : range.getClientRects()[0];
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const card = cover.getBoundingClientRect();
    // A label that ignores the pointer (the seat status) is hit through to its parent, which contains it.
    const owner = e.closest("button") || e; // a tap on the code lands on its button, whichever span is on top
    if (!(hit && (owner.contains(hit) || hit.contains(e))) || r.left < card.left - 1 || r.right > card.right + 1) bad.push(`"${what}" cannot be reached`);
  }
  cover.scrollTop = 0;
  // The Play games column never scrolls sideways.
  const column = root.querySelector(".ly");
  if (column && column.scrollWidth > column.clientWidth + 1) bad.push(`the Play games column is ${column.scrollWidth - column.clientWidth} px wider than its box`);
  // A focused control is never wholly under the pinned bar.
  for (const e of controls.filter(e => !pinned(e) && !e.disabled)) {
    cover.scrollTop = 0;
    e.focus();
    await frame();
    const r = e.getBoundingClientRect(), bar = document.querySelector(".lobby-action-buttons").closest(".lobby-actions");
    const edge = [bar, ...bar.children].map(x => x.getBoundingClientRect()).filter((x, i) => x.height > 0 && getComputedStyle([bar, ...bar.children][i]).position === "sticky");
    if (edge.length && r.top >= edge[0].top - 1) bad.push(`"${name(e)}" is focused under the pinned bar`);
    e.blur();
  }
  cover.scrollTop = 0;
  if (document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight) bad.push("the page overflows");
  // Ready, Start and Leave table stay in reach without scrolling, and leave at least half the card to the rest.
  const card = cover.getBoundingClientRect(), actions = document.querySelector(".lobby-action-buttons").getBoundingClientRect();
  if (actions.bottom > card.bottom + 1 || actions.top < card.top + card.height / 2) bad.push(`the pinned buttons are not in the lower half of the card (${Math.round(actions.top)}..${Math.round(actions.bottom)} of ${Math.round(card.top)}..${Math.round(card.bottom)})`);
  return [...new Set(bad)];
}
