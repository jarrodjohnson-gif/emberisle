// #1962: the sideways turn panel (the HUD column on a touch screen held sideways) is one size every turn. Real practice
// against bots, from the roll for first place through a few turns and a bot's offer to this seat. Every animation frame the page records the panel's box,
// the top of the hand's cards and the port chips for the current phase and seat; each must be the same in every state. Then a
// gain's +N tab must clear the roll line above the hand, and another seat's turn line must have no left border on its text.
import assert from 'node:assert/strict';
import { preview } from 'vite';
import { chromium } from './proof-browser.mjs';

const SIZES = [[1180, 820], [956, 440]];
const CORE = ['rollOff-me', 'rollOff-bot', 'roll-me', 'roll-bot', 'main-me', 'main-bot'];
const server = await preview({ preview: { host: '127.0.0.1', port: 0, strictPort: false }, logLevel: 'error' });
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const url = `http://127.0.0.1:${server.httpServer.address().port}`;
const errors = [];
try {
  for (const [width, height] of SIZES) {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
    page.setDefaultTimeout(20000);
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(url);
    await page.waitForFunction(() => window.__emberisle);
    const play = page.getByRole('button', { name: 'Play', exact: true });
    if (await play.count()) await play.click();
    await page.getByRole('button', { name: 'Play with bots', exact: true }).click();
    await page.waitForFunction(() => window.__emberisle.getState().state && document.querySelector('[data-hud-stack].hud-col'));
    // Sample every frame: key -> the set of distinct boxes seen.
    await page.evaluate(() => {
      const seen = (window.__panel = {});
      const r = (el) => (el ? el.getBoundingClientRect() : null);
      const tick = () => {
        const s = window.__emberisle.getState(), g = s.state, stack = document.querySelector('[data-hud-stack]');
        if (g && stack && !g.phase.startsWith('setup') && !['discard', 'robber'].includes(g.phase) && !s.pendingSteal && !s.pendingPlace && s.buildMode === 'none') {
          const key = `${g.phase}-${g.current === s.localId ? 'me' : 'bot'}${stack.querySelector('.trade-answers') ? '-offer' : ''}`;
          const box = r(stack), tray = stack.querySelector(':scope > [data-testid="hand-dock"] > .goods-tray'), chips = r(stack.querySelector(':scope > .tray-numbers'));
          // Where the cards' row starts: the tray's content edge, so a padding change counts and a card's lift (a transform) does not.
          const hand = tray && { top: tray.getBoundingClientRect().top + parseFloat(getComputedStyle(tray).paddingTop) };
          const v = `top ${Math.round(box.top)} h ${Math.round(box.height)} w ${Math.round(box.width)}${hand ? ` hand ${Math.round(hand.top)}` : ''} chips ${chips ? Math.round(chips.top) : s.offer || s.tradeOutcome ? 'trade' : '-'}`;
          (seen[key] ??= {})[v] = (seen[key][v] ?? 0) + 1;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    let paused = false, turns = 0;
    let st0 = { offered: false };
    for (let i = 0; i < 4000 && (turns < 3 || !st0.offered); i++) {
      const st = await page.evaluate(() => {
        const s = window.__emberisle.getState(), g = s.state, me = s.localId;
        const offer = !!(s.offer && s.offer.from !== me && !s.declined.includes(me));
        return { phase: g.phase, mine: g.current === me, offer, disc: (g.discardNeeded?.[me] ?? 0) > 0, keys: Object.keys(window.__panel), offered: Object.keys(window.__panel).some((k) => k.endsWith('-offer')) };
      });
      st0 = st;
      if (st.offer) {
        // Let a bot's offer to this seat stand until its frames are sampled, then turn it down.
        if (!st.offered) await page.waitForFunction(() => Object.keys(window.__panel).some((k) => k.endsWith('-offer')));
        await page.evaluate(() => window.__emberisle.getState().answerTrade(false));
        continue;
      }
      if (st.mine || st.disc) {
        // Stay on my build turn for a few frames, so it is sampled, then end it.
        if (st.phase === 'main' && !paused) { paused = true; await page.waitForFunction(() => window.__panel['main-me']); }
        const acted = await page.evaluate(() => {
          const s = window.__emberisle.getState(), g = s.state, me = s.localId;
          if (g.phase === 'roll' || g.phase === 'rollOff') s.dispatch({ type: 'roll' });
          else if (g.phase === 'main') { s.dispatch({ type: 'endTurn' }); return 'end'; }
          else if (g.phase === 'setupSettle') s.pickVertex(s.highlights().vertices[0]);
          else if (g.phase === 'setupRoad') s.pickEdge(s.highlights().edges[0]);
          else if (g.phase === 'discard') { let left = g.discardNeeded[me]; const resources = {}; for (const [k, n] of Object.entries(g.players.find((p) => p.id === me).resources)) { const take = Math.min(left, n); resources[k] = take; left -= take; } s.dispatch({ type: 'discard', resources }); }
          else if (g.phase === 'robber') { s.pickHex(s.highlights().hexes[0]); const p = window.__emberisle.getState().pendingSteal; if (p) s.dispatch({ type: p.kind, hexId: p.hexId, stealFrom: p.targets[0] }); }
          return null;
        });
        if (acted === 'end') { paused = false; if (CORE.every((k) => st.keys.includes(k))) turns++; }
      }
      await page.waitForTimeout(50);
    }
    const seen = await page.evaluate(() => window.__panel);
    assert.ok(Object.keys(seen).some((k) => k.endsWith('-offer')), `${width}x${height}: no bot offered this seat a trade in the run (${Object.keys(seen).join(', ')})`);
    for (const k of CORE) assert.ok(seen[k], `${width}x${height}: state ${k} was never sampled (${Object.keys(seen).join(', ')})`);
    const boxes = new Set(), hands = new Set(), chips = new Set();
    for (const [k, vs] of Object.entries(seen)) {
      console.log(`turn-panel-prove: ${width}x${height} ${k}: ${Object.entries(vs).map(([v, n]) => `${v} (${n} frames)`).join('; ')}`);
      for (const v of Object.keys(vs)) {
        boxes.add(v.replace(/ hand \d+| chips \S+/g, ''));
        const h = / hand (\d+)/.exec(v); if (h) hands.add(h[1]);
        // My build turn pins End turn under the port chips (#491), so the chips sit one row higher there.
        // An offer or a trade's outcome takes the chips' row away while it shows (Hud.tsx, tradeVisible); the box still holds.
        const c = / chips (\S+)/.exec(v)[1];
        if (k !== 'main-me' && c !== 'trade') chips.add(c);
      }
    }
    assert.equal(boxes.size, 1, `${width}x${height}: the panel's box changed between states: ${[...boxes].join(' / ')}`);
    assert.equal(hands.size, 1, `${width}x${height}: the cards' row moved: ${[...hands].join(', ')}`);
    assert.equal(chips.size, 1, `${width}x${height}: the port chips moved outside the build turn: ${[...chips].join(', ')}`);

    // A gain on another seat's turn, with its roll line showing: the +N tab and the lifted card stay below that line.
    await page.waitForFunction(() => { const s = window.__emberisle.getState(); return s.state.current !== s.localId && s.state.phase === 'main' && !s.offer; });
    const gain = await page.evaluate(async () => {
      const g = window.__emberisle, st = structuredClone(g.getState().state), me = st.players.find((p) => p.id === g.getState().localId);
      me.resources.wool += 1;
      g.setState({ state: st });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const tab = document.querySelector('[data-testid="resource-flash"][data-sign="+"]')?.getBoundingClientRect();
      const line = document.querySelector('[data-testid="log-line"]').getBoundingClientRect();
      const title = document.querySelector('[data-testid="turn-banner"]');
      const before = getComputedStyle(title, '::before');
      return { tab: tab && { top: tab.top, bottom: tab.bottom }, line: { top: line.top, bottom: line.bottom }, border: getComputedStyle(title).borderLeftWidth, dot: before.content !== 'none' && before.backgroundColor, text: title.textContent };
    });
    console.log(`turn-panel-prove: ${width}x${height} gain tab ${JSON.stringify(gain.tab)} roll line ${JSON.stringify(gain.line)}; "${gain.text}" border ${gain.border} dot ${gain.dot}`);
    assert.ok(gain.tab, `${width}x${height}: no +N tab after a gain`);
    assert.ok(gain.tab.top >= gain.line.bottom, `${width}x${height}: the +N tab (top ${gain.tab.top}) covers the roll line (bottom ${gain.line.bottom})`);
    assert.equal(gain.border, '0px', `${width}x${height}: another seat's turn line still has a left border on its text`);
    assert.ok(gain.dot && gain.dot !== 'rgba(0, 0, 0, 0)', `${width}x${height}: another seat's turn line has no seat dot`);
    await page.close();
  }
  assert.deepEqual(errors, [], 'browser errors');
  console.log('turn-panel-prove: PASS');
} catch (e) {
  console.error(`turn-panel-prove: FAIL ${e.stack}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  await server.close();
}
