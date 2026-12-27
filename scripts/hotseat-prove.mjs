// #216: in hotseat, a 7 where a seat other than the roller owes a discard must show that seat's DiscardBar, and the
// discard must be attributed to that seat. Crafts p0 rolled a 7, p2 holds 9 cards, discardNeeded {p2: 4}; zero console errors.
// #390: a seat change must not carry the last seat's flash tint onto the new seat's tiles.
// #232: first, the Roll button carries all four seats through the roll-off for first place.
// #380: each turn change and each rule error reaches a live region (recorded by a MutationObserver, not polled).
// #410: with the bank out of ore, the fortune tray's ore chip is greyed out (aria-disabled, described) and it cannot be picked (#423).
// #430: while p2 owes that discard on p0's turn the banner reads "{p2} — discard 4", not "{p2}'s turn", and p0's turn after.
// #412: a pick the bank empties while the tray is open is dropped and Play waits; an empty bank turns Plenty off.
// #2395, #2396: at 200% text on an upright phone, the tray shows every button of the roll, a picked spot, the discard and the
// wayfarer's choice, and the newest event stays inside it. On a sideways phone the turn banner covers neither Cancel nor Place.
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";
import { rollOffOrderOk } from "./roll-off-oracle.mjs";

// CI renders the island with software GL, where one frame can take seconds; a step gets this long to show.
const STEP_MS = 15_000;

