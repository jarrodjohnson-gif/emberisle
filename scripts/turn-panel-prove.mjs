// #1962: the sideways turn panel (the HUD column on a touch screen held sideways) is one size every turn. Real practice
// against bots, from the roll for first place through a few turns and a bot's offer to this seat. Every animation frame the page records the panel's box,
// the top of the hand's cards and the port chips for the current phase and seat; each must be the same in every state. Then a
// gain's +N tab must clear the roll line above the hand, and another seat's turn line must have no left border on its text.
import assert from 'node:assert/strict';
import { preview } from 'vite';
import { chromium } from './proof-browser.mjs';

const NONE = { top: 0, right: 0, bottom: 0, left: 0 };
const SIZES = [
  [1180, 820, NONE], [956, 440, NONE],
  // The sideways iPhone Duo (inner and outer) and the SE-class sideways phone, with their safe-area insets. The panel is
  // the HUD column (.hud-col) only on a sideways screen: 626x890, 466x678 and 320x568 are upright and have no column, so
  // this proof does not apply to them.
  [890, 626, { ...NONE, bottom: 20 }], [678, 466, { ...NONE, top: 44, bottom: 20 }], [568, 320, { ...NONE, right: 44, left: 44 }],
];
const FRAMES = 3;
const CORE = ['rollOff-me', 'rollOff-bot', 'roll-me', 'roll-bot', 'main-me', 'main-bot'];
const server = await preview({ preview: { host: '127.0.0.1', port: 0, strictPort: false }, logLevel: 'error' });
const browser = await chromium.launch({ paintBoard: false, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const url = `http://127.0.0.1:${server.httpServer.address().port}`;
const errors = [];
try {
  for (const [width, height, insets] of SIZES) {
    const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    await (await ctx.newCDPSession(page)).send('Emulation.setSafeAreaInsetsOverride', { insets });
    page.setDefaultTimeout(20000);
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(url);
    await page.waitForFunction(() => window.__emberisle);
    const play = page.getByRole('button', { name: 'Play', exact: true });
    if (await play.count()) await play.click();
    await page.getByRole('button', { name: 'Play with bots', exact: true }).click();
    await page.waitForFunction(() => window.__emberisle.getState().state && document.querySelector('[data-hud-stack].hud-col'));
    await page.evaluate(() => { const g = window.__emberisle; window.__runBots = g.getState().runBots; g.setState({ runBots: () => {} }); });
    // Sample every frame: key -> the set of distinct boxes seen.
    await page.evaluate(() => {
      const seen = (window.__panel = {});
      const r = (el) => (el ? el.getBoundingClientRect() : null);
      const keyOf = () => {
        const s = window.__emberisle.getState(), g = s.state, stack = document.querySelector('[data-hud-stack]');
        if (g && stack && !g.phase.startsWith('setup') && !['discard', 'robber'].includes(g.phase) && !s.pendingSteal && !s.pendingPlace && s.buildMode === 'none') {
          return `${g.phase}-${g.current === s.localId ? 'me' : 'bot'}${stack.querySelector('.trade-answers') ? '-offer' : ''}`;
        }
        return null;
      };
      window.__key = keyOf;
      const tick = () => {
        const s = window.__emberisle.getState(), stack = document.querySelector('[data-hud-stack]'), key = keyOf();
        if (key) {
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
    // The app's own bot timer is off: this proof moves every seat itself, one step at a time, and holds each state until the
    // sampler has seen FRAMES frames of it. A slow runner makes the run longer, never a state missed.
    const sampled = (key) => page.waitForFunction(([k, n]) => Object.values(window.__panel[k] ?? {}).reduce((a, b) => a + b, 0) >= n, [key, FRAMES]);
    const now = () => page.evaluate(() => {
      const s = window.__emberisle.getState(), g = s.state, me = s.localId;
      return { phase: g.phase, mine: g.current === me, key: window.__key(), keys: Object.keys(window.__panel) };
    });
    let turns = 0, st = await now();
    // It ends on a bot's build turn with no offer open, for the gain check below.
    for (let i = 0; i < 600 && !(turns >= 3 && st.keys.some((k) => k.endsWith('-offer')) && st.phase === 'main' && !st.mine); i++) {
      if (st.key) await sampled(st.key);
      if (st.phase === 'main' && !st.mine && !st.keys.some((k) => k.endsWith('-offer'))) {
        // A bot's offer to this seat, as the store opens it (store.ts openOffer): held until its frames are sampled, then turned down.
        await page.evaluate(() => {
          const g = window.__emberisle, s = g.getState(), from = s.state.current;
          g.setState({ offer: { tradeId: 'proof-offer', from, fromName: s.state.players.find((p) => p.id === from).name, give: { wool: 1 }, want: { ore: 1 }, until: null }, declined: [], tradeOutcome: null, tradeTaker: null });
        });
        await page.waitForFunction(() => window.__key()?.endsWith('-offer'));
        await sampled(await page.evaluate(() => window.__key()));
        await page.evaluate(() => { const g = window.__emberisle; g.getState().answerTrade(false); g.setState({ offer: null, declined: [], tradeOutcome: null, tradeTaker: null }); });
        st = await now();
        continue;
      }
      const acted = await page.evaluate(() => {
        const g = window.__emberisle, s = g.getState(), st = s.state, me = s.localId;
        if (st.phase === 'discard' && st.discardNeeded[me] > 0) { let left = st.discardNeeded[me]; const resources = {}; for (const [k, n] of Object.entries(st.players.find((p) => p.id === me).resources)) { const take = Math.min(left, n); resources[k] = take; left -= take; } s.dispatch({ type: 'discard', resources }); return null; }
        if (st.phase === 'discard') { window.__runBots(); return null; }
        if (st.current !== me) {
          if (st.phase === 'roll' || st.phase === 'rollOff') s.dispatch({ type: 'roll' }, st.current, true);
          else if (st.phase === 'main') s.dispatch({ type: 'endTurn' }, st.current, true);
          else window.__runBots();
          return null;
        }
        if (st.phase === 'roll' || st.phase === 'rollOff') s.dispatch({ type: 'roll' });
        else if (st.phase === 'main') { s.dispatch({ type: 'endTurn' }); return 'end'; }
        else if (st.phase === 'setupSettle') s.pickVertex(s.highlights().vertices[0]);
        else if (st.phase === 'setupRoad') s.pickEdge(s.highlights().edges[0]);
        else if (st.phase === 'robber') { s.pickHex(s.highlights().hexes[0]); const p = g.getState().pendingSteal; if (p) s.dispatch({ type: p.kind, hexId: p.hexId, stealFrom: p.targets[0] }); }
        return null;
      });
      if (acted === 'end' && CORE.every((k) => st.keys.includes(k))) turns++;
      st = await now();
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
    await ctx.close();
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
