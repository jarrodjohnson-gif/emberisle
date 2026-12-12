// Browser proof for Issue #718:
// Lobby room codes at 320x568 portrait fit without horizontal overflow;
// Four ready seats and Ready, Start, Leave at 640x360 landscape fit without vertical card scrolling;
// Touch targets meet the >= 44x44 px requirement;
// Baseline 667x375 and 844x390 landscape viewports remain unscrolled.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 0;
const OUT_DIR = "test-results";
mkdirSync(OUT_DIR, { recursive: true });

const VIEWPORTS = [
  { name: "320x568 portrait", width: 320, height: 568, shot: "lobby-overflow-320x568.png" },
  { name: "390x844 portrait", width: 390, height: 844, shot: "lobby-overflow-390x844.png" },
  { name: "640x360 landscape", width: 640, height: 360, shot: "lobby-overflow-640x360.png" },
  { name: "667x375 landscape", width: 667, height: 375, shot: "lobby-overflow-667x375.png" },
  { name: "844x390 landscape", width: 844, height: 390, shot: "lobby-overflow-844x390.png" },
  // #2113: Duo, iPhone 16/17 and SE sizes with Emulation.setSafeAreaInsetsOverride insets from hud-safe-area-prove.mjs.
  { name: "844x390 landscape safe", width: 844, height: 390, insets: { top: 0, right: 47, bottom: 21, left: 47 }, shot: "lobby-overflow-844x390-safe.png" },
  { name: "852x393 landscape safe", width: 852, height: 393, insets: { top: 0, right: 59, bottom: 21, left: 59 }, shot: "lobby-overflow-852x393-safe.png" },
  { name: "874x402 landscape safe", width: 874, height: 402, insets: { top: 0, right: 62, bottom: 21, left: 62 }, shot: "lobby-overflow-874x402-safe.png" },
  { name: "956x440 landscape safe", width: 956, height: 440, insets: { top: 0, right: 62, bottom: 21, left: 62 }, shot: "lobby-overflow-956x440-safe.png" },
  { name: "890x626 duo inner landscape safe", width: 890, height: 626, insets: { top: 0, right: 0, bottom: 20, left: 0 }, shot: "lobby-overflow-890x626-safe.png" },
  { name: "626x890 duo inner portrait safe", width: 626, height: 890, insets: { top: 0, right: 0, bottom: 20, left: 0 }, shot: "lobby-overflow-626x890-safe.png" },
  { name: "678x466 duo outer landscape safe", width: 678, height: 466, insets: { top: 44, right: 0, bottom: 20, left: 0 }, shot: "lobby-overflow-678x466-safe.png" },
  { name: "360x780 portrait safe", width: 360, height: 780, insets: { top: 0, right: 0, bottom: 0, left: 0 }, shot: "lobby-overflow-360x780-safe.png" },
  { name: "390x844 portrait safe", width: 390, height: 844, insets: { top: 47, right: 0, bottom: 34, left: 0 }, shot: "lobby-overflow-390x844-safe.png" },
  { name: "430x932 portrait safe", width: 430, height: 932, insets: { top: 59, right: 0, bottom: 34, left: 0 }, shot: "lobby-overflow-430x932-safe.png" },
  { name: "466x678 duo outer portrait safe", width: 466, height: 678, insets: { top: 0, right: 44, bottom: 20, left: 0 }, shot: "lobby-overflow-466x678-safe.png" },
  { name: "667x375 landscape safe", width: 667, height: 375, insets: { top: 0, right: 44, bottom: 21, left: 44 }, shot: "lobby-overflow-667x375-safe.png" },
];

const vite = await createServer({
  server: { host: "127.0.0.1", port: PORT },
  logLevel: "error",
});
await vite.listen();
const assignedPort = vite.httpServer.address().port;
const url = `http://127.0.0.1:${assignedPort}/`;

const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});

