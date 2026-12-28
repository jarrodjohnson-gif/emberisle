// #3317: what the older proofs let through in the Table menu (TableMenu.tsx, TableMenuPanel.tsx), the game log (GameLog.tsx,
// log-turns.ts), the discard picker (DiscardBar.tsx) and the first-game tips (FirstGameCoach.tsx). Faults were planted in each file,
// and each check here fails on at least one that no other proof noticed. It checks what the parts do, not how they look.
// The table is a practice one whose bots stand still; its states are set through the store, and "online" is a store with a fake socket.
// Every failure is listed before the run fails. ONLY=menu,sound,load,log,turns,discard,tips,phone runs some of the parts.
// Run: npm run menu-log-gaps-prove
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";
import { turnsOf } from "../src/components/game/log-turns.ts";

const STEP_MS = 8000;
const only = process.env.ONLY?.split(",");
const vite = await createServer({ server: { host: "127.0.0.1", port: Number(process.env.VITE_PORT) || 0 }, logLevel: "error" });
await vite.listen();
const URL = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
let failed = 0;
let checks = 0;
const check = (ok, what, detail) => {
  checks++;
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
};
const same = (got, want, what) => check(JSON.stringify(got) === JSON.stringify(want), what, { got, want });

async function open({ width = 900, height = 700, block, touch = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
  const page = await ctx.newPage();
  page.setDefaultTimeout(STEP_MS);
  page.on("pageerror", (e) => check(false, "no page errors", String(e)));
  await page.addInitScript(() => {
    localStorage.setItem("emberisle-first-game-coach", '"done"');
    // What was copied, and which sounds started. A copy is refused while __refuse is set.
    window.__copied = [];
    window.__heard = [];
    const writeText = (text) => (window.__refuse ? Promise.reject(new Error("refused")) : (window.__copied.push(text), Promise.resolve()));
    Object.defineProperty(navigator, "clipboard", { value: { writeText } });
    HTMLMediaElement.prototype.play = function () {
      // The music and the sea are tracks, not answers to a press.
      if (this.src.endsWith(".wav")) window.__heard.push(this.src.split("/").pop());
      return Promise.resolve();
    };
  });
  if (block) await page.route(block, (r) => r.abort());
  await page.goto(URL);
  await page.waitForFunction(() => window.__emberisle && window.__isle?.renderer);
  await page.evaluate(() => {
    // No check looks at the island, and drawing it in software takes most of the time.
    window.__isle.renderer.render = () => {};
    window.__emberisle.setState({ runBots: () => {} });
    window.__emberisle.getState().startAi();
    window.__emberisle.setState({ banner: null });
    // A key the table behind a sheet hears.
    window.__escapes = 0;
    window.addEventListener("keydown", (e) => e.key === "Escape" && window.__escapes++);
  });
  const menu = page.getByRole("dialog", { name: "Table menu", exact: true });
  const button = page.getByRole("button", { name: "Table menu", exact: true });
  await button.waitFor();
  const set = async (patch) => {
    await page.evaluate((patch) => window.__emberisle.setState(patch), patch);
    await frames();
  };
  const frames = (n = 2) => page.evaluate(async (n) => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)); }, n);
  // The back sound, which may wait its turn behind the press before it.
  const heardBack = () => page.waitForFunction(() => window.__heard.includes("back_001.wav"), null, { timeout: 2000 }).then(() => true, () => false);
  const focus = () => page.evaluate(() => { const el = document.activeElement; return el?.getAttribute("aria-label") ?? el?.textContent.trim() ?? null; });
  const online = (patch = {}) =>
    page.evaluate((patch) => window.__emberisle.setState({ mode: "online", code: "K7QP", watching: 0, spectator: false, net: { act: () => true, close: () => {} }, ...patch }), patch);
  // The menu open on its rows, whatever the check before left behind.
  const rows = async () => {
    for (let i = 0; i < 3 && (await page.locator("#table-menu, [data-testid=game-log]").count()); i++) {
      await page.keyboard.press("Escape");
      await frames();
    }
    if (await page.locator("#table-menu").count()) await button.click();
    await button.click();
    await menu.getByRole("button", { name: "How to play" }).waitFor();
  };
  const row = (name) => menu.getByRole("button", { name, exact: true });
  const count = (testid) => page.getByTestId(testid).count();
  return { ctx, page, menu, button, set, frames, focus, heardBack, online, rows, row, count };
}
// One part: a step that throws is a failure, and the next part still runs.
async function part(name, options, run) {
  if (only && !only.includes(name)) return;
  console.log(`-- ${name}`);
  const t = await open(options);
  // One piece of a part: what goes wrong in it is a failure, and the piece after it still runs.
  t.piece = async (what, fn) => {
    try { await fn(); } catch (e) { check(false, what, String(e).split("\n")[0]); }
  };
  await t.piece(name, () => run(t));
  await t.ctx.close();
}
const gone = (locator) => locator.waitFor({ state: "detached" });
const comes = (locator, what) => locator.waitFor().then(() => check(true, what), () => check(false, what, "it never came"));
const goes = (locator, what) => gone(locator).then(() => check(true, what), () => check(false, what, "it never went"));

