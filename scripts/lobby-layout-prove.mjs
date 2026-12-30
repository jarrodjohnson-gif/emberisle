import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "./proof-browser.mjs";
import { hostPort as waitForHostPort } from "./proof-host-port.mjs";
import { createServer } from "vite";

const out = process.env.LOBBY_LAYOUT_OUT || "docs/proofs/1103";
mkdirSync(out, { recursive: true });
let rooms;
let host;
let vite;
let url;
let browser;
process.on("exit", () => {
  if (host && host.exitCode === null && host.signalCode === null) host.kill("SIGKILL");
  if (rooms) rmSync(rooms, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const errors = [];
const results = [];
const clients = [];
// Evidence only: retain the last sound lifecycle events without recording names, chat or URLs.
function observeSounds() {
  const events = [];
  const record = (event) => {
    events.push({ event, ms: Math.round(performance.now()) });
    if (events.length > 32) events.shift();
  };
  window.__lobbySoundTrace = { events, record };
  const NativeSocket = window.WebSocket;
  window.WebSocket = new Proxy(NativeSocket, {
    construct(target, args) {
      const socket = Reflect.construct(target, args);
      const send = socket.send;
      socket.send = function (data) {
        try { if (JSON.parse(data).type === "sound") record("send"); } catch {}
        return send.call(this, data);
      };
      socket.addEventListener("message", ({ data }) => {
        try { const msg = JSON.parse(data); if (msg.type === "chat" && msg.sound) record("arrival"); } catch {}
      });
      return socket;
    },
  });
  let mounted = new Set();
  new MutationObserver(() => {
    const next = new Set(document.querySelectorAll('[data-testid="sound-bubble"]'));
    for (const node of next) if (!mounted.has(node)) record("mount");
    for (const node of mounted) if (!next.has(node)) record("unmount");
    mounted = next;
  }).observe(document, { childList: true, subtree: true });
}
async function soundFailure(kind, stage) {
  const snapshots = Promise.all(clients.map(async (page, client) => {
    try {
      return await page.evaluate(({ client, kind, stage }) => ({
        client, kind, stage, ms: Math.round(performance.now()),
        events: window.__lobbySoundTrace?.events ?? [],
        bubbles: document.querySelectorAll('[data-testid="sound-bubble"]').length,
        soundLines: window.__emberisle?.getState().chat.filter(line => !!line.sound).length ?? 0,
        screen: window.__emberisle?.getState().screen ?? null,
        visible: document.visibilityState,
      }), { client, kind, stage });
    } catch { return { client, unavailable: true }; }
  }));
  let timer;
  try {
    const data = await Promise.race([snapshots, new Promise(resolve => {
      timer = setTimeout(() => resolve({ unavailable: "diagnostic deadline" }), 1000);
    })]);
    console.error(`lobby-bubble-failure: ${JSON.stringify(data)}`);
  } finally { clearTimeout(timer); }
}
async function client(name, viewport, touch) {
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, deviceScaleFactor: 1, reducedMotion: "reduce" });
  const page = await context.newPage();
  clients.push(page);
  await page.addInitScript(observeSounds);
  page.on("pageerror", e => errors.push(String(e)));
  page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  await page.addInitScript(n => {
    localStorage.setItem("emberisle-name", n);
    localStorage.setItem("emberisle-jelly", "lite");
    window.__copies = [];
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.__copies.push(text); } } });
  }, name);
  await page.goto(url);
  await page.waitForFunction(() => !!window.__emberisle);
  return page;
}
// #1917: the 38fr column and the one-line Play games tab come from a style container query, a frame
// after the first layout. A gap read in that frame can see Numbers wrapped over Play games.
async function layoutSettled(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    const queryApplied = () => {
      const root = document.querySelector(".lobby-layout");
      const play = document.querySelector(".lm button:last-child");
      const rules = document.querySelector(".lobby-rules");
      if (!root || !play || !rules) return false;
      const shortWide = innerWidth >= 701 && innerHeight <= 600 && innerWidth > innerHeight;
      const big = getComputedStyle(root).getPropertyValue("--lobby-big").trim() === "1";
      if (!shortWide || big) return true;
      return getComputedStyle(play).whiteSpace === "nowrap" && getComputedStyle(rules).flexWrap === "wrap";
    };
    const codeFitted = () => {
      const code = document.querySelector('[data-testid="table-code"]');
      return !code || code.scrollWidth <= code.clientWidth + 1;
    };
    const stamp = () => {
      const el = document.querySelector('[data-testid="lobby-numbers"]') || document.querySelector(".lm");
      const r = el.getBoundingClientRect();
      return `${r.x.toFixed(2)} ${r.y.toFixed(2)} ${r.width.toFixed(2)} ${r.height.toFixed(2)}`;
    };
    const deadline = performance.now() + 5000;
    let prev = "";
    for (;;) {
      if (performance.now() > deadline) throw new Error("lobby layout did not settle");
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const next = stamp();
      if (queryApplied() && codeFitted() && next === prev) return;
      prev = next;
    }
  });
}
// docs/design/calm-screens.md: over 740 px tall and 340 px wide, each of up to four seats is its own row; elsewhere seats sit in pairs.
const seatRows = page => page.viewportSize().width >= 341 && page.viewportSize().height >= 741;
async function geometry(page, minimum) {
  await layoutSettled(page);
  const data = await page.evaluate(() => {
    const rect = el => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const card = document.querySelector(".lobby-cover");
    const people = document.querySelector('[data-testid="lobby-players"]');
    const chat = document.querySelector('[data-testid="lobby-chat"]');
    const controls = [...card.querySelectorAll("button, input")].filter(el => el.getBoundingClientRect().width > 0);
    // #1220: at 320 px the emoji are one sideways-scrolling row; a control in it is measured where scrolling shows it.
    const reach = el => {
      const row = el.closest('[data-testid="emoji-row"]');
      if (!row || row.scrollWidth <= row.clientWidth) return { scrolled: false, reach: rect(el) };
      const left = row.scrollLeft;
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
      const r = rect(el);
      row.scrollLeft = left;
      return { scrolled: true, reach: r };
    };
    return {
      card: rect(card), chat: rect(chat),
      overflow: [card.scrollWidth - card.clientWidth, card.scrollHeight - card.clientHeight, people.scrollWidth - people.clientWidth, people.scrollHeight - people.clientHeight],
      seats: [...people.children].map(rect),
      controls: controls.map(el => ({ label: el.getAttribute("aria-label") || el.textContent || el.placeholder, ...rect(el), ...reach(el) })),
      background: getComputedStyle(card).backgroundColor,
    };
  });
  assert.deepEqual(data.overflow, [0, 0, 0, 0], "card and people never scroll");
  assert.equal(data.background, "rgb(255, 255, 255)", "one white card");
  if (seatRows(page)) {
    for (const [i, seat] of data.seats.entries()) {
      assert.ok(Math.abs(seat.x - data.seats[0].x) <= .5 && Math.abs(seat.width - data.seats[0].width) <= .5, `seat ${i + 1} is a full row of one list`);
      assert.ok(Math.abs(seat.height - 52) <= .5 && (!i || Math.abs(seat.y - data.seats[i - 1].bottom) <= .5), `seat ${i + 1} is a 52px row under the one before (${seat.height})`);
    }
  } else {
    assert.equal(data.seats[0].y, data.seats[1].y, "first pair shares a row");
    assert.equal(data.seats[2].y, data.seats[3].y, "second pair shares a row");
    assert.ok(data.seats[2].y >= data.seats[0].bottom + 8, "people rows have 8px gap");
  }
  const share = data.chat.width * data.chat.height / (data.card.width * data.card.height);
  assert.ok(share >= minimum, `chat share ${share} >= ${minimum}`);
  for (const c of data.controls) {
    assert.ok(c.width >= 44 && c.height >= 44, `${c.label}: target ${c.width}x${c.height}`);
    assert.ok(c.reach.x >= data.card.x && c.reach.right <= data.card.right && c.reach.y >= data.card.y && c.reach.bottom <= data.card.bottom, `${c.label}: inside card${c.scrolled ? " once scrolled into view" : ""}`);
  }
  for (let i = 0; i < data.controls.length; i++) for (const b of data.controls.slice(i + 1)) {
    const a = data.controls[i];
    const gap = Math.max(b.x - a.right, a.x - b.right, b.y - a.bottom, a.y - b.bottom);
    assert.ok(gap >= 7.99, `${a.label} / ${b.label}: gap ${gap}`);
  }
  return { ...data, share };
}
// #1887: a bubble lives 2 to 3 s, so call this before the tap that sends it. One in-page step finds and measures it: on a
// slow runner it can be gone before a second call reaches the page.
async function clearOfName(page, kind) {
  let stage = "wait";
  try {
  const measured = await page.waitForFunction(kind => {
    const el = document.querySelector(`[data-testid="${kind}"] > div`);
    const shown = el?.getBoundingClientRect();
    if (!shown?.width || !shown.height || getComputedStyle(el).visibility !== "visible") return null;
    const seat = el.closest("li");
    const name = seat.querySelector('[data-testid="lobby-name"]');
    const st = seat.querySelector(".lobby-player-status").getBoundingClientRect();
    const b = el.getBoundingClientRect();
    const n = name.getBoundingClientRect();
    const s = seat.getBoundingClientRect();
    return {
      clear: b.right <= n.left || b.left >= n.right || b.bottom <= n.top || b.top >= n.bottom,
      clearStatus: b.right <= st.left || b.left >= st.right || b.bottom <= st.top || b.top >= st.bottom,
      inside: b.left >= s.left && b.right <= s.right && b.top >= s.top && b.bottom <= s.bottom,
    };
  }, kind);
  stage = "geometry";
  const bounds = await measured.jsonValue();
  assert.ok(bounds.clearStatus, `${kind}: bubble clear of the seat status ${JSON.stringify(bounds)}`);
  assert.ok(bounds.clear && bounds.inside, `${kind}: whole bubble stays inside its seat and clear of the name`);
  } catch (error) {
    await soundFailure(kind, stage);
    throw error;
  }
}
async function emptySeatsFit(page, label) {
  const bad = await page.evaluate(() => [...document.querySelectorAll(".lobby-player")].filter(li => li.querySelector('[data-testid="add-bot"]')).map(li => li.querySelector('[data-testid="lobby-name"] > span')).filter(el => el.scrollWidth > el.clientWidth || el.getBoundingClientRect().width < 8).length);
  assert.equal(bad, 0, `${label}: "Empty" is not truncated next to Add bot`);
  const off = await page.evaluate(() => [...document.querySelectorAll(".lobby-player")].filter(li => li.querySelector('[data-testid="add-bot"]')).map(li => {
    const rg = document.createRange();
    rg.selectNodeContents(li.querySelector('[data-testid="lobby-name"] > span'));
    const t = rg.getBoundingClientRect();
    const b = li.querySelector('[data-testid="add-bot"]').getBoundingClientRect();
    return Math.abs((t.top + t.bottom) / 2 - (b.top + b.bottom) / 2);
  }));
  assert.ok(off.every(d => d <= 1), `${label}: "Empty" is vertically centred on Add bot (off by ${off.map(d => d.toFixed(2)).join(", ")} px)`);
}
async function renameTappable(page, label) {
  const hit = await page.getByTestId("rename-seat").evaluate(el => {
    const r = el.getBoundingClientRect();
    const x = r.left + Math.min(8, r.width / 2);
    const top = document.elementFromPoint(x, r.top + r.height / 2);
    const low = document.elementFromPoint(x, r.bottom - 8);
    return { centre: !!top && el.contains(top), low: !!low && el.contains(low) };
  });
  assert.ok(hit.centre && hit.low, `${label}: the rename button receives taps at its centre and 8 px above its bottom`);
}
// #2870: an 11-letter name is whole on your own seat. It takes the name in this table and puts the old one back.
async function ownNameWhole(page, label) {
  const m = await page.getByTestId("rename-seat").evaluate(el => {
    const old = el.textContent;
    el.textContent = "Bartholomew";
    const range = document.createRange(); range.selectNodeContents(el);
    const m = { need: range.getBoundingClientRect().width, shown: el.getBoundingClientRect().width };
    el.textContent = old;
    return m;
  });
  assert.ok(m.need <= m.shown + .1, `${label}: an 11-letter own name is whole ${JSON.stringify(m)}`);
  console.log(`${label}: an 11-letter own name is whole (${m.need.toFixed(1)} of ${m.shown.toFixed(1)} px)`);
}
async function centred(page, label) {
  const m = await page.evaluate(() => {
    const card = document.querySelector('[data-testid="lobby-card"]');
    const box = el => el.getBoundingClientRect();
    const text = el => {
      const rg = document.createRange();
      rg.selectNodeContents(el);
      const rs = [...rg.getClientRects()];
      return { l: Math.min(...rs.map(r => r.left)), r: Math.max(...rs.map(r => r.right)), t: Math.min(...rs.map(r => r.top)), b: Math.max(...rs.map(r => r.bottom)) };
    };
    const labels = [...card.querySelectorAll("button, [role=tab]")].filter(el => !el.matches('[data-testid="rename-seat"], [data-testid^="lobby-player-"], [data-emote]') && !el.closest('[data-testid="emoji-row"]')).map(el => {
      const b = box(el);
      const icon = el.querySelector("svg");
      const ib = icon && !el.textContent.trim() ? box(icon) : null;
      const t = ib ? { l: ib.left, r: ib.right, t: ib.top, b: ib.bottom } : text(el);
      return { name: el.getAttribute("aria-label") || el.textContent.trim(), dx: (t.l + t.r) / 2 - (b.left + b.right) / 2, dy: (t.t + t.b) / 2 - (b.top + b.bottom) / 2, padL: t.l - b.left, padR: b.right - t.r, icon: !!icon && !el.textContent.trim() };
    });
    const seats = [...card.querySelectorAll(".lobby-player")].map(li => {
      const nm = li.querySelector('[data-testid="lobby-name"]');
      const t = text(nm.querySelector("button, input, span") || nm);
      const d = box(li.querySelector("span.rounded-full"));
      const st = text(li.querySelector(".lobby-player-status"));
      return { name: (t.t + t.b) / 2 - box(li).top, dot: (d.top + d.bottom) / 2 - box(li).top, left: t.l - st.l, gap: st.l - t.r, toAction: li.querySelector(":scope > button") ? box(li.querySelector(":scope > button")).left - st.r : null, line: (st.t + st.b) / 2 - (t.t + t.b) / 2, end: box(li).right - st.r, action: !!li.querySelector(":scope > button"), hasStatus: !!li.querySelector(".lobby-player-status").textContent };
    });
    const emoji = [...card.querySelectorAll('[data-testid="emoji-row"] button')].map(box);
    const chat = box(card.querySelector('[data-testid="lobby-chat"]'));
    const row = box(card.querySelector('[data-testid="emoji-row"]'));
    const code = card.querySelector('[data-testid="table-code"]');
    const header = box(card.querySelector(".lobby-header"));
    const ct = text(code);
    const foot = [...card.querySelectorAll(".lobby-action-buttons > *")].map(el => { const b = box(el); return (b.top + b.bottom) / 2; });
    const input = box(card.querySelector("#chat-input"));
    const send = box([...card.querySelectorAll('[data-testid="lobby-chat"] button')].find(b => b.textContent.trim() === "Send"));
    return {
      labels, seats,
      emoji: { left: emoji[0].left - row.left, right: row.right - emoji.at(-1).right, gaps: emoji.slice(1).map((r, i) => r.left - emoji[i].right), centres: emoji.map(r => (r.top + r.bottom) / 2), rowLeft: row.left - chat.left, rowRight: chat.right - row.right },
      // #1750, owner answer A: Numbers may wrap to a second header row. The code's row runs from the header's top to the
      // lowest bottom of the header items on the code's line; with one row that is the whole header, as before.
      codeDy: (() => { const btn = box(code.closest("button")); const row = Math.max(...[...card.querySelector(".lobby-header").children].map(box).filter(b => b.height && b.top < btn.bottom).map(b => b.bottom)); return (ct.t + ct.b) / 2 - (header.top + row) / 2; })(),
      headerDiagnostic: { code: code.textContent, font: getComputedStyle(code).font, header: header.toJSON(), codeBox: box(code).toJSON(), buttons: [...card.querySelectorAll('.lobby-header button')].map(el => ({ text: el.textContent, font: getComputedStyle(el).font, box: box(el).toJSON() })) },
      foot, inputDy: (input.top + input.bottom) / 2 - (send.top + send.bottom) / 2,
    };
  });
  for (const l of m.labels) {
    assert.ok(Math.abs(l.dx) <= 1 && Math.abs(l.dy) <= 1, `${label}: "${l.name}" label centred in its button (dx ${l.dx.toFixed(2)}, dy ${l.dy.toFixed(2)})`);
    if (!l.icon && (l.padL < 8 || l.padR < 8)) console.error(`header diagnostic: ${JSON.stringify(m.headerDiagnostic)}`);
    if (!l.icon) assert.ok(l.padL >= 8 && l.padR >= 8, `${label}: "${l.name}" has at least 8 px between text and button edge (${l.padL.toFixed(1)} / ${l.padR.toFixed(1)})`);
  }
  const filled = m.seats.filter(s => s.hasStatus);
  for (const s of m.seats) {
    if (!s.hasStatus) continue;
    assert.ok(Math.abs(s.name - filled[0].name) <= 1, `${label}: every seat name shares one vertical position (${s.name.toFixed(2)} vs ${filled[0].name.toFixed(2)})`);
    assert.ok(Math.abs(s.name - s.dot) <= 1, `${label}: seat name centred on its colour dot (${s.name.toFixed(2)} vs ${s.dot.toFixed(2)})`);
    if (seatRows(page)) assert.ok(s.gap >= 8 && Math.abs(s.line) <= 1 && Math.abs(s.action ? s.toAction - 12 : s.end) <= 1, `${label}: seat status is on its name's line, 8 px or more after it, and ends its row, or 12 px before its button (${JSON.stringify(s)})`);
    else
      if (s.hasStatus) assert.ok(Math.abs(s.left) <= 1, `${label}: seat status starts under its name (${s.left.toFixed(2)})`);
  }
  assert.ok(Math.abs(m.emoji.left - m.emoji.right) <= 1 && Math.abs(m.emoji.rowLeft - m.emoji.rowRight) <= 1, `${label}: emoji row centred under the chat`);
  assert.ok(Math.max(...m.emoji.gaps) - Math.min(...m.emoji.gaps) <= 1, `${label}: emoji evenly spaced (${m.emoji.gaps.join(", ")})`);
  assert.ok(Math.max(...m.emoji.centres) - Math.min(...m.emoji.centres) <= 1, `${label}: emoji on one centre line`);
  assert.ok(Math.abs(m.codeDy) <= 1, `${label}: table code centred in the header row (${m.codeDy.toFixed(2)})`);
  assert.ok(Math.max(...m.foot) - Math.min(...m.foot) <= 1, `${label}: footer buttons on one centre line`);
  assert.ok(Math.abs(m.inputDy) <= 1, `${label}: chat input and Send share a centre line`);
}
// #1220 rows 20 and 21: the card clears notch-sized insets (emulated over CDP; plain Chromium reports 0).
// #2106: optional insets. When passed, the card and every visible button, link and field in it stay inside that rect.
async function safeArea(page, label, expected, insets) {
  const custom = insets != null;
  insets = insets ?? { top: 47, right: 21, bottom: 34, left: 59 };
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    if (custom) {
      const miss = await page.getByTestId("lobby-card").evaluate((el, insets) => {
        const c = el.getBoundingClientRect();
        const box = { l: insets.left, t: insets.top, r: innerWidth - insets.right, b: innerHeight - insets.bottom };
        const outside = (r) => r.left < box.l - 0.5 || r.top < box.t - 0.5 || r.right > box.r + 0.5 || r.bottom > box.b + 0.5;
        const miss = [];
        if (outside(c)) miss.push(`card ${Math.round(c.left)},${Math.round(c.top)}-${Math.round(c.right)},${Math.round(c.bottom)} safe ${box.l},${box.t}-${box.r},${box.b}`);
        for (const n of el.querySelectorAll("button, a, input")) {
          if (n.checkVisibility && !n.checkVisibility()) continue;
          const r = n.getBoundingClientRect();
          if (r.width < 1 || r.height < 1 || !outside(r)) continue;
          miss.push((n.getAttribute("aria-label") || n.textContent.trim() || n.tagName).slice(0, 40));
        }
        return miss;
      }, insets);
      assert.deepEqual(miss, [], `${label}: lobby card or a control is outside the safe rect (${miss.join("; ")})`);
    }
    const edges = await page.getByTestId("lobby-card").evaluate(el => { const r = el.getBoundingClientRect(); return { top: r.top, right: innerWidth - r.right, bottom: innerHeight - r.bottom, left: r.left }; });
    for (const [side, value] of Object.entries(expected)) assert.ok(Math.abs(edges[side] - value) <= .5, `${label}: card ${side} edge at ${value} px with a ${insets[side]} px safe area (${edges[side]})`);
    console.log(`${label}: card clears the safe area (${Object.keys(expected).join(", ")})`);
    if (label.includes("667x375")) await howToPlayFits(page, `${label} with safe area`);
  } finally {
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 0, right: 0, bottom: 0, left: 0 } });
    await cdp.detach();
  }
}
// #2194: with side safe-area insets on a sideways phone the card itself does not scroll; only the seat list may.
async function cardFits(page, label, insets) {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const over = await page.locator(".lobby-cover").evaluate(el => el.scrollHeight - el.clientHeight);
    assert.equal(over, 0, `${label}: card scrolls ${over} px with insets ${JSON.stringify(insets)}`);
    console.log(`${label}: card does not scroll with insets ${JSON.stringify(insets)}`);
  } finally {
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 0, right: 0, bottom: 0, left: 0 } });
    await cdp.detach();
  }
}
// #2194 look check: the seat list's bottom fade shows while seats lie below the fold, and is off at the end or when all fit.
async function seatFade(page, label, insets, scrolls) {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
    const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const mask = async (to) => {
      await page.getByTestId("lobby-players").evaluate((el, to) => { el.scrollTop = to === "end" ? el.scrollHeight : 0; }, to);
      await frames();
      return page.getByTestId("lobby-players").evaluate(el => { const cs = getComputedStyle(el); return { mask: cs.maskImage || cs.webkitMaskImage, scroll: el.scrollHeight - el.clientHeight }; });
    };
    await frames();
    const top = await mask("top");
    if (scrolls) {
      assert.ok(top.scroll > 0 && top.mask.startsWith("linear-gradient"), `${label}: seat list fades at the top of its scroll: ${JSON.stringify(top)}`);
      const end = await mask("end");
      assert.equal(end.mask, "none", `${label}: seat list fade is off at the end of its scroll`);
      await mask("top");
    } else {
      assert.ok(top.scroll === 0 && top.mask === "none", `${label}: every seat fits and the seat list has no fade: ${JSON.stringify(top)}`);
    }
    console.log(`${label}: seat list fade ${scrolls ? "shows at the top and is off at the end" : "is off"} with insets ${JSON.stringify(insets)}`);
  } finally {
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 0, right: 0, bottom: 0, left: 0 } });
    await cdp.detach();
  }
}
const fitResults = [];
async function codeFits(page, label) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const m = await page.getByTestId("table-code").evaluate(el => {
    const range = document.createRange(); range.selectNodeContents(el);
    const text = range.getBoundingClientRect(), box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const m = { code: el.textContent, font: parseFloat(style.fontSize), fontStyle: style.font, letterSpacing: style.letterSpacing, clientWidth: el.clientWidth, scrollWidth: el.scrollWidth, viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio }, textLeft: text.left, textRight: text.right, left: box.left, right: box.right,
      focus: document.activeElement === window.__codeFocus,
      buttons: [...document.querySelectorAll(".lobby-header button")].map(button => {
        const r = document.createRange(); r.selectNodeContents(button);
        const t = r.getBoundingClientRect(), b = button.getBoundingClientRect();
        return { text: button.textContent, font: parseFloat(getComputedStyle(button).fontSize), width: b.width, height: b.height, left: t.left - b.left, right: b.right - t.right };
      }) };
    if (m.font < Math.max(...m.buttons.map(button => button.font))) {
      let clone;
      try {
        clone = el.cloneNode(true);
        clone.removeAttribute("data-testid");
        Object.assign(clone.style, { position: "fixed", visibility: "hidden", width: "max-content", maxWidth: "none", margin: "0", padding: "0", font: style.font, fontSize: `${Math.max(...m.buttons.map(button => button.font))}px`, letterSpacing: style.letterSpacing, whiteSpace: "nowrap" });
        document.body.append(clone);
        const r = document.createRange(); r.selectNodeContents(clone);
        m.labelFontWidth = r.getBoundingClientRect().width;
      } catch (error) { m.diagnosticError = String(error); }
      finally { clone?.remove(); }
    }
    return m;
  });
  assert.ok(m.textLeft >= m.left - .1 && m.textRight <= m.right + .1,
    `${label}: complete code visible without ellipsis ${JSON.stringify(m)}`);
  try {
    assert.ok(m.font >= Math.max(...m.buttons.map(button => button.font)), `${label}: code remains at least as large as its control labels`);
  } catch (error) {
    console.error(`code readability diagnostic: ${JSON.stringify(m)}`);
    let timer;
    try {
      await Promise.race([(async () => {
        const session = await page.context().newCDPSession(page);
        try {
          await session.send("DOM.enable"); await session.send("CSS.enable");
          const { root } = await session.send("DOM.getDocument");
          const { nodeId } = await session.send("DOM.querySelector", { nodeId: root.nodeId, selector: '[data-testid="table-code"]' });
          console.error(`code resolved fonts: ${JSON.stringify(await session.send("CSS.getPlatformFontsForNode", { nodeId }))}`);
        } finally { await session.detach(); }
      })(), new Promise(resolve => { timer = setTimeout(resolve, 1000); })]);
    } catch (diagnosticError) { console.error(`code font diagnostic failed: ${String(diagnosticError)}`); }
    finally { clearTimeout(timer); throw error; }
  }
  assert.ok(m.focus, `${label}: resizing does not move focus`);
  for (const button of m.buttons) {
    assert.ok(button.width >= 44 && button.height >= 44, `${label}: ${button.text} retains its 44px target`);
    assert.ok(button.left >= 8 && button.right >= 8, `${label}: ${button.text} retains 8px text padding`);
  }
  fitResults.push({ label, ...m });
}
async function supportedCodeFits(page, label) {
  const code = await page.evaluate(() => window.__emberisle.getState().code);
  const viewport = page.viewportSize();
  try {
    for (const value of [code, "APWG", "WWWW", "MMMM"]) {
      await page.locator(".lobby-code:not([data-copied])").waitFor();
      await page.getByRole("button", { name: /^Table code .+\. Copy link [A-Z0-9]+$/ }).waitFor();
      await page.locator(".lobby-header button").first().focus();
      await page.evaluate(value => { window.__codeFocus = document.activeElement; window.__emberisle.setState({ code: value }); }, value);
      await page.waitForFunction(value => document.querySelector('[data-testid="table-code"]').textContent === value, value);
      await codeFits(page, `${label} ${value} ready`);
      // #1887: Copied shows for 1.5 s, so wait for it from before the tap.
      await Promise.all([page.locator(".lobby-code[data-copied]").waitFor(), page.locator(".lobby-code").click()]);
      await page.evaluate(() => { window.__codeFocus = document.activeElement; });
      await codeFits(page, `${label} ${value} code → Copied`);
    }
    await page.evaluate(() => window.__emberisle.setState({ code: "WWWW" }));
    await page.locator(".lobby-code:not([data-copied])").waitFor();
    await Promise.all([page.locator(".lobby-code[data-copied]").waitFor(), page.locator(".lobby-code").click()]);
    await page.evaluate(() => { window.__codeFocus = document.activeElement; });
    await codeFits(page, `${label} before responsive change`);
    const beforeFont = await page.getByTestId("table-code").evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    const changed = viewport.width === 320 ? { width: 390, height: 844 } : { width: 320, height: 568 };
    await page.setViewportSize(changed);
    await codeFits(page, `${label} shrinks/grows to ${changed.width}`);
    const changedFont = await page.getByTestId("table-code").evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    assert.ok(viewport.width === 320 ? changedFont > beforeFont : changedFont < beforeFont, `${label}: the font responds to the actual viewport width`);
    await page.setViewportSize(viewport);
    await codeFits(page, `${label} restores width`);
    const restoredFont = await page.getByTestId("table-code").evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    assert.ok(Math.abs(restoredFont - beforeFont) <= .1, `${label}: growth restores the original fitted font`);
  } finally {
    await page.setViewportSize(viewport);
    await page.evaluate(value => window.__emberisle.setState({ code: value }), code);
    await page.locator(".lobby-code:not([data-copied])").waitFor();
    await page.getByRole("button", { name: /^Table code .+\. Copy link [A-Z0-9]+$/ }).waitFor();
  }
  console.log(`${label}: valid codes fully visible; code/Copied, 44px targets, 8px padding, focus and responsive fits passed`);
}
async function startState(page, disabled, reason) {
  await page.getByTestId("lobby-status").getByText(reason, { exact: true }).waitFor();
  const start = page.getByRole("button", { name: "Start", exact: true });
  await start.waitFor({ timeout: 5000 });
  assert.equal(await start.count(), 1, "the host always has one Start button");
  assert.equal(await start.isDisabled(), disabled, reason);
  assert.equal(await start.getAttribute("aria-describedby"), "lobby-status", "Start names the visible status as its reason");
  assert.equal(await start.evaluate(el => document.getElementById(el.getAttribute("aria-describedby"))?.textContent), reason, "the reason resolves to the live status");
}

