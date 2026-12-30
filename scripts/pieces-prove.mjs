// #238: pieces read in every seat colour. The five checks in docs/design/pieces.md; no browser.
import { PLAYER_COLORS } from "../src/lib/game/types.ts";
import { PAINT, RIM } from "../src/lib/scene/palette.ts";
import { HEX_SIZE } from "../src/lib/game/hex.ts";
import { makeJellyOutpost, makeJellyPath, makeJellyStronghold } from "../src/lib/scene/pieces-jelly.ts";
import { Color } from "three";

const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

const fails = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${detail}`);
  if (!ok) fails.push(name);
};

const grounds = [...Object.entries(PAINT).map(([k, v]) => [k, v[0]]), ["beach", "#e8d7b0"]];
const f = (n) => n.toFixed(2);

console.log("Rim contrast against each ground (WCAG 2)");
console.log(["rim", ...grounds.map((g) => g[0]), "min"].join("\t"));
for (const [name, hex] of Object.entries(RIM)) {
  const r = grounds.map(([, g]) => contrast(hex, g));
  console.log([name, ...r.map(f), f(Math.min(...r))].join("\t"));
}
const best = grounds.map(([, g]) => Math.max(contrast(RIM.light, g), contrast(RIM.dark, g)));
console.log(["max", ...best.map(f), f(Math.min(...best))].join("\t"));

console.log("\nSeat against its rims");
console.log("seat\tvs light\tvs dark\tbetter");
const seatBest = PLAYER_COLORS.map((c) => {
  const l = contrast(c, RIM.light);
  const d = contrast(c, RIM.dark);
  console.log([c, f(l), f(d), f(Math.max(l, d))].join("\t"));
  return Math.max(l, d);
});
console.log("");

check("1 rims against every ground >= 3.0", Math.min(...best) >= 3, `min ${f(Math.min(...best))}`);
const rr = contrast(RIM.light, RIM.dark);
check("2 rims against each other >= 7", rr >= 7, f(rr));
check("3 every seat against a rim >= 3.0", Math.min(...seatBest) >= 3, `min ${f(Math.min(...seatBest))}`);
check("4 table printed", true, "above");
const len = HEX_SIZE * 0.9;
// The widest piece: the jelly keep's ring, r 0.24 at K 1.15 (pieces-jelly.ts); the slab keep was 0.54.
const foot = 2 * 0.24 * 1.15;
check("5 footprint < HEX_SIZE / 2", foot < HEX_SIZE / 2, `${f(foot)} < ${f(HEX_SIZE / 2)}`);
check("5 plank len - 0.12 > 0.8", len - 0.12 > 0.8, f(len - 0.12));

// Check 5 again on the pieces the game builds, not on numbers typed here: the ground a building covers, and how much of the path is
// the seat's colour. The renderer builds a path 0.9 of the seam long (`len`).
const seat = PLAYER_COLORS[0];
const across = (mesh) => {
  const p = mesh.geometry.attributes.position;
  let r = 0;
  for (let i = 0; i < p.count; i++) r = Math.max(r, Math.hypot(p.getX(i), p.getZ(i)));
  return 2 * r;
};
// A base ring flares 3% to its foot (`disc` in pieces-jelly.ts), so the widest piece as built is `foot` and that flare, and no wider.
const built = [makeJellyOutpost, makeJellyStronghold].map((make) => across(make(seat)));
check("5 the footprint above is the widest building's as built", Math.abs(Math.max(...built) - foot * 1.03) < 0.001, `outpost ${built[0].toFixed(3)}, stronghold ${built[1].toFixed(3)}, want ${(foot * 1.03).toFixed(3)}`);
{
  const { position, color } = makeJellyPath(seat, len).geometry.attributes;
  const want = new Color(seat);
  const z = [];
  for (let i = 0; i < position.count; i++) if (Math.hypot(color.getX(i) - want.r, color.getY(i) - want.g, color.getZ(i) - want.b) < 0.01) z.push(position.getZ(i));
  const plank = z.length ? Math.max(...z) - Math.min(...z) : 0;
  check("5 the built path's seat-coloured plank > 0.8 and no longer than the path", plank > 0.8 && plank <= len, `${f(plank)} of ${f(len)}`);
}

if (fails.length) {
  console.log("FAIL: " + fails.join(", "));
  process.exit(1);
}
console.log("ok");