await part("menu", {}, async ({ page, menu, button, set, frames, focus, heardBack, online, rows, row, count, piece }) => {
  const asking = page.getByTestId("leave-confirm");
  const game = await page.evaluate(() => structuredClone(window.__emberisle.getState().state));

  await piece("opening and closing", async () => {
    await rows();
    check((await menu.textContent()).startsWith("Turn 1"), "before the first turn the menu says Turn 1", await menu.locator("p").first().textContent());
    same(await count("watching-count"), 0, "with nobody watching there is no watcher count");
    await button.click();
    await frames();
    same(await page.locator("#table-menu").count(), 0, "pressing the button again closes the menu");
    await rows();
    await page.evaluate(() => { window.__escapes = 0; window.__heard.length = 0; });
    await page.keyboard.press("Escape");
    await gone(menu);
    same(await page.evaluate(() => window.__escapes), 0, "the Escape that closes the menu does not reach the table behind it");
    check(await heardBack(), "the Escape that closes the menu makes the back sound");
    await page.keyboard.press("Escape");
    same(await page.evaluate(() => window.__escapes), 1, "with the menu closed, the table hears Escape again");
    await rows();
    await page.keyboard.press("Shift+Tab");
    await frames();
    same([await page.locator("#table-menu").count(), await focus()], [1, "Table menu"], "Shift+Tab from the first row lands on the menu button, with the menu open");
    await row("Leave table").focus();
    await page.keyboard.press("Tab");
    await frames();
    const at = await focus();
    check((await page.locator("#table-menu").count()) === 0 && at !== "Table menu", "Tab past the last row closes the menu and goes on", at);
  });

  await piece("the rows", async () => {
    for (const [name, title] of [["How to play", "How to play"], ["Costs", "Costs"]]) {
      await rows();
      await row(name).click();
      const sheet = page.getByRole("dialog", { name: title });
      await sheet.waitFor();
      same(await page.locator("#table-menu").count(), 0, `${name} closes the menu`);
      await sheet.getByRole("button", { name: "Close" }).first().click();
      await gone(sheet);
      same(await focus(), "Table menu", `closing ${name} gives the focus back to the menu button`);
    }
    await rows();
    same(await count("side-toggle"), 0, "a wide screen has no Side row");
    // #3491: with no saved water, the graphics check waits while the menu is open, so the Water row can't change under a tap.
    const check = (on) => page.evaluate(async (on) => {
      const isle = window.__isle;
      if (on) Object.assign(isle, { choice: null, probed: null, probe: { stage: "simple", frames: 0, ms: 0 } }), isle.applyWater();
      const from = isle.renders;
      for (let i = 0; i < 400 && isle.probe && (isle.renders - from < 30 || performance.now() - isle.lastPointer < 1500); i++) isle.wake(), await new Promise((r) => setTimeout(r, 20));
      return { frames: isle.probe?.frames ?? "done", drawn: isle.renders - from >= 5 };
    }, on);
    same(await check(true), { frames: 0, drawn: true }, "the graphics check waits while the Table menu is open");
    await page.keyboard.press("Escape");
    await gone(menu);
    const after = await check(false);
    same(after.frames !== 0, true, "the graphics check goes on once the menu is closed");
    await rows();
    // Each look row shows its picked choice and says both (#3491), and a press swaps them. A saved Crystal comes first: with none, the
    // graphics check may still be choosing the water, and could swap the row under the press.
    await page.evaluate(() => window.__emberisle.getState().setWaterChoice("crystal"));
    await page.waitForFunction(() => window.__emberisle.getState().water?.source === "saved");
    for (const [id, title, a, b] of [["water", "Water", "Crystal", "Simple"], ["view", "View", "Diorama", "Overhead"], ["board", "Board", "Jelly", "Classic"]]) {
      const group = page.getByTestId(`${id}-toggle`);
      const row = group.getByRole("button");
      const shown = async () => [(await row.allTextContents()).map((t) => t.trim()), await row.evaluateAll((all) => all.map((el) => el.getAttribute("aria-label")))];
      // Each row starts on its first choice, which is checked before any press.
      for (const [step, [pick, other]] of [[a, b], [b, a], [a, b]].entries()) {
        if (step > 0) {
          await group.getByRole("button", { name: `${title}: ${other}. Switch to ${pick}.`, exact: true }).click();
          await frames();
        }
        same(await shown(), [[`${title} ${pick}`], [`${title}: ${pick}. Switch to ${other}.`]], `${id}: ${pick} is the one shown and said`);
      }
    }
    await page.evaluate(() => window.__emberisle.setState({ boardFail: { text: "Jelly did not load.", retry: () => (window.__retried = true) } }));
    await frames();
    same(await menu.getByRole("alert").allTextContents(), ["Jelly did not load."], "a board look that failed to load says so once");
    await menu.getByRole("button", { name: "Retry" }).click();
    same(await page.evaluate(() => window.__retried), true, "Retry asks for the board look again");
    await page.evaluate(() => window.__emberisle.setState({ boardFail: null }));
  });

  await piece("copying", async () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`);
    await set({ gameLog: lines.map((text) => ({ at: 0, text })) });
    await rows();
    same([await row("Copy log").count(), await menu.getByRole("button", { name: /^Copy code/ }).count()], [0, 0], "off line there is nothing to copy");
    await online({ code: null });
    await frames();
    same(await menu.getByRole("button", { name: /^Copy code/ }).count(), 0, "with no table code there is no Copy code");
    await online({ watching: 1 });
    await frames();
    same(await page.getByTestId("watching-count").getAttribute("aria-label"), "1 watching", "one watcher is counted, and read aloud");
    const copies = async () => (await menu.getByRole("button", { name: /^(Copy|Copied)/ }).allTextContents()).map((t) => t.trim());
    await row("Copy code K7QP").click();
    await row("Copied").first().waitFor();
    same(await copies(), ["Copied", "Copy log"], "copying the code says so on its own row only");
    await page.waitForFunction(() => ![...document.querySelectorAll("#table-menu button")].some((b) => b.textContent.trim() === "Copied"));
    await row("Copy log").click();
    await row("Copied").first().waitFor();
    same(await copies(), ["Copy code K7QP", "Copied"], "copying the log says so on its own row only");
    same(await page.evaluate(() => window.__copied), ["K7QP", lines.join("\n")], "the code, then every line of the log, are what was copied");
    await page.evaluate(() => (window.__refuse = true));
    const field = page.getByTestId("copy-fallback");
    for (const [name, label, text] of [["Copy code K7QP", "Table code", "K7QP"], ["Copy log", "Game log", lines.join("\n")]]) {
      await rows();
      await row(name).click();
      await field.waitFor();
      same([await field.getAttribute("aria-label"), await field.inputValue()], [label, text], `a refused ${name} leaves the ${label} in a field to copy by hand`);
      same(await copies(), ["Copy code K7QP", "Copy log"], `a refused ${name} does not say Copied`);
    }
    // Each way out of the rows drops the field: a tap on the button or outside, the Sound row and the chat's link to Sound.
    for (const [way, act] of [
      ["the menu button", async () => { await button.click(); await button.click(); }],
      ["a press outside", async () => { await page.mouse.click(300, 350); await gone(menu); await button.click(); }],
      ["the Sound row", async () => { await page.getByTestId("sound-entry").click(); await page.getByRole("button", { name: "Back to Table menu" }).click(); }],
      ["the chat's link to Sound", async () => { await page.evaluate(() => window.dispatchEvent(new Event("emberisle:open-sound"))); await page.getByRole("button", { name: "Back to Table menu" }).click(); }],
    ]) {
      await rows();
      await row("Copy code K7QP").click();
      await field.waitFor();
      await act();
      await row("How to play").waitFor();
      same(await field.count(), 0, `${way} forgets the field to copy by hand`);
    }
    await page.evaluate(() => (window.__refuse = false));
  });

  await piece("the version line", async () => {
    await online({ serverSha: null });
    await rows();
    const line = async (serverSha) => { await set({ serverSha }); return (await page.getByTestId("build-version").textContent()).split(" · ").slice(1, -1); };
    same(await line(null), ["server unknown"], "a host that has not said its build reads unknown");
    const sha = (await page.getByTestId("build-version").textContent()).trim().split(" ")[1];
    if (sha === "dev") same(await line("abcdef1"), ["server abcdef1"], "a dev build is not compared with the host's");
    else {
      same(await line("abcdef1"), ["server abcdef1", "different builds"], "a host on another build is told");
      same(await line(sha), [`server ${sha}`], "a host on the same build is not called different");
    }
  });

  await piece("leaving", async () => {
    const ask = async () => { await rows(); await row("Leave table").click(); await asking.waitFor(); };
    await online();
    await ask();
    same(await focus(), "Stay", "the question starts on Stay");
    await page.keyboard.press("Escape");
    await gone(asking);
    same([await menu.count(), await focus()], [1, "Leave table"], "Escape on the question goes back to Leave table, with the menu open");
    // Closed with the question up, the menu opens on its rows.
    await ask();
    await button.click();
    await gone(menu);
    await button.click();
    await frames();
    same(await asking.count(), 0, "the menu button forgets the question");
    await ask();
    await page.mouse.click(300, 350);
    await gone(menu);
    await button.click();
    await frames();
    same(await asking.count(), 0, "a press outside forgets the question");
    // The first question's 5 s must not cut the second one short.
    await ask();
    await page.waitForTimeout(3000);
    same(await asking.count(), 1, "the question is still there after 3 s");
    await asking.getByRole("button", { name: "Stay" }).click();
    await row("Leave table").click();
    await page.waitForTimeout(3000);
    same(await asking.count(), 1, "asked again, the question has its own 5 s");
    await asking.waitFor({ state: "detached", timeout: 4000 }).catch(() => {});
    same(await asking.count(), 0, "left alone, the question folds away");
    const over = { ...game, phase: "over", winner: game.players[0].id };
    // Nothing is asked of a watcher, or once the game is over: Leave goes straight to the title.
    for (const [who, patch] of [["a watcher", { spectator: true, state: game }], ["a finished game", { state: over }]]) {
      await page.evaluate((s) => window.__emberisle.setState({ screen: "play", localId: s.players[0].id, state: s }), patch.state);
      await online(patch);
      await page.getByTestId("win-look").click({ timeout: 3000 }).catch(() => {});
      await rows();
      await row("Leave table").click();
      await frames();
      same([await asking.count(), await page.evaluate(() => window.__emberisle.getState().screen)], [0, "title"], `${who} leaves on one press`);
    }
  });
});

await part("sound", {}, async ({ page, menu, button, frames, focus, online, rows, row, piece }) => {
  const sound = page.getByRole("dialog", { name: "Sound", exact: true });
  const link = () => page.evaluate(() => window.dispatchEvent(new Event("emberisle:open-sound")));
  await piece("the Sound row", async () => {
    await rows();
    await page.getByTestId("sound-entry").click();
    await sound.waitFor();
    same(await sound.locator("p:visible").filter({ hasText: /^(Turn|client)/ }).count(), 0, "the Sound panel hides the turn and version lines");
    const slider = page.getByTestId("sound-slider-master");
    await slider.focus();
    await page.keyboard.press("ArrowLeft");
    const level = await slider.inputValue();
    await page.keyboard.press("Escape");
    await row("How to play").waitFor();
    check(level !== "100" && (await page.getByTestId("sound-entry").textContent()).includes(`${level}%`), "Escape on Sound goes back to the rows, and the row reads the level set there", level);
    await page.getByTestId("sound-entry").click();
    await sound.getByRole("button", { name: "Close" }).click();
    await gone(sound);
    same([await menu.count(), await focus()], [0, "Table menu"], "Close on Sound closes the menu, with the focus on its button");
    await button.click();
    await frames(4);
    same([await sound.count(), await menu.count()], [0, 1], "closed on Sound, the menu opens on its rows");
    await page.keyboard.press("Escape");
  });
  await piece("the chat's link to Sound", async () => {
    await page.keyboard.press("Escape");
    await link();
    await comes(sound, "the chat's link opens Sound with the menu closed");
    await online();
    await rows();
    await row("Leave table").click();
    await page.getByTestId("leave-confirm").waitFor();
    await link();
    await sound.waitFor();
    await sound.getByRole("button", { name: "Back to Table menu" }).click();
    await frames();
    same(await page.getByTestId("leave-confirm").count(), 0, "the chat's link forgets the Leave question");
    await rows();
    await page.getByTestId("log-entry").click();
    await page.getByTestId("game-log").waitFor();
    await link();
    await sound.waitFor();
    same(await page.getByTestId("game-log").count(), 0, "the chat's link puts the game log away");
  });
});

await part("load", { block: /\/(TableMenuPanel|GameLog)\.tsx/ }, async ({ page, menu, button, frames, focus, piece }) => {
  await piece("a menu that cannot load", async () => {
    await button.click();
    await page.waitForFunction(() => document.querySelector('[aria-label="Table menu"]')?.getAttribute("aria-expanded") === "false" && document.activeElement?.getAttribute("aria-label") === "Table menu").catch(() => {});
    same([await button.getAttribute("aria-expanded"), await focus()], ["false", "Table menu"], "a menu that cannot load is closed again, with the focus on its button");
    await page.unroute(/\/(TableMenuPanel|GameLog)\.tsx/);
    await page.route(/\/GameLog\.tsx/, (r) => r.abort());
    await button.click();
    await comes(menu, "the next press asks for the menu again");
  });
  await piece("a log that cannot load", async () => {
    await page.getByTestId("log-entry").click();
    await gone(menu);
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Table menu").catch(() => {});
    same(await focus(), "Table menu", "a log that cannot load leaves the focus on the menu button");
    await page.unroute(/\/GameLog\.tsx/);
    await button.click();
    await page.getByTestId("log-entry").click();
    await comes(page.getByTestId("game-log"), "the next press asks for the log again");
  });
});

await part("log", { height: 400 }, async ({ page, set, frames, focus, heardBack, piece, rows, button }) => {
  const log = page.getByTestId("game-log");
  const list = log.getByRole("list", { name: "Turns, oldest first" });
  const seats = await page.evaluate(() => window.__emberisle.getState().state.players.map(({ id, name, color }) => ({ id, name, color })));
  const me = seats.find((p) => p.id === "p0");
  const other = seats.find((p) => p.id !== "p0");
  const say = (lines) => set({ gameLog: lines.map((text) => ({ at: 0, text })) });
  const show = async (lines) => {
    if (!(await log.count())) { await rows(); await page.getByTestId("log-entry").click(); await log.waitFor(); }
    await say(lines);
  };
  const heads = () => log.getByTestId("gl-turn").evaluateAll((els) => els.map((t) => ({
    name: t.querySelector("b").textContent,
    mine: t.firstElementChild.classList.contains("text-gain"),
    hot: !!t.querySelector(".text-danger"),
    aloud: t.querySelector('[data-testid="gl-roll"]')?.getAttribute("aria-label") ?? null,
    dot: t.querySelector("[aria-hidden]")?.style.background ?? null,
    ink: [...t.querySelectorAll(".text-fg")].map((p) => p.textContent),
  })));
  const css = (color) => page.evaluate((c) => { const el = document.createElement("i"); el.style.background = c; return el.style.background; }, color);
  // Both seats' turns twice over, more than the sheet's height holds.
  const long = (n) => Array.from({ length: n }, (_, i) => seats[i % seats.length]).flatMap((p) => [`${p.name}'s turn.`, `${p.name} rolled 5!`, `${p.name} builds a path.`]);

  await piece("turns and marks", async () => {
    await show([`${me.name}'s turn.`, `${me.name} rolled 6!`, `${me.name} builds a path.`, `${me.name}lia builds a path.`, `${other.name}'s turn.`, `${other.name} rolled 7!`, `${other.name} builds a path.`, `${me.name}'s turn.`, `${me.name} rolled 8!`]);
    // The other seat is on turn here: only this seat's own turns are marked.
    await page.evaluate((id) => { const s = window.__emberisle; s.setState({ state: { ...s.getState().state, current: id } }); }, other.id);
    await frames();
    const [mine, theirs] = [await css(me.color), await css(other.color)];
    same(await heads(), [
      { name: me.name, mine: true, hot: true, aloud: "rolled 6", dot: mine, ink: [`${me.name} builds a path.`] },
      { name: other.name, mine: false, hot: false, aloud: "rolled 7", dot: theirs, ink: [] },
      { name: me.name, mine: true, hot: true, aloud: "rolled 8", dot: mine, ink: [] },
    ], "each turn has its seat's name and dot and its roll read aloud, 6 and 8 are hot, and only this seat's turns and lines are marked");
    await set({ spectator: true });
    check((await heads()).every((t) => !t.mine && !t.ink.length), "a watcher has no turn or line of their own", await heads());
    await set({ spectator: false });
    const setup = (n) => Array.from({ length: n }, (_, i) => `line ${i}`);
    await say(setup(199));
    same((await heads()).map((t) => t.name), ["Setup"], "a log one line short of full still begins at Setup");
    await say(setup(200));
    same((await heads()).map((t) => t.name), ["Earlier"], "a full log begins at Earlier");
  });

  await piece("following the newest turn", async () => {
    const at = () => list.evaluate((el) => ({ top: Math.round(el.scrollTop), left: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop) }));
    const scroll = async (top) => { await list.evaluate((el, top) => { el.scrollTop = top < 0 ? el.scrollHeight + top - el.clientHeight : top; }, top); await frames(); };
    await show(long(16));
    check((await at()).top > 100 && (await at()).left <= 1, "control: the log is longer than its sheet and sits at the newest turn", await at());
    // A reader one line up is reading: nothing moves under them.
    await scroll(-30);
    const read = await at();
    await say(long(18));
    same((await at()).top, read.top, "a reader who scrolled up a line stays where they were as a turn comes in");
    await page.setViewportSize({ width: 900, height: 340 });
    await frames(4);
    check((await at()).left > 8, "a turned phone does not pull a reader back to the newest turn", await at());
    // The reader's first scroll after a turn of the phone counts too.
    await scroll(1e6);
    await say(long(19));
    check((await at()).left <= 1, "scrolled back to the end, the log follows again", await at());
    await scroll(40);
    await say(long(20));
    same((await at()).top, 40, "a scroll after the screen changed size is still the reader's");
    await scroll(1e6);
    await page.setViewportSize({ width: 900, height: 300 });
    await frames(4);
    check((await at()).left <= 1, "a smaller screen keeps the newest turn in view", await at());
    await page.setViewportSize({ width: 900, height: 400 });
  });

  await piece("keys and closing", async () => {
    await show(long(8));
    same(await log.evaluate((el) => [el.getAttribute("role"), el.getAttribute("aria-modal"), document.getElementById(el.getAttribute("aria-labelledby"))?.textContent]), ["dialog", "true", "Game log"], "the log is a dialog named Game log");
    await log.getByRole("button", { name: "Close" }).focus();
    const stops = [];
    for (let i = 0; i < 3; i++) { await page.keyboard.press("Tab"); stops.push(await focus()); }
    same(stops, ["Turns, oldest first", "Close", "Turns, oldest first"], "Tab goes between Close and the list, and never out of the log");
    await page.keyboard.press("ArrowUp");
    same(await log.count(), 1, "a key other than Escape leaves the log open");
    await page.evaluate(() => { window.__escapes = 0; window.__heard.length = 0; });
    await page.keyboard.press("Escape");
    await gone(log);
    same(await page.evaluate(() => window.__escapes), 0, "the Escape that closes the log does not reach the table behind it");
    same(await focus(), "Table menu", "a closed log gives the focus back to the menu button");
    check(await heardBack(), "the Escape that closes the log makes the back sound");
    await page.keyboard.press("Escape");
    same(await page.evaluate(() => window.__escapes), 1, "with the log closed, the table hears Escape again");
    for (const [way, act] of [["Close", () => log.getByRole("button", { name: "Close" }).click()], ["a press outside", () => page.mouse.click(5, 5)]]) {
      await show(long(2));
      await act();
      await gone(log);
      same(await focus(), "Table menu", `${way} closes the log, with the focus on the menu button`);
    }
    await button.waitFor();
  });
});

