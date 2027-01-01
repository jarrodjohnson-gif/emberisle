// #3314: with the chat open late in an online game, the list holds 200 game lines, 50 chat lines and the reactions. A new line
// must change only the rows it adds and drops, and a typed letter must draw no row again.
// Before: a game row was keyed by its place in the log, so when the oldest line dropped off a full log every row took the next
// line's text (over 600 changes in the page for one line), and each typed letter drew all 250 rows again.
// A scripted socket stands in for the host, as in roll-log-prove: the store's real welcome, seats, state, log, chat and react
// handlers fill the lists (mode online, this tab is seat s1, "Ember").
// What is counted:
// - changes in the page: every record a MutationObserver on the list sees (a row added or removed, a text or an attribute changed);
// - rows drawn again: every line object in the store is wrapped so that a read of its `text` is counted. A row reads its
//   line's text only when React draws it.
// Checked at 1280x720 (the desktop panel) and 390x844 (the phone sheet):
// - one new game line at a full log: at most 4 changes, every row that stays is the same element one place up, and no old row is drawn;
// - one new chat line at a full chat: the same;
// - a typed letter: no change in the list, no row drawn, and the letter is in the input;
// - a reaction, then the same one again: the row is added, then reads "×2", and no other row is drawn;
// - muting a seat hides its lines and unmuting brings them back, in the same order as before (the list still follows the mute list);
// - the rows are in the order the lines arrived, and a mention of this seat is still marked. Zero console errors.
// Run: node scripts/chat-rows-prove.mjs
import assert from "node:assert/strict";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8467;
const STEP_MS = 30_000;
const MAX_CHANGES = 4;
const VIEWS = [
  { tag: "1280x720", width: 1280, height: 720 },
  { tag: "390x844", width: 390, height: 844, touch: true },
];

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];
let failures = 0;
let code = 0;
function check(ok, label, detail) {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
  if (!ok) {
    failures++;
    if (detail !== undefined) console.log("     ", JSON.stringify(detail));
  }
}

