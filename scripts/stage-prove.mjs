// Real useStage hook in a React/DOM fixture matching #1096's observed phone geometry.
// Sample the first RAF after shell refits; no timer or retry can hide stale placement.
import { chromium } from "./proof-browser.mjs";
import { createServer } from 'vite';

const PORT = Number(process.env.VITE_PORT) || 8490;
const probe = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useStage } from '/src/components/game/stage.ts';
const h = React.createElement;
const K = Number(new URLSearchParams(location.search).get('k') || 1);
const HOLE_TOP = Math.round(100 * K);
const HOLE_BOTTOM = innerHeight - HOLE_TOP - Math.round(288 * K);
function App() {
  const [dep, update] = useState(0);
  window.rerender = () => flushSync(() => update(n => n + 1));
  const placement = useStage(dep);
  // Faithful legacy consumer for the old-source negative control; every case still runs.
  const [ref, old] = Array.isArray(placement) ? placement : [placement];
  return h('div', { id: 'shell', style: { position: 'fixed', inset: 0,
    '--hole-top': HOLE_TOP + 'px', '--hole-bottom': HOLE_BOTTOM + 'px' } },
    h('div', { id: 'area', style: { position: 'absolute', top: 'var(--hole-top)',
      bottom: 'var(--hole-bottom)', left: 12, right: 12, display: 'flex',
      alignItems: 'center', justifyContent: 'center' } },
      h('p', { ref, id: 'moment', ...(old ? { 'data-stage': old.how,
        'data-shift': old.dy, style: { translate: '0 ' + old.dy + 'px' } } : {}) }, 'Your turn')),
    h('div', { 'data-hud-stack': true, id: 'hud' },
      h('span', { 'data-testid': 'resource-flash', id: 'gain' }, '+2')));
}
createRoot(document.getElementById('root')).render(h(App));
`;
const vite = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true },
  plugins: [{ name: 'stage-fixture', enforce: 'pre',
    resolveId(id) { if (id === '/__stage-probe.js') return '\0stage-probe'; },
    load(id) { if (id === '\0stage-probe') return probe; },
    configureServer(server) { server.middlewares.use((req, res, next) => {
      if (!req.url.startsWith('/stage-probe')) return next();
      res.setHeader('Content-Type', 'text/html');
      res.end('<style>body{margin:0}#moment{box-sizing:border-box;width:220px;height:67px;margin:0;background:white}#hud{position:fixed;left:12px;right:12px;top:calc(620px*var(--k));height:calc(190px*var(--k))}#gain{position:absolute;left:236px;top:calc(20px*var(--k));width:34px;height:22px}</style><div id="root"></div><script>document.documentElement.style.setProperty(\'--k\',new URLSearchParams(location.search).get(\'k\')||1)</script><script type="module" src="/__stage-probe.js"></script>');
    }); },
  }],
});
let browser;
let failures = 0;
const errors = [];
// The fixture's own phone geometry (390x844) stays first; the sizes after it are the supported
// Duo, SE and small-phone sizes, each touch with its safe-area insets (as win-sheet-prove does).
// The fixture was measured at 390x844: on a shorter screen its vertical positions scale by height/844.
const VIEWS = [
  { tag: '390x844', width: 390, height: 844 },
  { tag: '890x626', width: 890, height: 626, touch: true, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { tag: '626x890', width: 626, height: 890, touch: true, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { tag: '466x678', width: 466, height: 678, touch: true, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
  { tag: '320x568', width: 320, height: 568, touch: true, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
  { tag: '678x466', width: 678, height: 466, touch: true, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
  { tag: '568x320', width: 568, height: 320, touch: true, insets: { top: 0, right: 44, bottom: 0, left: 44 } },
];
// The cue (67 px) and its 8 px gap do not scale with the screen. The moved case's hole top is 500 at 844 px,
// but below about k=0.6 the room above the hud (620k) is smaller than the cue, so there the moved hole starts
// 4 px higher than the cue needs. The hole keeps its 288 size and the hud stays where it was.
const CUE = 67, GAP = 8, SLACK = 4;
let tag = '';
function check(ok, label, data) {
  console.log((ok ? 'ok  ' : 'FAIL ') + (tag ? tag + ' ' : '') + label + ' ' + JSON.stringify(data));
  if (!ok) failures++;
}
try {
  await vite.listen();
  browser = await chromium.launch();
  for (const v of VIEWS) {
    tag = v.tag;
    const K = Math.min(1, v.height / 844);
    const MOVED = Math.min(500, 620 - (CUE + GAP + SLACK) / K);
    const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, hasTouch: !!v.touch, isMobile: !!v.touch });
    const page = await ctx.newPage();
    if (v.insets) await (await ctx.newCDPSession(page)).send('Emulation.setSafeAreaInsetsOverride', { insets: v.insets });
    page.on('pageerror', e => errors.push(v.tag + ': ' + e.message));
    await page.goto('http://127.0.0.1:' + PORT + '/stage-probe?k=' + K);
    await page.waitForSelector('#moment');
    const samples = await page.evaluate(async ([K, MOVED]) => {
      const shell = document.querySelector('#shell');
      const box = id => {
        const { x, y, width, height, top, bottom, left, right } = document.querySelector(id).getBoundingClientRect();
        return { x, y, width, height, top, bottom, left, right };
      };
      const sample = label => ({ label, area: box('#area'), moment: box('#moment'),
        hud: box('#hud'), gain: box('#gain'), stage: document.querySelector('#moment').dataset.stage,
        shift: Number(document.querySelector('#moment').dataset.shift), text: document.querySelector('#moment').textContent });
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const H = innerHeight;
      const writeThenSample = (top, edge, label) => new Promise(resolve => {
        requestAnimationFrame(() => {
          shell.style.setProperty('--hole-top', Math.round(top * K) + 'px');
          shell.style.setProperty('--hole-bottom', H - Math.round(top * K) - Math.round((edge - top) * K) + 'px');
        });
        requestAnimationFrame(() => resolve(sample(label)));
      });
      const move = async (top, edge, label) => {
        shell.style.setProperty('--hole-top', Math.round(top * K) + 'px');
        shell.style.setProperty('--hole-bottom', H - Math.round(top * K) - Math.round((edge - top) * K) + 'px');
        await frame();
        return sample(label);
      };
      await frame(); await frame();
      const out = [sample('initial clear centre')];
      out.push(await move(MOVED, MOVED + 288, 'same-size position refit: first frame'));
      await frame(); out.push(sample('same-size position refit: next frame'));
      window.rerender(); out.push(sample('React dependency update while moved'));
      out.push(await move(103, 484, 'restore observed pre-refit hole'));
      await frame();
      out.push(await writeThenSample(MOVED, MOVED + 288, 'size-changing refit: writer and reader RAFs in one frame'));
      await frame(); out.push(sample('size-changing refit: next frame'));
      out.push(await move(100, 388, 'restore clear centre: first frame'));
      return out;
    }, [K, MOVED]);
    const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    for (const s of samples) {
      check(!overlaps(s.moment, s.gain) && !overlaps(s.moment, s.hud), s.label + ': no cover', s);
      check(s.moment.top >= s.area.top && s.moment.bottom <= s.area.bottom && s.text === 'Your turn',
        s.label + ': visible cue stays inside hole', { top: s.moment.top, bottom: s.moment.bottom });
      if (s.area.top === 500) check(s.stage === 'moved' && s.shift < 0 && s.moment.bottom <= s.hud.top - 8,
        s.label + ': existing least-move clearance', { stage: s.stage, shift: s.shift, bottom: s.moment.bottom });
      if (s.area.top === 100) check(s.stage === 'centre' && s.shift === 0, s.label + ': centre restored', s.stage);
      if (K < 1 && Math.abs(s.area.top - 500 * K) < 0.5) check(s.stage === 'moved' && s.shift < 0 && s.moment.bottom <= s.hud.top - 8,
        s.label + ': existing least-move clearance', { stage: s.stage, shift: s.shift, bottom: s.moment.bottom });
      if (K < 1 && MOVED < 500 && Math.abs(s.area.top - MOVED * K) < 0.5) check(s.stage === 'moved' && s.shift < 0 && s.moment.bottom <= s.hud.top - 8,
        s.label + ': least-move clearance (cue-sized moved hole)', { stage: s.stage, shift: s.shift, bottom: s.moment.bottom });
      if (K < 1 && Math.abs(s.area.top - 100 * K) < 0.5) check(s.stage === 'centre' && s.shift === 0, s.label + ': centre restored', s.stage);
    }
    check(samples[0].area.height === samples[1].area.height, 'position-only refit retains area size', samples[1].area.height);
    check(errors.length === 0, 'no browser errors', errors);
    await ctx.close();
  }
} finally {
  await browser?.close();
  await vite.close();
}
if (failures) process.exitCode = 1;
