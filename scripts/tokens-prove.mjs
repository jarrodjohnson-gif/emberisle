// #239 Debug: number tokens are rimmed and legible, and nothing is placed or wanders within 0.31 of a hex centre.
// The six checks in docs/design/tokens.md, and (#597) a seventh: in the diorama view (the default on a landscape canvas at least 900 px wide)
// every token faces the camera at its own size (#599), at most 30 % of a hex's width, overlaps no other on screen and is not hidden
// by the scenery, and its numeral is at least 11 px tall and its pips 2 px across, at 1280x720 and 960x680.
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8093;
// docs/design/tokens.md "Clear space": the 0.26 token and 0.05 of ground.
// 2026-10-16 (#624): 0.39 -> 0.31. The ring was the 0.34 token plus 0.05 and stayed 0.39 when the token shrank to 0.26
// (#599); the Hex Jelly scenes are built round a 0.33 flat pad. Owner-approved look; orchestrator OK.
const CLEAR = 0.31;
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();

const errors = [];
const fails = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ": " + detail : ""}`);
  if (!ok) fails.push(name);
};

// Check 5: WCAG 2 contrast, plain arithmetic on hex values.
const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a, b) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// Read in the page: how near each kind's scene comes to its hex's centre (jelly-board.ts clearance), and every token.
const readScene = (demoBoard) => {
  const iso = window.__isle;
  return Promise.all([import("/src/lib/game/board.ts"), import("/src/lib/scene/isle-renderer.ts")]).then(([board, { topOf }]) => {
    const { worldOfHex } = board;
    const hexes = (demoBoard ? board.demoBoard() : window.__emberisle.getState().state).hexes;
    const margins = Object.entries(iso.jellyBoard.clearance(0.6)).map(([prop, c]) => ({ prop: `${prop} (${c.what})`, margin: c.min }));
    const tokens = iso.land.children
      .filter((o) => o.userData?.token != null)
      .map((g) => {
        const [disc, label] = g.children;
        const hex = hexes.find((h) => {
          const w = worldOfHex(h);
          return Math.abs(w.x - g.position.x) < 1e-6 && Math.abs(w.z - g.position.z) < 1e-6;
        });
        const img = label.material.map.image;
        const row = img.getContext("2d").getImageData(0, 196, 256, 1).data;
        const runs = [];
        let len = 0;
        for (let x = 0; x <= 256; x++) {
          const dark = x < 256 && row[x * 4 + 3] > 0 && 0.299 * row[x * 4] + 0.587 * row[x * 4 + 1] + 0.114 * row[x * 4 + 2] < 128;
          if (dark) len++;
          else if (len) (runs.push(len), (len = 0));
        }
        return {
          n: g.userData.token,
          rim: disc.material.color.getHexString(),
          rTop: disc.geometry.parameters.radiusTop,
          rLabel: label.geometry.parameters.radius,
          // A tilted token (the diorama view) is lifted onto its near edge by `lift`.
          dy: g.position.y - g.userData.lift - topOf(hex.terrain),
          runs,
        };
      });
    return { margins, tokens };
  });
};

const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 500 } });
  // The full Hex Jelly scenes, where software GL would build the lite board (jelly-board.md).
  await page.addInitScript(() => localStorage.setItem("emberisle-jelly", "full"));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__isle?.landReady && window.__isle.land.children.length > 30, null, { timeout: 120_000 });

  const demo = await page.evaluate(readScene, true);
  await page.getByRole("button", { name: "Play with bots", exact: true }).click();
  await page.waitForFunction(() => window.__emberisle.getState().screen === "play" && window.__emberisle.getState().state && window.__isle.landReady, null, { timeout: 120_000 });
  // Wait for the practice board itself: all 18 tokens sit on the practice state's hexes and show that hex's pip (the title demo's board
  // differs), each label canvas is drawn, and the renderer has put out a few frames. The predicate is synchronous (Playwright treats a
  // returned Promise as truthy). Fails with the state it saw if that never happens.
  await page.evaluate(async () => {
    window.__worldOfHex = (await import("/src/lib/game/board.ts")).worldOfHex;
  });
  await page
    .waitForFunction(
      () => {
        const iso = window.__isle;
        const hexes = window.__emberisle.getState().state?.hexes ?? [];
        const tokens = iso.land.children.filter((o) => o.userData?.token != null);
        window.__tokensWait = `${tokens.length} tokens, ${hexes.length} hexes`;
        if (!iso.jellyBoard || tokens.length !== 18) return false;
        const placed = tokens.every((g) => {
          const h = hexes.find((x) => {
            const w = window.__worldOfHex(x);
            return Math.abs(w.x - g.position.x) < 1e-6 && Math.abs(w.z - g.position.z) < 1e-6;
          });
          return h && h.pip === g.userData.token && g.children[1]?.material?.map?.image?.getContext;
        });
        if (!placed) return false;
        window.__tokensRenders ??= iso.renders;
        return iso.renders > window.__tokensRenders + 2;
      },
      null,
      { timeout: 10_000, polling: 100 },
    )
    .catch(async (e) => {
      throw new Error(`practice board never settled (${await page.evaluate(() => window.__tokensWait)}): ${e.message}`);
    });
  const practice = await page.evaluate(readScene, false);

  // 1. Clear space on placement, both boards.
  for (const [name, s] of [["title demo", demo], ["practice", practice]]) {
    const worst = Math.min(...s.margins.map((m) => m.margin));
    check(`1 placement clear (${name})`, s.margins.length === 6 && worst >= CLEAR - 1e-9, `${s.margins.length} kinds, nearest point ${worst.toFixed(3)}, ${s.margins.find((m) => m.margin === worst)?.prop}`);
  }

  // 2. Clear space while wandering: everything on every kind's scene as it lives, every 100 ms for 10 s.
  const wander = await page.evaluate(async () => {
    const jelly = window.__isle.jellyBoard;
    let worst = Infinity;
    let what = "";
    let samples = 0;
    for (let i = 0; i < 100; i++) {
      for (const [kind, c] of Object.entries(jelly.clearance(0.6))) {
        if (c.min < worst) [worst, what] = [c.min, `${kind} (${c.what})`];
        samples++;
      }
      // Deliberate: this is the observation window (100 samples over 10 s of wandering), not a wait for an event.
      await new Promise((r) => setTimeout(r, 100));
    }
    return { worst, what, samples };
  });
  check("2 wander clear", wander.samples > 0 && wander.worst >= CLEAR - 1e-9, `${wander.samples} samples, nearest point ${wander.worst.toFixed(3)}, ${wander.what}`);

  // 3. Token geometry, 4. rim rule, 6. pips, on both boards.
  for (const [name, s] of [["title demo", demo], ["practice", practice]]) {
    const t = s.tokens;
    check(`3 token geometry (${name})`, t.length === 18 && t.every((k) => k.rTop === 0.26 && k.rLabel === 0.245 && Math.abs(k.dy - 0.04) < 1e-9), `${t.length} tokens`);
    check(`4 rim rule (${name})`, t.every((k) => k.rim === (k.n === 6 || k.n === 8 ? "b3261e" : "6b3f22")));
    const fives = t.filter((k) => k.n === 5);
    check(
      `6 pips on canvas (${name})`,
      fives.length > 0 && fives.every((k) => k.runs.length === 4 && k.runs.every((r) => r >= 27 && r <= 29)),
      fives.map((k) => k.runs.join("/")).join(" "),
    );
  }

  // 7. The diorama view (#597), the default on a landscape canvas at least 900 px wide: each token turned to the camera's azimuth and tilted
  // toward it; the numeral's height and a pip's width measured on screen, from the label's own canvas (the glyph's dark
  // rows, a pip's 28 px) through the camera; each disc its own size and at most 30 % of a hex's width on screen, no two
  // discs overlapping on screen (their rims' 24 points, projected), and no numeral behind the scenery (a segment from the
  // eye to five points across the glyph meets nothing opaque in the jelly scenes, jelly-board.ts occludes).
  // Where the diorama is the default: 1280x720, and 960x680 (#625: the diorama needs a 420 px hole, so 960x600 now defaults to overhead; 680 is the shortest 960 px canvas that keeps the diorama), near the narrowest canvas that gets it (900 wide).
  for (const [width, height, phone] of [[1280, 720, false], [960, 680, false]]) {
    const ctx = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone });
    await ctx.addInitScript(() => localStorage.setItem("emberisle-jelly", "full"));
    const p = await ctx.newPage();
    p.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    p.on("pageerror", (e) => errors.push(String(e)));
    await p.goto(`http://127.0.0.1:${PORT}/`);
    await p.getByRole("button", { name: "Play with bots", exact: true }).click();
    await p.waitForFunction(() => window.__emberisle.getState().screen === "play" && window.__isle?.lastState && window.__isle.landReady && window.__isle.fit && !window.__isle.refitDue && !window.__isle.glide, null, { timeout: 120_000 });
    await p.waitForFunction((r) => window.__isle.renders > r + 2, await p.evaluate(() => window.__isle.renders));
    const m = await p.evaluate(() => {
      const isle = window.__isle;
      const az = isle.orbit.getAzimuthalAngle();
      const at = (label, cx, cy) => {
        const v = label.localToWorld(new label.position.constructor((cx / 128 - 1) * 0.245, (1 - cy / 128) * 0.245, 0));
        return isle.screenAt(v.x, v.y, v.z);
      };
      const len = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
      const V = isle.persp.position.constructor;
      const right = new V().setFromMatrixColumn(isle.persp.matrixWorld, 0);
      // A disc's rim on screen, and whether a point is inside a convex polygon (either winding).
      const rim = (g) => Array.from({ length: 24 }, (_, i) => {
        const v = g.localToWorld(new V(0.26 * Math.cos((i * Math.PI) / 12), 0.025, 0.26 * Math.sin((i * Math.PI) / 12)));
        return isle.screenAt(v.x, v.y, v.z);
      });
      const inside = (pt, poly) => {
        let sign = 0;
        for (let i = 0; i < poly.length; i++) {
          const [a, b] = [poly[i], poly[(i + 1) % poly.length]];
          const c = Math.sign((b.x - a.x) * (pt.y - a.y) - (b.y - a.y) * (pt.x - a.x));
          if (c && sign && c !== sign) return false;
          sign ||= c;
        }
        return true;
      };
      const groups = isle.land.children.filter((o) => o.userData?.token != null);
      groups.forEach((g) => g.updateMatrixWorld(true));
      const rims = groups.map(rim);
      const overlaps = [];
      for (let i = 0; i < rims.length; i++)
        for (let j = i + 1; j < rims.length; j++)
          if (rims[i].some((q) => inside(q, rims[j])) || rims[j].some((q) => inside(q, rims[i]))) overlaps.push(`${groups[i].userData.token}/${groups[j].userData.token}`);
      return {
        view: isle.view,
        overlaps,
        tokens: groups.map((g, gi) => {
          const label = g.children[1];
          g.updateMatrixWorld(true);
          const img = label.material.map.image.getContext("2d").getImageData(0, 0, 256, 186).data;
          const rows = [];
          for (let y = 0; y < 186; y++)
            for (let x = 0; x < 256; x++) {
              const i = (y * 256 + x) * 4;
              if (img[i + 3] > 0 && 0.299 * img[i] + 0.587 * img[i + 1] + 0.114 * img[i + 2] < 128) { rows.push(y); break; }
            }
          const n = g.userData.token;
          const pips = 6 - Math.abs(n - 7);
          const px = 128 - ((pips - 1) * 32) / 2;
          // The hex's width across the screen at the token, against the disc's widest span on screen.
          const hexPx = len(isle.screenAt(g.position.x - right.x * 0.97, g.position.y, g.position.z - right.z * 0.97), isle.screenAt(g.position.x + right.x * 0.97, g.position.y, g.position.z + right.z * 0.97));
          const xs = rims[gi].map((q) => q.x);
          const discPx = Math.max(...xs) - Math.min(...xs);
          // Five points across the glyph; one is hidden when the scenery (a hill, a tree, a building) is nearer the eye along the
          // ray to it.
          const top = rows[0], bottom = rows[rows.length - 1] + 1, mid = (top + bottom) / 2;
          const hits = [];
          for (const [cx, cy] of [[128, mid], [128, top + 4], [128, bottom - 4], [88, mid], [168, mid]]) {
            const v = label.localToWorld(new V((cx / 128 - 1) * 0.245, (1 - cy / 128) * 0.245, 0.005));
            const hit = isle.jellyBoard.occludes(isle.persp.position, v);
            if (hit) hits.push(hit);
          }
          return {
            n,
            scale: g.scale.x,
            share: discPx / hexPx,
            hidden: hits.length,
            hits,
            facing: Math.abs(g.rotation.y - az) < 1e-6 && g.rotation.x > 0.3,
            numeral: len(at(label, 128, rows[0]), at(label, 128, rows[rows.length - 1] + 1)),
            pip: Math.min(len(at(label, px - 14, 196), at(label, px + 14, 196)), len(at(label, px, 182), at(label, px, 210))),
          };
        }),
      };
    });
    const t = m.tokens;
    const low = (k) => t.reduce((a, b) => (b[k] < a[k] ? b : a));
    check(`7 diorama tokens face the camera (${width}x${height})`, m.view === "diorama" && t.length === 18 && t.every((k) => k.facing), `${t.filter((k) => k.facing).length} of ${t.length}`);
    check(`7 diorama numerals at least 11 px tall (${width}x${height})`, t.every((k) => k.numeral >= 11), `smallest ${low("numeral").numeral.toFixed(1)} px (the ${low("numeral").n})`);
    check(`7 diorama pips at least 2 px across (${width}x${height})`, t.every((k) => k.pip >= 2), `smallest ${low("pip").pip.toFixed(2)} px (the ${low("pip").n})`);
    const big = t.reduce((a, b) => (b.share > a.share ? b : a));
    check(`7 diorama discs their own size, at most 30 % of a hex across (${width}x${height})`, t.every((k) => k.scale === 1 && k.share <= 0.3), `largest ${(big.share * 100).toFixed(1)} % (the ${big.n}, ${big.scale.toFixed(3)}x)`);
    check(`7 diorama discs never overlap on screen (${width}x${height})`, m.overlaps.length === 0, m.overlaps.join(" "));
    check(
      `7 no numeral behind the scenery (${width}x${height})`,
      t.every((k) => k.hidden === 0),
      t
        .filter((k) => k.hidden)
        .map((k) => {
          const detail = k.hits
            .map((h) => `hit (${h.point.x.toFixed(3)}, ${h.point.y.toFixed(3)}, ${h.point.z.toFixed(3)}) on ${h.kind} seed ${h.seed}`)
            .join("; ");
          return `the ${k.n}: ${k.hidden} of 5 points (${detail})`;
        })
        .join(", ") || "0 of 90 points",
    );
    // 7 (#3001): the board is random, so the forest that once stood in front of a number is built every run: its scene seed, on
    // the hex down and right of the token, under every turn that seed deals (one hex of each, in the same place).
    const forest = await p.evaluate(async () => {
      const [{ JellyBoard }, { worldOfHex }, { TILE_Y }] = await Promise.all(["jelly-board.ts", "../game/board.ts", "jelly-dims.ts"].map((f) => import(`/src/lib/scene/${f}`)));
      const isle = window.__isle;
      const V = isle.persp.position.constructor;
      const hexes = isle.lastState.hexes;
      const at = (q, r) => worldOfHex(hexes.find((h) => h.q === q && h.r === r));
      const [tree, token] = [at(-1, 0), at(-1, -1)];
      const board = await JellyBoard.create(["a", "b"].map((id) => ({ id, terrain: "timber", q: -1, r: 0, x: tree.x, z: tree.z, y: TILE_Y })), () => 2279501373, async () => true);
      board.group.updateMatrixWorld(true);
      // The five points of every number on the table now, moved to the token under test.
      let points = 0, hidden = 0;
      for (const g of isle.land.children.filter((o) => o.userData?.token != null)) {
        g.updateMatrixWorld(true);
        const label = g.children[1];
        const img = label.material.map.image.getContext("2d").getImageData(0, 0, 256, 186).data;
        const rows = [];
        for (let i = 0; i < img.length; i += 4)
          if (img[i + 3] > 0 && 0.299 * img[i] + 0.587 * img[i + 1] + 0.114 * img[i + 2] < 128) rows.push(Math.floor(i / 1024));
        const top = rows[0], bottom = rows[rows.length - 1] + 1, mid = (top + bottom) / 2;
        for (const [cx, cy] of [[128, mid], [128, top + 4], [128, bottom - 4], [88, mid], [168, mid]]) {
          const v = label.localToWorld(new V((cx / 128 - 1) * 0.245, (1 - cy / 128) * 0.245, 0.005)).sub(g.position);
          points++;
          if (board.occludes(isle.persp.position, v.add(new V(token.x, g.position.y, token.z)))) hidden++;
        }
      }
      board.dispose();
      return { points, hidden };
    });
    check(`7 forest seed 2279501373 hides no number (${width}x${height})`, forest.points === 90 && forest.hidden === 0, `${forest.hidden} of ${forest.points} points`);
    // 8 (#633): the wayfarer, standing on each numbered hex in turn, hides none of its numeral's five points, in the diorama
    // and in the overhead view (he stands beside the token).
    for (const view of ["diorama", "overhead"]) {
      const w = await p.evaluate((view) => {
        const isle = window.__isle;
        isle.setView(view);
        const st = structuredClone(isle.lastState);
        const V = isle.persp.position.constructor;
        const cam = view === "diorama" ? isle.persp : isle.ortho;
        const hidden = [];
        for (const h of st.hexes.filter((x) => x.pip != null)) {
          st.robberHex = h.id;
          st.seq += 1;
          isle.setBoard(st, isle.lastHi, false);
          isle.walk = null;
          isle.wayfarer.position.copy(isle.robberTarget);
          isle.wayfarer.updateMatrixWorld(true);
          cam.updateMatrixWorld();
          const g = isle.land.children.find((o) => o.userData?.hex === h.id && o.userData?.token != null);
          g.updateMatrixWorld(true);
          const label = g.children[1];
          const rc = new isle.raycaster.constructor();
          const n = [[128, 93], [128, 50], [128, 136], [88, 93], [168, 93]].filter(([cx, cy]) => {
            const v = label.localToWorld(new V((cx / 128 - 1) * 0.245, (1 - cy / 128) * 0.245, 0));
            const ndc = v.clone().project(cam);
            rc.setFromCamera({ x: ndc.x, y: ndc.y }, cam);
            const far = rc.ray.origin.distanceTo(v) - 0.005;
            return rc.intersectObject(isle.wayfarer, true).some((x) => x.distance < far);
          }).length;
          if (n) hidden.push(`the ${h.pip}: ${n} of 5`);
        }
        isle.setView("diorama");
        return hidden;
      }, view);
      check(`8 the wayfarer hides no numeral (${view}, ${width}x${height})`, w.length === 0, w.join(", ") || "18 hexes clear");
    }
    await ctx.close();
  }
} finally {
  await browser.close();
  await vite.close();
}

// 5. Contrast, from the hex values.
const caps = { timber: "#2f6b3a", clay: "#b5522a", wool: "#8fbf5a", grain: "#e0b13a", ore: "#6e7580", waste: "#c4a574" };
for (const [k, cap] of Object.entries(caps)) {
  const best = Math.max(contrast("#f4ead6", cap), contrast("#6b3f22", cap));
  check(`5 contrast on ${k}`, best >= 3.0, best.toFixed(2));
}
check("5 red on cream", contrast("#b3261e", "#f4ead6") >= 4.5, contrast("#b3261e", "#f4ead6").toFixed(2));
check("5 dark on cream", contrast("#1c1916", "#f4ead6") >= 7, contrast("#1c1916", "#f4ead6").toFixed(2));

check("no console errors", errors.length === 0, errors.join(" | "));
if (fails.length) {
  console.error("tokens-prove FAILED:", fails.join(", "));
  process.exit(1);
}
console.log("tokens-prove ok");
