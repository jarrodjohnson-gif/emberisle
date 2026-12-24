// #2908: the Profile sheet at 150% and 200% text, at every size in profiles-ui-prove and against a real rules host. In the
// sign-in, remembered, create, recovery-code, summary, Wins, Your games, Edit profile and Change PIN views, the main button shows whole when the view opens, Close stays
// off the title, nothing scrolls sideways, and every
// control Tab reaches shows whole: on screen, inside the sheet and clear of the action bar. The names are as long as the
// fields allow. At 100% the sheet keeps its usual layout at every size, except that Edit profile and Change PIN get the
// same checks at 568x320 (#2926), and so does the summary, which must also open with nothing cut by the bar (#2956). At every
// size the summary shows nothing below its bar at any scroll position, and at 956x440, 844x390 and 667x375 it gets the
// other checks at 100% too (#2958). Sign in, Create profile, the three recovery-code screens, Edit profile and Change PIN
// show nothing below their bar either, on the six sideways and short sizes (#2961). With SHOTS=<dir> it saves a picture of each view.
// Run: npm run profiles-large-text-prove
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";


const root = new URL("../", import.meta.url);
const dir = mkdtempSync(path.join(tmpdir(), "emberisle-profile-text-"));
const SHOTS = process.env.SHOTS;
const ok = (message) => console.log(`ok ${message}`);
let proc, browser, vite;
try {
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", path.join(dir, "key.pem"), "-out", path.join(dir, "cert.pem"), "-days", "1", "-subj", "/CN=localhost"], { stdio: "ignore" });
  proc = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL("../server/", import.meta.url),
    env: { ...process.env, PORT: "0", ROOMS_DIR: path.join(dir, "rooms"), PROFILES_DIR: path.join(dir, "profiles"), PROFILES_DEV: "", SAVE_MS: "20" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("profile host startup timed out")), 10000);
    let output = "";
    proc.stdout.on("data", (data) => { output += data; const m = output.match(/listening (\d+)/); if (m) { clearTimeout(timer); resolve(Number(m[1])); } });
    proc.once("exit", () => { clearTimeout(timer); reject(Error("profile host exited before startup")); });
  });
  vite = await createServer({
    root: root.pathname, logLevel: "silent",
    server: { host: "127.0.0.1", port: 0, hmr: false, https: { key: readFileSync(path.join(dir, "key.pem")), cert: readFileSync(path.join(dir, "cert.pem")) },
      proxy: { "^/a(?:[/?]|$)": { target: `ws://127.0.0.1:${port}`, ws: true, changeOrigin: false, headers: { "cf-connecting-ip": "198.51.100.25", "x-forwarded-proto": "https" } } } },
  });
  await vite.listen();
  const origin = `https://127.0.0.1:${vite.httpServer.address().port}`;
  const url = `${origin}/?host=${encodeURIComponent(`${origin.replace("https:", "wss:")}/a`)}`;
  browser = await chromium.launch({ args: ["--disable-3d-apis"] }); // No 3D board behind the sheet: it isn't measured, and software GL makes every frame slow.
  const errors = [];
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 720 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && !/WebSocket connection|ERR_CONNECTION_REFUSED|WebGL/.test(m.text()) && errors.push(m.text()));
  const cdp = await context.newCDPSession(page);
  const sheet = page.getByRole("dialog", { name: "Profile" });
  const button = (name) => sheet.getByRole("button", { name, exact: true });
  const frames = () => page.evaluate(() => document.fonts.ready.then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))));
  const openSheet = async () => {
    await page.goto(url);
    await page.waitForFunction(() => window.__emberisle);
    await page.locator("details.seat-settings > summary").click();
    await page.getByRole("button", { name: "Profile", exact: true }).click();
    await sheet.waitFor();
  };

  const sizes = [
    { name: "390x844", opts: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
    { name: "844x390", opts: { viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true } },
    { name: "440x956", opts: { viewport: { width: 440, height: 956 }, isMobile: true, hasTouch: true } },
    { name: "956x440", opts: { viewport: { width: 956, height: 440 }, isMobile: true, hasTouch: true } },
    { name: "1280x720", opts: { viewport: { width: 1280, height: 720 } } },
    { name: "667x375", opts: { viewport: { width: 667, height: 375 }, isMobile: true, hasTouch: true }, insets: { top: 0, right: 44, bottom: 21, left: 44 } },
    { name: "852x393", opts: { viewport: { width: 852, height: 393 }, isMobile: true, hasTouch: true }, insets: { top: 0, right: 59, bottom: 21, left: 59 } },
    { name: "874x402", opts: { viewport: { width: 874, height: 402 }, isMobile: true, hasTouch: true }, insets: { top: 0, right: 62, bottom: 21, left: 62 } },
    { name: "890x626", opts: { viewport: { width: 890, height: 626 }, isMobile: true, hasTouch: true }, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
    { name: "626x890", opts: { viewport: { width: 626, height: 890 }, isMobile: true, hasTouch: true }, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
    { name: "678x466", opts: { viewport: { width: 678, height: 466 }, isMobile: true, hasTouch: true }, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
    { name: "466x678", opts: { viewport: { width: 466, height: 678 }, isMobile: true, hasTouch: true }, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
    { name: "568x320", opts: { viewport: { width: 568, height: 320 }, isMobile: true, hasTouch: true }, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
    { name: "320x568", opts: { viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true }, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
  ];

  // What of a control is missing from view, in px: cut by the screen, the sheet or the scrolling body, or under the bar.
  const hidden = (el) => el.evaluate((el) => {
    const d = document.querySelector('[data-testid="profile-sheet"]'), bar = d.querySelector(".sticky");
    const r = el.getBoundingClientRect();
    const boxes = [{ top: 0, left: 0, right: innerWidth, bottom: innerHeight }, d.getBoundingClientRect()];
    for (let p = el.parentElement; p && p !== d; p = p.parentElement) if (getComputedStyle(p).overflowY !== "visible") boxes.push(p.getBoundingClientRect());
    const by = { left: "left", top: "top", right: "right", bottom: "bottom" };
    for (const b of boxes) {
      by.left = Math.max(0, +by.left || 0, b.left - r.left);
      by.top = Math.max(0, +by.top || 0, b.top - r.top);
      by.right = Math.max(0, +by.right || 0, r.right - b.right);
      by.bottom = Math.max(0, +by.bottom || 0, r.bottom - b.bottom);
    }
    const a = bar && !bar.contains(el) && d.querySelector(".overflow-y-auto").contains(el) ? bar.getBoundingClientRect() : null;
    const under = a ? Math.max(0, Math.min(r.bottom, a.bottom) - Math.max(r.top, a.top)) : 0;
    return Math.round(Math.max(by.left, by.top, by.right, by.bottom, under));
  });
  const problems = [];
  const SIDEWAYS = ["956x440", "844x390", "667x375"]; // #2958
  const SHORT = [...SIDEWAYS, "852x393", "874x402", "678x466"]; // #2961
  const check = async (size, text, view, main) => {
    const label = `${size.name} ${text}% ${view}`;
    // Back to the top, as the view opens: the main button is on screen before anything is scrolled.
    await page.evaluate(() => {
      document.activeElement?.blur();
      for (const el of [document.querySelector('[data-testid="profile-sheet"]'), document.querySelector('[data-testid="profile-sheet"] .overflow-y-auto')]) el.scrollTop = 0;
    });
    await frames();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${view}-${size.name}-${text}.png` });
    const cut = await hidden(button(main));
    if (cut > 1) problems.push(`${label}: ${main} has ${cut} px out of view as the view opens`);
    const overlap = await page.evaluate(() => {
      const title = document.createRange();
      title.selectNodeContents(document.querySelector("#profile-title"));
      return Math.round(title.getBoundingClientRect().right - document.querySelector('[data-testid="profile-sheet"] [aria-label="Close"]').getBoundingClientRect().left);
    });
    if (overlap > 1) problems.push(`${label}: Close covers ${overlap} px of the title`);
    const sideways = await page.evaluate(() => Math.max(...[document.querySelector('[data-testid="profile-sheet"]'), document.querySelector('[data-testid="profile-sheet"] .overflow-y-auto')].map((el) => el.scrollWidth - el.clientWidth)));
    if (sideways > 1) problems.push(`${label}: the sheet scrolls ${sideways} px sideways`);
    await button("Close").focus();
    let seen = 0;
    for (let i = 0; i < 24; i++) {
      await page.keyboard.press("Tab");
      await frames();
      const el = page.locator('[data-testid="profile-sheet"] :focus');
      const name = await el.evaluate((el) => el.getAttribute("aria-label") || el.closest("label")?.textContent.trim() || el.textContent.trim());
      if (name === "Close") break;
      seen++;
      const cut = await hidden(el);
      if (cut > 1) problems.push(`${label}: ${name} has ${cut} px out of view when focused`);
    }
    assert.ok(seen >= 1, `${label}: Tab walks the sheet`); // An empty Wins list has only Back.
  };
  // #2956: as the summary opens, the action bar cuts through no line or button, the Login line is above it and nothing
  // shows below it.
  const opensWhole = async (size) => {
    await page.evaluate(() => {
      document.activeElement?.blur();
      for (const el of [document.querySelector('[data-testid="profile-sheet"]'), document.querySelector('[data-testid="profile-sheet"] .overflow-y-auto')]) el.scrollTop = 0;
    });
    await frames();
    const seen = await page.evaluate(() => {
      const d = document.querySelector('[data-testid="profile-sheet"]'), bar = d.querySelector(".sticky");
      const b = bar.getBoundingClientRect(), edge = d.getBoundingClientRect().bottom;
      const items = [...d.querySelector(".overflow-y-auto").querySelectorAll("p, button")].filter((el) => !bar.contains(el));
      const name = (el) => el.textContent.trim();
      const login = items.find((el) => name(el).startsWith("Login:")).getBoundingClientRect();
      return {
        cut: items.filter((el) => { const r = el.getBoundingClientRect(); return r.top < b.top - 0.5 && r.bottom > b.top + 0.5; }).map(name),
        covered: Math.round(Math.max(0, login.bottom - b.top)),
        below: Math.round(Math.max(0, Math.min(edge, innerHeight) - b.bottom)),
      };
    });
    const label = `${size.name} 100% summary as it opens`;
    if (seen.cut.length) problems.push(`${label}: the bar cuts through ${seen.cut.join(", ")}`);
    if (seen.covered) problems.push(`${label}: the bar covers ${seen.covered} px of the Login line`);
    if (seen.below > 1) problems.push(`${label}: ${seen.below} px of the sheet show below the bar`);
  };
  // #2958, #2961: at every scroll position, no part of a line or control shows between the bar and the sheet's bottom edge.
  // Buttons that follow the bar's form (Create profile, Continue as guest) may, once the form has ended above that edge and
  // carried the bar up with it.
  const nothingBelow = async (size, what) => {
    const seen = await page.evaluate(async () => {
      document.activeElement?.blur();
      const d = document.querySelector('[data-testid="profile-sheet"]'), bar = d.querySelector(".sticky");
      const s = d.hasAttribute("data-flow") ? d : d.querySelector(".overflow-y-auto"), end = s.scrollHeight - s.clientHeight;
      const found = new Set();
      for (let y = 0; ; y = Math.min(end, y + 10)) {
        s.scrollTop = y;
        await new Promise(requestAnimationFrame);
        const b = bar.getBoundingClientRect(), e = d.getBoundingClientRect();
        const form = bar.closest("form"), left = form && form.getBoundingClientRect().bottom < e.bottom - 2;
        for (let py = b.bottom + 1; py < e.bottom; py += 2) {
          for (let px = e.left + 21; px < e.right - 20; px += 6) {
            const el = document.elementFromPoint(px, py)?.closest("p, li, h3, label, input, select, button");
            if (el && left && !form.contains(el) && form.compareDocumentPosition(el) & 4) continue;
            if (el && d.contains(el) && !bar.contains(el)) found.add(`${el.textContent.trim()} at scroll ${Math.round(y)}`);
          }
        }
        if (y >= end) break;
      }
      s.scrollTop = 0;
      return [...found];
    });
    if (seen.length) problems.push(`${size.name} 100% ${what}: below the bar show ${seen.join("; ")}`);
  };
  // #2930: Wins and Your games open with their list content whole above the bar. On a 320 px tall screen at large text the
  // title leaves no room for that, so there it must show whole once scrolled to. Back stays on screen either way.
  const readable = async (size, text, view) => {
    const label = `${size.name} ${text}% ${view}`;
    await page.evaluate(() => {
      document.activeElement?.blur();
      for (const el of [document.querySelector('[data-testid="profile-sheet"]'), document.querySelector('[data-testid="profile-sheet"] .overflow-y-auto')]) el.scrollTop = 0;
    });
    await frames();
    // The shade on Back's bar (#2956's) says there is more below: there while something is under it, gone at the end.
    const state = () => sheet.evaluate((d) => {
      const s = getComputedStyle(d.querySelector(".sticky"), "::before");
      return { shade: s.content === "none" ? 0 : Number(s.opacity), more: d.scrollHeight - d.clientHeight - d.scrollTop > 1 };
    });
    for (const end of [false, true]) {
      if (end) await sheet.evaluate((d) => { d.scrollTop = d.scrollHeight; });
      await frames();
      const { shade, more } = await state();
      if (more !== shade > 0) problems.push(`${label}: more below is ${more} but the shade is ${shade}${end ? " at the end" : ""}`);
    }
    await sheet.evaluate((d) => { d.scrollTop = 0; });
    const content = sheet.getByTestId("records-empty").first();
    if (size.opts.viewport.height <= 320) await content.evaluate((el) => el.scrollIntoView({ block: "start" }));
    await frames();
    const cut = await hidden(content);
    if (cut > 1) problems.push(`${label}: the list content has ${cut} px out of view`);
    const back = await hidden(button("Back"));
    if (back > 1) problems.push(`${label}: Back has ${back} px out of view`);
  };
  // Every size at 100%, 150% and 200%. At 100% only the layout is pinned: profiles-ui-prove checks the rest.
  const sweep = async (view, main) => {
    for (const size of sizes) {
      await page.setViewportSize(size.opts.viewport);
      await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: size.insets ?? { top: 0, right: 0, bottom: 0, left: 0 } });
      for (const text of [150, 200, 100]) {
        await page.evaluate((text) => { document.documentElement.style.fontSize = `${text}%`; }, text);
        await frames();
        // #2956: at 100% text a 320 px tall screen opens the summary with the whole sheet scrolling, checked in full there.
        if (text === 100 && size.name === "568x320" && view === "summary") {
          await opensWhole(size);
          await check(size, text, view, main);
          continue;
        }
        // #2926: at 100% text the two signed-in forms don't fit a 320 px tall screen either, so they are checked in full there.
        if (text === 100 && size.name === "568x320" && (view === "edit" || view === "change-pin")) {
          await check(size, text, view, main);
          continue;
        }
        if (text !== 100 && (view === "wins" || view === "history")) await readable(size, text, view);
        if (text === 100 && view === "summary") {
          await nothingBelow(size, "summary, long name");
          if (SIDEWAYS.includes(size.name)) await check(size, text, view, main);
        }
        if (text === 100 && view !== "summary" && view !== "wins" && view !== "history" && SHORT.includes(size.name)) await nothingBelow(size, view);
        if (text === 100) assert.equal(await sheet.getAttribute("data-flow"), null, `${size.name} ${view}: the usual layout at 100% text`);
        else await check(size, text, view, main);
      }
    }
    ok(`${view}: swept ${sizes.length} sizes`);
  };
  // #2961: the two recovery screens the sweeps don't reach, at 100% text.
  const belowOnShort = async (view) => {
    for (const size of sizes.filter((size) => SHORT.includes(size.name))) {
      await page.setViewportSize(size.opts.viewport);
      await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: size.insets ?? { top: 0, right: 0, bottom: 0, left: 0 } });
      await page.evaluate(() => { document.documentElement.style.fontSize = "100%"; });
      await frames();
      await nothingBelow(size, view);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${view}-${size.name}-100.png`) });
    }
  };
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });

  await openSheet();
  await button("Sign in").waitFor();
  await sweep("sign-in", "Sign in");
  await button("Forgot your PIN? Use your recovery code").click();
  await sheet.getByRole("form", { name: "Use your recovery code" }).waitFor();
  await belowOnShort("forgot-pin");
  await button("Back to sign in").click();
  await button("Create profile").click();
  await sheet.getByRole("form", { name: "Create profile" }).waitFor();
  await sweep("create", "Create profile");

  await sheet.getByLabel("Display name").fill("WWWWWWWWWWWWWWWW");
  await sheet.getByLabel("Login").fill("abcdefghij-klmnopqrst-uv");
  await sheet.getByLabel("PIN", { exact: true }).fill("4821");
  await sheet.getByLabel("Confirm PIN").fill("4821");
  await sheet.locator('button[type="submit"]').click();
  await sheet.getByLabel("I've written it down").check();
  await sweep("recovery-code", "Done");
  await button("Done").click();
  await sheet.getByText("Signed in as").waitFor();
  await button("New recovery code").waitFor();
  await sweep("summary", "Sign out");
  await button("New recovery code").click();
  await sheet.getByRole("form", { name: "New recovery code" }).waitFor();
  await belowOnShort("new-code");
  await button("Cancel").click();
  await sheet.getByText("Signed in as").waitFor();
  for (const [name, view] of [["Wins", "wins"], ["Your games", "history"]]) {
    await button(name).click();
    await sheet.getByTestId("records-empty").first().waitFor();
    await sweep(view, "Back");
    await button("Back").click();
  }
  await button("Edit profile").click();
  await sheet.getByRole("form", { name: "Edit profile" }).waitFor();
  await sweep("edit", "Save");
  await button("Cancel").click();
  await button("Change PIN").click();
  await sheet.getByRole("form", { name: "Change PIN" }).waitFor();
  await sweep("change-pin", "Save PIN");

  // #2956: a short name moves every line up, so the bar would fall across the second row of buttons.
  await button("Cancel").click();
  await button("Edit profile").click();
  await sheet.getByLabel("Display name").fill("Jo");
  await button("Save").click();
  await sheet.getByText("Signed in as").waitFor();
  const phone = sizes.find((size) => size.name === "568x320");
  await page.setViewportSize(phone.opts.viewport);
  await page.evaluate(() => { document.documentElement.style.fontSize = "100%"; });
  await frames();
  await opensWhole(phone);
  ok("summary with a short name");
  // #2958: a short name brings other lines and buttons down to the bar.
  for (const size of sizes.filter((size) => SIDEWAYS.includes(size.name))) {
    await page.setViewportSize(size.opts.viewport);
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: size.insets ?? { top: 0, right: 0, bottom: 0, left: 0 } });
    await frames();
    await nothingBelow(size, "summary, short name");
    await check(size, 100, "summary-short", "Sign out");
  }
  await page.setViewportSize(phone.opts.viewport);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: phone.insets });
  await frames();
  ok("summary shows nothing below its bar");

  // #2956: saved from a form scrolled to its end, with no resize after it to measure the sheet again, and then tabbed
  // down and scrolled back to the top.
  await button("Edit profile").click();
  await sheet.getByRole("form", { name: "Edit profile" }).waitFor();
  await sheet.getByLabel("Catchphrase").fill("Good luck all");
  await page.evaluate(() => {
    for (const el of [document.querySelector('[data-testid="profile-sheet"]'), document.querySelector('[data-testid="profile-sheet"] .overflow-y-auto')]) el.scrollTop = el.scrollHeight;
  });
  await button("Save").click();
  await sheet.getByText("Good luck all").waitFor();
  await button("New recovery code").waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute("data-opens") === "edit");
  await frames();
  assert.equal(await sheet.evaluate((d) => d.scrollTop), 0, "568x320: after Save the summary opens at its top");
  await opensWhole(phone);
  await button("Close").focus();
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    await frames();
    if (await button("Change PIN").evaluate((el) => el === document.activeElement)) break;
  }
  assert.ok(await button("Change PIN").evaluate((el) => el === document.activeElement), "Tab reaches Change PIN");
  await opensWhole(phone);
  // A one-line name and catchphrase leave Wins and Your games whole above the bar as the summary opens.
  const atTop = async (y) => { await sheet.evaluate((d, y) => { document.activeElement?.blur(); d.scrollTop = y; }, y); await frames(); };
  await atTop(0);
  for (const name of ["Wins", "Your games"]) assert.equal(await hidden(button(name)), 0, `568x320: ${name} shows whole as the summary opens`);
  ok("summary saved from a scrolled form");

  // A two-line name pushes them under the bar: a shade on the bar says there is more, and goes at the end of the scroll.
  const shade = () => sheet.evaluate((d) => { const s = getComputedStyle(d.querySelector(".sticky"), "::before"); return s.content === "none" ? 0 : Number(s.opacity); });
  await button("Edit profile").click();
  await sheet.getByRole("form", { name: "Edit profile" }).waitFor();
  await sheet.getByLabel("Display name").fill("WWWWWWWWWWWWWWWW");
  await button("Save").click();
  await sheet.getByText("WWWWWWWWWWWWWWWW").waitFor();
  await button("New recovery code").waitFor();
  await frames();
  await opensWhole(phone);
  await atTop(0);
  assert.equal(await shade(), 1, "568x320: the more-below shade shows as the summary opens");
  await atTop(9999);
  assert.equal(await shade(), 0, "568x320: the shade is gone at the end of the scroll");
  ok("summary shade says there is more below");

  await openSheet();
  await button("Continue with remembered profile").waitFor();
  await sweep("remembered", "Continue with remembered profile");

  assert.deepEqual(problems, [], "every control can be seen whole at large text");
  assert.deepEqual(errors, [], "no browser errors");
  console.log("profiles-large-text-prove: pass");
} finally {
  await browser?.close();
  await vite?.close();
  if (proc && proc.exitCode === null) { proc.kill("SIGTERM"); await new Promise((resolve) => { proc.once("exit", resolve); setTimeout(() => { proc.kill("SIGKILL"); resolve(); }, 5000).unref(); }); }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
