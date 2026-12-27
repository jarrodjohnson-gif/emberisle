// #2345: every visible interactive control has an accessible name, and no two visible elements share a data-testid unless the
// code renders that id once per item. Screens: the Play page (what the title opens on), How to play, the Profile sheet, a hotseat
// table in the main phase, the Table menu, the Costs sheet and the chat sheet of a faked online table, at 390x844 (touch),
// 844x390 (touch) and 1280x720.
// A control is a button, link, input, select, textarea, summary, or an element with role tab, menuitem, radio, checkbox or
// switch, that is visible and not inside aria-hidden or inert. Its name comes from aria-labelledby, aria-label, an associated
// label, text content, title, or alt, in that order; it must be non-empty after trimming. Zero page errors.
// Run: npm run control-names-prove
import assert from "node:assert/strict";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const SIZES = [
  { tag: "390x844", width: 390, height: 844, touch: true },
  { tag: "844x390", width: 844, height: 390, touch: true },
  { tag: "1280x720", width: 1280, height: 720 },
];
// Test ids the code renders once per item (per seat, hex, chip or row), so repeats are expected. Everything else is unique.
const PER_ITEM = new Set(["rolloff-die", "seat-name", "seat-vp", "hand-count", "hand-name", "dock-rate-target", "worth-row", "seat-goods", "tally-path", "tally-army"]); // one per seat, hand row, harbor rate or Costs row

// Runs in the page: the visible controls with an empty name, the control count, and the test ids visible more than once.
const scan = () => {
  const SEL = 'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="tab"], [role="menuitem"], [role="radio"], [role="checkbox"], [role="switch"]';
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none") return false;
    return !el.closest('[aria-hidden="true"], [inert]');
  };
  // Text a screen reader gets: aria-hidden descendants (a glyph, an icon) add nothing.
  const text = (el) => {
    const copy = el.cloneNode(true);
    copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
    return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
  };
  const nameOf = (el) => {
    const by = el.getAttribute("aria-labelledby");
    if (by) {
      const t = by.split(/\s+/).map((id) => document.getElementById(id)).filter(Boolean).map(text).join(" ").trim();
      if (t) return t;
    }
    const label = el.getAttribute("aria-label")?.trim();
    if (label) return label;
    if (el.labels?.length) {
      const t = [...el.labels].map(text).join(" ").trim();
      if (t) return t;
    }
    const own = text(el);
    if (own) return own;
    const img = [...el.querySelectorAll("img[alt], svg[aria-label], [role='img'][aria-label]")].map((n) => (n.getAttribute("alt") ?? n.getAttribute("aria-label") ?? "").trim()).join(" ").trim();
    if (img) return img;
    return (el.getAttribute("title") ?? el.getAttribute("alt") ?? el.getAttribute("placeholder") ?? "").trim();
  };
  const controls = [...document.querySelectorAll(SEL)].filter(visible);
  const unnamed = controls.filter((el) => !nameOf(el)).map((el) => `${el.tagName.toLowerCase()}${el.getAttribute("data-testid") ? `[data-testid=${el.getAttribute("data-testid")}]` : ""}${el.getAttribute("aria-controls") ? `[aria-controls=${el.getAttribute("aria-controls")}]` : ""}${el.className && typeof el.className === "string" ? "." + el.className.split(/\s+/).slice(0, 3).join(".") : ""}`);
  const ids = {};
  for (const el of document.querySelectorAll("[data-testid]")) if (visible(el)) ids[el.getAttribute("data-testid")] = (ids[el.getAttribute("data-testid")] ?? 0) + 1;
  return { count: controls.length, unnamed, ids };
};

