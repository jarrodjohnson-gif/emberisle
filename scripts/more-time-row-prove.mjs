// #2947: on a sideways phone the online "Ask for more time" row (with the clock and the vote) pushed Build and Trade behind
// the pinned End turn row. A real practice table is turned into a mocked online turn: your main turn with a fortune held, with
// and without the row, in its last 30 seconds and during a vote. Build, Trade, Fortune, End turn and the row's buttons are
// whole, at least 44 px, apart and hit 3 px above their bottom edge, and the hand stays where it is without the row. At 150%
// and 200% text each one can be scrolled to and pressed.
import assert from 'node:assert/strict';
import { preview } from 'vite';
import { chromium } from './proof-browser.mjs';

const NONE = { top: 0, right: 0, bottom: 0, left: 0 };
// 667x331 and 844x340 are phones with the browser bars showing; 874x402 is just under the rule's 420 px.
const SIZES = [
  [568, 320, NONE], [667, 375, NONE], [844, 390, { ...NONE, left: 47, right: 47, bottom: 21 }],
  [667, 331, NONE], [844, 340, NONE], [874, 402, { ...NONE, left: 62, right: 62, bottom: 21 }],
];
const server = await preview({ preview: { host: '127.0.0.1', port: 0, strictPort: false }, logLevel: 'error' });
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const url = `http://127.0.0.1:${server.httpServer.address().port}`;
const errors = [];
let seq = 1000;

// kind: none (no row), ask (quiet link), short (last 30 seconds), vote (running). turn: 0 is yours, 1 another seat's.
async function stage(page, kind, turn = 0, phase = 'main') {
  await page.evaluate(([kind, turn, phase, seq]) => {
    const g = window.__emberisle, s = g.getState(), st = structuredClone(window.__base);
    const me = s.localId, mine = st.players.findIndex((p) => p.id === me);
    const target = st.players[(mine + turn) % st.players.length].id;
    for (const p of st.players) p.kind = 'human';
    st.players[mine].resources = { timber: 3, clay: 2, wool: 1, grain: 2, ore: 1 };
    st.players[mine].hidden = { ...st.players[mine].hidden, knight: 1 };
    Object.assign(st, { phase, rollOff: null, current: target, dice: phase === 'roll' ? null : [3, 5], seq });
    const deadline = Date.now() + (kind === 'short' || kind === 'vote' ? 25_000 : 90_000);
    const voters = st.players.filter((p) => p.id !== target).map((p) => p.id);
    const ext = kind === 'none' ? null : { target, key: 'k', result: null,
      vote: kind === 'vote' ? { id: `v${seq}`, target, voters, yes: [], no: [], until: Date.now() + 20_000 } : null };
    const base = { getTurnExtension: () => ext, subscribeTurnExtension: () => () => {} };
    const net = new Proxy(base, { get: (o, k) => (k in o ? o[k] : k === 'then' ? undefined : () => undefined) });
    g.setState({ net, mode: 'online', connectionHealth: { status: 'Reachable', rtt: 40 }, state: st, clockSkew: 0,
      turnTimer: { player: target, deadline, at: deadline, host: Date.now() }, offer: null, toast: null, banner: null,
      error: null, buildMode: 'none', pendingPlace: null, gameLog: [{ id: 1, text: 'Pine buys a fortune.' }] });
    document.querySelector('[data-hud-stack]').scrollTop = 0;
  }, [kind, turn, phase, ++seq]);
  await page.waitForFunction(([kind, turn, phase]) => {
    const has = (id) => !!document.querySelector(`[data-hud-stack] [data-testid="${id}"]`);
    if (turn === 0 && phase === 'main' && !has('build-open')) return false;
    if (phase === 'roll' && has('build-open')) return false;
    if (kind === 'none') return !has('turn-extension-ask') && !has('turn-extension-vote');
    if (kind === 'vote') return has('turn-extension-vote');
    const clock = has('turn-countdown');
    return has('turn-extension-ask') && (kind === 'short' ? clock : !clock);
  }, [kind, turn, phase]);
  // Two frames, so the scroller's own measuring (useMoreBelow) has run.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

// Every control in the tray, as it stands (scroll false) or each scrolled to the middle first (scroll true).
const controls = (page, scroll) => page.evaluate((scroll) => {
  const stack = document.querySelector('[data-hud-stack]');
  const list = [...stack.querySelectorAll('button')].filter((b) => b.matches('[data-testid="build-open"], [data-testid="fortunes-button"], [data-testid^="turn-extension-"], [data-testid="turn-extension-vote"] button')
    || /^(Trade|Roll|End turn)$/.test(b.textContent.trim()));
  const out = list.map((b) => {
    if (scroll) b.scrollIntoView({ block: 'center' });
    const r = b.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.bottom - 3);
    return { name: b.textContent.trim(), left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, hit: b.contains(hit) };
  });
  stack.scrollTop = 0;
  return { out, hand: stack.querySelector('[data-testid="hand-dock"]').getBoundingClientRect().top };
}, scroll);