// #1709, look decision C (PR #1905): at 844x390 "Wayfarer on" reads whole on its own line under the tabs, and Table, Play games
// and How to play are one line each, all the same height.
async function wayfarerLineFits(page, label) {
  await page.evaluate(() => document.fonts.ready);
  const m = await page.evaluate(() => {
    const lines = el => { const r = document.createRange(); r.selectNodeContents(el); return new Set([...r.getClientRects()].filter(x => x.width > 0).map(x => Math.round(x.top))).size; };
    const caption = document.querySelector('[data-testid="lobby-caption"]');
    const c = caption.getBoundingClientRect();
    const tabs = [...document.querySelectorAll('.lobby-rules [role="tab"], .lobby-rules > button')].map(el => ({ name: el.textContent.trim(), height: el.getBoundingClientRect().height, bottom: el.getBoundingClientRect().bottom, lines: lines(el) }));
    return { text: caption.textContent, width: c.width, scrollWidth: caption.scrollWidth, clientWidth: caption.clientWidth, top: c.top, tabs };
  });
  assert.ok(/^Wayfarer (on|off)$/.test(m.text) && m.width > 0 && m.scrollWidth <= m.clientWidth, `${label}: the Wayfarer caption reads whole ${JSON.stringify(m)}`);
  assert.equal(m.tabs.length, 3, `${label}: three buttons in the tab row`);
  assert.ok(m.tabs.every(t => t.lines === 1), `${label}: Table, Play games and How to play are one line each ${JSON.stringify(m.tabs)}`);
  assert.ok(Math.max(...m.tabs.map(t => t.height)) - Math.min(...m.tabs.map(t => t.height)) <= .5, `${label}: the three tabs are the same height ${JSON.stringify(m.tabs)}`);
  assert.ok(m.tabs.every(t => m.top >= t.bottom - .5), `${label}: the caption sits on its own line under the tabs ${JSON.stringify(m)}`);
  console.log(`${label}: "${m.text}" reads whole under the tabs; three one-line tabs, ${m.tabs[0].height}px each`);
}