const errors = [];
const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const PORT = vite.config.server.port ?? vite.httpServer.address().port;
const browser = await chromium.launch({ paintBoard: false, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
let code = 0;
try {
  for (const v of SIZES) {
    const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, hasTouch: !!v.touch, isMobile: !!v.touch, reducedMotion: "reduce" });
    const page = await ctx.newPage();
    // No host runs here, so the Profile sheet's check of the default host is refused; drop only that socket's error.
    const absentHost = (t) => t.startsWith("WebSocket connection to 'ws://127.0.0.1:8787/' failed");
    page.on("console", (m) => m.type() === "error" && !absentHost(m.text()) && errors.push(`${v.tag}: ${m.text()}`));
    page.on("pageerror", (e) => errors.push(`${v.tag}: ${e}`));
    const press = (loc) => (v.touch ? loc.tap() : loc.click());
    const audit = async (screen) => {
      const got = await page.evaluate(scan);
      assert.ok(got.count > 0, `${v.tag} ${screen}: the screen has controls`);
      assert.deepEqual(got.unnamed, [], `${v.tag} ${screen}: every visible control has a name`);
      const dup = Object.entries(got.ids).filter(([id, n]) => n > 1 && !PER_ITEM.has(id)).map(([id, n]) => `${id} x${n}`);
      assert.deepEqual(dup, [], `${v.tag} ${screen}: no data-testid is visible twice, except the per-item ones`);
      console.log(`ok  ${v.tag} ${screen}: ${got.count} controls, all named; ${Object.keys(got.ids).length} test ids, none repeated but per-item`);
    };

    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => window.__emberisle);
    await audit("Play page");

    const howTo = page.getByRole("button", { name: "How to play" });
    await howTo.scrollIntoViewIfNeeded();
    await press(howTo);
    await page.getByRole("dialog", { name: "How to play" }).waitFor();
    await audit("How to play");
    await page.keyboard.press("Escape");
    await page.getByRole("dialog", { name: "How to play" }).waitFor({ state: "detached" });

    if (!(await page.evaluate(() => document.querySelector("details.seat-settings").open))) await press(page.locator("details.seat-settings > summary"));
    const profile = page.getByRole("button", { name: "Profile", exact: true });
    await profile.scrollIntoViewIfNeeded();
    await press(profile);
    await page.getByTestId("profile-sheet").waitFor();
    await audit("Profile sheet");
    await page.keyboard.press("Escape");
    await page.getByTestId("profile-sheet").waitFor({ state: "detached" });

    await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
    // Found by what it controls, not by its name, so a lost name fails the audit below and names the button.
    const trigger = page.locator('button[aria-controls="table-menu"]');
    await trigger.waitFor();
    await page.waitForFunction(() => window.__emberisle.getState().state);
    // The opening roll-off, setup and first roll are other proofs' work; load the same game in its main phase (as win-list-prove does).
    await page.evaluate(() => {
      const g = window.__emberisle.getState();
      g.loadState({ ...structuredClone(g.state), phase: "main" }, g.localId, true, "NAME");
    });
    await page.waitForFunction(() => window.__emberisle.getState().state.phase === "main");
    await audit("table, main phase");

    await press(trigger);
    const menu = page.getByRole("dialog", { name: "Table menu" });
    await menu.waitFor();
    await audit("Table menu");

    await press(menu.getByRole("button", { name: "Costs", exact: true }));
    await page.getByTestId("cost-card").waitFor();
    await audit("Costs sheet");
    await page.keyboard.press("Escape");
    await page.getByTestId("cost-card").waitFor({ state: "detached" });

    // The chat sheet: online play faked in the store, as chat-sheet-text-prove does, so no host runs.
    await page.evaluate(async () => {
      const { createGame } = await import("/src/lib/game/board.ts");
      const st = createGame({ seed: 20261213, humans: [{ name: "Ember" }, { name: "Tide" }, { name: "Pine" }], bots: 0 });
      st.phase = "main";
      st.rollOff = null;
      st.current = "p1";
      st.seq = 10;
      const seats = [
        { id: "s0", name: "Ember", color: "#d64933", ready: true, connected: true, bot: false },
        { id: "s1", name: "Tide", color: "#2b6cb0", ready: true, connected: true, bot: false },
        { id: "s2", name: "Pine", color: "#2f855a", ready: true, connected: true, bot: false },
      ];
      const chat = ["hi all", "good luck", "anyone have wood?"].map((text, i) => ({ id: i + 1, seat: seats[i].id, player: `p${i}`, name: seats[i].name, color: seats[i].color, text, at: Date.now() - 3000 + i * 1000 }));
      window.__emberisle.setState({
        screen: "play", mode: "online", net: { say() {}, act() { return true; } }, code: "NAME", seatId: "s0", localId: "p0", spectator: false,
        legal: { outpost: [], path: [], stronghold: [], wayfarer: [] }, seats, state: st, chat, unread: 0, chatOpen: false, chatDraft: "",
        pendingPlace: null, howTo: false, costs: false, tradeOpen: false, menuFor: null, banner: null, error: null,
      });
    });
    const openChat = page.getByRole("button", { name: /^Open chat/ });
    await openChat.waitFor({ timeout: 15_000 });
    await press(openChat);
    await page.getByTestId("emoji-row").waitFor();
    await audit("Chat sheet");
    await ctx.close();
  }
  assert.deepEqual(errors, [], "zero console and page errors");
  console.log("ok  zero console and page errors");
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
}
process.exit(code);
