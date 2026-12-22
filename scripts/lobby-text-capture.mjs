// #1235 research utility: record root-font scaling, without asserting layout compliance.
// Run: node scripts/lobby-text-capture.mjs --run <name> --out <directory>
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const { values } = parseArgs({ options: {
  run: { type: "string" }, out: { type: "string", default: "test-results/lobby-text-capture" },
  // Pictures at other sizes, e.g. --sizes 440x956,956x440. The proof always runs the five issue viewports.
  sizes: { type: "string", default: "320x568,375x667,390x844,844x390,1280x720" },
  // Touch phones with safe-area insets, "WxH:top/right/bottom/left,...". They are recorded apart, in `phones`.
  phones: { type: "string", default: "" },
} });
assert.ok(values.run, "--run must name the capture");
const out = resolve(values.out);
mkdirSync(out, { recursive: true });
const records = [], phones = [], errors = [];
const metadata = {
  run: values.run,
  sourceCommit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  scriptSHA256: createHash("sha256").update(readFileSync(new URL(import.meta.url))).digest("hex"),
  styleSHA256: createHash("sha256").update(readFileSync(new URL("../src/components/game/lobby.css", import.meta.url))).digest("hex"),
  node: process.version,
  fixture: "real host/guest/bot/empty seat; desktop Chromium CSS viewports; reduced motion; device scale 1",
};
const save = () => writeFileSync(join(out, "measurements.json"), JSON.stringify({ ...metadata, records, phones, errors }, null, 2) + "\n");
const rooms = mkdtempSync(join(tmpdir(), "emberisle-lobby-text-"));
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL("../server/", import.meta.url),
  env: { ...process.env, PORT: "0", ROOMS_DIR: rooms, RESULTS_DIR: join(rooms, "results"), PROFILES_DIR: join(rooms, "profiles") },
});
let vite, browser;
try {
  const port = await new Promise((resolve, reject) => {
    host.on("error", reject);
    host.stdout.on("data", data => { const m = String(data).match(/listening (\d+)/); if (m) resolve(Number(m[1])); });
    host.stderr.on("data", data => writeFileSync(join(out, "host-stderr.log"), data, { flag: "a" }));
    host.on("exit", code => reject(new Error(`host exited ${code}`)));
  });
  vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
  await vite.listen();
  const { JOIN_CODE } = await vite.ssrLoadModule("/src/lib/net/proto.ts");
  const url = `http://127.0.0.1:${vite.httpServer.address().port}/?host=ws://127.0.0.1:${port}`;
  browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  metadata.browser = browser.version();
  const contexts = [];
  async function client(name, phone) {
    const context = await browser.newContext({
      viewport: phone ? { width: phone.width, height: phone.height } : { width: 1280, height: 720 }, deviceScaleFactor: 1, reducedMotion: "reduce",
      ...(phone ? { hasTouch: true, isMobile: true } : {}),
    });
    contexts.push(context);
    await context.addInitScript(name => {
      localStorage.setItem("emberisle-name", name);
      localStorage.setItem("emberisle-water", "simple");
    }, name);
    const page = await context.newPage();
    // Safe-area insets, applied the way win-sheet-prove does.
    if (phone) await (await context.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: phone.insets });
    page.on("pageerror", error => errors.push(String(error)));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.goto(url);
    await page.waitForFunction(() => window.__emberisle, null, { timeout: 60_000 });
    return page;
  }
  async function fixture(phone) {
    const page = await client("Jarrod", phone);
    await page.evaluate(() => window.__emberisle.getState().hostTable());
    await page.getByTestId("lobby-card").waitFor({ timeout: 60_000 });
    const code = (await page.getByTestId("table-code").textContent()).trim();
    assert.match(code, JOIN_CODE); // Validate the real protocol, which permits letters and digits.
    const guest = await client("Josh", phone);
    await guest.evaluate(code => window.__emberisle.getState().joinTable(code), code);
    await guest.getByTestId("lobby-card").waitFor({ timeout: 60_000 });
    await page.waitForFunction(() => window.__emberisle.getState().seats.length === 2);
    await page.getByTestId("add-bot").first().click();
    await page.waitForFunction(() => window.__emberisle.getState().seats.length === 3);
    await guest.locator("#chat-input").fill("Ready when you are!");
    await guest.getByRole("button", { name: "Send", exact: true }).click();
    await page.getByTestId("chat-log").getByText("Ready when you are!").waitFor();
    await page.getByRole("button", { name: "Ready", exact: true }).click();
    await page.waitForFunction(() => { const g = window.__emberisle.getState(); return g.seats.find(s => s.id === g.seatId)?.ready; });
    const base = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
    return { page, base, code };
  }
  async function measure({ page, base, code }, width, height, phone) {
    await page.setViewportSize({ width, height });
    for (const scale of [1, 1.25, 1.5]) {
      await page.evaluate(size => { document.documentElement.style.fontSize = `${size}px`; }, base * scale);
      await page.evaluate(() => { document.querySelector(".lobby-cover").scrollTop = 0; });
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const observed = await page.evaluate(inset => {
        const rect = element => { const r = element.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom }; };
        const range = element => { const r = document.createRange(); r.selectNodeContents(element); return rect(r); };
        const overflow = element => ({ x: element.scrollWidth - element.clientWidth, y: element.scrollHeight - element.clientHeight });
        const code = document.querySelector('[data-testid="table-code"]');
        const box = rect(code), glyphs = range(code), button = rect(code.closest("button"));
        const selectors = {
          code: '[data-testid="table-code"]', name: '[data-testid="lobby-name"] button', status: ".lobby-player-status",
          chat: '[data-testid="chat-log"] > li', input: "#chat-input", ready: ".lobby-action-buttons > button", summary: '[data-testid="lobby-status"]',
        };
        const text = [], clippedText = [], caption = [], cutCaption = [];
        const walker = document.createTreeWalker(document.querySelector(".lobby-layout"), NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          const element = node.parentElement;
          if (!node.textContent.trim() || element.closest('.sr-only, [aria-hidden="true"]')) continue;
          const style = getComputedStyle(element);
          if (style.visibility !== "visible" || Number(style.opacity) === 0 || !element.getClientRects().length) continue;
          const r = document.createRange(); r.selectNode(node);
          const bounds = rect(r);
          if (bounds.right <= bounds.x || bounds.bottom <= bounds.y) continue;
          let clip = false;
          for (let ancestor = element; ancestor && ancestor.matches(".lobby-layout, .lobby-layout *"); ancestor = ancestor.parentElement) {
            const css = getComputedStyle(ancestor), box = rect(ancestor);
            if ((ancestor.matches("button") || ["hidden", "clip"].includes(css.overflowX)) && (bounds.x < box.x - 1 || bounds.right > box.right + 1)) clip = true;
            if ((ancestor.matches("button") || ["hidden", "clip"].includes(css.overflowY)) && (bounds.y < box.y - 1 || bounds.bottom > box.bottom + 1)) clip = true;
          }
          const entry = { text: node.textContent.trim(), font: parseFloat(style.fontSize) };
          // #1750 answer A: the caption sits in the header or in the tab row by width. It is one text role wherever it is,
          // kept last so a move never shifts the roles after it.
          if (element.matches('.lobby-head-rule, [data-testid="lobby-caption"]')) caption.push(entry); else text.push(entry);
          // #1750 answer A keeps the tab-row caption "as today" at the default size, cut where the row is short; the proof checks it apart.
          if (clip) (element.matches('[data-testid="lobby-caption"]') ? cutCaption : clippedText).push(entry.text);
        }
        text.push(...caption);
        const controls = [...document.querySelector(".lobby-layout").querySelectorAll('button, input, [role="tab"]')]
          .filter(e => e.getClientRects().length && getComputedStyle(e).visibility === "visible")
          .map(e => ({ label: e.getAttribute("aria-label") || e.textContent.trim(), bar: !!e.closest(".lobby-actions"), ...rect(e) }));
        const controlOverlaps = [];
        for (let i = 0; i < controls.length; i++) for (const b of controls.slice(i + 1)) {
          const a = controls[i];
          // #1235 design: the pinned bar is not paired with what scrolls under it. The reachability check covers that.
          if (a.bar !== b.bar) continue;
          if (Math.min(a.right, b.right) - Math.max(a.x, b.x) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y) > 1)
            controlOverlaps.push([a.label, b.label]);
        }
        return {
          controlOverlaps, text, clippedText, cutCaption,
          documentOverflowY: Math.max(0, document.documentElement.scrollHeight - innerHeight),
          root: parseFloat(getComputedStyle(document.documentElement).fontSize), code: code.textContent.trim(),
          codeFits: glyphs.x >= box.x - 0.5 && glyphs.right <= box.right + 0.5 && glyphs.y >= button.y - 0.5 && glyphs.bottom <= button.bottom + 0.5,
          card: rect(document.querySelector(".lobby-cover")),
          cardOverflow: overflow(document.querySelector(".lobby-cover")),
          peopleOverflow: overflow(document.querySelector('[data-testid="lobby-players"]')),
          documentOverflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
          // The pinned bar's buttons and the room code stay inside the safe area (no insets: the whole window).
          outsideSafeArea: [...document.querySelectorAll('.lobby-actions button, [data-testid="table-code"]')]
            .filter(e => e.getClientRects().length && getComputedStyle(e).visibility === "visible")
            .map(e => ({ label: e.getAttribute("aria-label") || e.textContent.trim(), ...rect(e) }))
            .filter(e => e.x < inset.left - 0.5 || e.right > innerWidth - inset.right + 0.5 || e.y < inset.top - 0.5 || e.bottom > innerHeight - inset.bottom + 0.5)
            .map(e => e.label),
          fonts: Object.fromEntries(Object.entries(selectors).map(([key, selector]) => [key, parseFloat(getComputedStyle(document.querySelector(selector)).fontSize)])),
        };
      }, phone?.insets ?? { top: 0, right: 0, bottom: 0, left: 0 });
      observed.unreachableControls = await page.evaluate(async () => {
        // #1235 design: scroll each control to the middle of the card. It is reachable when nothing covers its centre
        // (not the pinned bar, not a clip) and it lies inside the card.
        const root = document.querySelector(".lobby-layout"), cover = document.querySelector(".lobby-cover"), failed = [];
        const frame = cover.getBoundingClientRect();
        for (const element of root.querySelectorAll('button, input, [role="tab"]')) {
          if (!element.getClientRects().length || getComputedStyle(element).visibility !== "visible") continue;
          element.scrollIntoView({ block: "center", inline: "nearest" });
          await new Promise(resolve => requestAnimationFrame(resolve));
          const r = element.getBoundingClientRect();
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          if (!(hit && (element.contains(hit) || hit.contains(element))) || r.left < frame.left - 1 || r.right > frame.right + 1
            || r.top < frame.top - 1 || r.bottom > frame.bottom + 1) failed.push(element.getAttribute("aria-label") || element.textContent.trim());
        }
        cover.scrollTop = 0;
        return failed;
      });
      observed.barPinned = await page.evaluate(() => {
        const cover = document.querySelector(".lobby-cover"), bar = document.querySelector(".lobby-actions");
        const inside = () => { const f = cover.getBoundingClientRect(), r = bar.getBoundingClientRect(); return r.top >= f.top - 1 && r.bottom <= f.bottom + 1; };
        const scrolls = cover.scrollHeight > cover.clientHeight + 1, line = getComputedStyle(bar).boxShadow.includes("-1px");
        if (scrolls !== line) return false;
        const top = inside();
        cover.scrollTop = cover.scrollHeight;
        const end = inside();
        cover.scrollTop = 0;
        return top && end;
      });
      assert.equal(observed.code, code);
      assert.equal(observed.root, base * scale);
      const tag = `${width}x${height}-${Math.round(scale * 100)}`;
      await page.screenshot({ path: join(out, `${tag}.png`) });
      (phone ? phones : records).push({ width, height, scale, tag, ...(phone ? { phone: true, insets: phone.insets } : {}), ...observed });
      save();
      console.log(JSON.stringify({ run: values.run, tag, ...observed }));
    }
  }
  const main = await fixture();
  for (const [width, height] of values.sizes.split(",").map(size => size.split("x").map(Number))) await measure(main, width, height);
  // Phones with safe-area insets, one fresh real host/guest/bot room each, in a touch + mobile context. "WxH:top,right,bottom,left".
  for (const spec of values.phones.split(",").filter(Boolean)) {
    const [size, edges] = spec.split(":");
    const [width, height] = size.split("x").map(Number);
    const [top, right, bottom, left] = edges.split("/").map(Number);
    const phone = { width, height, insets: { top, right, bottom, left } };
    await measure(await fixture(phone), width, height, phone);
  }
  assert.equal(errors.length, 0, "capture must have no console or page errors");
  console.log(`${values.run}: ${records.length} captures complete; this records observations, not layout compliance`);
} finally {
  await browser?.close();
  await vite?.close();
  host.kill();
  save();
}
