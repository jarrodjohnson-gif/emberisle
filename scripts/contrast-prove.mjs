// #381: UI text meets WCAG 1.4.3 (4.5:1). Reads computed colours of the title's Play (primary), Host a table and Join (secondary)
// buttons, the quiet row (Pass and play, How to play; #454) and the 12 px "Code for private tables" line, and checks white on the `sea-ink` and `accent-ink` fills that Start
// and the 7 use (#444 took them off the title; End turn is now the ink primary or a secondary).
// #424: text chips over the island, sampled from screenshots. With the chip's text made transparent, its box (inside the
// border and in from the rounded corners) is screenshotted; the computed text colour is measured against the mean and the darkest 5 % of those background pixels (both >= 4.5:1).
// Chips: another seat's turn banner over the setup board (hotseat) at 1280x720 and 390x844, your own turn banner (versus the
// isle), and the log line at 1280x720. Worst case, computed: every text on a glass chip against the glass token
// composited over black (the darkest board the blur can show).
// #513: the win headline (dark text, seat colour as a dot) for each seat colour as winner, same text-transparent sampling.
// #1419: How to play and Costs on the grey-green wash: each sheet is opaque, and its title, body, rows and win line read >= 4.5:1.
// #1608: the six colours of a five or six seat table: the win headline for each as winner, and each seat dot's edge (3:1).
// #2293: the first-game coach's chipless "Skip tips" on its tip at 390x844, 844x390 and 1280x720, same text-transparent sampling.
// Run: npm run contrast-prove
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const cpuThrottle = Number(process.env.CONTRAST_PROVE_CPU_THROTTLE || 1);
assert.ok(Number.isInteger(cpuThrottle) && cpuThrottle >= 1 && cpuThrottle <= 16, 'CPU throttle must be an integer from 1 to 16');
console.log(`contrast-prove: tab-local CPU throttle x${cpuThrottle}`);
const PORT = Number(process.env.VITE_PORT) || 8093;
const MIN = 4.5;
const lum = ([r, g, b]) => {
  const [R, G, B] = [r, g, b].map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
};
const ratio = (a, b) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
async function openPage(options) {
  const pg = await browser.newPage(options);
  if (cpuThrottle > 1) await (await pg.context().newCDPSession(pg)).send('Emulation.setCPUThrottlingRate', { rate: cpuThrottle });
  return pg;
}
let code = 0;
try {
  const page = await openPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.getByRole("button", { name: "Join", exact: true }).waitFor();
  // Computed colours can be oklch or color-mix, so resolve each to sRGB through a canvas pixel.
  const read = await page.evaluate(() => {
    const px = (css) => {
      const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      c.fillStyle = "#000";
      c.fillStyle = css;
      c.fillRect(0, 0, 1, 1);
      return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    const btn = (name) => {
      const el = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === name);
      const s = getComputedStyle(el);
      return { fg: px(s.color), bg: px(s.backgroundColor) };
    };
    const caption = getComputedStyle([...document.querySelectorAll("p")].find((p) => p.textContent === "Code for private tables"));
    const root = getComputedStyle(document.documentElement);
    return {
      play: btn("Play with bots"),
      join: btn("Join"),
      host: btn("Host a table"),
      quietSeats: btn("Pass and play"),
      quietHow: btn("How to play"),
      caption: px(caption.color),
      seaInk: px(root.getPropertyValue("--color-sea-ink").trim()),
      surface: px(root.getPropertyValue("--color-surface").trim()),
      bg: px(root.getPropertyValue("--color-bg").trim()),
      accentInk: px(root.getPropertyValue("--color-accent-ink").trim()),
      accent: px(root.getPropertyValue("--color-accent").trim()),
      controlLine: px(root.getPropertyValue("--control-line").trim()),
      ground: px(root.getPropertyValue("--ground").trim()),
    };
  });
  // The error line only appears after a failed join, so take its colour from the token the source names.
  const errorInk = /text-accent-ink/.test(readFileSync("src/components/game/EmberisleApp.tsx", "utf8")) ? read.accentInk : read.accent;
  await page.screenshot({ path: "test-results/contrast-prove.png" });
  // Its colours and image are captured. Do not leave this title renderer competing with later fixtures.
  await page.close();
  const checks = [
    ["Play (primary) on fill", ratio(read.play.fg, read.play.bg)],
    ["Join (secondary) on fill", ratio(read.join.fg, read.join.bg)],
    ["Host a table (secondary) on fill", ratio(read.host.fg, read.host.bg)],
    ["Pass and play (quiet) on surface", ratio(read.quietSeats.fg, read.surface)],
    ["Pass and play (quiet) on bg", ratio(read.quietSeats.fg, read.bg)],
    ["How to play (quiet) on surface", ratio(read.quietHow.fg, read.surface)],
    ["How to play (quiet) on bg", ratio(read.quietHow.fg, read.bg)],
    ["white on sea-ink (Start)", ratio([255, 255, 255], read.seaInk)],
    ["white on accent-ink", ratio([255, 255, 255], read.accentInk)],
    ["caption 12 px on surface", ratio(read.caption, read.surface)],
    ["caption 12 px on bg", ratio(read.caption, read.bg)],
    ["error line 14 px on surface", ratio(errorInk, read.surface)],
    ["error line 14 px on bg", ratio(errorInk, read.bg)],
  ];
  const bad = [];
  for (const [name, r] of checks) {
    console.log(`${r.toFixed(2)}:1  ${name}`);
    if (r < MIN) bad.push(`${name} is ${r.toFixed(2)}:1`);
  }
  // #1417: the seat-dot ring (--control-line) is a non-text edge, so it needs 3:1 on white and on mist (--ground).
  for (const [name, bg] of [["white", [255, 255, 255]], ["mist (--ground)", read.ground]]) {
    const r = ratio(read.controlLine, bg);
    console.log(`${r.toFixed(2)}:1  seat-dot ring rgb(${read.controlLine}) on ${name} (needs 3:1)`);
    if (r < 3) bad.push(`seat-dot ring on ${name} is ${r.toFixed(2)}:1`);
  }
  // #1608: the six seat colours of a five or six seat table (expanded.ts). A seat dot there wears a 1 px #1c1915 outline
  // (styles.css), a non-text edge: on white (the pill and the menu sheet) and on mist, the outline or the fill itself must
  // read at least 3:1, whichever is the dot's edge against that ground.
  {
    const six = readFileSync("src/lib/game/expanded.ts", "utf8").match(/EXPANDED_COLORS = \[([^\]]+)\]/)[1].match(/#[0-9a-f]{6}/g);
    if (six?.length !== 6) bad.push(`expected six expanded colours, read ${six}`);
    for (const c of six ?? []) {
      for (const [name, bg] of [["white", [255, 255, 255]], ["mist (--ground)", read.ground], ["bg", read.bg]]) {
        const r = Math.max(ratio(hex("#1c1915"), bg), ratio(hex(c), bg));
        console.log(`${r.toFixed(2)}:1  six-seat dot ${c} with its #1c1915 outline on ${name} (needs 3:1)`);
        if (r < 3) bad.push(`six-seat dot ${c} on ${name} is ${r.toFixed(2)}:1`);
      }
    }
  }
  // The source must use the ink tokens where the error line and eyebrows are drawn.
  const app = readFileSync("src/components/game/EmberisleApp.tsx", "utf8");
  if (/text-accent"/.test(app)) bad.push("EmberisleApp.tsx still uses text-accent for text");
  if (/text-sea"/.test(app)) bad.push("EmberisleApp.tsx still uses text-sea for text");

  // #424: resolve the chip's text colour, hide the text, screenshot the box inside its border, and decode it in the page.
  const sample = async (pg, testid, label, expectedText) => {
    assert.equal(browser.contexts().flatMap((context) => context.pages()).length, 1, 'contrast sampling has one live page renderer');
    const el = pg.getByTestId(testid);
    // The chip can remount (a turn change re-keys the banner) or move (a line mounts beside it) between hiding its text and
    // the screenshot. So the shot only counts if the marked node is still there, hidden, settled and in place.
    for (let attempt = 1; ; attempt++) {
      await el.waitFor();
      const info = await el.evaluate(async (node) => {
        node.dataset.sampling = "1";
        await Promise.all(node.getAnimations({ subtree: true }).map((a) => a.finished));
        const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
        c.fillStyle = getComputedStyle(node).color;
        c.fillRect(0, 0, 1, 1);
        const fg = [...c.getImageData(0, 0, 1, 1).data].slice(0, 3);
        node.style.setProperty("color", "transparent", "important");
        for (const d of node.querySelectorAll("*")) d.style.setProperty("color", "transparent", "important");
        const s = getComputedStyle(node);
        const r = node.getBoundingClientRect();
        // Inside the border, and in from the rounded corners, where the bare board shows past the chip.
        const radius = parseFloat(s.borderTopLeftRadius) || 0;
        const [t, rt, b, l] = ["Top", "Right", "Bottom", "Left"].map((k, i) => parseFloat(s[`border${k}Width`]) + (i % 2 ? radius : 2));
        return { fg, text: node.textContent, at: [r.left, r.top], clip: { x: r.left + l, y: r.top + t, width: r.width - l - rt, height: r.height - t - b } };
      });
      if (expectedText !== undefined) assert.equal(info.text.trim(), expectedText, 'sampled headline belongs to the requested winner');
      await pg.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const png = (await pg.screenshot({ clip: info.clip })).toString("base64");
      const steady = await pg.evaluate(([id, at]) => {
        const node = document.querySelector(`[data-testid="${id}"]`);
        const r = node?.getBoundingClientRect();
        if (!node?.dataset.sampling || node.style.color !== "transparent") return "remounted";
        if (r.left !== at[0] || r.top !== at[1]) return `moved from ${at.map(Math.round)} to ${[r.left, r.top].map(Math.round)}`;
        return node.getAnimations({ subtree: true }).every((a) => a.playState === "finished") ? "steady" : "animating";
      }, [testid, info.at]);
      await el.evaluate((node) => {
        delete node.dataset.sampling;
        node.style.removeProperty("color");
        for (const d of node.querySelectorAll("*")) d.style.removeProperty("color");
      });
      if (steady !== "steady") {
        if (attempt === 5) throw new Error(`${label}: the chip never held still for a sample`);
        console.log(`  ${label}: the chip ${steady} during the sample, again (${attempt})`);
        continue;
      }
      const lums = await pg.evaluate(async (png) => {
        const img = new Image();
        img.src = `data:image/png;base64,${png}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.width;
        c.height = img.height;
        const g = c.getContext("2d", { willReadFrequently: true });
        g.drawImage(img, 0, 0);
        const d = g.getImageData(0, 0, c.width, c.height).data;
        const out = [];
        for (let i = 0; i < d.length; i += 4) out.push([d[i], d[i + 1], d[i + 2]]);
        return out;
      }, png);
      const L = lums.map(lum).sort((a, b) => a - b);
      const mean = L.reduce((a, b) => a + b, 0) / L.length;
      const p5 = L[Math.floor(L.length * 0.05)];
      const fgL = lum(info.fg);
      const r = (bgL) => (Math.max(fgL, bgL) + 0.05) / (Math.min(fgL, bgL) + 0.05);
      const out = [[`${label}: text on mean background`, r(mean)], [`${label}: text on darkest 5 % of background`, r(p5)]];
      console.log(`  ${label}: "${info.text}" text rgb(${info.fg}) over ${L.length} px`);
      return out;
    }
  };
  const sampled = [];
  for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
    const tag = `${viewport.width}x${viewport.height}`;
    const pg = await openPage({ viewport });
    pg.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    pg.on("pageerror", (e) => errors.push(String(e)));
    await pg.goto(`http://127.0.0.1:${PORT}/`);
    await pg.getByRole("button", { name: "Join", exact: true }).waitFor();
    // Hotseat names every seat, so the banner is another seat's: roll off, then the first seat places on the setup board.
    await pg.evaluate(() => {
      const g = window.__emberisle.getState();
      g.startHotseat(4);
      while (window.__emberisle.getState().state.phase === "rollOff") window.__emberisle.getState().dispatch({ type: "roll" });
    });
    await pg.waitForFunction(() => window.__isle && window.__emberisle.getState().state.phase === "setupSettle");
    sampled.push(...(await sample(pg, "turn-banner", `${tag} another seat's turn banner`)));
    if (viewport.width >= 640) sampled.push(...(await sample(pg, "log-line", `${tag} log line`)));
    // #443: a mid-game seat line with its small counts and "+1" hidden points, so that zinc text is sampled too.
    await pg.evaluate(() => {
      const g = window.__emberisle;
      const st = structuredClone(g.getState().state);
      st.phase = "main";
      const me = st.players.find((p) => p.id === st.current);
      me.resources.timber = 3;
      me.hidden.vp = 1;
      me.hidden.knight = 1;
      st.seq += 1;
      g.setState({ state: st });
    });
    await pg.waitForFunction(() => [...document.querySelectorAll('[data-testid="seat-vp"]')].some((el) => el.textContent.includes("hidden")));
    // Worst case, computed: every text whose nearest painted background is a glass chip (banner, log line, header pill,
    // rail, seat strip, hint), against the glass token composited over black, the darkest board the blur can show.
    const worst = await pg.evaluate(() => {
      const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      const px = (css, under) => {
        c.fillStyle = under;
        c.fillRect(0, 0, 1, 1);
        c.fillStyle = css;
        c.fillRect(0, 0, 1, 1);
        return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3);
      };
      const painted = (el) => px(getComputedStyle(el).backgroundColor, "#000").some((v) => v > 0) || px(getComputedStyle(el).backgroundColor, "#fff").some((v) => v < 255);
      const glass = px(getComputedStyle(document.documentElement).getPropertyValue("--color-glass").trim(), "#000");
      const chips = [...document.querySelectorAll('[class*="bg-glass"]')];
      const out = [];
      for (const el of document.querySelectorAll("body *")) {
        if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
        if (!el.getClientRects().length || getComputedStyle(el).visibility === "hidden") continue;
        let bg = el;
        while (bg && !painted(bg)) bg = bg.parentElement;
        if (!chips.includes(bg)) continue;
        const where = bg.closest("[data-testid]")?.dataset.testid ?? bg.tagName.toLowerCase();
        out.push({ where, text: el.textContent.trim().slice(0, 24), ink: px(getComputedStyle(el).color, "#fff") });
      }
      return { glass, out };
    });
    for (const t of worst.out) sampled.push([`${tag} "${t.text}" (${t.where}, rgb ${t.ink}) on glass over black`, ratio(t.ink, worst.glass)]);
    console.log(`  ${tag}: ${worst.out.length} texts on glass chips, glass over black rgb(${worst.glass})`);
    // Versus the isle: the human rolls off when up, then waits on its own first corner (the bots act on the app's timer).
    await pg.evaluate(() => window.__emberisle.getState().goTitle());
    await pg.getByRole("button", { name: "Play with bots", exact: true }).click();
    await pg.waitForFunction(() => {
      const s = window.__emberisle.getState();
      if (s.state?.phase === "rollOff" && s.state.current === s.localId) s.dispatch({ type: "roll" });
      return s.state?.phase === "setupSettle" && s.state.current === s.localId;
    }, null, { polling: 100, timeout: 60_000 });
    sampled.push(...(await sample(pg, "turn-banner", `${tag} your turn banner`)));
    await pg.screenshot({ path: `test-results/contrast-prove-${tag}.png` });
    await pg.close();
  }
  // #2293: the first-game coach's "Skip tips" is a word on the tip's own ground (#3342). Its 44 px target covers
  // the tip's lines around it, so the sample is the word's own box.
  for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }, { width: 1280, height: 720 }]) {
    const tag = `${viewport.width}x${viewport.height}`;
    const pg = await openPage({ viewport });
    pg.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    pg.on("pageerror", (e) => errors.push(String(e)));
    await pg.goto(`http://127.0.0.1:${PORT}/`);
    await pg.getByRole("button", { name: "Play with bots", exact: true }).click();
    await pg.waitForFunction(() => {
      const s = window.__emberisle.getState();
      if (s.state?.phase === "rollOff" && s.state.current === s.localId) s.dispatch({ type: "roll" });
      return s.state?.phase === "setupSettle" && s.state.current === s.localId;
    }, null, { polling: 100, timeout: 60_000 });
    // Main phase on the human's turn, as a first game reaches it; the turn banner would hide the coach.
    await pg.evaluate(() => {
      const g = window.__emberisle;
      const st = structuredClone(g.getState().state);
      st.phase = "main";
      st.seq += 1;
      g.setState({ state: st, banner: null });
    });
    await pg.locator('[data-testid="first-game-coach"][data-step="3"]').waitFor();
    await pg.locator("[data-coach-skip-slot] button", { hasText: "Skip tips" }).evaluate((node) => {
      const word = document.createElement("span");
      word.dataset.testid = "coach-skip";
      word.append(...node.childNodes);
      node.append(word);
    });
    sampled.push(...(await sample(pg, "coach-skip", `${tag} first-game coach Skip tips on the tip`)));
    await pg.close();
  }
  // #513: the win headline on the sheet, for every seat colour as the winner, sampled with its text made transparent.
  {
    const pg = await openPage({ viewport: { width: 1280, height: 720 } });
    pg.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    pg.on("pageerror", (e) => errors.push(String(e)));
    await pg.goto(`http://127.0.0.1:${PORT}/`);
    await pg.getByRole("button", { name: "Join", exact: true }).waitFor();
    await pg.evaluate(() => window.__emberisle.getState().startHotseat(4));
    // Finish the real table's cold renderer setup before measuring the end-screen transition.
    await pg.waitForFunction(() => window.__isle?.landReady && window.__isle.lastState === window.__emberisle.getState().state);
    for (let i = 0; i < 4; i++) {
      const seat = await pg.evaluate((i) => {
        const g = window.__emberisle;
        const st = structuredClone(g.getState().state);
        st.phase = "over";
        st.winner = st.players[i].id;
        st.seq += 1;
        g.setState({ state: st });
        return { color: st.players[i].color, name: st.players[i].name };
      }, i);
      const expectedText = `${seat.name} wins`;
      await pg.getByTestId('win-headline').and(pg.getByText(expectedText, { exact: true })).waitFor();
      sampled.push(...(await sample(pg, 'win-headline', `win headline, winner ${seat.color}`, expectedText)));
    }
    await pg.close();
  }
  // #1608: the win headline for each of the six colours of a five or six seat table as the winner, on a six-seat game built
  // in the page from expanded.ts, sampled as above.
  {
    const pg = await openPage({ viewport: { width: 1280, height: 720 } });
    pg.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    pg.on("pageerror", (e) => errors.push(String(e)));
    await pg.goto(`http://127.0.0.1:${PORT}/`);
    await pg.getByRole("button", { name: "Join", exact: true }).waitFor();
    await pg.evaluate(() => window.__emberisle.getState().startHotseat(4));
    await pg.waitForFunction(() => window.__isle?.landReady && window.__isle.lastState === window.__emberisle.getState().state);
    const six = await pg.evaluate(async () => {
      const { createExpandedGame } = await import("/src/lib/game/expanded.ts");
      return createExpandedGame({ humans: ["Ember", "Tide", "Dune", "Pine", "Moss", "Flint"].map((name) => ({ name })), bots: 0, seed: 7 });
    });
    // #1651: each of the six seat dots as drawn, its fill and its outline read apart. A fill under 3:1 on a ground needs a 1 px
    // outline that itself reads 3:1 there. Grounds: white (the pill and the menu sheet), mist (--ground), the page (--bg) and the
    // panel the dot actually sits on.
    {
      await pg.evaluate((six) => {
        const st = structuredClone(six);
        st.phase = "main";
        st.seq = window.__emberisle.getState().state.seq + 1;
        window.__emberisle.setState({ state: st });
      }, six);
      await pg.waitForFunction(() => new Set([...document.querySelectorAll(".seat-dot")].map((d) => getComputedStyle(d).backgroundColor)).size >= 6);
      const dots = await pg.evaluate(() => {
        const px = (c) => (c.match(/\d+(\.\d+)?/g) ?? []).slice(0, 4).map(Number);
        const out = {};
        for (const d of document.querySelectorAll(".seat-dot")) {
          const cs = getComputedStyle(d);
          const fill = px(cs.backgroundColor).slice(0, 3).join(",");
          // A 1 px inset ring: "rgb(r, g, b) 0px 0px 0px 1px inset".
          const ring = /^(rgba?\([^)]*\)) 0px 0px 0px 1px inset$/.exec(cs.boxShadow);
          let g = d.parentElement;
          while (g && px(getComputedStyle(g).backgroundColor)[3] === 0) g = g.parentElement;
          const ground = g ? px(getComputedStyle(g).backgroundColor).slice(0, 3) : [255, 255, 255];
          (out[fill] ??= []).push({ ring: ring ? px(ring[1]) : null, ringAlpha: ring ? (px(ring[1])[3] ?? 1) : 0, ground });
        }
        return out;
      });
      const sixHex = readFileSync("src/lib/game/expanded.ts", "utf8").match(/EXPANDED_COLORS = \[([^\]]+)\]/)[1].match(/#[0-9a-f]{6}/g);
      for (const c of sixHex) {
        const fill = hex(c);
        const drawn = dots[fill.join(",")] ?? [];
        if (!drawn.length) bad.push(`six-seat dot ${c} is not drawn in the seat rail`);
        for (const [i, dot] of drawn.entries()) {
          for (const [name, bg] of [["white", [255, 255, 255]], ["mist (--ground)", read.ground], ["bg", read.bg], ["its panel", dot.ground]]) {
            const f = ratio(fill, bg);
            const o = dot.ring && dot.ringAlpha === 1 ? ratio(dot.ring.slice(0, 3), bg) : 0;
            console.log(`  six-seat dot ${c} #${i + 1} on ${name} rgb(${bg}): fill ${f.toFixed(2)}:1, outline ${dot.ring ? `rgb(${dot.ring.slice(0, 3)}) ${o.toFixed(2)}:1` : "none"} (an edge needs 3:1)`);
            if (f < 3 && o < 3) bad.push(`six-seat dot ${c} on ${name}: fill ${f.toFixed(2)}:1 and ${dot.ring ? `outline ${o.toFixed(2)}:1` : "no outline"}, needs 3:1`);
          }
        }
      }
    }
    for (let i = 0; i < 6; i++) {
      const seat = await pg.evaluate(([six, i]) => {
        const st = structuredClone(six);
        st.phase = "over";
        st.winner = st.players[i].id;
        st.seq = window.__emberisle.getState().state.seq + 1;
        window.__emberisle.setState({ state: st });
        return { color: st.players[i].color, name: st.players[i].name };
      }, [six, i]);
      const expectedText = `${seat.name} wins`;
      await pg.getByTestId('win-headline').and(pg.getByText(expectedText, { exact: true })).waitFor();
      sampled.push(...(await sample(pg, 'win-headline', `six seats: win headline, winner ${seat.color}`, expectedText)));
    }
    await pg.close();
  }
  // #606: the build chips. A Ready chip's ink on its green paper, the check badge's white on its green, the red shortfall ring on
  // the paper the chip sits on (>= 3:1, a graphic) and the "-N" badge's white on its red; read as computed from the live chips.
  for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
    const tag = `${viewport.width}x${viewport.height}`;
    const pg = await openPage({ viewport });
    pg.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    pg.on("pageerror", (e) => errors.push(String(e)));
    await pg.goto(`http://127.0.0.1:${PORT}/`);
    await pg.getByRole("button", { name: "Join", exact: true }).waitFor();
    await pg.evaluate(() => window.__emberisle.getState().startHotseat(4));
    await pg.evaluate(() => {
      const g = window.__emberisle;
      const st = structuredClone(g.getState().state);
      const me = st.players.find((p) => p.id === st.current);
      st.phase = "main";
      st.dice = [3, 4];
      me.resources = { timber: 1, clay: 1, wool: 0, grain: 0, ore: 0 };
      st.vertices.find((x) => x.hexes.length === 3).building = { playerId: me.id, kind: "outpost" };
      st.seq += 1;
      g.setState({ state: st, buildMode: "none" });
    });
    // #1539: the builds are rows in the Build list; the Build button keeps the Ready check.
    await pg.getByTestId("build-open").click();
    await pg.getByTestId("build-list").waitFor();
    await pg.waitForFunction(() => document.querySelector('[data-testid="build-path"]')?.dataset.buildState === "ready" && document.querySelector('[data-testid="build-stronghold"]')?.dataset.buildState === "missing");
    const chips = await pg.evaluate(() => {
      const px = (css) => {
        const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
        c.fillStyle = "#000";
        c.fillStyle = css;
        c.fillRect(0, 0, 1, 1);
        return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3);
      };
      const path = document.querySelector('[data-testid="build-path"]');
      const strong = document.querySelector('[data-testid="build-stronghold"]');
      const ringed = strong.querySelector('[data-testid="build-why-stronghold"]');
      const badge = ringed;
      const sheet = strong.closest('[data-testid="build-list"]');
      const build = document.querySelector('[data-testid="build-open"]');
      return {
        ink: px(getComputedStyle(path.querySelector(".build-pill")).color),
        green: px(getComputedStyle(path.querySelector(".build-pill")).backgroundColor),
        check: px(getComputedStyle(build.querySelector(".build-ready-mark")).color),
        checkFill: px(getComputedStyle(build.querySelector(".build-ready-mark")).backgroundColor),
        label: px(getComputedStyle(strong.querySelector("b")).color),
        paper: px(getComputedStyle(sheet).backgroundColor),
        ring: px(getComputedStyle(ringed).color),
        badgeInk: px(getComputedStyle(badge).color),
        badgeFill: px(getComputedStyle(sheet).backgroundColor),
      };
    });
    sampled.push([`${tag} Ready row's Place pill white on ink`, ratio(chips.ink, chips.green)]);
    sampled.push([`${tag} Build button's Ready check white on green`, ratio(chips.check, chips.checkFill)]);
    sampled.push([`${tag} Missing row name on the sheet`, ratio(chips.label, chips.paper)]);
    sampled.push([`${tag} "You need" line red on the sheet`, ratio(chips.badgeInk, chips.badgeFill)]);
    const ring = ratio(chips.ring, chips.paper);
    console.log(`  ${tag}: red ring rgb(${chips.ring}) on paper rgb(${chips.paper}) ${ring.toFixed(2)}:1 (needs 3:1)`);
    if (ring < 3) bad.push(`${tag} red ring on paper is ${ring.toFixed(2)}:1`);
    await pg.close();
  }
  // #1419: How to play and Costs on the soft grey-green wash. The sheet must stay opaque, so the wash never shows through
  // its text; every text kind is read as computed against the sheet's own fill.
  for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
    const tag = `${viewport.width}x${viewport.height}`;
    const pg = await openPage({ viewport });
    pg.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    pg.on("pageerror", (e) => errors.push(String(e)));
    await pg.goto(`http://127.0.0.1:${PORT}/`);
    await pg.getByRole("button", { name: "Join", exact: true }).waitFor();
    await pg.evaluate(() => window.__emberisle.getState().startHotseat(4));
    for (const [row, sheet, texts] of [
      ["How to play", '[aria-labelledby="howto-title"] > div', { title: "#howto-title", sentence: '[role="region"] p', "lead word": '[role="region"] h3', price: '[role="region"] li > span' }],
      ["Costs", '[data-testid="cost-card"]', { title: "#costs-title", "cost row": '[data-testid="cost-row-path"] > span', "worth row 12 px": '[data-testid="worth-row"] > span', "worth number": '[data-testid="worth-row"] > span:last-child', "win line": ":scope > p" }],
    ]) {
      await pg.getByRole("button", { name: "Table menu", exact: true }).click();
      await pg.getByRole("dialog", { name: "Table menu" }).getByRole("button", { name: row, exact: true }).click();
      await pg.locator(sheet).waitFor();
      if (row === "How to play") await pg.locator(`${sheet} h3`).nth(7).waitFor();
      const got = await pg.locator(sheet).evaluate((el, texts) => {
        const px = (css) => {
          const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
          c.clearRect(0, 0, 1, 1);
          c.fillStyle = css;
          c.fillRect(0, 0, 1, 1);
          return [...c.getImageData(0, 0, 1, 1).data];
        };
        return { fill: px(getComputedStyle(el).backgroundColor), inks: Object.fromEntries(Object.entries(texts).map(([k, sel]) => [k, px(getComputedStyle(el.querySelector(sel)).color).slice(0, 3)])) };
      }, texts);
      if (got.fill[3] !== 255) bad.push(`${tag} ${row} sheet is not opaque (alpha ${got.fill[3]})`);
      for (const [k, ink] of Object.entries(got.inks)) sampled.push([`${tag} ${row} ${k} (rgb ${ink}) on the sheet over the wash`, ratio(ink, got.fill.slice(0, 3))]);
      await pg.keyboard.press("Escape");
      await pg.locator(sheet).waitFor({ state: "detached" });
    }
    await pg.close();
  }
  for (const [name, r] of sampled) {
    console.log(`${r.toFixed(2)}:1  ${name}`);
    if (r < MIN) bad.push(`${name} is ${r.toFixed(2)}:1`);
  }
  assert.deepEqual(bad, [], `below ${MIN}:1`);
  assert.deepEqual(errors, [], "console errors");
  console.log("contrast-prove: ok");
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
}
process.exit(code);