async function howToPlayFits(page, label) {
  await page.evaluate(() => document.fonts.ready);
  const m = await page.getByRole("button", { name: "How to play", exact: true }).evaluate(el => {
    const range = document.createRange(); range.selectNodeContents(el);
    const text = range.getBoundingClientRect(), box = el.getBoundingClientRect(), row = el.parentElement.getBoundingClientRect();
    const isNarrowLandscape = window.innerWidth <= 700 && window.innerWidth > window.innerHeight;
    const maxLines = isNarrowLandscape ? 2 : 1;
    return {
      lines: range.getClientRects().length,
      lineHeight: parseFloat(getComputedStyle(el).lineHeight),
      textHeight: text.height,
      inside: text.left >= box.left && text.right <= box.right && box.left >= row.left && box.right <= row.right,
      scroll: el.scrollWidth <= el.clientWidth,
      maxLines,
    };
  });
  const linesMatch = m.maxLines === 1 ? m.lines === 1 : m.lines === 2;
  const heightOk = m.maxLines === 1 ? m.textHeight <= m.lineHeight + 1 : m.textHeight <= m.lineHeight * m.maxLines + 2;
  assert.ok(linesMatch && heightOk && m.inside && m.scroll, `${label}: How to play fits its row: ${JSON.stringify(m)}`);
  console.log(`${label}: How to play fits its row (${m.lines} line${m.lines === 1 ? "" : "s"}, inside: ${m.inside})`);
}

