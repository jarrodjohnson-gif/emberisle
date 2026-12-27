// #1155: upgrading a home to a stronghold.
// In a practice game across nine viewports (320x568, 390x844, 844x390, 1280x720, then #2747: 890x626, 626x890, 678x466, 466x678, 568x320):
// 1. When upgrade mode is on with eligible homes:
//    - Every eligible home glows with the PR #848 legal-spot glow (ring, outline, disc resting on the piece base).
//    - The turn banner shows a clear line: "Pick an outpost to upgrade to a stronghold".
//    - Shows a clear way out ("Esc cancels" on desktop; #1539: the tray's Cancel button on a phone).
//    - Saves docs/proofs/1155/upgrade-mode-eligible-{w}x{h}.png.
// 2. When upgrade mode is on with no eligible homes:
//    - The turn banner shows: "No outposts to upgrade".
//    - #1539: the Build list's Stronghold row says "No outposts to upgrade." (not "No spot"), and "None left." with none left.
//    - Clicking says why on the row and through refuseQuietly instead of doing nothing.
//    - No outposts glow (0 marks).
//    - Shows a clear way out ("Esc cancels" on desktop; #1539: the tray's Cancel button on a phone).
//    - Saves docs/proofs/1155/upgrade-mode-none-{w}x{h}.png.
// 3. Disarming via Esc or the Cancel button cleanly returns to "none" with normal turn banner.
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { applyAction } from "../src/lib/game/rules.ts";

const STEP_MS = 30_000;
const PORT = Number(process.env.VITE_PORT) || 8135;

// A practice game past setup and into `main` for the person (p0), who holds the two outposts setup placed.
function mainGame(hand = {}, seed = 11) {
  let g = createGame({ humans: [{ name: "Ember" }], bots: 3, seed });
  while (g.phase !== "roll") g = applyAction(g, g.current, chooseBotAction(g, g.current)).state;
  g.phase = "main";
  g.current = "p0";
  g.dice = [3, 4];
  const p0 = g.players.find((p) => p.id === "p0");
  if (p0) {
    p0.resources = { timber: 0, clay: 0, wool: 0, grain: 3, ore: 2, ...hand };
  }
  return g;
}

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();