try {
  const { createGame } = await vite.ssrLoadModule("/src/lib/game/board.ts");
  const { applyAction, legalRoads, legalSettle } = await vite.ssrLoadModule("/src/lib/game/rules.ts");
  let st = createGame({ seed: 7, humans: [{ name: "Jarrod" }, { name: "Ember" }], bots: 1, wayfarerMode: "off" });
  for (let i = 0; i < 300 && st.phase !== "roll"; i++) {
    const cur = st.current;
    const action = st.phase === "rollOff" ? { type: "roll" }
      : st.phase === "setupSettle" ? { type: "setupSettle", vertexId: legalSettle(st, cur, true)[0] }
      : { type: "setupRoad", edgeId: legalRoads(st, cur, true)[0] };
    const r = applyAction(st, cur, action);
    assert.ok(!r.error, `setup: ${r.error}`);
    st = r.state;
  }
  assert.equal(st.phase, "roll");
  const seatNames = ["p0", "p1", "p2"].map((id) => st.players.find((p) => p.id === id).name);

  for (const view of VIEWS) {
    const tag = view.tag;
    const ctx = await browser.newContext({ viewport: { width: view.width, height: view.height }, hasTouch: !!view.touch, isMobile: !!view.touch });
    const page = await ctx.newPage();
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.addInitScript(() => {
      const Real = window.WebSocket;
      // The page's one table socket is scripted (vite's own hot-reload socket carries a protocol and stays real).
      window.WebSocket = function (url, protocols) {
        if (protocols) return new Real(url, protocols);
        const s = { readyState: 0, onopen: null, onmessage: null, onclose: null, sent: [] };
        s.send = (data) => s.sent.push(JSON.parse(data));
        s.close = () => { s.readyState = 3; s.onclose?.({}); };
        s.push = (msg) => s.onmessage?.({ data: JSON.stringify(msg) });
        window.__socket = s;
        setTimeout(() => { s.readyState = 1; s.onopen?.({}); }, 0);
        return s;
      };
      window.WebSocket.OPEN = 1;
    });
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.getByRole("button", { name: "Join", exact: true }).waitFor();
    const proto = await page.evaluate(async () => (await import("/src/lib/net/proto.ts")).PROTO);
    await page.evaluate(() => window.__emberisle.getState().joinTable("TEST"));
    await page.waitForFunction(() => window.__socket?.readyState === 1 && window.__socket.sent.some((m) => m.type === "hello"), null, { timeout: STEP_MS });
    const send = (msgs) => page.evaluate((msgs) => msgs.forEach((m) => window.__socket.push(m)), msgs);
    const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const seats = seatNames.map((name, i) => ({ id: `s${i}`, name, color: ["#c44", "#48c", "#4a4"][i], avatarId: null, ready: true, host: i === 0 }));
    await send([
      { type: "welcome", proto, code: "TEST", you: "s1", host: false, chat: [], secret: "scripted", victoryTarget: 10, wayfarerMode: "off" },
      { type: "seats", code: "TEST", seats, watching: 0, victoryTarget: 10, wayfarerMode: "off" },
      { type: "state", you: "p1", game: st, legal: null },
    ]);
    await page.waitForFunction(() => window.__emberisle.getState().screen === "play" && window.__emberisle.getState().state, null, { timeout: STEP_MS });

    // Fill both lists past their limits through the real handlers: game lines (every fifth a roll, some this seat's own) and chat
    // lines from both other seats, taking turns so the two kinds are mixed in the list.
    let chatId = 0;
    const chatLine = (seat, text) => ({ type: "chat", id: ++chatId, seat: `s${seat}`, player: `p${seat}`, name: seatNames[seat], color: seats[seat].color, text, at: 0 });
    for (let i = 0; i < 220; i++) {
      const msgs = [{ type: "log", text: i % 5 === 0 ? `${seatNames[i % 3]} rolled ${2 + (i % 11)}!` : `Game line ${i}` }];
      if (i % 4 === 0) msgs.push(chatLine(i % 8 === 0 ? 0 : 2, i === 216 ? "well played @Ember, nice road" : `chat ${i}`));
      await send(msgs);
      // Each batch gets its own clock tick, so the order in the list is the order sent.
      await page.waitForFunction((at) => Date.now() > at, await page.evaluate(() => Date.now()));
    }
    const sizes = await page.evaluate(() => ({ log: window.__emberisle.getState().gameLog.length, chat: window.__emberisle.getState().chat.length }));
    check(sizes.log === 200 && sizes.chat === 50, `${tag}: the game log is full (${sizes.log} of 200) and so is the chat (${sizes.chat} of 50)`);

    await page.getByRole("button", { name: "Open chat" }).click({ timeout: STEP_MS });
    await page.getByTestId("chat-log").waitFor();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="chat-log"] li').length === 250, null, { timeout: STEP_MS });
    await frames();

    // Wrap every line in the store, so a read of its text is counted. The swap draws every row once (new objects); that is not measured.
    await page.evaluate(() => {
      window.__reads = 0;
      const wrap = (line) => new Proxy(line, { get: (t, k) => (k === "text" && window.__reads++, t[k]) });
      const g = window.__emberisle;
      g.setState({ gameLog: g.getState().gameLog.map(wrap), chat: g.getState().chat.map(wrap) });
    });
    await frames();
    const drawnAtSwap = await page.evaluate(() => window.__reads);
    check(drawnAtSwap >= 250, `${tag}: the count works: swapping every line for a new object drew every row (${drawnAtSwap} reads of a line's text)`);

    // Start counting: changes in the list, and reads of a line's text. Every row gets a mark, to tell an old element from a new one.
    const start = () => page.evaluate(() => {
      const list = document.querySelector('[data-testid="chat-log"]');
      window.__changes?.disconnect();
      window.__records = 0;
      window.__changes = new MutationObserver((records) => (window.__records += records.length));
      window.__changes.observe(list, { childList: true, subtree: true, characterData: true, attributes: true });
      window.__reads = 0;
      window.__marked = [...list.querySelectorAll("li")];
      return window.__marked.map((li) => li.textContent);
    });
    const stop = async () => {
      await frames();
      return page.evaluate(() => {
        window.__records += window.__changes.takeRecords().length;
        const rows = [...document.querySelectorAll('[data-testid="chat-log"] li')];
        return { changes: window.__records, reads: window.__reads, texts: rows.map((li) => li.textContent), kept: rows.map((li) => window.__marked.indexOf(li)) };
      });
    };
    const rowCount = (n) => page.waitForFunction((n) => document.querySelectorAll('[data-testid="chat-log"] li').length === n, n, { timeout: STEP_MS });
    const lastRow = (text) => page.waitForFunction((text) => document.querySelector('[data-testid="chat-log"] li:last-child')?.textContent === text, text, { timeout: STEP_MS });

    // The order, before anything is measured: the rows are the lines in the order they were sent.
    const before = await start();
    const firstGame = before.findIndex((t) => t === "Game line 21");
    check(firstGame >= 0 && before.indexOf("Game line 22") === firstGame + 1 && before.at(-1) === "Game line 219", `${tag}: the rows are in the order the lines arrived (the oldest game line is "${before.find((t) => /rolled|Game line/.test(t))}", the newest "${before.at(-1)}")`);
    const mark = await page.evaluate(() => [...document.querySelectorAll('[data-testid="chat-log"] mark')].map((m) => m.textContent));
    check(mark.length === 1 && mark[0] === "@Ember", `${tag}: the mention of this seat is still marked (${JSON.stringify(mark)})`);
    const own = await page.evaluate(() => document.querySelectorAll('[data-testid="chat-log"] [data-own="true"]').length);
    check(own > 0, `${tag}: this seat's own rolls are still marked as its own (${own})`);

    // 1. One new game line at a full log. The oldest game line drops off, the new one is added at the end.
    {
      const oldest = before.findIndex((t) => /rolled|Game line/.test(t));
      await send([{ type: "log", text: "One more game line" }]);
      await lastRow("One more game line");
      const after = await stop();
      const want = [...before.slice(0, oldest), ...before.slice(oldest + 1), "One more game line"];
      check(JSON.stringify(after.texts) === JSON.stringify(want), `${tag} new game line: the list is the old one without its oldest game line, plus the new line (${after.texts.length} rows)`);
      check(after.changes <= MAX_CHANGES, `${tag} new game line: ${after.changes} changes in the list (at most ${MAX_CHANGES})`);
      const moved = after.kept.slice(0, -1).filter((was, i) => was !== (i < oldest ? i : i + 1)).length;
      check(moved === 0 && after.kept.at(-1) === -1, `${tag} new game line: every row that stays is the same element as before, and only the last is new (${moved} replaced)`);
      check(after.reads === 0, `${tag} new game line: no row that was already there is drawn again (${after.reads} reads of an old line's text)`);
    }

    // 2. One new chat line at a full chat. The oldest chat line drops off.
    {
      const was = await start();
      const oldest = was.findIndex((t) => /chat \d+$/.test(t));
      await send([chatLine(0, "one more chat line")]);
      await lastRow(`${seatNames[0]}one more chat line`);
      const after = await stop();
      const want = [...was.slice(0, oldest), ...was.slice(oldest + 1), `${seatNames[0]}one more chat line`];
      check(JSON.stringify(after.texts) === JSON.stringify(want), `${tag} new chat line: the list is the old one without its oldest chat line, plus the new line`);
      check(after.changes <= MAX_CHANGES, `${tag} new chat line: ${after.changes} changes in the list (at most ${MAX_CHANGES})`);
      check(after.reads === 0, `${tag} new chat line: no row that was already there is drawn again (${after.reads} reads of an old line's text)`);
    }

    // 3. A typed letter. The draft is in the store, as before (it survives the dock closing), and no row hears of it.
    {
      await start();
      await page.locator("#chat-input").pressSequentially("hi");
      await page.waitForFunction(() => document.querySelector("#chat-input").value === "hi" && window.__emberisle.getState().chatDraft === "hi", null, { timeout: STEP_MS });
      const after = await stop();
      check(after.changes === 0, `${tag} typing: two typed letters change nothing in the list (${after.changes} changes)`);
      check(after.reads === 0, `${tag} typing: two typed letters draw no row (${after.reads} reads of a line's text)`);
      await page.locator("#chat-input").fill("");
    }

    // 4. A reaction is one new row; the same one again from the same seat folds into it as "×2". No other row is drawn.
    {
      const was = await start();
      await send([{ type: "react", seat: "s0", player: "p0", emote: "👏", to: null, at: 0 }]);
      await rowCount(was.length + 1);
      const one = await stop();
      check(one.texts.at(-1) === `${seatNames[0]}👏` && one.changes <= MAX_CHANGES && one.reads === 0, `${tag} reaction: one new row (${one.changes} changes, ${one.reads} old rows drawn)`, { last: one.texts.at(-1) });
      await start();
      await send([{ type: "react", seat: "s0", player: "p0", emote: "👏", to: null, at: 0 }]);
      await lastRow(`${seatNames[0]}👏×2`);
      const two = await stop();
      check(two.texts.length === was.length + 1 && two.changes <= MAX_CHANGES && two.reads === 0, `${tag} reaction: the second folds into the row as "×2" (${two.changes} changes, ${two.reads} old rows drawn)`);
    }

    // 5. The list still follows the mute list: muting a seat hides its chat and reaction rows, unmuting brings them back as they were.
    {
      const was = await start();
      const theirs = was.filter((t) => t.startsWith(seatNames[0]) && !/rolled/.test(t)).length;
      await page.getByTestId("chat-mute-toggle").click();
      await page.getByTestId("chat-mute-seat-s0").click();
      await rowCount(was.length - theirs);
      const hidden = await stop();
      check(theirs > 20 && !hidden.texts.some((t) => t.startsWith(seatNames[0]) && !/rolled/.test(t)), `${tag} mute: the muted seat's ${theirs} chat and reaction rows are gone (${hidden.texts.length} rows left)`);
      await page.getByTestId("chat-mute-seat-s0").click();
      await rowCount(was.length);
      const back = await stop();
      check(JSON.stringify(back.texts) === JSON.stringify(was), `${tag} mute: unmuting brings every row back in the same order`);
      await page.keyboard.press("Escape");
    }
    await ctx.close();
  }
  check(errors.length === 0, `no console errors (${errors.length})`, errors.slice(0, 5));
  if (failures) throw new Error(`${failures} check(s) failed`);
  console.log("chat-rows-prove: PASS");
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
}
process.exit(code);