// #2900: the host's status takes two lines at most, so the Actions bar stays one 44 px row. The hairline's 8 px top padding, which
// the bar has while the card scrolls, is not part of the row.
async function barFits(page, label) {
  await page.evaluate(() => document.fonts.ready);
  const m = await page.evaluate(() => {
    const p = document.querySelector(".lobby-summary > p"), range = document.createRange(), bar = document.querySelector(".lobby-actions");
    range.selectNodeContents(p);
    return { text: p.textContent, lines: new Set([...range.getClientRects()].map(r => Math.round(r.y))).size, row: bar.getBoundingClientRect().height - parseFloat(getComputedStyle(bar).paddingTop) };
  });
  assert.ok(m.lines <= 2 && m.row <= 44.5, `${label}: the Actions bar is one 44 px row: ${JSON.stringify(m)}`);
  console.log(`${label}: "${m.text}" takes ${m.lines} line(s) in a ${m.row} px Actions row`);
}

try {
  rooms = mkdtempSync(path.join(tmpdir(), "emberisle-1103-rooms-"));
  host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL("../server/", import.meta.url),
    env: { ...process.env, PORT: "0", ROOMS_DIR: rooms, PROFILES_DIR: path.join(rooms, "profiles"), RESULTS_DIR: `${rooms}/results`, OPEN_CAP: "100" },
  });
  const hostPort = await waitForHostPort(host);
  vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
  await vite.listen();
  url = `http://127.0.0.1:${vite.httpServer.address().port}/?host=ws://127.0.0.1:${hostPort}`;
  browser = await chromium.launch({
    paintBoard: !process.env.CI, // Its pictures are always saved, to docs/proofs/1103 by default; CI throws them away.
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  // One filled button at most, the next step: Ready until the player is ready, then Start.
  const filled = async (page, want, label) => assert.deepEqual(await page.locator(".lobby-cover button").evaluateAll(els => els.filter(el => getComputedStyle(el).backgroundColor === "rgb(38, 61, 60)").map(el => el.textContent)), want, `${label}: the filled button`);
  // The code, the picked tab's words and the seats share one left edge.
  const leftEdge = async (page, label) => {
    const m = await page.evaluate(() => {
      const words = q => { const r = document.createRange(); r.selectNodeContents(document.querySelector(q)); return r.getBoundingClientRect().left; };
      return { code: words("#lobby-code-text"), tab: words('.lm [role="tab"]'), seat: document.querySelector(".lobby-player").getBoundingClientRect().left };
    });
    assert.ok(Math.abs(m.code - m.seat) <= 1 && Math.abs(m.tab - m.seat) <= 1, `${label}: the code and Table start on the seats' left edge (${JSON.stringify(m)})`);
  };
  for (const [width, height, minimum] of [[390, 844, .42], [844, 390, .39], [1280, 720, .40]]) {
    const page = await client("Jarrod", { width, height }, width < 1000);
    await page.evaluate(() => window.__emberisle.getState().hostTable());
    await page.getByTestId("lobby-card").waitFor();
    await startState(page, true, "Need 2 more players");
    await page.getByRole("button", { name: "Start", exact: true }).evaluate(el => el.click());
    assert.equal(await page.evaluate(() => window.__emberisle.getState().screen), "lobby", "disabled Start cannot start a one-seat table");
    await howToPlayFits(page, `${width}x${height}`);
    const code = (await page.getByTestId("table-code").textContent()).trim();
    const guest = await client("Josh", { width: 390, height: 844 }, true);
    await guest.evaluate(code => window.__emberisle.getState().joinTable(code), code);
    await guest.getByTestId("lobby-card").waitFor();
    await page.waitForFunction(() => window.__emberisle.getState().seats.length === 2);
    await startState(page, true, "Need 1 more player");
    await page.evaluate(() => document.fonts.ready);
    await emptySeatsFit(page, `${width}x${height}`);
    await page.getByTestId("add-bot").first().click();
    await page.waitForFunction(() => window.__emberisle.getState().seats.length === 3);
    await startState(page, true, "1 of 3 ready");
    await leftEdge(page, `${width}x${height}`);
    await filled(page, ["Ready"], `${width}x${height}, not ready`);
    await filled(guest, ["Ready"], "guest, not ready");
    await page.getByRole("button", { name: "Ready", exact: true }).click();
    await guest.getByRole("button", { name: "Ready", exact: true }).click();
    await startState(page, false, "All ready");
    await filled(page, ["Start"], `${width}x${height}, all ready`);
    await filled(guest, [], "guest, ready");
    await guest.getByRole("button", { name: "Cancel ready", exact: true }).click();
    await startState(page, true, "2 of 3 ready");
    await page.getByRole("button", { name: "Cancel ready", exact: true }).click();
    await startState(page, true, "1 of 3 ready");
    await page.getByTestId("add-bot").first().click();
    await page.waitForFunction(() => window.__emberisle.getState().seats.length === 4);
    await page.evaluate(() => document.fonts.ready);
    for (const label of [`Table code ${[...code].join(" ")}. Copy link ${code}`, "Invite", "How to play", "Ready", "Leave table"]) {
      assert.equal(await page.getByRole("button", { name: label, exact: true }).count(), 1, label);
    }
    for (const gone of ["Copy", "Copy link"]) assert.equal(await page.getByRole("button", { name: gone, exact: true }).count(), 0, `${gone} is gone`);
    assert.equal(await page.getByTestId("lobby-chat").getByRole("tab").count(), 2);
    assert.equal(await page.getByRole("tablist", { name: "Lobby" }).getByRole("tab").count(), 2);
    assert.equal(await page.getByTestId("emoji-row").locator("button").count(), 6);
    assert.equal(await page.getByRole("button", { name: "Start", exact: true }).isDisabled(), true, "host sees disabled Start until everyone is ready");
    assert.equal(await guest.getByRole("button", { name: "Start", exact: true }).count(), 0, "guest cannot start");
    assert.equal(await guest.getByRole("radio").count(), 0, "guest cannot change target");
    assert.equal(await guest.getByTestId("remove-bot").count(), 0, "guest cannot remove bots");
    const data = await geometry(page, minimum);
    await renameTappable(page, `${width}x${height}`);
    await centred(page, `${width}x${height}`);
    if (width === 1280) await safeArea(page, `${width}x${height}`, { top: 47, bottom: 34, left: 59 });
    if (width === 390) {
      await page.setViewportSize({ width: 466, height: 678 });
      try {
        await layoutSettled(page);
        await safeArea(page, "466x678", { top: 16, right: 44, bottom: 20, left: 16 }, { top: 0, right: 44, bottom: 20, left: 0 });
      } finally {
        await page.setViewportSize({ width, height });
      }
    }
    if (width === 844) {
      await wayfarerLineFits(page, `${width}x${height}`);
      await cardFits(page, `${width}x${height}`, { top: 0, right: 47, bottom: 21, left: 47 });
      await seatFade(page, `${width}x${height}`, { top: 0, right: 47, bottom: 21, left: 47 }, false);
      await page.setViewportSize({ width: 667, height: 375 });
      try {
        await safeArea(page, "667x375", { top: 47, right: 21, bottom: 34, left: 59 });
        await howToPlayFits(page, "667x375");
        await ownNameWhole(page, "667x375");
        await cardFits(page, "667x375", { top: 0, right: 44, bottom: 21, left: 44 });
        await seatFade(page, "667x375", { top: 0, right: 44, bottom: 21, left: 44 }, true);
        await page.screenshot({ path: `${out}/667x375.png` });
        const cdp = await page.context().newCDPSession(page);
        try {
          await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { left: 47, right: 47, top: 0, bottom: 21 } });
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          await howToPlayFits(page, "667x375 with 94 px side safe area");
          await page.screenshot({ path: `${out}/667x375-safe-area.png` });
        } finally {
          await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 0, right: 0, bottom: 0, left: 0 } });
          await cdp.detach();
        }
      } finally {
        await page.setViewportSize({ width, height });
      }
    }
    if (width === 390) await supportedCodeFits(page, `${width}x${height}`);
    if (width === 390) {
      // Actual hosted fallback font; retain the native cases and run the same assertions.
      const font = await page.addStyleTag({ content: '.lobby-header [data-testid="table-code"], .lobby-header button { font-family: "DejaVu Sans", sans-serif !important; }' });
      try {
        await page.evaluate(() => document.fonts.ready);
        await supportedCodeFits(page, `${width}x${height} DejaVu Sans`);
      } finally {
        await font.evaluate(el => el.remove());
      }
    }
    await page.locator(".lobby-code:not([data-copied])").waitFor();
    await page.getByRole("button", { name: `Table code ${[...code].join(" ")}. Copy link ${code}`, exact: true }).click();
    await page.waitForFunction(code => window.__copies.at(-1).includes(`?code=${code}`), code);
    await page.waitForFunction(() => window.__copies.some(s => s.includes("?code=")));
    await page.evaluate(() => Object.defineProperty(navigator, "share", { configurable: true, value: async data => { window.__invitation = data; } }));
    const copies = await page.evaluate(() => window.__copies.length);
    await page.locator(".lobby-code").click();
    await page.waitForFunction(n => window.__copies.length > n, copies);
    assert.ok((await page.evaluate(() => window.__copies.at(-1))).includes(`code=${code}`) && await page.evaluate(() => window.__invitation === undefined), "the code copies the join link and never opens a share sheet");
    await page.getByRole("button", { name: "How to play", exact: true }).click();
    await page.getByRole("dialog").waitFor();
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("radio", { name: "7 points" }).click();
    await guest.waitForFunction(() => window.__emberisle.getState().tableVictoryTarget === 7);
    await page.getByRole("radio", { name: "10 points" }).click();
    await guest.waitForFunction(() => window.__emberisle.getState().tableVictoryTarget === 10);
    await page.locator("#chat-input").fill("One more and we're ready.");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await guest.getByTestId("chat-log").getByText("One more and we're ready.", { exact: false }).waitFor();
    assert.equal(await page.locator("#chat-input").inputValue(), "");
    // A reaction lasts two seconds; start measuring it before waiting for the guest's chat echo.
    await Promise.all([
      clearOfName(page, "reaction"),
      (async () => {
        await page.getByTestId("emoji-row").locator("button").first().click();
        await guest.getByTestId("react-line").waitFor();
      })(),
    ]);
    await page.getByRole("tab", { name: "Sounds & stickers" }).click();
    await page.getByTestId("sounds-tab").waitFor();
    assert.ok(await page.getByTestId("soundboard").locator("button").count() > 0);
    await guest.getByRole("tab", { name: "Sounds & stickers" }).click();
    await Promise.all([
      clearOfName(page, "sound-bubble"),
      guest.getByRole("button", { name: "Play sound Wololo", exact: true }).click(),
    ]);
    await guest.getByRole("tab", { name: "Chat", exact: true }).click();
    await page.getByRole("tab", { name: "Chat", exact: true }).click();
    await page.getByRole("button", { name: "Ready", exact: true }).click();
    await page.getByTestId("lobby-status").getByText("3 of 4 ready").waitFor();
    await startState(page, true, "3 of 4 ready");
    await page.waitForFunction(() => !!window.__isle);
    await page.screenshot({ path: `${out}/${width}x${height}.png` });
    await guest.getByRole("button", { name: "Ready", exact: true }).click();
    await page.getByRole("button", { name: "Start", exact: true }).and(page.locator(":enabled")).waitFor();
    await startState(page, false, "All ready");
    await geometry(page, minimum);
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await page.waitForFunction(() => window.__emberisle.getState().screen === "play");
    await guest.waitForFunction(() => window.__emberisle.getState().screen === "play");
    results.push({ viewport: `${width}x${height}`, ...data });
    console.log(`${width}x${height}: chat ${(data.share * 100).toFixed(2)}%; ${seatRows(page) ? "one row a seat" : "two columns"}; 44px targets / 8px gaps; no card/people scroll; copy/rules/target/chat/reaction/ready/start passed`);
    await page.context().close();
    await guest.context().close();
  }
  for (const [width, height] of [[375, 667], [390, 640], [320, 568], [430, 932], [375, 812]]) {
    const page = await client("Jarrod", { width, height }, true);
    await page.evaluate(() => window.__emberisle.getState().hostTable());
    await page.getByTestId("lobby-card").waitFor();
    await startState(page, true, "Need 2 more players");
    await howToPlayFits(page, `${width}x${height}`);
    const code = (await page.getByTestId("table-code").textContent()).trim();
    const guest = await client("Josh", { width: 390, height: 844 }, true);
    await guest.evaluate(code => window.__emberisle.getState().joinTable(code), code);
    await guest.getByTestId("lobby-card").waitFor();
    await page.waitForFunction(() => window.__emberisle.getState().seats.length === 2);
    await guest.waitForFunction(() => window.__emberisle.getState().seats.length === 2);
    await page.evaluate(() => document.fonts.ready);
    await renameTappable(page, `${width}x${height}`);
    await emptySeatsFit(page, `${width}x${height}`);
    const data = await geometry(page, 0);
    results.push({ viewport: `${width}x${height}`, ...data });
    if (width === 320) {
      // #1220 row 22, replaced by #2215 (look check 7669520406): the caption's own line leaves room for one 22 px chat line.
      const log = await page.getByTestId("chat-log").evaluate(el => el.clientHeight);
      assert.ok(log >= 22, `${width}x${height}: chat log shows one line (${log} px)`);
    }
    if (width === 375) await centred(page, `${width}x${height}`);
    if (width === 320) await ownNameWhole(page, `${width}x${height}`);
    if (width !== 390) await supportedCodeFits(page, `${width}x${height}`);
    try {
      for (const stress of ["WWWW", "MMMM"]) {
        await page.getByTestId("table-code").evaluate((el, value) => { el.textContent = value; el.style.fontSize = "32px"; }, stress);
        if (width === 375 && stress === "WWWW") await centred(page, `${width}x${height} wide-font stress`);
        const padding = await page.locator(".lobby-header button").evaluateAll(buttons => buttons.map(el => {
          const range = document.createRange(); range.selectNodeContents(el);
          const text = range.getBoundingClientRect(), box = el.getBoundingClientRect();
          return { name: el.textContent.trim(), left: text.left - box.left, right: box.right - text.right };
        }));
        for (const button of padding) assert.ok(button.left >= 8 && button.right >= 8,
          `${width}x${height} ${stress}: ${button.name} text padding ${button.left}/${button.right}`);
      }
    } finally {
      await page.getByTestId("table-code").evaluate((el, value) => { el.textContent = value; el.style.fontSize = ""; }, code);
    }
    await Promise.all([
      clearOfName(page, "reaction"),
      (async () => {
        await page.getByTestId("emoji-row").locator("button").first().click();
        await guest.getByTestId("react-line").waitFor();
      })(),
    ]);
    await page.getByRole("tab", { name: "Sounds & stickers" }).click();
    await guest.getByRole("tab", { name: "Sounds & stickers" }).click();
    await Promise.all([
      clearOfName(page, "sound-bubble"),
      guest.getByRole("button", { name: "Play sound Wololo", exact: true }).click(),
    ]);
    console.log(`${width}x${height}: rename button tappable; bubbles clear of the name and status`);
    await page.context().close();
    await guest.context().close();
  }
  // #2742: the Duo, the SE-class sideways phone and the 466x678 / 678x466 outer-screen sizes, each with the safe-area insets
  // win-sheet-prove applies over CDP. 320x568 already runs in the loop above (insets 0).
  const extraSizes = [
    { width: 890, height: 626, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
    { width: 626, height: 890, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
    { width: 678, height: 466, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
    { width: 466, height: 678, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
    // #2767: the SE-class sideways phone has no notch, so its insets are 0.
    { width: 568, height: 320, insets: { top: 0, right: 0, bottom: 0, left: 0 }, scrolls: true },
  ];
  for (const { width, height, insets, scrolls } of extraSizes) {
    const label = `${width}x${height}`;
    const page = await client("Jarrod", { width, height }, true);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
    await page.evaluate(() => window.__emberisle.getState().hostTable());
    await page.getByTestId("lobby-card").waitFor();
    await startState(page, true, "Need 2 more players");
    await howToPlayFits(page, label);
    if (scrolls) await barFits(page, `${label}, one seat filled`);
    const code = (await page.getByTestId("table-code").textContent()).trim();
    const guest = await client("Josh", { width: 390, height: 844 }, true);
    await guest.evaluate(code => window.__emberisle.getState().joinTable(code), code);
    await guest.getByTestId("lobby-card").waitFor();
    await page.waitForFunction(() => window.__emberisle.getState().seats.length === 2);
    await guest.waitForFunction(() => window.__emberisle.getState().seats.length === 2);
    await page.evaluate(() => document.fonts.ready);
    if (scrolls) {
      await barFits(page, `${label}, two seats filled`);
      // #2767: the seat list is reached by scrolling here, and geometry() does not apply. scrollIntoView honours the card's scroll-padding, so the button stops clear of the bar and must take taps.
      await page.getByTestId("rename-seat").evaluate(el => el.scrollIntoView({ block: "nearest" }));
      await renameTappable(page, label);
      console.log(`${label}: rename button tappable once scrolled to (the other checks do not run at this size yet)`);
      await page.getByTestId("add-bot").first().click();
      await page.waitForFunction(() => window.__emberisle.getState().seats.length === 3);
      await barFits(page, `${label}, three seats filled`);
      await cdp.detach().catch(() => {});
      await page.context().close();
      await guest.context().close();
      continue;
    }
    await renameTappable(page, label);
    await emptySeatsFit(page, label);
    const data = await geometry(page, 0);
    results.push({ viewport: label, ...data });
    await leftEdge(page, label);
    await centred(page, label);
    await supportedCodeFits(page, label);
    await Promise.all([
      clearOfName(page, "reaction"),
      (async () => {
        await page.getByTestId("emoji-row").locator("button").first().click();
        await guest.getByTestId("react-line").waitFor();
      })(),
    ]);
    await page.getByRole("tab", { name: "Sounds & stickers" }).click();
    await guest.getByRole("tab", { name: "Sounds & stickers" }).click();
    await Promise.all([
      clearOfName(page, "sound-bubble"),
      guest.getByRole("button", { name: "Play sound Wololo", exact: true }).click(),
    ]);
    await page.getByRole("tab", { name: "Chat", exact: true }).click();
    // The card and every visible control stay inside the safe rect. safeArea re-applies the insets, then resets them.
    await safeArea(page, label, {}, insets);
    console.log(`${label}: with insets ${JSON.stringify(insets)}: geometry, rename, centring, code fit, bubbles and safe-area rect passed`);
    await cdp.detach().catch(() => {});
    await page.context().close();
    await guest.context().close();
  }
  assert.deepEqual(errors, [], "zero browser errors");
  writeFileSync(`${out}/code-fit.json`, JSON.stringify(fitResults, null, 2) + "\n");
  writeFileSync(`${out}/measurements.json`, JSON.stringify(results, null, 2) + "\n");
  console.log(`lobby-layout-prove: ${extraSizes.length} added sizes with safe-area insets ran too`);
  console.log("lobby-layout-prove: ok; real host, two clients, eight viewports; zero browser errors");
} finally {
  if (browser) await browser.close().catch(() => {});
  if (vite) await vite.close().catch(() => {});
  if (host && host.exitCode === null && host.signalCode === null) {
    const exited = new Promise((resolve) => host.once("exit", resolve));
    host.kill();
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2000))]);
    if (host.exitCode === null && host.signalCode === null) host.kill("SIGKILL");
  }
  if (rooms) rmSync(rooms, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
