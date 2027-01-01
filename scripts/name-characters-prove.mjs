// #3264: a name may hold any characters. Two places read some of them as something else:
// - logBotAction put the seat name into a replacement string, where "$&", "$1", "$`" and "$'" stand for parts of the match;
// - the short seat name cut by UTF-16 unit, so it could stop inside an emoji.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { logBotAction } from "../src/lib/game/ai.ts";

// #3378: short-names reads Intl.Segmenter once, when it loads. A fresh process deletes it
// before the import, so the code-point fallback is what runs. Grapheme checks stay on the
// process that still has Segmenter; the fallback keeps code points, not grapheme clusters.
const noSegmenter = process.argv.includes("--no-segmenter");
if (noSegmenter) {
  delete Intl.Segmenter;
  assert.equal(typeof Intl.Segmenter, "undefined");
}
const { shortName, shortNames } = await import("../src/components/game/short-names.ts");
if (noSegmenter) {
  // One code point, two UTF-16 units. It stays whole in a short name, before a trailing number,
  // and as the initial when two short forms match and the seat number is used.
  const FIRE = "\u{1F525}";
  assert.equal(shortName(`${FIRE}Ember`), `${FIRE}E`, `ordinary short form of ${JSON.stringify(`${FIRE}Ember`)}`);
  assert.equal(shortName(`${FIRE}2`), `${FIRE}2`);
  assert.deepEqual(shortNames([{ name: `${FIRE}Ember`, seat: 4 }, { name: `${FIRE}Eddy`, seat: 6 }]), [`${FIRE}4`, `${FIRE}6`], "matching short forms use the seat number");
  console.log("short seat names without Intl.Segmenter: a single-code-point emoji stays whole");
} else {
  // The bot's three rewritten lines carry the name exactly as typed.
  const NAMES = ["Ember", "$& $&", "$1", "a$`b", "c$'d", "$$", "$<n>"];
  for (const name of NAMES) {
    const line = (action, before, said) => logBotAction({ log: [], players: [{}, {}, {}], setupIndex: 0, ...before }, { log: [said] }, action, "p0", name).log.at(-1);
    assert.equal(line({ type: "setupRoad" }, { phase: "setupRoad" }, `${name} lays a path.`), `Bot built a path for ${name}.`, `path line for ${JSON.stringify(name)}`);
    assert.equal(line({ type: "setupSettle" }, { phase: "setupSettle" }, `${name} raises an outpost.`), `Bot built an outpost for ${name}.`, `outpost line for ${JSON.stringify(name)}`);
    assert.equal(line({ type: "roll" }, { phase: "rollOff" }, `${name} rolls a 5.`), `Bot rolled for ${name}: roll-off die 5.`, `roll-off line for ${JSON.stringify(name)}`);
  }
  console.log(`bot lines: ${NAMES.length} names, three lines each, carry the name as typed`);

  // Names without emoji shorten exactly as before: main's rule was the first three UTF-16 units, or the first unit and a trailing number.
  const PLAIN = ["Jarrod", "Al", "", "Élodie", "Zoe\u0308", "E\u0301lodie", "\u0928\u092E\u0938\u094D\u0924\u0947", "\u0939\u093F\u0928\u094D\u0926\u0940", "\u05E9\u05B8\u05C1\u05DC\u05D5\u05B9\u05DD", "\u7530\u4E2D\u592A\u90CE", "\u0645\u062D\u0645\u062F", "Seat 2", "\u05D3\u05DF 7", "-_-", "A1b"];
  for (const name of PLAIN) {
    const n = /\d+$/.exec(name)?.[0];
    assert.equal(shortName(name), n ? `${name[0]}${n}` : name.slice(0, 3), `${JSON.stringify(name)} shortens as on main`);
  }
  assert.equal(shortName("Jarrod"), "Jar");
  assert.equal(shortName("Seat 2"), "S2");
  // Letters of two units each are no emoji: three of them fit, and none is cut in half.
  assert.equal(shortName("\u{1D4D9}\u{1D4F8}\u{1D4FC}\u{1D4F1}"), "\u{1D4D9}\u{1D4F8}\u{1D4FC}");
  assert.deepEqual(shortNames([{ name: "Ember" }, { name: "Emberly" }, { name: "Tide (bot)" }]), ["E1", "E2", "Tid"]);
  assert.deepEqual(shortNames([{ name: "Ember", seat: 4 }, { name: "Emberly", seat: 6 }]), ["E4", "E6"]);

  // A short name is never cut inside a character. The family and the flag are one character each, of 11 and 4 units.
  const FAMILY = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}", FLAG = "\u{1F1EF}\u{1F1F5}", FIRE = "\u{1F525}", WAVE = "\u{1F30A}";
  const whole = (s) => s.isWellFormed() && !/\u200D$/.test(s) && (s.match(/[\u{1F1E6}-\u{1F1FF}]/gu)?.length ?? 0) % 2 === 0;
  // An emoji takes two of the three places, so the short form still fits its cell.
  const CASES = [
    [`${FIRE}${WAVE}Ember`, FIRE],
    [`${FIRE}${FIRE}${FIRE}${FIRE}`, FIRE],
    [`${FIRE}Ember 2`, `${FIRE}2`],
    [`${FIRE}7`, `${FIRE}7`],
    [`${FAMILY}Kin`, `${FAMILY}K`],
    [`${FLAG}${FLAG}Go`, FLAG],
    [`${FIRE}Ember`, `${FIRE}E`],
    [`Em${FIRE}ber`, "Em"],
    [`E${FIRE}mber`, `E${FIRE}`],
    ["1\uFE0F\u20E3up", "1\uFE0F\u20E3u"],
    ["\u{1F44D}\u{1F3FD}ok", "\u{1F44D}\u{1F3FD}o"],
  ];
  for (const [name, short] of CASES) {
    assert.ok(whole(shortName(name)), `${JSON.stringify(name)} is cut inside a character: ${JSON.stringify(shortName(name))}`);
    assert.equal(shortName(name), short, `short form of ${JSON.stringify(name)}`);
  }
  const clash = shortNames([{ name: `${FIRE}${WAVE}Ember` }, { name: `${FIRE}${WAVE}Eddy` }]);
  assert.deepEqual(clash, [`${FIRE}1`, `${FIRE}2`], "two names with one short form fall back to a whole first character and the seat");
  console.log(`short seat names: ${CASES.length} emoji names keep whole characters, ${PLAIN.length} plain names shorten as on main`);
  const fallback = spawnSync(process.execPath, ["--import", fileURLToPath(new URL("../server/register.mjs", import.meta.url)), fileURLToPath(import.meta.url), "--no-segmenter"], { stdio: "inherit" });
  assert.equal(fallback.status, 0, "code-point fallback without Intl.Segmenter");
  console.log("name-characters-prove: OK");
}
