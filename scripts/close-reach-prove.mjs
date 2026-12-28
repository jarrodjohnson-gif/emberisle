// #2169: the Close button of the Build list and the Game log sheet stays on screen at 100%, 150% and 200% text size.
// The root size is set the way scripts/lobby-text-prove.mjs's capture does (16 px x scale on <html>) before the sheet opens,
// on 375x667, 390x844 and 320x568 phones (touch). With each sheet open, Close lies inside [0, innerWidth] and keeps its
// 44 rem square; at 100% its left and right are the numbers main has (CLOSE_AT_100), so the fix moves nothing there.
// Run: npm run close-reach-prove (VITE_PORT, default 8569). CLOSE_REACH_SHOTS=<dir> also saves 2x screenshots of each case.
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8569;
const STEP_MS = 60_000;
const SHOTS = process.env.CLOSE_REACH_SHOTS;
const VIEWS = [
  { width: 375, height: 667 },
  { width: 390, height: 844 },
  { width: 320, height: 568 },
  // #2701: the Duo, the SE-class sideways phone and the 320 phone's sideways twin, with their safe-area insets (320x568 is above).
  { width: 890, height: 626, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { width: 626, height: 890, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { width: 678, height: 466, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
  { width: 466, height: 678, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
  { width: 568, height: 320, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
];
// Close's left..right at 100%, in CSS px: the sheet's 16 px padding leaves 12 px of margin to pull the 44 px button out to, so it
// ends 4 px from the sheet's edge, which is the tray's: 16 px from the screen's (#3428; the sheet reached the screen's edge before).
const CLOSE_AT_100 = { 375: [311, 355], 390: [326, 370], 320: [256, 300] };
const SHEETS = ["build-list", "game-log"];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ paintBoard: !!SHOTS, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];
const failures = [];
const rows = [];
let code = 0;
try {
  for (const v of VIEWS) {
    for (const scale of [1, 1.5, 2]) {
      for (const sheet of SHEETS) {
        const tag = `${v.width}x${v.height} ${scale * 100}% ${sheet}`;
        const ctx = await browser.newContext({ viewport: v, hasTouch: true, isMobile: true, deviceScaleFactor: SHOTS ? 2 : 1 });
        const page = await ctx.newPage();
        page.setDefaultTimeout(STEP_MS);
        if (v.insets) await (await ctx.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: v.insets });
        // A fixed board, so a run on main and a run on the fix paint the same pixels behind the sheet.
        await page.addInitScript(() => { let a = 12345; Math.random = () => ((a = (a * 1664525 + 1013904223) >>> 0) / 2 ** 32); });
        page.on("console", (m) => m.type() === "error" && errors.push(`${tag}: ${m.text()}`));
        page.on("pageerror", (e) => errors.push(`${tag}: ${e}`));
        await page.goto(`http://127.0.0.1:${PORT}/`);
        await page.waitForFunction(() => window.__emberisle);
        await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
        await page.waitForFunction(() => window.__emberisle.getState().state);
        // The seat on turn in `main`, where the tray's Build button shows.
        await page.evaluate(() => {
          const g = window.__emberisle;
          const st = structuredClone(g.getState().state);
          st.phase = "main";
          st.dice = [3, 4];
          st.seq += 1;
          g.setState({ state: st, buildMode: "none", error: null });
        });
        await page.evaluate((s) => { document.documentElement.style.fontSize = `${16 * s}px`; }, scale);
        if (sheet === "build-list") {
          await page.getByTestId("build-open").tap({ force: true });
        } else {
          await page.getByRole("button", { name: "Table menu" }).tap();
          await page.getByTestId("log-entry").tap();
        }
        const dlg = page.getByTestId(sheet);
        await dlg.waitFor();
        const r = await dlg.getByRole("button", { name: "Close" }).evaluate((b) => {
          const { left, right, width, height } = b.getBoundingClientRect();
          return { left, right, width, height, w: innerWidth, root: parseFloat(getComputedStyle(document.documentElement).fontSize) };
        });
        rows.push({ tag, ...r });
        const ok = (cond, msg) => { if (!cond) failures.push(`${tag}: ${msg}`); };
        ok(r.left >= 0 && r.right <= r.w, `Close ${r.left}..${r.right} is not inside 0..${r.w}`);
        ok(Math.abs(r.width - 2.75 * r.root) < 0.5 && Math.abs(r.height - 2.75 * r.root) < 0.5, `Close is ${r.width}x${r.height}, want ${2.75 * r.root} square`);
        // Only the three phones main was measured at have numbers to hold to; the sizes added in #2701 get the checks above.
        if (CLOSE_AT_100[v.width]) {
          if (scale === 1) ok(Math.abs(r.left - CLOSE_AT_100[v.width][0]) < 0.5 && Math.abs(r.right - CLOSE_AT_100[v.width][1]) < 0.5, `at 100% Close ${r.left}..${r.right}, main has ${CLOSE_AT_100[v.width]}`);
        }
        if (SHOTS) { await page.waitForTimeout(1500); await page.screenshot({ path: `${SHOTS}/${sheet}-${v.width}x${v.height}-${scale * 100}.png`, animations: "disabled" }); await dlg.screenshot({ path: `${SHOTS}/${sheet}-${v.width}x${v.height}-${scale * 100}-sheet.png`, animations: "disabled" }); }
        await ctx.close();
      }
    }
  }
  console.log("case | left..right (screen width)");
  for (const r of rows) console.log(`${r.tag} | ${r.left}..${r.right} (${r.w})`);
  for (const f of failures) console.error(`FAIL ${f}`);
  for (const e of errors) console.error(`ERROR ${e}`);
  if (failures.length || errors.length) code = 1;
  else console.log(`close-reach-prove: PASS (${rows.length} cases)`);
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
}
process.exit(code);
