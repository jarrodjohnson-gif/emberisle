// #1235: actual lobby text follows the root size at 100/125/150%, without clipping or horizontal overflow.
// Five issue viewports; real host/guest/bot/empty seat and chat. Intentional card scrolling must keep controls reachable.
// #2727: also the Duo and the small phones, each in a fresh touch + mobile room with its safe-area insets (the SE is a 320x568 / 568x320 phone with none).
// 568x320 (#2736) is captured apart below, with the lobby fix.
// Run: npm run lobby-text-prove. The capture utility retains the full observations and screenshots on failure.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
// "WxH:top/right/bottom/left". Each runs as a touch phone with these safe-area insets.
const PHONES = "890x626:0/0/20/0,626x890:0/0/20/0,678x466:44/0/20/0,466x678:0/44/20/0,320x568:0/0/0/0";
const out = resolve(process.env.LOBBY_TEXT_OUT || "test-results/lobby-text-prove");
execFileSync(process.execPath, ["scripts/lobby-text-capture.mjs", "--run", "lobby-text-prove", "--out", out, "--phones", PHONES], { stdio: "inherit" });
const result = JSON.parse(readFileSync(`${out}/measurements.json`, "utf8"));
assert.equal(result.records.length, 15, "all five viewports and three text sizes must be recorded");
assert.equal(result.errors.length, 0, "no console or page errors");
assert.equal(result.phones.length, 15, "all five phone sizes and three text sizes must be recorded");
result.records.push(...result.phones); // the old checks below then run on every size, the phones after the first five
// #2736: 568x320, the sideways 4-inch SE (no notch, so no insets), is captured apart and checked by the same loop below.
const outSE = `${out}-568x320`;
execFileSync(process.execPath, ["scripts/lobby-text-capture.mjs", "--run", "lobby-text-prove-568x320", "--out", outSE, "--sizes", "568x320"], { stdio: "inherit" });
const se = JSON.parse(readFileSync(`${outSE}/measurements.json`, "utf8"));
assert.equal(se.records.length, 3, "568x320 at three text sizes must be recorded");
assert.equal(se.errors.length, 0, "no console or page errors at 568x320");
result.records.push(...se.records);
const failures = [];
const check = (ok, message) => { if (!ok) { failures.push(message); console.error(`FAIL ${message}`); } };
for (const row of result.records) {
  const base = result.records.find(x => x.width === row.width && x.height === row.height && x.phone === row.phone && x.scale === 1);
  check(row.controlOverlaps.length === 0, `${row.tag}: controls do not overlap: ${JSON.stringify(row.controlOverlaps)}`);
  check(row.codeFits, `${row.tag}: real four-character room code fits`);
  check(row.documentOverflow === 0 && row.documentOverflowY === 0, `${row.tag}: page has no overflow`);
  check(row.cardOverflow.x <= 1, `${row.tag}: card has no horizontal overflow`);
  check(row.peopleOverflow.x <= 1 && row.peopleOverflow.y <= 1, `${row.tag}: seat text fits its grid`);
  check(row.barPinned, `${row.tag}: the bottom bar stays inside the card at the top and at the end of the scroll, with a hairline exactly when the card scrolls`);
  check(row.unreachableControls.length === 0, `${row.tag}: controls reachable: ${row.unreachableControls.join(" | ")}`);
  check(row.clippedText.length === 0, `${row.tag}: text not clipped: ${row.clippedText.join(" | ")}`);
  // #1750, owner answer A: where code, caption and Numbers don't share the header, the caption stays in the tab row as today.
  // At 100% that row stays one line, as on main, so the caption may be cut there; above 100% it must be whole.
  check(row.scale === 1 || row.cutCaption.length === 0, `${row.tag}: caption not clipped above 100%: ${row.cutCaption.join(" | ")}`);
  check(!row.phone || row.outsideSafeArea.length === 0, `${row.tag}: the bottom bar and the room code stay inside the safe area ${JSON.stringify(row.insets)}: ${row.outsideSafeArea}`);
  check(row.text.length > 0 && row.text.length === base.text.length, `${row.tag}: all visible text roles retained`);
  for (const [role, font] of Object.entries(row.fonts)) {
    check(Math.abs(font - base.fonts[role] * row.scale) <= 0.25, `${row.tag}: ${role} font ${font}, expected ${base.fonts[role] * row.scale}`);
  }
  for (let i = 0; i < Math.min(row.text.length, base.text.length); i++) {
    check(row.text[i].text === base.text[i].text, `${row.tag}: text role ${i} retains its content`);
    check(Math.abs(row.text[i].font - base.text[i].font * row.scale) <= 0.25,
      `${row.tag}: ${JSON.stringify(row.text[i].text)} font ${row.text[i].font}, expected ${base.text[i].font * row.scale}`);
  }
}
assert.equal(failures.length, 0, `${failures.length} lobby text scaling/fit failures; evidence: ${out}`);
console.log(`lobby-text-prove: PASS (${result.records.length} real-host viewport/text-size cases)`);