if (!only || only.includes("turns")) {
  console.log("-- turns");
  const turns = (...lines) => turnsOf(lines.map((text) => ({ text }))).reverse();
  same(turns("Ann's turn.", "Ann rolled 5!", "Bob rolled 9!"), [{ name: "Ann", lines: [], sum: 5 }, { name: "Bob", sum: 9, lines: [] }], "another seat's roll opens that seat's turn");
  same(turns("Ann's turn.", "Bob rolled 9!"), [{ name: "Ann", lines: [] }, { name: "Bob", sum: 9, lines: [] }], "a roll is never put on another seat's turn");
  same(turns("Ann's turn.", "Ann rolled 5!", "Ann rolled 9!"), [{ name: "Ann", lines: [], sum: 5 }, { name: "Ann", sum: 9, lines: [] }], "a second roll does not replace the first");
  same(turns("It is Ann's turn. Hurry", "Ann's turn."), [{ name: "", lines: ["It is Ann's turn. Hurry"] }, { name: "Ann", lines: [] }], "only a whole turn line starts a turn");
  same(turns("Bot passed for Ann; Bob's turn."), [{ name: "Bob", lines: [] }], "a bot's pass starts the next seat's turn");
  same(turns("Ann gains 1 wood — Bob's roll."), [{ name: "", lines: ["Ann gains 1 wood — Bob's roll."] }], "gains with no turn above them keep the roller's name");
  same(turns("Bob's turn.", "Ann gains 1 wood; Bob gains 2 wool — Bob's roll."), [{ name: "Bob", lines: ["Ann gains 1 wood.", "Bob gains 2 wool."] }], "each seat's gains are a line, and nothing is added for a bank that paid in full");
  same(turns("Bob's turn.", "Ann gains 1 wood — Bob's roll; the bank is short of wool."), [{ name: "Bob", lines: ["Ann gains 1 wood.", "The bank is short of wool."] }], "a short bank has its own line");
  same(turns("Ann builds a path."), [{ name: "", lines: ["Ann builds a path."] }], "lines before the first turn are kept");
}