try {
  for (const vp of VIEWPORTS) {
    const page = await browser.newPage({
      viewport: { width: vp.width, height: vp.height },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 1,
    });
    if (vp.insets) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: vp.insets });
    }

    await page.goto(url);
    await page.waitForFunction(() => !!window.__emberisle);

    // Mount lobby with 4 ready human seats and code WWWW as host s0
    await page.evaluate(() => {
      window.__emberisle.setState({
        screen: "lobby",
        code: "WWWW",
        isHost: true,
        seatId: "s0",
        seats: [
          { id: "s0", name: "Ember", color: "red", ready: true, host: true },
          { id: "s1", name: "Tide", color: "blue", ready: true, host: false },
          { id: "s2", name: "Pine", color: "green", ready: true, host: false },
          { id: "s3", name: "Moss", color: "yellow", ready: true, host: false },
        ],
      });
    });

    await page.locator(".lobby-cover").waitFor();
    await page.evaluate(() => document.fonts.ready);
    if (vp.insets) {
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }

    const shotPath = `${OUT_DIR}/${vp.shot}`;
    await page.screenshot({ path: shotPath });

    const data = await page.evaluate(() => {
      const cover = document.querySelector(".lobby-cover");
      const card = document.querySelector('[data-testid="lobby-card"]');
      const codeEl = document.querySelector('[data-testid="table-code"]');
      const codeRow = codeEl?.parentElement;
      const copyButtons = codeRow ? Array.from(codeRow.querySelectorAll("button")) : [];
      const actions = document.querySelector('[data-testid="lobby-actions"]');
      const actionButtons = actions ? Array.from(actions.querySelectorAll("button")) : [];

      const rect = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          x: Math.round(r.x),
          y: Math.round(r.y),
          width: Math.round(r.width),
          height: Math.round(r.height),
          right: Math.round(r.right),
          bottom: Math.round(r.bottom),
        };
      };

      return {
        cover: {
          clientWidth: cover.clientWidth,
          scrollWidth: cover.scrollWidth,
          clientHeight: cover.clientHeight,
          scrollHeight: cover.scrollHeight,
          hOverflow: cover.scrollWidth - cover.clientWidth,
          vOverflow: cover.scrollHeight - cover.clientHeight,
          rect: rect(cover),
        },
        cardRect: rect(card),
        codeRect: rect(codeEl),
        copyButtons: copyButtons.map((b) => ({ text: b.textContent.trim(), rect: rect(b) })),
        actionButtons: actionButtons.map((b) => ({ text: b.textContent.trim(), rect: rect(b) })),
      };
    });

    if (data.copyButtons.length > 0) {
      assert.ok(
        data.codeRect.right <= data.copyButtons[0].rect.x,
        `${vp.name}: code right (${data.codeRect.right}) must clear copy button left (${data.copyButtons[0].rect.x})`,
      );
    }

    if (vp.width === 320 && vp.height === 568) {
      assert.equal(data.cover.hOverflow, 0, `320x568 portrait: horizontal overflow must be 0 px, got ${data.cover.hOverflow}`);
      assert.ok(data.codeRect.right <= data.cover.rect.right, `320x568: code right (${data.codeRect.right}) must stay within card right (${data.cover.rect.right})`);
      for (const btn of data.copyButtons) {
        assert.ok(btn.rect.right <= data.cover.rect.right, `320x568: copy button ${btn.text} right (${btn.rect.right}) must stay within card right (${data.cover.rect.right})`);
      }
    }

    if (vp.width === 390 && vp.height === 844) {
      assert.equal(data.cover.hOverflow, 0, `390x844 portrait: horizontal overflow must be 0 px, got ${data.cover.hOverflow}`);
      assert.ok(data.codeRect.right <= data.cover.rect.right, `390x844: code right (${data.codeRect.right}) must stay within card right (${data.cover.rect.right})`);
    }

    if (vp.width === 640 && vp.height === 360) {
      assert.equal(data.cover.vOverflow, 0, `640x360 landscape: vertical overflow must be 0 px, got ${data.cover.vOverflow}`);
      assert.equal(data.cover.hOverflow, 0, `640x360 landscape: horizontal overflow must be 0 px, got ${data.cover.hOverflow}`);
      for (const btn of data.actionButtons) {
        assert.ok(btn.rect.height >= 44 && btn.rect.width >= 44, `640x360: action button ${btn.text} must be >= 44x44, got ${btn.rect.width}x${btn.rect.height}`);
      }
    }

    if (!vp.insets && vp.width === 667 && vp.height === 375) {
      assert.equal(data.cover.vOverflow, 0, `667x375 landscape baseline: vertical overflow must be 0 px`);
    }

    if (vp.width === 844 && vp.height === 390) {
      assert.equal(data.cover.vOverflow, 0, `844x390 landscape baseline: vertical overflow must be 0 px`);
    }

    if (vp.insets) {
      const safeData = await page.evaluate((insets) => {
        const card = document.querySelector('[data-testid="lobby-card"]');
        const c = card.getBoundingClientRect();
        const safe = { l: insets.left, t: insets.top, r: innerWidth - insets.right, b: innerHeight - insets.bottom };
        const sel = 'button, a[href], input, select, textarea, [role="button"], [role="radio"], [role="tab"]';
        const sideOut = [];
        const small = [];
        let seen = 0;
        for (const el of card.querySelectorAll(sel)) {
          if (!el.checkVisibility({ visibilityProperty: true }) || el.closest(".sr-only")) continue;
          const b = el.getBoundingClientRect();
          if (b.width < 1 || b.height < 1) continue;
          const r = { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
          for (let a = el.parentElement; a; a = a.parentElement) {
            const cs = getComputedStyle(a);
            if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
            const ac = a.getBoundingClientRect();
            if (cs.overflowX !== "visible") Object.assign(r, { left: Math.max(r.left, ac.left), right: Math.min(r.right, ac.right) });
            if (cs.overflowY !== "visible") Object.assign(r, { top: Math.max(r.top, ac.top), bottom: Math.min(r.bottom, ac.bottom) });
          }
          if (r.right - r.left < 1 || r.bottom - r.top < 1) continue;
          seen++;
          const label = (el.getAttribute("aria-label") || el.getAttribute("data-testid") || el.textContent.trim() || el.tagName).slice(0, 40);
          if (b.width < 44 - 0.5 || b.height < 44 - 0.5) small.push(`${label} ${Math.round(b.width)}x${Math.round(b.height)}`);
          if (r.left < safe.l - 0.5 || r.right > safe.r + 0.5) sideOut.push(`${label}@${Math.round(r.left)}..${Math.round(r.right)}`);
        }
        const doc = document.documentElement;
        return {
          safe,
          card: { left: c.left, top: c.top, right: c.right, bottom: c.bottom },
          seen,
          sideOut,
          small,
          pageHOverflow: doc.scrollWidth - doc.clientWidth,
        };
      }, vp.insets);

      assert.ok(
        safeData.card.left >= safeData.safe.l - 0.5 &&
          safeData.card.top >= safeData.safe.t - 0.5 &&
          safeData.card.right <= safeData.safe.r + 0.5 &&
          safeData.card.bottom <= safeData.safe.b + 0.5,
        `${vp.name}: lobby card (${Math.round(safeData.card.left)},${Math.round(safeData.card.top)}-${Math.round(safeData.card.right)},${Math.round(safeData.card.bottom)}) must lie inside safe rect (${safeData.safe.l},${safeData.safe.t}-${safeData.safe.r},${safeData.safe.b})`,
      );
      assert.ok(safeData.seen > 0, `${vp.name}: must find visible controls in lobby card`);
      assert.deepEqual(
        safeData.sideOut,
        [],
        `${vp.name}: every visible control must lie inside safe rect sideways (${safeData.safe.l}-${safeData.safe.r}): ${safeData.sideOut.join("; ")}`,
      );
      assert.deepEqual(
        safeData.small,
        [],
        `${vp.name}: every visible control must be >= 44x44 px: ${safeData.small.join("; ")}`,
      );
      assert.equal(safeData.pageHOverflow, 0, `${vp.name}: page horizontal overflow must be 0 px, got ${safeData.pageHOverflow}`);
      assert.equal(data.cover.hOverflow, 0, `${vp.name}: card horizontal overflow must be 0 px, got ${data.cover.hOverflow}`);
    }

    console.log(`ok ${vp.name}: hOverflow=${data.cover.hOverflow}px, vOverflow=${data.cover.vOverflow}px`);
    await page.close();
  }

  console.log("ok lobby-overflow-prove: all narrow portrait and short landscape checks passed");
} finally {
  await browser.close();
  await vite.close();
}