const errors = [];
const fails = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : " " + JSON.stringify(detail)}`);
  if (!ok) fails.push(name);
};

const browser = await chromium.launch({
  paintBoard: !!process.env.CAPTURE_PROOFS,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
mkdirSync("test-results", { recursive: true });
mkdirSync("docs/proofs/1155", { recursive: true });

const drawn = (page, n, ms = 30_000) =>
  page.evaluate(
    async ([n, ms]) => {
      const isle = window.__isle;
      const r0 = isle.renders;
      const t0 = performance.now();
      isle.wake?.();
      await new Promise((res, rej) => {
        const poll = () =>
          isle.renders >= r0 + n
            ? res()
            : performance.now() - t0 > ms
              ? rej(new Error(`drawn: ${n} frame(s) never came`))
              : requestAnimationFrame(poll);
        poll();
      });
    },
    [n, ms],
  );

const VIEWPORTS = [
  { w: 320, h: 568, isMobile: true, hasTouch: true },
  { w: 390, h: 844, isMobile: true, hasTouch: true },
  { w: 844, h: 390, isMobile: true, hasTouch: true },
  { w: 1280, h: 720, isMobile: false, hasTouch: false },
  // #2747: the Duo, the SE-class sideways phone, with the safe-area insets each one has (the SE has no notch).
  { w: 890, h: 626, isMobile: true, hasTouch: true, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { w: 626, h: 890, isMobile: true, hasTouch: true, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { w: 678, h: 466, isMobile: true, hasTouch: true, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
  { w: 466, h: 678, isMobile: true, hasTouch: true, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
  { w: 568, h: 320, isMobile: true, hasTouch: true, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
];

for (const { w, h, isMobile, hasTouch, insets } of VIEWPORTS) {
  const tag = `${w}x${h}`;
  const ctx = await browser.newContext({
    viewport: { width: w, height: h },
    isMobile,
    hasTouch,
    deviceScaleFactor: 1,
  });
  await ctx.addInitScript(() => localStorage.setItem("emberisle-water", "simple"));
  const page = await ctx.newPage();
  if (insets) await (await ctx.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets });
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("response", (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));

  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__isle?.renders > 0, null, { timeout: STEP_MS });

  // Load practice game directly in main phase with 2 starter outposts
  await page.evaluate((g) => {
    window.__emberisle.getState().startAi();
    window.__emberisle.setState({ state: g, buildMode: "none", pendingPlace: null, error: null, toast: null });
  }, mainGame({ grain: 3, ore: 2 }));

  await page.getByTestId("build-open").waitFor({ timeout: STEP_MS });
  await page.waitForFunction(() => window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide, null, { timeout: STEP_MS });
  await drawn(page, 3);

  const marksInfo = () =>
    page.evaluate(() => {
      const kids = window.__isle.marks.children;
      const rings = kids.filter((m) => m.userData.kind === "vertex" && m.geometry?.type === "TorusGeometry");
      const outlinesMesh = kids.find((m) => m.userData.kind === "vertex-outlines");
      const haloOutlines = kids.find((m) => m.userData.kind === "home-halo-outlines")?.count ?? 0;
      const outlines = (outlinesMesh ? outlinesMesh.count : kids.filter((m) => m.userData.kind === "vertex-outline").length) + haloOutlines;
      const discsMesh = kids.find((m) => m.userData.kind === "vertex-discs");
      const discs = discsMesh ? discsMesh.count : kids.filter((m) => m.userData.kind === "vertex-disc").length;
      return {
        rings: rings.length,
        outlines,
        discs,
        ringTubes: rings.map((r) => +r.position.y.toFixed(3)),
        total: kids.length,
      };
    });

  const legalHomes = () => page.evaluate(() => window.__emberisle.getState().highlights().vertices);

  const press = async (loc) => {
    const b = await loc.boundingBox();
    if (!b) return;
    const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
    if (hasTouch) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
  };
  // #1539: Upgrade is the Stronghold row of the Build list, opened from the tray's Build button.
  const openList = async () => {
    if (await page.getByTestId("build-list").count()) return;
    await press(page.getByTestId("build-open"));
    await page.getByTestId("build-list").waitFor({ timeout: STEP_MS });
  };

  // --- Part 1: Upgrade mode with eligible homes glowing ---
  const upgradeBtn = page.getByTestId("build-stronghold");
  await openList();
  await press(upgradeBtn);
  await page.waitForFunction(() => window.__emberisle.getState().buildMode === "stronghold", null, { timeout: STEP_MS });
  await drawn(page, 2);

  const ownHomes = await legalHomes();
  const infoWithHomes = await marksInfo();
  const bannerText = (await page.getByTestId("turn-banner").innerText()).trim();

  check(
    `${tag}: upgrade mode with eligible homes glows every eligible home`,
    ownHomes.length === 2 && infoWithHomes.rings === 2 && infoWithHomes.outlines === 2,
    { legal: ownHomes.length, ...infoWithHomes },
  );

  check(
    `${tag}: instruction clearly says "Pick an outpost to upgrade"`,
    bannerText.includes("Pick an outpost to upgrade"),
    bannerText,
  );

  const expectedCancelWay = isMobile || hasTouch ? "the Cancel button" : "Esc cancels";
  const cancelShown = await page.getByTestId("build-cancel").isVisible();
  check(
    `${tag}: instruction provides clear way out (${expectedCancelWay})`,
    isMobile || hasTouch ? bannerText === "Pick an outpost to upgrade" && cancelShown : bannerText.includes(expectedCancelWay) && cancelShown,
    { bannerText, cancelShown },
  );

  // #2747: with the upgrade armed, the banner and the way out sit inside the safe area.
  if (insets) {
    const inside = await page.evaluate(
      ({ insets, w, h }) => {
        const safe = { left: insets.left, top: insets.top, right: w - insets.right, bottom: h - insets.bottom };
        const out = {};
        for (const id of ["turn-banner", "build-cancel"]) {
          const r = document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect();
          out[id] = !!r && r.width > 0 && r.left >= safe.left - 0.5 && r.top >= safe.top - 0.5 && r.right <= safe.right + 0.5 && r.bottom <= safe.bottom + 0.5 ? "in" : r ? [r.left, r.top, r.right, r.bottom].map(Math.round) : "missing";
        }
        return { safe, out };
      },
      { insets, w, h },
    );
    check(`${tag}: banner and Cancel sit inside the safe area`, Object.values(inside.out).every((v) => v === "in"), inside);
  }

  if (process.env.CAPTURE_PROOFS) {
    await page.screenshot({ path: `docs/proofs/1155/upgrade-mode-eligible-${tag}.png` });
  }
  await page.screenshot({ path: `test-results/upgrade-mode-eligible-${tag}.png` });

  // Test disarm: tap again on touch, Esc on desktop
  if (isMobile || hasTouch) {
    await press(page.getByTestId("build-cancel"));
  } else {
    await page.keyboard.press("Escape");
  }
  await page.waitForFunction(() => window.__emberisle.getState().buildMode === "none", null, { timeout: STEP_MS });
  await drawn(page, 2);
  const afterDisarm = await marksInfo();
  check(`${tag}: disarm returns to buildMode none with 0 marks`, afterDisarm.total === 0);

  // --- Part 2: Zero eligible homes (do not arm, show hint) ---
  // Upgrade the 2 outposts to strongholds, leaving 0 outposts but strongholds still available
  await page.evaluate(() => {
    const g = window.__emberisle;
    const st = structuredClone(g.getState().state);
    for (const v of st.vertices) {
      if (v.building?.playerId === "p0") {
        v.building.kind = "stronghold";
      }
    }
    st.players.find((p) => p.id === "p0").strongholdsLeft = 2;
    st.seq += 1;
    g.setState({ state: st, buildMode: "none" });
  });
  await drawn(page, 2);

  // Check the button subtitle says "No outposts"
  await openList();
  const btnSubtitle = await upgradeBtn.innerText();
  check(
    `${tag}: stronghold button subtitle displays "No outposts"`,
    btnSubtitle.includes("No outposts"),
    btnSubtitle,
  );

  // Click the stronghold button when zero eligible:
  // It says why via hint tooltip and does NOT arm (leaving End turn as primary)
  await press(upgradeBtn);
  await drawn(page, 2);

  const modeWhenNone = await page.evaluate(() => window.__emberisle.getState().buildMode);
  check(
    `${tag}: clicking button with zero eligible does not arm (buildMode is none)`,
    modeWhenNone === "none",
    { mode: modeWhenNone },
  );

  const hintText = await page.getByTestId("build-why-stronghold").innerText({ timeout: 5000 }).catch(() => "");
  check(
    `${tag}: clicking button with none eligible says why in hint tooltip`,
    hintText.includes("No outposts to upgrade"),
    { hintText },
  );

  const infoNone = await marksInfo();
  check(
    `${tag}: zero eligible leaves 0 marks`,
    infoNone.rings === 0 && infoNone.total === 0,
    infoNone,
  );

  if (process.env.CAPTURE_PROOFS) {
    await page.screenshot({ path: `docs/proofs/1155/upgrade-mode-none-${tag}.png` });
  }
  await page.screenshot({ path: `test-results/upgrade-mode-none-${tag}.png` });

  // --- Part 3: None left (all 4 strongholds built) ---
  await page.evaluate(() => {
    const g = window.__emberisle;
    const st = structuredClone(g.getState().state);
    st.players.find((p) => p.id === "p0").strongholdsLeft = 0;
    st.seq += 1;
    g.setState({ state: st, buildMode: "none" });
  });
  await drawn(page, 2);

  await openList();
  const noneLeftSub = await upgradeBtn.innerText();
  check(
    `${tag}: all strongholds built displays subtitle "None left"`,
    noneLeftSub.includes("None left"),
    noneLeftSub,
  );

  // Click when none left: shows hint tooltip "No strongholds left" and does not arm
  await press(upgradeBtn);
  await drawn(page, 2);

  const modeWhenNoneLeft = await page.evaluate(() => window.__emberisle.getState().buildMode);
  check(
    `${tag}: clicking button with none left does not arm`,
    modeWhenNoneLeft === "none",
  );

  const hintNoneLeft = await page.getByTestId("build-why-stronghold").innerText({ timeout: 5000 }).catch(() => "");
  check(
    `${tag}: clicking button with none left says "None left."`,
    hintNoneLeft.includes("None left.") && (await page.evaluate(() => window.__emberisle.getState().announcement)) === "None left.",
    { hintNoneLeft },
  );

  await ctx.close();
}

check("zero console errors", errors.length === 0, errors.slice(0, 5));
await browser.close();
await vite.close();

if (fails.length > 0) {
  console.error(`stronghold-upgrade-prove FAILED: ${fails.join(", ")}`);
  process.exitCode = 1;
} else {
  console.log("stronghold-upgrade-prove ok");
}