await part("discard", {}, async ({ page, set, frames, focus, piece }) => {
  const hand = { timber: 3, clay: 1, wool: 4, grain: 0, ore: 1 };
  const deal = async (discardNeeded = { p0: 4 }) => {
    await page.evaluate(({ hand, discardNeeded }) => {
      const store = window.__emberisle;
      const state = structuredClone(store.getState().state);
      const rich = { timber: 9, clay: 9, wool: 9, grain: 9, ore: 9 };
      state.players.forEach((p) => (p.resources = p.id === "p0" ? { ...hand } : { ...rich }));
      Object.assign(state, { phase: "discard", current: state.players.find((p) => p.id !== "p0").id, dice: [3, 4], discardNeeded, seq: state.seq + 1 });
      window.__sent = [];
      store.setState({ state, banner: null, dispatch: (action, id) => (window.__sent.push([action, id]), { ok: true }) });
    }, { hand, discardNeeded });
    await frames();
  };
  const bar = page.getByTestId("discard-pick");
  const send = bar.getByRole("button", { name: /^Discard( \d+)?$/ });
  const read = () => bar.evaluate((el) => ({
    keep: [...el.querySelectorAll(".discard-good")].map((b) => b.querySelector(".discard-keep").textContent).join(),
    goods: [...el.querySelectorAll(".discard-good")].map((b) => (b.disabled ? "x" : b.getAttribute("aria-disabled") === "true" ? "-" : "+")).join(""),
    back: [...el.querySelectorAll(".discard-back button")].map((b) => b.textContent.replace("−", "") || "0").join(),
    backOff: [...el.querySelectorAll(".discard-back button")].map((b) => (b.getAttribute("aria-disabled") === "true" ? "-" : "+")).join(""),
    count: el.querySelector('[data-testid="discard-count"]').textContent,
  }));
  // A press on a control that says it is off: Playwright would wait for it to turn on.
  const press = async (id) => { await page.getByTestId(id).evaluate((el) => el.click()); await frames(); };
  const top = () => page.getByTestId("turn-banner").textContent();

  await piece("picking", async () => {
    await deal();
    await bar.waitFor();
    same(await read(), { keep: "3,1,4,0,1", goods: "+++x+", back: "0,0,0,0,0", backOff: "-----", count: "Pick 4 more" }, "the picker opens on this seat's own hand, with nothing picked");
    same(await bar.locator('[data-testid="discard-count"]').getAttribute("aria-live"), "polite", "the count is read aloud as it changes");
    await press("discard-back-timber");
    same((await read()).back, "0,0,0,0,0", "nothing can be taken back before it is picked");
    await press("discard-ore");
    await press("discard-ore");
    same(await read(), { keep: "3,1,4,0,0", goods: "+++x-", back: "0,0,0,0,1", backOff: "----+", count: "Pick 3 more" }, "a good that is all picked says it is off, and takes no more");
    same(await page.getByTestId("discard-ore").getAttribute("aria-label"), "Discard Stone: 1 picked, 0 kept", "a good says what is picked and what is kept");
    await press("discard-wool");
    await press("discard-wool");
    same(await page.getByTestId("discard-wool").getAttribute("aria-label"), "Discard Sheep: 2 picked, 2 kept", "each good says its own count");
    same([await send.isDisabled(), await top()], [true, "Discard 4: pick 1 more"], "one short, Discard is off and the top line counts down");
    await press("discard-wool");
    await press("discard-timber");
    same(await read(), { keep: "3,1,1,0,0", goods: "---x-", back: "0,0,3,0,1", backOff: "--+-+", count: "Ready" }, "once enough is picked, no more can be");
    await press("discard-back-wool");
    same([(await read()).back, await top()], ["0,0,2,0,1", "Discard 4: pick 1 more"], "taking back takes one");
    same(await bar.getByRole("button", { name: /^Keep one more/ }).evaluateAll((els) => els.map((e) => e.getAttribute("aria-label").slice(14))), ["Wood", "Brick", "Sheep", "Wheat", "Stone"], "each take-back button names its good");
    await press("discard-clay");
    same(await send.textContent(), "Discard 4", "the button says how many go");
    await send.click();
    same(await page.evaluate(() => window.__sent), [[{ type: "discard", resources: { timber: 0, clay: 1, wool: 2, grain: 0, ore: 1 } }, "p0"]], "Discard sends what was picked, for this seat");
  });
  await piece("after the picker", async () => {
    // The picker goes with the hand still picked; the next one starts from nothing, and so does the top line.
    await set({ state: await page.evaluate(() => ({ ...window.__emberisle.getState().state, phase: "main", current: "p0", discardNeeded: {} })) });
    await gone(bar);
    await page.waitForFunction(() => document.activeElement?.closest("[data-hud-stack]"), null, { timeout: 2000 }).catch(() => {});
    check(await page.evaluate(() => !!document.activeElement?.closest("[data-hud-stack]")), "the focus stays in the tray when the picker goes", await focus());
  });
});

