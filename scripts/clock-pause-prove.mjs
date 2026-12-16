// #2266: no proof may pause Playwright's clock at a target read from the page's running clock. Between the read and the
// pause the clock keeps running, so a slow round trip puts the target in the past and pauseAt throws "Cannot fast-forward
// to the past" (CI run 49090518923). Pause with pauseHealthClock (scripts/health-clock.mjs) instead: it fixes the wall
// clock first, so the target can never be behind it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

// The argument text of every pauseAt( call, with balanced parentheses.
function pauseArgs(src) {
  const out = [];
  for (let i = src.indexOf("pauseAt("); i >= 0; i = src.indexOf("pauseAt(", i + 1)) {
    let depth = 0;
    let j = i + "pauseAt".length;
    for (; j < src.length; j++) {
      if (src[j] === "(") depth++;
      else if (src[j] === ")" && --depth === 0) break;
    }
    out.push({ line: src.slice(0, i).split("\n").length, arg: src.slice(i + "pauseAt(".length, j) });
  }
  return out;
}
const racy = (arg) => /Date\.now\b|\bevaluate\s*\(/.test(arg);

// The detector catches both calls that failed before #2266 and passes the shared helper's.
assert.ok(racy(pauseArgs("await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 2000);")[0].arg));
assert.ok(racy(pauseArgs("await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));")[0].arg));
assert.ok(!racy(pauseArgs("await page.clock.pauseAt(clockStart);")[0].arg));

const dir = new URL("./", import.meta.url);
const bad = [];
let seen = 0;
for (const name of readdirSync(dir).filter((f) => /\.(mjs|js|ts)$/.test(f))) {
  for (const { line, arg } of pauseArgs(readFileSync(new URL(name, dir), "utf8"))) {
    if (name === "clock-pause-prove.mjs") continue;
    seen++;
    if (racy(arg)) bad.push(`scripts/${name}:${line}: pauseAt(${arg.replace(/\s+/g, " ")})`);
  }
}
assert.ok(seen > 0, "found no pauseAt call to check");
if (bad.length) {
  console.error(`FAIL ${bad.length} pauseAt target(s) read from a running page clock; use pauseHealthClock (scripts/health-clock.mjs):`);
  for (const b of bad) console.error(`  ${b}`);
  process.exit(1);
}
console.log(`clock-pause-prove: ${seen} pauseAt calls checked, none reads its target from a running page clock`);
