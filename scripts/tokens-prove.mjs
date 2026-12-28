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

// Check 5: WCAG 2 contrast of two colours.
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
    check(`4 rim rule (${name})`, t.every((k) => k.rim === (k.n === 6 || k.n === 8 ? "861a15" : "6b3f22")));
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

  // 5. Contrast on the drawn board (Fable decision 26, 2026-12-27): the token's edge or its face against the ground it sits on,
  // at least 3:1, for a red and a black token on every kind of land that has numbers, on a desktop and on a phone from above.
  // Every colour is read from the screenshot or the token's own canvas; none is typed here.
  const reader = await browser.newPage();
  for (const [name, options, view] of [
    ["desktop", { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 }, "diorama"],
    ["phone", { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }, "overhead"],
  ]) {
    const ctx = await browser.newContext(options);
    await ctx.addInitScript(() => localStorage.setItem("emberisle-jelly", "full"));
    const p = await ctx.newPage();
    p.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    p.on("pageerror", (e) => errors.push(String(e)));
    await p.goto(`http://127.0.0.1:${PORT}/`);
    await p.getByRole("button", { name: "Play with bots", exact: true }).click();
    const settled = () => p.waitForFunction(() => window.__emberisle.getState().screen === "play" && window.__isle?.lastState && window.__isle.landReady && window.__isle.fit && !window.__isle.refitDue && !window.__isle.glide, null, { timeout: 120_000 });
    await settled();
    // Where a token's edge and the ground just past it are on screen, at 72 angles round it; null where out of sight.
    await p.evaluate(async (view) => {
      const { topOf, TOKEN_R, TOKEN_FACE } = await import("/src/lib/scene/isle-renderer.ts");
      const isle = window.__isle;
      const V = isle.persp.position.constructor;
      const shown = (v) => isle.screenAt(v.x, v.y, v.z);
      const around = (point) => Array.from({ length: 72 }, (_, i) => point(Math.cos((i * Math.PI) / 36), Math.sin((i * Math.PI) / 36)));
      // Only what the eye sees counts as the token's edge or its ground: a point behind the scenery (a mine's roof) or behind the
      // token itself shows something else.
      const cam = view === "diorama" ? isle.persp : isle.ortho;
      const rc = new isle.raycaster.constructor();
      const seen = (v, token) => {
        const back = view === "diorama" ? cam.position.clone().sub(v).normalize() : cam.getWorldDirection(new V()).negate();
        rc.set(v, back);
        return !(token && rc.intersectObject(token, true).length) && !isle.jellyBoard.occludes(v.clone().addScaledVector(back, 3), v);
      };
      window.__tokenRing = (g) => {
        cam.updateMatrixWorld();
        g.updateMatrixWorld(true);
        const disc = g.children[0];
        const top = disc.geometry.parameters.height / 2;
        const land = topOf(isle.lastState.hexes.find((h) => h.id === g.userData.hex).terrain);
        return {
          // Points across the edge's own width, inside to outside.
          edge: around((x, z) => [0, 0.25, 0.5, 0.75, 1].map((f) => TOKEN_FACE + f * (TOKEN_R - TOKEN_FACE)).map((r) => disc.localToWorld(new V(x * r, top, z * r))))
            .map((across) => (seen(across[2].clone().setY(across[2].y + 0.02)) ? across.map(shown) : null)),
          ground: around((x, z) => new V(g.position.x + x * (TOKEN_R + 0.04), land + 0.02, g.position.z + z * (TOKEN_R + 0.04)))
            .map((v) => (seen(v, g) ? shown(v.setY(v.y - 0.02)) : null)),
        };
      };
    }, view);
    // The numbers are dealt at random, so a red and a black one are put on each kind of land: 8 and 9 on two of its hexes. The scenery
    // follows the number, and a mountain can hide most of the ground round a token: that kind then gets the next hex along.
    const kinds = await p.evaluate(() => [...new Set(window.__isle.lastState.hexes.filter((h) => h.pip != null).map((h) => h.terrain))].sort());
    const turn = Object.fromEntries(kinds.map((k) => [k, 0]));
    let dealt = [];
    for (let deal = 0; deal < 4; deal++) {
      dealt = await p.evaluate((turn) => {
        const st = structuredClone(window.__isle.lastState);
        const dealt = Object.entries(turn).flatMap(([k, n]) => {
          const of = st.hexes.filter((x) => x.terrain === k && x.pip != null);
          return [8, 9].map((pip, i) => {
            const h = of[(n + i) % of.length];
            h.pip = pip;
            return { id: h.id, k, pip };
          });
        });
        window.__emberisle.setState({ state: st });
        return dealt;
      }, turn);
      await p.waitForFunction((dealt) => dealt.every((d) => window.__isle.land.children.some((o) => o.userData?.hex === d.id && o.userData.token === d.pip)), dealt, { timeout: 60_000 });
      await settled();
      const hidden = await p.evaluate((dealt) => dealt.filter((d) => {
        const { edge, ground } = window.__tokenRing(window.__isle.land.children.find((o) => o.userData?.hex === d.id && o.userData.token != null));
        return edge.filter((e, i) => e && ground[i]).length < 24;
      }).map((d) => d.k), dealt);
      if (!hidden.length) break;
      for (const k of new Set(hidden)) turn[k]++;
    }
    await p.addStyleTag({ content: "body * { visibility: hidden !important } canvas { visibility: visible !important }" });
    await p.waitForFunction((r) => window.__isle.renders > r + 3, await p.evaluate(() => window.__isle.renders), { timeout: 60_000 });
    const at = await p.evaluate(async (dealt) => {
      const { TOKEN_FACE } = await import("/src/lib/scene/isle-renderer.ts");
      const isle = window.__isle;
      const V = isle.persp.position.constructor;
      const shown = (v) => isle.screenAt(v.x, v.y, v.z);
      const tokens = isle.land.children.filter((o) => dealt.includes(o.userData?.hex) && o.userData.token != null).map((g) => {
        g.updateMatrixWorld(true);
        const label = g.children[1];
        const hex = isle.lastState.hexes.find((h) => h.id === g.userData.hex);
        // The face is the most common solid colour of the token's canvas and the ink the next one. The face is then read on
        // screen at spots with nothing but face within 14 px of them on the canvas, away from the edge and the numeral.
        const c = label.material.map.image;
        const img = c.getContext("2d").getImageData(0, 0, 256, 256).data;
        const px = (x, y) => [...img.slice((y * 256 + x) * 4, (y * 256 + x) * 4 + 3)];
        const count = {};
        for (let y = 0; y < 256; y += 2) for (let x = 0; x < 256; x += 2) if (img[(y * 256 + x) * 4 + 3] === 255) count[px(x, y)] = (count[px(x, y)] ?? 0) + 1;
        const [face, ink] = Object.entries(count).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k]) => k.split(",").map(Number));
        const plain = [];
        for (let y = 16; y < 240; y += 6)
          for (let x = 16; x < 240; x += 6) {
            if (Math.hypot(x - 128, y - 128) > 98) continue;
            let clear = true;
            for (let dy = -14; clear && dy <= 14; dy += 2) for (let dx = -14; clear && dx <= 14; dx += 2) clear = String(px(x + dx, y + dy)) === String(face);
            if (clear) plain.push(shown(label.localToWorld(new V((x / 128 - 1) * TOKEN_FACE, (1 - y / 128) * TOKEN_FACE, 0))));
          }
        return {
          n: g.userData.token,
          terrain: hex.terrain,
          canvas: { face, ink },
          face: plain,
          ...window.__tokenRing(g),
        };
      });
      return { view: isle.view, tokens };
    }, dealt.map((d) => d.id));
    const shot = await p.screenshot(process.env.TOKENS_SHOT ? { path: `${process.env.TOKENS_SHOT}-${name}.png` } : {});
    // The face is the median of its spots, channel by channel. An angle counts where both the edge and the ground are in sight. The
    // edge is the median over all of them; `side` is the median within 10 degrees of the angle, so a half that is pale shows.
    const read = await reader.evaluate(async ({ png, tokens, scale }) => {
      const im = new Image();
      im.src = `data:image/png;base64,${png}`;
      await im.decode();
      const c = Object.assign(document.createElement("canvas"), { width: im.width, height: im.height });
      const x = c.getContext("2d", { willReadFrequently: true });
      x.drawImage(im, 0, 0);
      const at = (q) => x.getImageData(Math.round(q.x * scale), Math.round(q.y * scale), 1, 1).data;
      // On a phone the edge is about one drawn pixel wide, so its middle is part face: at each angle its darkest pixel counts.
      const light = (d) => 0.2126 * d[0] + 0.7152 * d[1] + 0.0722 * d[2];
      const darkest = (points) => points.reduce((a, b) => (light(at(b)) < light(at(a)) ? b : a));
      const median = (points) => {
        const all = points.map(at);
        return [0, 1, 2].map((i) => all.map((d) => d[i]).sort((a, b) => a - b)[all.length >> 1]);
      };
      return tokens.map((t) => {
        const rim = t.edge.map((across) => across && darkest(across));
        const near = (i) => [-2, -1, 0, 1, 2].map((d) => rim[(i + d + rim.length) % rim.length]).filter(Boolean);
        const angles = t.ground.flatMap((g, i) => (g && rim[i] ? [{ side: median(near(i)), ground: [...at(g)].slice(0, 3) }] : []));
        return { ...t, spots: t.face.length, face: median(t.face), edge: median(rim.filter(Boolean)), angles };
      });
    }, { png: shot.toString("base64"), tokens: at.tokens, scale: options.deviceScaleFactor });
    const hex = (c) => `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
    check(`5 the ${name} view`, at.view === view && read.length === 10 && kinds.length === 5 && read.every((t) => t.spots >= 10 && t.angles.length >= 16), `${at.view}, ${read.length} tokens, ${kinds.join(" ")}, at least ${Math.min(...read.map((t) => t.spots))} spots on a face and ${Math.min(...read.map((t) => t.angles.length))} of 72 angles in sight`);
    for (const kind of kinds)
      for (const [ink, hot] of [["red", true], ["black", false]]) {
        const some = read.filter((t) => t.terrain === kind && (t.n === 6 || t.n === 8) === hot).map((t) => {
          // At each angle the edge or the face, whichever is clearer, against the ground right there: half of an ore token's ground
          // can lie in a mountain's shade, and no one colour stands for both halves.
          const against = (edgeAt) => t.angles.map((a) => Math.max(contrast(hex(edgeAt(a)), hex(a.ground)), contrast(hex(t.face), hex(a.ground)))).sort((a, b) => a - b);
          const good = (each) => each.filter((c) => c >= 3.0).length / each.length;
          const each = against(() => t.edge);
          // The same with the edge as it is at that angle, for an edge that is dark on one side only. On a phone the edge is one blurred
          // pixel wide, too thin to read angle by angle; there half an edge gone already fails the first reading.
          const sides = name === "phone" ? null : against((a) => a.side);
          return { ...t, best: each[each.length >> 1] ?? 0, share: Math.min(good(each), sides ? good(sides) : 1), sides: sides ? sides[sides.length >> 1] ?? 0 : Infinity };
        });
        const low = some.sort((a, b) => a.best - b.best)[0];
        check(`5 a ${ink} token stands out on ${kind} (${name})`, some.length > 0 && low.best >= 3.0 && some.every((t) => t.sides >= 3.0 && t.share >= 2 / 3), low && `${low.best.toFixed(2)}, at least 3 at ${Math.floor(100 * Math.min(...some.map((t) => t.share)))} % of the angles, the ${low.n}: edge ${hex(low.edge)}, face ${hex(low.face)}`);
      }
    for (const [ink, hot, least] of [["red", true, 4.5], ["dark", false, 7]]) {
      const some = read.filter((t) => (t.n === 6 || t.n === 8) === hot).map((t) => contrast(hex(t.canvas.ink), hex(t.canvas.face)));
      check(`5 ${ink} on cream (${name})`, some.length > 0 && Math.min(...some) >= least, some.length ? Math.min(...some).toFixed(2) : "none");
    }
    await ctx.close();
  }
} finally {
  await browser.close();
  await vite.close();
}

check("no console errors", errors.length === 0, errors.join(" | "));
if (fails.length) {
  console.error("tokens-prove FAILED:", fails.join(", "));
  process.exit(1);
}
console.log("tokens-prove ok");