function check(label, list, names) {
  for (const name of names) assert.ok(list.some((c) => name.test(c.name)), `${label}: no ${name} button (${list.map((c) => c.name)})`);
  for (const c of list) {
    assert.ok(c.height >= 43.5 && c.width >= 43.5, `${label}: ${c.name} is ${Math.round(c.width)}x${Math.round(c.height)}`);
    assert.ok(c.hit, `${label}: a tap 3 px above the bottom of ${c.name} (${Math.round(c.top)}-${Math.round(c.bottom)}) lands elsewhere`);
  }
}

try {
  for (const [width, height, insets] of SIZES) {
    const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    await (await ctx.newCDPSession(page)).send('Emulation.setSafeAreaInsetsOverride', { insets });
    page.setDefaultTimeout(20000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem('emberisle-first-game-coach', '"done"'));
    await page.goto(url);
    await page.waitForFunction(() => window.__emberisle);
    const play = page.getByRole('button', { name: 'Play', exact: true });
    if (await play.count()) await play.click();
    await page.getByRole('button', { name: 'Play with bots', exact: true }).click();
    await page.waitForFunction(() => window.__emberisle.getState().state && document.querySelector('[data-hud-stack].hud-col'));
    await page.evaluate(() => { const g = window.__emberisle; g.setState({ runBots: () => {} }); window.__base = g.getState().state; });
    const mine = [/^Build/, /^Trade$/, /^Fortune/, /^End turn$/];
    await stage(page, 'none');
    const { hand } = await controls(page, false);
    for (const kind of ['none', 'ask', 'short', 'vote']) {
      const label = `${width}x${height} your turn, ${kind}`;
      await stage(page, kind);
      const now = await controls(page, false);
      check(label, now.out, kind === 'ask' || kind === 'short' ? [...mine, /^Ask for more time$/] : mine);
      for (const [i, a] of now.out.entries()) for (const b of now.out.slice(i + 1)) {
        const apart = a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1;
        assert.ok(apart, `${label}: ${a.name} and ${b.name} overlap`);
      }
      assert.ok(Math.abs(now.hand - hand) <= 2.5, `${label}: the hand moved from ${Math.round(hand)} to ${Math.round(now.hand)}`);
    }
    // Before the roll the row takes the same place: Roll and the held fortune stay whole and the hand stays put.
    await stage(page, 'none', 0, 'roll');
    const rollHand = (await controls(page, false)).hand;
    for (const kind of ['ask', 'short', 'vote']) {
      const label = `${width}x${height} before your roll, ${kind}`;
      await stage(page, kind, 0, 'roll');
      const now = await controls(page, false);
      check(label, now.out, [/^Roll$/, /^Fortune/]);
      assert.ok(Math.abs(now.hand - rollHand) <= 2.5, `${label}: the hand moved from ${Math.round(rollHand)} to ${Math.round(now.hand)}`);
    }
    for (const kind of ['ask', 'short', 'vote']) {
      await stage(page, kind, 1);
      // Only the row's own buttons: a held fortune under them on another seat's turn still scrolls, as before.
      const theirs = (await controls(page, false)).out.filter((c) => !/^Fortune/.test(c.name));
      check(`${width}x${height} another seat's turn, ${kind}`, theirs, kind === 'vote' ? [/^No$/, /^Yes$/] : [/^Give .+ more time$/]);
    }
    for (const size of [24, 32]) {
      await page.evaluate((px) => { document.documentElement.style.fontSize = `${px}px`; }, size);
      for (const kind of ['ask', 'short', 'vote']) {
        await stage(page, kind);
        check(`${width}x${height} at ${size} px text, ${kind}`, (await controls(page, true)).out, kind === 'vote' ? mine : [...mine, /^Ask for more time$/]);
      }
    }
    await ctx.close();
    console.log(`more-time-row: ${width}x${height} ok`);
  }
  assert.deepEqual(errors, []);
  console.log('more-time-row-prove: ok');
} finally {
  await browser.close();
  await new Promise((done) => server.httpServer.close(done));
}
