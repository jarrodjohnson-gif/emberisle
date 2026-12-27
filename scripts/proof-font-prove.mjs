// Text in a proof is as wide here as in CI. The game's own font stack must measure the same as DejaVu Sans, the font CI's
// Chromium falls back to, in a browser from scripts/proof-browser.mjs. In CI this also notices a runner image whose default
// font has changed, before a hundred layout checks do.
// PROOF_FONT=system must leave the machine's own font alone.
// Run: npm run proof-font-prove
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
const stacks = ["font-ui", "font-numeral", "font-display"].map((name) => {
  const value = css.match(new RegExp(`--${name}: ([^;]+);`))?.[1];
  assert.ok(value, `src/styles.css has --${name}`);
  return [name, value];
});

const measure = async (env) => {
  const browser = await chromium.launch({ env });
  try {
    const page = await browser.newPage();
    return await page.evaluate((list) => {
      const width = (family) => {
        const span = document.createElement("span");
        span.style.cssText = "position:absolute;white-space:nowrap;font-size:100px";
        span.style.fontFamily = family;
        span.textContent = "Ask for more time 0123456789";
        document.body.append(span);
        const w = span.getBoundingClientRect().width;
        span.remove();
        return w;
      };
      // A name no machine has, to show that DejaVu Sans itself is installed and not replaced by a fallback.
      return { dejavu: width('"DejaVu Sans", monospace'), missing: width('"No Such Font 1", monospace'), stacks: list.map(([name, value]) => [name, width(value)]) };
    }, stacks);
  } finally {
    await browser.close();
  }
};

const got = await measure(process.env);
assert.notEqual(got.dejavu, got.missing, "DejaVu Sans is installed (on Linux: apt-get install fonts-dejavu-core)");
for (const [name, width] of got.stacks) assert.equal(width, got.dejavu, `--${name} is drawn as wide as DejaVu Sans`);
console.log(`ok the game's ${got.stacks.length} font stacks are drawn as wide as DejaVu Sans (${got.dejavu} px)`);

const system = { ...process.env, PROOF_FONT: "system" };
const own = execFileSync("fc-match", ["-f", "%{family}", "system-ui"], { env: system, encoding: "utf8" });
const kept = await measure(system);
const same = kept.stacks.every(([, width]) => width === kept.dejavu);
assert.equal(same, own.startsWith("DejaVu Sans"), `PROOF_FONT=system draws in this machine's ${own}`);
console.log(`ok PROOF_FONT=system draws in this machine's own font (${own})`);
console.log("proof-font-prove: PASS");