// #2589: the sizes the table is checked at: the desktop run first, then the phones the game supports, with each device's
// safe-area insets (the same list hud-safe-area-prove treats as supported).
const VIEWS = [
  { tag: "1280x720", width: 1280, height: 720 },
  { tag: "890x626", width: 890, height: 626, touch: true, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { tag: "626x890", width: 626, height: 890, touch: true, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { tag: "678x466", width: 678, height: 466, touch: true, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
  { tag: "466x678", width: 466, height: 678, touch: true, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
  { tag: "320x568", width: 320, height: 568, touch: true, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
  { tag: "568x320", width: 568, height: 320, touch: true, insets: { top: 0, right: 44, bottom: 0, left: 44 } },
];

const PORT = Number(process.env.VITE_PORT || 8096);
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();

const errors = [];
let code = 0;
const browser = await chromium.launch({
  paintBoard: false, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  for (const v of VIEWS) {
    const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, hasTouch: !!v.touch, isMobile: !!v.touch });
    const page = await ctx.newPage();
    // #2589: the safe-area insets of the device, applied the way win-sheet-prove does.
    if (v.insets) await (await ctx.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: v.insets });
    const at = v.tag === VIEWS[0].tag ? "" : `${v.tag}: `;
    page.on("console", (m) => m.type() === "error" && errors.push(at + m.text()));
    page.on("pageerror", (e) => errors.push(at + String(e)));
    page.on("response", (r) => r.status() >= 400 && errors.push(`${at}${r.status()} ${r.url()}`));
    console.log(`-- ${v.tag}`);
    try {
      await page.addInitScript(() => {
        window.__plays = [];
        // #1089: collect provenance without changing input, playback, timer arguments or proof waits.
        // Only the original Leave-sound failure emits these records.
        window.__leaveTrace = [];
        const note = (kind, record, at = performance.now()) => {
          record.kind = kind; record.at = at; window.__leaveTrace.push(record);
        };
        for (const kind of ["pointerdown", "pointerup", "click", "keydown", "keyup"]) {
          document.addEventListener(kind, (event) => {
            const button = event.target.closest?.("button");
            const input = { event: kind, eventAt: event.timeStamp, key: event.key, pointer: event.pointerType, trusted: event.isTrusted,
              target: event.target.tagName, button: button?.textContent?.trim(), label: button?.getAttribute("aria-label") };
            // One stack for the native Leave click; never allocate a stack per sound or timer.
            if (kind === "click" && input.button === "Leave table") input.stack = new Error().stack;
            note("input", input);
          }, { capture: true, passive: true });
        }
        const later = window.setTimeout;
        let pumpOrdinal = 0;
        window.__pendingPumps = 0;
        const pumps = new WeakMap();
        window.setTimeout = function (callback, ms, ...args) {
          // The served sound pump arms only one timer at a time. Reuse its wrapper across re-arms.
          if (typeof callback !== "function" || callback.name !== "pump") return later.call(this, callback, ms, ...args);
          let pump = pumps.get(callback);
          if (!pump) {
            pump = {};
            pump.fire = function (...firedArgs) {
              const { ordinal, ms, scheduled } = pump, now = performance.now();
              note("pump-fired", { ordinal, ms, scheduled, lateness: now - scheduled - ms }, now);
              // Keep an in-flight callback counted through any synchronous re-arm.
              try { return callback.apply(this, firedArgs); }
              finally { window.__pendingPumps--; }
            };
            pumps.set(callback, pump);
          }
          pump.ordinal = ++pumpOrdinal; pump.ms = ms; pump.scheduled = performance.now();
          note("pump-scheduled", { ordinal: pump.ordinal, ms, scheduled: pump.scheduled }, pump.scheduled);
          window.__pendingPumps++;
          try { return later.call(this, pump.fire, ms, ...args); }
          catch (failure) { window.__pendingPumps--; throw failure; }
        };
        const play = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = function () {
          // #814: the background music is music-prove's, not a table sound.
          if (this.src.endsWith("/old_tower_inn_loop.mp3")) return play.call(this);
          window.__plays.push(new URL(this.src).pathname);
          note("audio", { ordinal: window.__plays.length, path: window.__plays[window.__plays.length - 1] });
          return play.call(this);
        };
      });
      await page.goto(`http://127.0.0.1:${PORT}/`);
      // #380: log every new text of the polite turn region, and every node added to the alert region (a repeat of the same
      // error is a new node with the same text), so a message that flashes by is still seen.
      await page.evaluate(() => {
        window.__said = [];
        let lastTurn = "";
        new MutationObserver((records) => {
          const turn = document.querySelector('[aria-live="polite"][data-testid="announce-turn"]')?.textContent ?? "";
          if (turn && turn !== lastTurn) window.__said.push({ k: "turn", t: turn });
          lastTurn = turn;
          for (const r of records) {
            if (!r.target.closest?.('[role="alert"][data-testid="announce-error"]')) continue;
            for (const n of r.addedNodes) if (n.textContent) window.__said.push({ k: "alert", t: n.textContent });
          }
        }).observe(document.body, { subtree: true, childList: true, characterData: true });
      });
      await page.getByRole("button", { name: "Pass and play" }).click();
      await page.waitForFunction(() => window.__emberisle?.getState().state);

      // #232: the Roll button rolls off for whichever seat is current, until one seat places first.
      const rollBtn = page.getByRole("button", { name: "Roll", exact: true });
      const rollers = [];
      // #443: the seats' die tiles show only while the roll-off is live, so the set before the last roll is read on the way
      // through: every seat but the one still to roll shows 1-6.
      let offTiles = [];
      for (let i = 0; i < 40; i++) {
        const before = await page.evaluate(() => { const st = window.__emberisle.getState().state; return { phase: st.phase, current: st.current, seq: st.seq }; });
        if (before.phase !== "rollOff") break;
        const tiles = await page.locator('[data-testid="rolloff-die"]:visible').allTextContents();
        if (tiles.length) offTiles = tiles;
        await rollBtn.click({ timeout: STEP_MS });
        await page.waitForFunction((seq) => window.__emberisle.getState().state.seq > seq, before.seq, { timeout: STEP_MS });
        rollers.push(before.current);
      }
      const tilesAfter = await page.locator('[data-testid="rolloff-die"]:visible').count();
      const st = await page.evaluate(() => window.__emberisle.getState().state);
      const ok = rollOffOrderOk(st);
      const off = { ok, ids: st.players.map((p) => p.id), rolls: st.rollOff.rolls, line: st.log.findLast((l) => l.includes("places first, then")) };
      console.log(`roll-off by the Roll button: ${rollers.length} clicks (${rollers.join(" ")}), order ${off.ids.join(" ")} ok ${off.ok}, tiles [${offTiles.join(" ")}] then ${tilesAfter}, "${off.line}"`);
      if (!off.ok || rollers.length < 4 || offTiles.length !== 4 || offTiles.some((t) => !/^[1-6–]$/.test(t)) || offTiles.filter((t) => t === "–").length > 1 || tilesAfter !== 0) throw new Error(`roll-off: ${JSON.stringify({ off, rollers, offTiles, tilesAfter })}`);

      // #380: every roller's turn was announced, ending on the seat that places first; hotseat names every seat (no "Your").
      const said = (k) => page.evaluate((k) => window.__said.filter((s) => s.k === k).map((s) => s.t), k);
      const firstName = await page.evaluate(() => { const st = window.__emberisle.getState().state; return st.players.find((p) => p.id === st.current).name; });
      await page.waitForFunction((t) => window.__said.filter((s) => s.k === "turn").at(-1)?.t === t, `${firstName}'s turn.`, { timeout: STEP_MS });
      const turns = await said("turn");
      const rollerNames = await page.evaluate((ids) => ids.map((id) => window.__emberisle.getState().state.players.find((p) => p.id === id).name), rollers);
      console.log(`turn announcements: ${JSON.stringify(turns)}`);
      if (rollerNames.some((n) => !turns.includes(`${n}'s turn.`)) || turns.some((t) => t.startsWith("Your"))) throw new Error(`turn announcements: ${JSON.stringify({ turns, rollerNames })}`);

      // #380: an illegal move is read out through the one alert region, and retrying it is read out again.
      const refuse = () => page.evaluate(() => window.__emberisle.getState().dispatch({ type: "roll" }).error);
      const heard = (t) => page.evaluate((t) => window.__said.filter((s) => s.k === "alert" && s.t === t).length, t);
      const refused = await refuse();
      await page.waitForFunction((t) => window.__said.some((s) => s.k === "alert" && s.t === t), refused, { timeout: STEP_MS });
      if ((await refuse()) !== refused) throw new Error("the retry was refused differently");
      await page.waitForFunction((t) => window.__said.filter((s) => s.k === "alert" && s.t === t).length >= 2, refused, { timeout: STEP_MS })
        .catch(() => {});
      const times = await heard(refused);
      const alerts = await page.getByRole("alert").allTextContents();
      console.log(`rule error "${refused}" announced ${times}x for 2 tries; alert regions: ${JSON.stringify(alerts)}`);
      if (!refused || times !== 2 || alerts.length !== 1 || alerts[0] !== refused) throw new Error(`alert: ${JSON.stringify({ refused, times, alerts })}`);

      // #390: the seat that is current gains timber and flashes; the next seat then takes the hand. Once the new seat has
      // painted (two frames), no tile may still carry the old seat's tint or label.
      const flashSeat = await page.evaluate(() => {
        const g = window.__emberisle;
        const st = structuredClone(g.getState().state);
        const from = st.current;
        st.players.find((p) => p.id === from).resources.timber += 2;
        st.seq += 1;
        g.setState({ state: st });
        return from;
      });
      await page.locator('[data-testid="resource-flash"]').first().waitFor({ timeout: STEP_MS });
      const carried = await page.evaluate(async (from) => {
        const g = window.__emberisle;
        const st = structuredClone(g.getState().state);
        const to = st.players.find((p) => p.id !== from).id;
        st.current = to;
        st.seq += 1;
        g.setState({ state: st });
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const tinted = [...document.querySelectorAll('[data-testid^="resource-"]')]
          .filter((el) => el.dataset.testid !== "resource-flash" && /emerald|rose/.test(el.className)).length;
        return { to, tinted, labels: document.querySelectorAll('[data-testid="resource-flash"]').length };
      }, flashSeat);
      console.log(`seat change ${flashSeat} -> ${carried.to}: tinted tiles ${carried.tinted}, flash labels ${carried.labels}`);
      if (carried.tinted || carried.labels) throw new Error(`flash carried over to the next seat: ${JSON.stringify(carried)}`);

      await page.evaluate(() => {
        const g = window.__emberisle;
        const st = structuredClone(g.getState().state);
        st.current = "p0";
        st.phase = "discard";
        st.dice = [3, 4];
        for (const p of st.players) p.resources = { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0 };
        st.players.find((p) => p.id === "p0").resources.timber = 2;
        st.players.find((p) => p.id === "p2").resources = { timber: 3, clay: 2, wool: 2, grain: 1, ore: 1 };
        st.discardNeeded = { p2: 4 };
        st.seq += 1;
        g.setState({ state: st, pendingSteal: null, error: null });
      });

      const p2Name = await page.evaluate(() => window.__emberisle.getState().state.players.find((p) => p.id === "p2").name);
      const label = await page.getByText(`Discard 4: pick 4 more · ${p2Name}`).textContent({ timeout: STEP_MS });
      console.log("bar:", label);
      const bannerIs = (want) =>
        page.waitForFunction((t) => document.querySelector('[data-testid="turn-banner"]')?.textContent === t, want, { timeout: STEP_MS })
          .catch(async () => { throw new Error(`banner: want "${want}", got "${await page.getByTestId("turn-banner").textContent()}"`); });
      await bannerIs(`Discard 4: pick 4 more · ${p2Name}`);
      console.log(`banner while ${p2Name} discards on p0's turn: "${await page.getByTestId("turn-banner").textContent()}"`);

      // #1546, #1595: the discard is picked on the hand's five columns in the tray (a tap adds one); a fixed row of take-back
      // buttons under them reads "−N" for what goes ("−" for none) and takes one back.
      const pick = page.getByTestId("discard-pick");
      const KIND = { Wood: "timber", Brick: "clay", Wool: "wool", Grain: "grain", Stone: "ore" };
      const more = (name) => pick.getByTestId(`discard-${KIND[name]}`);
      const fewer = (kind) => pick.getByTestId(`discard-back-${kind}`);
      const picked = async (name) => (await fewer(KIND[name]).textContent()).replace("−", "").trim() || "0";
      // #255: the bar counts what is picked, clamps each count to what the seat holds, and keeps Discard off until the total is exact.
      const count = pick.getByTestId("discard-count");
      const submit = pick.getByRole("button", { name: /^Discard \d+$/ });
      const countState = async () => ({ text: (await count.textContent()).trim(), disabled: await submit.isDisabled() });
      const start = await countState();
      if (start.text !== "Pick 4 more" || !start.disabled) throw new Error(`empty bar: ${JSON.stringify(start)}`);
      for (let k = 0; k < 3; k++) await more("Wood").click();
      const part = await countState();
      if (part.text !== "Pick 1 more" || !part.disabled) throw new Error(`3 picked: ${JSON.stringify(part)}`);
      await more("Stone").click();
      await more("Stone").click({ force: true }); // holds 1: clamped
      const clamped = await picked("Stone");
      const over = await countState();
      if (clamped !== "1" || over.text !== "Ready" || over.disabled) throw new Error(`clamp/exact: ${clamped} ${JSON.stringify(over)}`);
      await more("Wood").click({ force: true }); // holds 3: clamped, total still 4
      const tooMany = await picked("Wood");
      if (tooMany !== "3") throw new Error(`timber not clamped: ${tooMany}`);
      await fewer("timber").click();
      const short = await countState();
      if (short.text !== "Pick 1 more" || !short.disabled) throw new Error(`short again: ${JSON.stringify(short)}`);
      console.log("discard count:", JSON.stringify({ start, part, clamped, over, short }));
      await fewer("timber").click();
      await fewer("timber").click();
      await fewer("ore").click();
      for (let k = 0; k < 3; k++) await more("Wood").click();
      await more("Brick").click();
      await submit.click();
      await page.waitForFunction(() => window.__emberisle.getState().state.phase === "robber", null, { timeout: STEP_MS });
      const after = await page.evaluate(() => {
        const st = window.__emberisle.getState().state;
        const p2 = st.players.find((p) => p.id === "p2");
        return { phase: st.phase, cards: Object.values(p2.resources).reduce((a, b) => a + b, 0), need: st.discardNeeded };
      });
      console.log("after discard:", JSON.stringify(after));
      const p0Name = await page.evaluate(() => window.__emberisle.getState().state.players.find((p) => p.id === "p0").name);
      await bannerIs("Move the wayfarer");
      console.log(`banner after the discard: "${await page.getByTestId("turn-banner").textContent()}"`);
      if (after.cards !== 5) throw new Error(`p2 should hold 5 cards, has ${after.cards}`);

      // Two seats owe a discard: the second bar must not inherit what the first typed.
      // Hotseat bars go in seat order, which the roll-off shuffles (#232): the earlier of p1 and p2 owes 4, the later 5.
      const [first, second] = await page.evaluate(() => {
        const g = window.__emberisle;
        const st = structuredClone(g.getState().state);
        const [x, y] = st.players.filter((p) => p.id === "p1" || p.id === "p2").map((p) => p.id);
        st.phase = "discard";
        st.players.find((p) => p.id === x).resources = { timber: 3, clay: 2, wool: 2, grain: 1, ore: 0 };
        st.players.find((p) => p.id === y).resources = { timber: 4, clay: 2, wool: 2, grain: 1, ore: 1 };
        st.discardNeeded = { [x]: 4, [y]: 5 };
        st.seq += 1;
        g.setState({ state: st, pendingSteal: null, error: null });
        return [x, y];
      });
      const name = (id) => page.evaluate((i) => window.__emberisle.getState().state.players.find((p) => p.id === i).name, id);
      await page.getByText(`Discard 4: pick 4 more · ${await name(first)}`).waitFor({ timeout: STEP_MS });
      for (let k = 0; k < 3; k++) await more("Wood").click();
      await more("Brick").click();
      await submit.click();
      await page.getByText(`Discard 5: pick 5 more · ${await name(second)}`).waitFor({ timeout: STEP_MS });
      const vals = await pick.locator('[data-testid^="discard-back-"]').evaluateAll((els) => els.map((e) => e.textContent.replace("−", "").trim() || "0"));
      console.log("second bar counts:", vals.join(","));
      if (vals.length !== 5 || vals.some((v) => v !== "0")) throw new Error(`second bar kept the first seat's numbers: ${vals}`);
      for (let k = 0; k < 4; k++) await more("Wood").click();
      await more("Brick").click();
      await submit.click();
      await page.waitForFunction(() => window.__emberisle.getState().state.phase === "robber", null, { timeout: STEP_MS });
      console.log("two seats: phase robber");

      // The roller owes the discard too: the turn banner and the discard bar both name the current seat,
      // so their React keys must differ (a shared "p0" key logged a console error, caught on CI).
      await page.evaluate(() => {
        const g = window.__emberisle;
        const st = structuredClone(g.getState().state);
        st.phase = "discard";
        st.players.find((p) => p.id === st.current).resources = { timber: 4, clay: 2, wool: 2, grain: 1, ore: 1 };
        st.discardNeeded = { [st.current]: 5 };
        st.seq += 1;
        g.setState({ state: st, pendingSteal: null, error: null });
      });
      const curName = await page.evaluate(() => { const st = window.__emberisle.getState().state; return st.players.find((p) => p.id === st.current).name; });
      await page.getByText(`Discard 5: pick 5 more · ${curName}`).waitFor({ timeout: STEP_MS });
      await page.waitForTimeout(300);
      console.log("roller discards: bar and banner side by side");

      // #410: the bank has no ore; the seat holds a plenty from an earlier turn.
      await page.evaluate(() => {
        const g = window.__emberisle;
        const st = structuredClone(g.getState().state);
        const me = st.players.find((p) => p.id === st.current);
        st.phase = "main";
        st.discardNeeded = {};
        st.playedCard = false;
        me.resources = { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0 };
        me.hidden.plenty = 1;
        me.boughtThisTurn.plenty = 0;
        st.players.find((p) => p.id !== st.current).resources.ore += st.bank.ore;
        st.bank.ore = 0;
        st.seq += 1;
        g.setState({ state: st, pendingSteal: null, error: null });
      });
      // #423: the plenty is played from the fortune tray; the ore chip is greyed out (aria-disabled, described) and neither a tap nor
      // the keyboard picks it. Grain twice pays two grain.
      const tray = page.getByTestId("fortune-tray");
      const openTray = async () => {
        await page.getByTestId("fortunes-button").click({ timeout: STEP_MS });
        await tray.waitFor({ timeout: STEP_MS });
      };
      const picks = () => page.getByTestId("plenty-picks").textContent();
      await openTray();
      const greyed = await page.locator('[data-testid^="plenty-chip-"]').evaluateAll((els) => els.map((b) => ({
        r: b.dataset.testid.slice("plenty-chip-".length), disabled: b.getAttribute("aria-disabled"), why: b.getAttribute("aria-description") })));
      console.log("plenty with no ore in the bank:", JSON.stringify(greyed));
      if (greyed.length !== 5 || greyed.some((g) => g.r === "ore" ? g.disabled !== "true" || g.why !== "The bank has no stone." : g.disabled || g.why)) {
        throw new Error(`ore not greyed out: ${JSON.stringify(greyed)}`);
      }
      await page.getByTestId("plenty-chip-ore").focus();
      await page.keyboard.press("Enter");
      await page.getByTestId("plenty-chip-ore").click({ force: true });
      if ((await picks()) !== "Tap two goods") throw new Error(`ore was picked from an empty bank: ${await picks()}`);
      await page.getByTestId("plenty-chip-grain").click();
      await page.getByTestId("plenty-chip-grain").click();
      if ((await picks()) !== "Wheat ×2") throw new Error(`two grain picks read ${await picks()}`);
      await page.getByTestId("fortune-play-plenty").click();
      await page.waitForFunction(() => window.__emberisle.getState().state.playedCard, null, { timeout: STEP_MS });
      await tray.waitFor({ state: "detached", timeout: STEP_MS });
      const paid = await page.evaluate(() => { const st = window.__emberisle.getState().state; const me = st.players.find((p) => p.id === st.current); return { res: me.resources, plenty: me.hidden.plenty, ore: st.bank.ore }; });
      console.log("plenty paid, the tray closed:", JSON.stringify(paid));
      if (paid.plenty !== 0 || paid.res.ore !== 0 || paid.ore !== 0 || paid.res.grain !== 2 || Object.values(paid.res).reduce((a, b) => a + b, 0) !== 2) throw new Error(`plenty paid wrong: ${JSON.stringify(paid)}`);

      // #412: timber is picked twice and the bank runs out of timber with the tray open: the picks are dropped and Play waits; clay
      // twice then pays. Then with the bank empty of everything, Plenty is off and says why.
      const plentyAgain = (bank) => page.evaluate((bank) => {
        const g = window.__emberisle;
        const st = structuredClone(g.getState().state);
        const me = st.players.find((p) => p.id === st.current);
        st.playedCard = false;
        me.resources = { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0 };
        me.hidden.plenty = 1;
        Object.assign(st.bank, bank);
        st.seq += 1;
        g.setState({ state: st, error: null });
      }, bank);
      await plentyAgain({ timber: 5, clay: 5, wool: 5, grain: 5, ore: 5 });
      await openTray();
      await page.getByTestId("plenty-chip-timber").click();
      await page.getByTestId("plenty-chip-timber").click();
      if ((await picks()) !== "Wood ×2") throw new Error(`two timber picks read ${await picks()}`);
      await plentyAgain({ timber: 0 });
      await page.waitForFunction(() => document.querySelector('[data-testid="plenty-picks"]')?.textContent === "Tap two goods", null, { timeout: STEP_MS })
        .catch(async () => { throw new Error(`picks did not leave the emptied timber: ${await picks()}`); });
      const waits = await page.getByTestId("fortune-play-plenty").getAttribute("aria-disabled");
      await page.getByTestId("plenty-chip-clay").click();
      await page.getByTestId("plenty-chip-clay").click();
      await page.getByTestId("fortune-play-plenty").click();
      await page.waitForFunction(() => window.__emberisle.getState().state.playedCard, null, { timeout: STEP_MS });
      const drained = await page.evaluate(() => { const st = window.__emberisle.getState().state; return st.players.find((p) => p.id === st.current).resources; });
      console.log(`timber emptied with the tray open: picks dropped (Play waited: ${waits}), clay ×2 paid`, JSON.stringify(drained));
      if (waits !== "true" || drained.clay !== 2 || drained.timber !== 0) throw new Error(`drained plenty paid wrong: ${JSON.stringify(drained)}`);
      await plentyAgain({ timber: 0, clay: 0, wool: 0, grain: 0, ore: 0 });
      await openTray();
      await page.getByText("The bank is empty").waitFor({ timeout: STEP_MS });
      const plentyOff = await page.getByTestId("fortune-play-plenty").getAttribute("aria-disabled");
      console.log(`bank empty of everything: Plenty aria-disabled ${plentyOff}, reason shown`);
      if (plentyOff !== "true") throw new Error("Plenty is playable with an empty bank");
      await page.keyboard.press("Escape");
      await tray.waitFor({ state: "detached", timeout: STEP_MS });

      // #425: Leave plays click_001 once. #1449: hotseat asks first, so the Leave table row and the question's Leave each
      // play click_001 once, and nothing else plays on the way to the title.
      // #442: Leave table is a row of the table menu; the menu's own open click is not counted.
      await page.getByRole("button", { name: "Table menu" }).click();
      // Clips start 150 ms apart (#609): let the tray's Escape and the menu's open click start before counting.
      // The predicate must return a boolean, not a Promise: Playwright resolves a Promise-returning predicate once, even with false (#1071).
      await page.waitForFunction((quietMs) => {
        const n = window.__plays.length, now = performance.now();
        if (window.__quietN !== n) { window.__quietN = n; window.__quietAt = now; }
        return window.__pendingPumps === 0 && now - window.__quietAt >= quietMs;
      }, 400, { timeout: 4000 });
      const scheduledPumps = await page.evaluate(() => window.__leaveTrace.filter(entry => entry.kind === "pump-scheduled").length);
      console.log("Sound pumps scheduled before Leave", scheduledPumps);
      if (scheduledPumps < 1) throw new Error("No sound pump was scheduled before Leave");
      const playsBeforeLeave = await page.evaluate(() => window.__plays.length);
      await page.getByRole("button", { name: "Leave table" }).click();
      await page.getByTestId("leave-confirm").getByRole("button", { name: "Leave", exact: true }).click();
      await page.waitForFunction(() => !window.__emberisle.getState().state, null, { timeout: STEP_MS });
      // Each click is paced 150 ms behind whatever queued before it (#609), so give both a moment to start before counting.
      await page.waitForFunction((n) => window.__plays.length > n + 1, playsBeforeLeave, { timeout: 2000 }).catch(() => {});
      const leavePlays = await page.evaluate((n) => window.__plays.slice(n), playsBeforeLeave);
      console.log("Leave played", JSON.stringify(leavePlays));
      try {
        if (leavePlays.join() !== "/audio/click_001.wav,/audio/click_001.wav") throw new Error(`Leave table and Leave played ${JSON.stringify(leavePlays)}, not click_001.wav once each`);
        // A third clip would start 150 ms behind the second (sound.ts GAP_MS), after the list above was read: wait for 400 ms of quiet.
        await page.waitForFunction((quietMs) => {
          const n = window.__plays.length, now = performance.now();
          if (window.__quietN !== n) { window.__quietN = n; window.__quietAt = now; }
          return window.__pendingPumps === 0 && now - window.__quietAt >= quietMs;
        }, 400, { timeout: 4000 });
        const allLeavePlays = await page.evaluate((n) => window.__plays.slice(n), playsBeforeLeave);
        if (allLeavePlays.length !== 2) throw new Error(`Leave table and Leave went on to play ${JSON.stringify(allLeavePlays)}, not two clips`);
      } catch (failure) {
        try {
          const diagnostic = await page.evaluate(({ baseline, observed }) => ({
            origin: performance.timeOrigin, at: performance.now(), baseline, observed,
            quiet: { count: window.__quietN, at: window.__quietAt },
            plays: window.__plays, trace: window.__leaveTrace,
          }), { baseline: playsBeforeLeave, observed: leavePlays });
          mkdirSync("test-results", { recursive: true });
          writeFileSync("test-results/hotseat-leave-diagnostic.json", JSON.stringify(diagnostic, null, 2));
          // Full history is in the uploaded artifact; keep the last 80 records readable in the job log.
          console.error("hotseat-leave-diagnostic", JSON.stringify({ ...diagnostic, trace: diagnostic.trace.slice(-80) }));
        } catch (diagnosticError) { console.error("hotseat-leave-diagnostic capture failed", diagnosticError); }
        throw failure;
      }
    } catch (e) {
      console.error(`hotseat-prove failed at ${v.tag}:`, e);
      code = 1;
    }
    await ctx.close();
  }

  // #2395, #2396: at 200% text on an upright phone, the tray shows each of its buttons whole, without a scroll: the roll after
  // the device is passed, a picked spot (Cancel and Place), the discard and the wayfarer's choice of three seats.
  for (const [width, height] of [[320, 568], [375, 667]]) {
    const tag = `${width}x${height} at 200% text`;
    const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    page.on("console", (m) => m.type() === "error" && errors.push(`${tag}: ${m.text()}`));
    page.on("pageerror", (e) => errors.push(`${tag}: ${e}`));
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.evaluate(() => (document.documentElement.style.fontSize = "32px"));
    await page.getByRole("button", { name: "Pass and play" }).click();
    await page.waitForFunction(() => window.__emberisle?.getState().state);
    const said = new Set();
    const whole = async (moment, count) => {
      const buttons = page.locator(".hud-stack :is(.hud-actions, .hud-roll, .discard-pick, .take-row) button");
      await buttons.nth(count - 1).waitFor({ timeout: STEP_MS });
      const cut = await buttons.evaluateAll((els) =>
        els.filter((el) => {
          el.closest(".hud-stack").scrollTop = 0;
          const b = el.getBoundingClientRect();
          const tray = el.closest(".hud-stack").getBoundingClientRect();
          return b.top < tray.top - 1 || b.bottom > tray.bottom + 1 || b.bottom > innerHeight + 1;
        }).map((el) => el.getAttribute("aria-label") || el.textContent.trim()));
      if (cut.length || !said.has(moment)) console.log(`${tag}: ${moment}: ${await buttons.count()} buttons, cut off: ${JSON.stringify(cut)}`);
      said.add(moment);
      // Beside a status that fills the row the line has no width and nothing to run past the tray.
      const past = await page.evaluate(() => {
        const line = document.querySelector('[data-testid="log-line"]').getBoundingClientRect();
        return line.width < 1 ? 0 : Math.round(line.right - document.querySelector(".tray-top").getBoundingClientRect().right);
      });
      if (past > 1) throw new Error(`${tag}: ${moment}: the newest event runs ${past} px past the tray's top line`);
      if (cut.length) throw new Error(`${tag}: ${moment}: cut off in the tray: ${cut.join(", ")}`);
    };
    const set = (fn, arg) => page.evaluate(([fn, arg]) => {
      const g = window.__emberisle;
      const st = structuredClone(g.getState().state);
      (0, eval)(`(${fn})`)(st, arg);
      st.seq += 1;
      g.setState({ state: st, pendingSteal: null, error: null });
    }, [String(fn), arg]);
    try {
      for (;;) {
        const s = await page.evaluate(() => { const st = window.__emberisle.getState().state; return { phase: st.phase, seq: st.seq }; });
        if (s.phase === "roll") break;
        if (s.phase === "setupSettle") {
          await page.evaluate(() => { const g = window.__emberisle.getState(); g.setPendingPlace({ kind: "vertex", id: g.highlights().vertices[0] }); });
          await whole("a picked outpost", 2);
          await page.evaluate(() => window.__emberisle.getState().confirmPlace());
        } else {
          await page.evaluate(() => {
            const g = window.__emberisle.getState();
            if (g.state.phase === "setupRoad") g.pickEdge(g.highlights().edges[0]);
            else g.dispatch({ type: "roll" });
          });
        }
        await page.waitForFunction((seq) => window.__emberisle.getState().state.seq > seq, s.seq, { timeout: STEP_MS });
      }
      await set((st) => { for (const p of st.players) p.resources = { timber: 2, clay: 2, wool: 2, grain: 2, ore: 1 }; });
      await whole("the roll", 1);
      await set((st) => { st.phase = "discard"; st.dice = [3, 4]; st.discardNeeded = { [st.current]: 4 }; });
      await whole("discard", 11);
      // Each other seat gets an outpost on one hex, and no other corner of it is taken; then the wayfarer moves there.
      await set((st) => {
        st.phase = "robber";
        st.discardNeeded = {};
        const corners = (h) => st.vertices.filter((v) => v.hexes.includes(h.id));
        const hex = st.hexes.find((h) => h.id !== st.robberHex);
        for (const v of corners(hex)) v.building = null;
        st.players.filter((p) => p.id !== st.current).forEach((p, i) => (corners(hex)[i * 2].building = { kind: "outpost", playerId: p.id }));
        window.__hex = hex.id;
      });
      await page.evaluate(() => window.__emberisle.getState().pickHex(window.__hex));
      await whole("steal", 3);
    } catch (e) {
      console.error(`hotseat-prove failed:`, e);
      code = 1;
    }
    await ctx.close();
  }

  // #2395: at 200% text on a sideways phone the column's empty middle is too short for the banner's four lines, so the banner
  // sits beside the column. In the middle it ran over Cancel and Place. At 150% it still fits in the column.
  for (const [width, height, text, inColumn] of [[667, 375, 200, false], [852, 393, 200, false], [667, 375, 150, true]]) {
    const tag = `${width}x${height} at ${text}% text`;
    const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    page.on("console", (m) => m.type() === "error" && errors.push(`${tag}: ${m.text()}`));
    page.on("pageerror", (e) => errors.push(`${tag}: ${e}`));
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.evaluate((t) => (document.documentElement.style.fontSize = `${(16 * t) / 100}px`), text);
    await page.getByRole("button", { name: "Pass and play" }).click();
    await page.waitForFunction(() => window.__emberisle?.getState().state);
    try {
      for (;;) {
        const s = await page.evaluate(() => { const st = window.__emberisle.getState().state; return { phase: st.phase, seq: st.seq }; });
        if (s.phase !== "rollOff") break;
        await page.evaluate(() => window.__emberisle.getState().dispatch({ type: "roll" }));
        await page.waitForFunction((seq) => window.__emberisle.getState().state.seq > seq, s.seq, { timeout: STEP_MS });
      }
      // The roll-off's own banner times out first; this one has no timer, so it stays while it is measured.
      await page.waitForFunction(() => !window.__emberisle.getState().banner, null, { timeout: STEP_MS });
      await page.evaluate(() => {
        const g = window.__emberisle;
        g.getState().setPendingPlace({ kind: "vertex", id: g.getState().highlights().vertices[0] });
        g.setState({ banner: "Seat 4 rolls a 3. · Ember places first, then Seat 4, Seat 2, and Seat 3." });
      });
      await page.getByTestId("banner").waitFor({ timeout: STEP_MS });
      await page.getByTestId("place-chip").waitFor({ timeout: STEP_MS });
      const { under, column } = await page.evaluate(() => {
        const b = document.querySelector('[data-testid="banner"]').getBoundingClientRect();
        const g = document.querySelector(".hud-gap-box").getBoundingClientRect();
        const under = ["place-cancel", "place-chip"].filter((id) => {
          const r = document.querySelector(`[data-testid="${id}"]`).getBoundingClientRect();
          return Math.min(b.right, r.right) - Math.max(b.left, r.left) > 1 && Math.min(b.bottom, r.bottom) - Math.max(b.top, r.top) > 1;
        });
        return { under, column: b.left >= g.left - 1 && b.right <= g.right + 1 };
      });
      console.log(`${tag}: a picked outpost under the banner: ${JSON.stringify(under)}, banner in the column: ${column}`);
      if (under.length) throw new Error(`${tag}: the banner covers ${under.join(", ")}`);
      if (column !== inColumn) throw new Error(`${tag}: the banner is ${column ? "in" : "beside"} the column`);
    } catch (e) {
      console.error(`hotseat-prove failed:`, e);
      code = 1;
    }
    await ctx.close();
  }
} catch (e) {
  console.error("hotseat-prove failed:", e);
  code = 1;
}
if (errors.length) {
  console.error("console errors:", errors);
  code = 1;
}
await browser.close();
await vite.close();
console.log(code ? "hotseat-prove: FAIL" : "hotseat-prove: ok");
process.exit(code);
