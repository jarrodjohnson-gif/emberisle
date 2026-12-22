// #2256: the six quick-reaction buttons in the phone chat sheet stay at least 44 x 44 at 100%, 150% and 200% text size.
// Run: npm run chat-sheet-reactions-prove
import assert from "node:assert/strict";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];

async function loadOnlinePlay(page) {
  await page.evaluate(async () => {
    const { createGame } = await import("/src/lib/game/board.ts");
    const { applyAction, legalSettle } = await import("/src/lib/game/rules.ts");
    const st = createGame({ seed: 20261117, humans: [{ name: "Ember" }, { name: "Tide" }, { name: "Pine" }], bots: 0 });
    st.phase = "setupSettle";
    st.rollOff = null;
    st.current = "p0";
    st.seq = 10;
    const sentChat = [];
    const sentActs = [];
    window.__testNet = { sentChat, sentActs };
    const net = {
      say(text) { sentChat.push(text); },
      act(action) {
        sentActs.push(action);
        const cur = window.__emberisle.getState().state;
        const res = applyAction(cur, "p0", action);
        if (!res.error) window.__emberisle.setState({ state: res.state });
        return true;
      },
    };
    window.__emberisle.setState({
      screen: "play",
      mode: "online",
      net,
      code: "GUAR",
      seatId: "s0",
      localId: "p0",
      spectator: false,
      legal: { outpost: legalSettle(st, "p0", true), path: [], stronghold: [], wayfarer: [] },
      seats: [
        { id: "s0", name: "Ember", color: "#d64933", ready: true, connected: true, bot: false },
        { id: "s1", name: "Tide", color: "#2b6cb0", ready: true, connected: true, bot: false },
        { id: "s2", name: "Pine", color: "#2f855a", ready: true, connected: true, bot: false },
      ],
      state: st,
      chat: [],
      unread: 0,
      chatOpen: false,
      chatDraft: "",
      buildMode: "none",
      pendingPlace: null,
      howTo: false,
      costs: false,
      tradeOpen: false,
      menuFor: null,
      banner: null,
      error: null,
    });
  });
  await page.getByRole("button", { name: "Open chat" }).waitFor({ timeout: 15_000 });
  await page.waitForFunction(() => window.__isle?.lastSeq === 10, null, { timeout: 30_000 });
}

try {
  // The Duo sizes carry the safe-area insets Apple gives them (the same shape as win-sheet-prove).
  const bottom20 = { top: 0, right: 0, bottom: 20, left: 0 };
  const SIZES = [
    [320, 568],
    [375, 667],
    [568, 320],
    [667, 375],
    [890, 626, bottom20],
    [626, 890, bottom20],
    [678, 466, { top: 44, right: 0, bottom: 20, left: 0 }],
    [466, 678, { top: 0, right: 44, bottom: 20, left: 0 }],
  ];
  for (const [width, height, insets] of SIZES) {
    const ctx = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true });
    await ctx.addInitScript(() => localStorage.setItem("emberisle-first-game-coach", '"done"'));
    const page = await ctx.newPage();
    if (insets) await (await ctx.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets });
    page.on("console", (m) => m.type() === "error" && errors.push(`${width}x${height}: ${m.text()}`));
    page.on("pageerror", (e) => errors.push(`${width}x${height}: ${e}`));
    await page.goto(url);
    await page.waitForFunction(() => window.__emberisle);
    await loadOnlinePlay(page);
    await page.getByRole("button", { name: "Open chat" }).click();
    await page.getByTestId("chat-sheet").waitFor({ timeout: 5000 });
    for (const scale of [1, 1.5, 2]) {
      await page.evaluate((s) => { document.documentElement.style.fontSize = `${16 * s}px`; }, scale);
      await page.waitForTimeout(400);
      const rects = await page.evaluate(() =>
        [...document.querySelectorAll('[data-testid="emoji-row"] button')].map((b) => {
          const r = b.getBoundingClientRect();
          return { w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 };
        }),
      );
      assert.equal(rects.length, 6, `${width}x${height} at ${scale * 100}%: six reaction buttons`);
      const small = rects.filter((r) => r.w < 44 || r.h < 44);
      console.log(`${width}x${height} at ${scale * 100}%: widths ${rects.map((r) => r.w).join(",")} heights ${rects.map((r) => r.h).join(",")}`);
      assert.equal(small.length, 0, `${width}x${height} at ${scale * 100}%: every reaction button is at least 44 x 44 (${JSON.stringify(small)})`);
    }
    await ctx.close();
  }
  assert.deepEqual(errors, [], `no browser errors: ${errors.join("; ")}`);
  console.log("chat-sheet-reactions-prove: ok");
} finally {
  await browser.close();
  await vite.close();
}