await part("tips", {}, async ({ page, frames, piece }) => {
  const KEY = "emberisle-first-game-coach";
  const TIP = {
    first: "Tip · Place an outpost. Hexes with a 6 or an 8 pay most often.",
    firstPath: "Tip · Place a path from your outpost. Drag the island to turn it.",
    second: "Tip · Place your second outpost. Its hexes each pay 1 good now.",
    roll: "Tip · Roll. Anyone's roll pays you if it's one of your numbers.",
    path: "Tip · You can afford a path. Open Build.",
    outpost: "Tip · You can afford an outpost. Open Build.",
    goal: "Tip · First to 10 points wins. An outpost is 1, a stronghold 2.",
    short: "Tip · Short of goods? Open Trade, or end your turn.",
    corner: "Tip · No free corner yet. Build another path to reach one.",
    move: "Tip · On a 7, move the wayfarer: block a hex, take 1 good.",
    pick: "Tip · Pick who to take 1 good from.",
  };
  // One board for every case: each seat's first outpost and path, plus this seat's next path and the corner it opens.
  await page.evaluate(async () => {
    const { legalRoads, legalSettle } = await import("/src/lib/game/rules.ts");
    const { COST } = await import("/src/lib/game/types.ts");
    const store = window.__emberisle;
    const s = structuredClone(store.getState().state);
    const bot = s.players.find((p) => p.id !== "p0").id;
    const corner = s.vertices.find((v) => v.hexes.length === 3);
    const far = s.vertices.filter((v) => v.hexes.length === 3).at(-1);
    const near = (v) => s.edges.find((e) => (e.va === v.id || e.vb === v.id) && !e.path);
    const goods = (n) => ({ timber: n, clay: n, wool: n, grain: n, ore: n });
    Object.assign(s, { phase: "main", current: "p0", dice: [2, 3], rolls: 1, turn: 1, discardNeeded: {}, wayfarerMode: "on" });
    corner.building = { playerId: "p0", kind: "outpost" };
    near(corner).path = "p0";
    far.building = { playerId: bot, kind: "outpost" };
    near(far).path = bot;
    for (const p of s.players) p.resources = goods(5);
    // A path that opens a corner to build on.
    const road = legalRoads(s, "p0", false).find((id) => { const t = structuredClone(s); t.edges.find((e) => e.id === id).path = "p0"; return legalSettle(t, "p0", false).length; });
    const after = structuredClone(s);
    after.edges.find((e) => e.id === road).path = "p0";
    const spot = legalSettle(after, "p0", false)[0];
    const signature = `${s.seed}:${s.hexes.map((h) => `${h.terrain}${h.pip ?? ""}`).join()}`;
    if (!COST.path.timber || !road || !spot) throw new Error("no board for the tips");
    // The table as the case asks: `path` and `home` add this seat's next pieces, `me` and `bare` change this seat.
    window.__table = ({ path, home, homes, me, noRoom, by = "you", ...rest }) => {
      const t = structuredClone(s);
      const actor = by === "you" ? "p0" : bot;
      if (path) t.edges.find((e) => e.id === road).path = actor;
      if (home) t.vertices.find((v) => v.id === spot).building = { playerId: actor, kind: "outpost" };
      if (homes === 0) t.vertices.forEach((v) => { if (v.building?.playerId === "p0") v.building = null; });
      if (homes === 2) t.vertices.find((v) => v.id === spot).building = { playerId: "p0", kind: "outpost" };
      if (noRoom) t.edges.forEach((e) => { if (e.path === "p0") e.path = null; });
      if (me) { const p = t.players.find((p) => p.id === "p0"); Object.assign(p, me, me.goods === undefined ? {} : { resources: goods(me.goods) }); }
      return Object.assign(t, { current: actor }, rest);
    };
    window.__to = (table, more = {}) => store.setState({ state: window.__table(table), banner: null, pendingSteal: null, ...more });
    // The tips read their saved progress as the table shows, so each case leaves for the title first.
    window.__join = async (saved, table, more = {}) => {
      const frame = () => new Promise((r) => requestAnimationFrame(r));
      store.setState({ screen: "title", state: null });
      await frame();
      if (saved !== undefined) localStorage.setItem("emberisle-first-game-coach", JSON.stringify(saved && typeof saved === "object" ? { game: signature, actor: "p0", setup: false, roll: false, path: false, outpost: false, seven: false, ...saved } : saved));
      store.setState({ screen: "play", mode: "ai", localId: "p0", spectator: false, state: window.__table(table), banner: null, pendingSteal: null, ...more });
      for (let i = 0; i < 2; i++) await frame();
    };
  });
  const join = async (saved, table, more) => { await page.evaluate(([a, b, c]) => window.__join(a, b, c), [saved, table, more]); };
  const to = async (table, more) => { await page.evaluate(([a, b]) => window.__to(a, b), [table, more]); await frames(); };
  const tip = () => page.evaluate(() => document.querySelector('[data-testid="first-game-coach"] [role="status"]')?.textContent ?? (document.querySelector('[data-testid="first-game-coach"]') ? "a tip with no status" : null));
  const says = async (want, what) => {
    if (want) await page.waitForFunction((t) => document.querySelector('[data-testid="first-game-coach"] [role="status"]')?.textContent === t, want, { timeout: 1500 }).catch(() => {});
    same(await tip(), want, what);
  };
  const saved = () => page.evaluate((k) => { const v = JSON.parse(localStorage.getItem(k)); return v && typeof v === "object" ? ["setup", "roll", "path", "outpost", "seven"].filter((f) => v[f]).join() : v; }, KEY);
  const SEVEN = { phase: "robber", dice: [3, 4] };
  const [robbed, other] = await page.evaluate(() => { const s = window.__table({}); return [s.hexes[0].id, s.players.find((p) => p.id !== "p0").id]; });

  await piece("setup and the first roll", async () => {
    // The tips' chunk loads with the first table that shows them.
    await join({ setup: true, roll: true }, {});
    await page.getByTestId("first-game-coach").waitFor();
    await join(null, { phase: "setupSettle", homes: 0, rolls: 0 });
    await says(TIP.first, "a first game starts on the outpost tip");
    await to({ phase: "setupRoad", rolls: 0 });
    await says(TIP.firstPath, "one outpost down, the tip is for its path");
    same(await saved(), "", "the first outpost does not finish the setup tip");
    await to({ phase: "setupSettle", rolls: 0 });
    await says(TIP.second, "the path down, the tip is for the second outpost");
    await to({ phase: "setupRoad", homes: 2, rolls: 0 });
    await says(null, "the second outpost ends the setup tip at once");
    same(await saved(), "setup", "the setup tip is saved as done");
    await to({ phase: "setupRoad", homes: 2, path: true, rolls: 0 });
    same(await saved(), "setup", "a setup path is not the path the build tip asks for");
    await to({ phase: "roll", by: "bot", rolls: 0 });
    await says(null, "another seat's turn has no tip");
    await to({ phase: "main", by: "bot", rolls: 1 });
    same(await saved(), "setup", "another seat's roll does not finish the roll tip");
    await to({ phase: "roll", rolls: 1 });
    await says(TIP.roll, "this seat's first roll has the roll tip");
    await to({ phase: "main", rolls: 2 });
    await says(TIP.path, "after the roll, the tip is for a path");
    same(await saved(), "setup,roll", "the roll tip is saved as done");
    await to({ phase: "roll", rolls: 2 }, { banner: "Ember builds a path." });
    await says(null, "news on the next turn's roll keeps the win tip away");
    await to({ phase: "main", rolls: 3 });
    await says(TIP.goal, "so it comes after that roll");
    await to({ phase: "roll", by: "bot", rolls: 3 });
    await to({ phase: "roll", rolls: 3 });
    await says(null, "and once seen there, it does not come again");
    await join({ setup: true, roll: true }, { phase: "roll", rolls: 3 });
    await says(TIP.goal, "with no news, the roll says how to win");
    await to({ phase: "roll", rolls: 3, victoryTarget: 7 });
    await says(TIP.goal.replace("10", "7"), "with the table's own number");
    await to({ phase: "main", rolls: 4 });
    await to({ phase: "roll", rolls: 4 });
    await says(null, "neither roll tip comes back on the turn after");
  });

  await piece("building", async () => {
    await join({ setup: true, roll: true }, {});
    await says(TIP.path, "a reload keeps the place in the tips");
    for (const [table, why, want] of [[{ me: { goods: 0 } }, "too few goods", TIP.short], [{ me: { pathsLeft: 0 } }, "no paths left", null], [{ noRoom: true, homes: 0 }, "no edge to build on", null]]) {
      await to(table);
      await says(want, `with ${why}, the tip does not say to build a path now`);
    }
    await join({ setup: true, roll: true }, { path: true, me: { pathsLeft: 0 } });
    await says(null, "an open corner alone does not bring the outpost tip before a path is built");
    await join({ setup: true, roll: true }, {});
    await to({ home: true, path: true, by: "bot" });
    await to({ path: true, homes: 2, me: { pathsLeft: 0 } });
    same(await saved(), "setup,roll", "what changes after another seat's turn is not this seat's build");
    await join({ setup: true, roll: true }, {});
    await to({ homes: 2 });
    same(await saved(), "setup,roll", "an outpost before any path does not finish the build tip");
    await join({ setup: true, roll: true }, {});
    await to({ path: true });
    await says(TIP.outpost, "a path built, the tip is for an outpost");
    same(await saved(), "setup,roll,path", "the path is saved");
    for (const [table, why, want] of [[{ path: true, me: { goods: 0 } }, "too few goods", TIP.short], [{ path: true, me: { outpostsLeft: 0 } }, "no outposts left", null], [{}, "no open corner", TIP.corner]]) {
      await to(table);
      await says(want, `with ${why}, the tip does not say to place an outpost now`);
    }
    await to({ path: true });
    await to({ path: true, home: true });
    same(await saved(), "setup,roll,path,outpost", "the outpost is saved, and the tips wait for the first seven");
    await says(null, "the build tip goes with the outpost");
  });

  await piece("the first seven", async () => {
    await join({ setup: true, roll: true }, SEVEN);
    await says(TIP.move, "a seven has the wayfarer tip");
    await to(SEVEN, { pendingSteal: { hexId: robbed, kind: "moveRobber", targets: [other] } });
    await says(TIP.pick, "with the wayfarer down, the tip is to pick a seat");
    await to({ phase: "robber", dice: [2, 3] });
    await says(null, "a knight's move has no seven tip");
    await to({ phase: "main", dice: [2, 3] });
    same(await saved(), "setup,roll", "a knight's move does not finish the seven tip");
    await to({ ...SEVEN, wayfarerMode: "off" });
    await says(null, "with the wayfarer off there is no seven tip");
    await to(SEVEN);
    await to({ phase: "main", dice: [3, 4] });
    same(await saved(), "setup,roll,seven", "a moved wayfarer finishes the seven tip, and the tips wait for the outpost");
    await says(TIP.path, "after the seven the build tip is back");
    await to(SEVEN);
    await says(null, "a second seven has no tip");
    await to({ path: false });
    await to({ path: true });
    await to({ path: true, home: true });
    same(await saved(), "done", "an outpost after the seven ends the tips");
    await join({ setup: true, roll: true, path: true, outpost: true }, SEVEN);
    await to({ phase: "main", dice: [3, 4] });
    same(await saved(), "done", "a seven after the outpost ends the tips");
    await join({ setup: true, roll: true, path: true }, { path: true, wayfarerMode: "off" });
    await to({ path: true, home: true, wayfarerMode: "off" });
    same(await saved(), "done", "with the wayfarer off, the outpost ends the tips");
  });

  await piece("who sees the tips", async () => {
    await join(null, {});
    same(await saved(), "setup,roll", "joining in the main phase is past the setup and roll tips");
    await join(null, { phase: "main", by: "bot" });
    same(await saved(), "setup", "another seat's main phase is not this seat's roll");
    for (const [who, more] of [["a watcher", { spectator: true }], ["hotseat", { mode: "hotseat" }], ["a bot's seat", { localId: await page.evaluate(() => window.__emberisle.getState().state.players.find((p) => p.kind !== "human").id) }]]) {
      await join(null, who === "a bot's seat" ? { by: "bot" } : {}, more);
      same([await tip(), await saved()], [null, null], `${who} starts no tips`);
    }
    for (const [who, more] of [["a watcher", { spectator: true }], ["hotseat", { mode: "hotseat" }]]) {
      await join({ setup: true, roll: true }, {}, more);
      same([await tip(), await saved()], [null, "setup,roll"], `${who} sees no tip and leaves the saved ones alone`);
    }
    await join({ setup: true, roll: true }, {});
    await to({}, { banner: "Ember builds a path." });
    await says(null, "the tip steps aside for a message");
    await to({});
    await says(TIP.path, "and comes back after it");
    await join({ setup: true, roll: true }, {});
    await to({ phase: "over", winner: "p0" });
    same(await saved(), "done", "a finished game ends the tips");
    await join({ setup: true, roll: true }, { seed: 1234567 });
    same([await tip(), await saved()], [null, "done"], "a second game has no tips");
  });

  await piece("Skip, and a browser that saves nothing", async () => {
    await join({ setup: true, roll: true }, {});
    await page.getByRole("button", { name: "Skip tips" }).click();
    await says(null, "Skip takes the tip away");
    same(await saved(), "done", "Skip is saved");
    await to({ path: true });
    same([await tip(), await saved()], [null, "done"], "a move after Skip does not bring the tips back");
    // The saved place is wiped mid-game: this visit still knows it.
    await join({ setup: true, roll: true }, {});
    await to({ path: true });
    await says(TIP.outpost, "a path moves the tips on");
    await page.evaluate((k) => localStorage.removeItem(k), KEY);
    await join(undefined, { path: true });
    await says(TIP.outpost, "with its storage wiped, the page still knows the place in the tips");
    await page.evaluate((k) => {
      for (const name of ["getItem", "setItem"]) {
        const real = Storage.prototype[name];
        Storage.prototype[name] = function (key, ...rest) { if (key === k) throw new Error("blocked"); return real.call(this, key, ...rest); };
      }
    }, KEY);
    await to({ path: true, home: true });
    await join(undefined, { path: true, me: { goods: 0 } });
    await says(null, "a browser that blocks storage keeps the place in the tips too");
  });
});

await part("phone", { width: 700, height: 360, touch: true }, async ({ page, rows, frames, piece }) => {
  await piece("the Side row", async () => {
    await rows();
    const side = page.getByTestId("side-toggle");
    const picks = [];
    for (const name of ["Right", "Left"]) {
      await side.getByRole("button", { name: `Switch to ${name}` }).tap();
      await frames();
      picks.push(...(await side.getByRole("button").allTextContents()).map((t) => t.trim()), await page.evaluate(() => window.__emberisle.getState().controlsSide));
    }
    same(picks, ["Side Right", "right", "Side Left", "left"], "Side puts the controls on the side it names, and shows it");
    await page.setViewportSize({ width: 360, height: 700 });
    await goes(side, "an upright phone has no Side row");
  });
});

await browser.close();
await vite.close();
console.log(failed ? `menu-log-gaps-prove: ${failed} of ${checks} checks failed` : `menu-log-gaps-prove: ok, ${checks} checks`);
process.exit(failed ? 1 : 0);
