// #3264: a name may hold any characters. Two places read some of them as something else:
// - logBotAction put the seat name into a replacement string, where "$&", "$1", "$`" and "$'" stand for parts of the match;
// - the short seat name cut by UTF-16 unit, so it could stop inside an emoji.
import assert from "node:assert/strict";
import { logBotAction } from "../src/lib/game/ai.ts";
import { shortName, shortNames } from "../src/components/game/short-names.ts";

// The bot's three rewritten lines carry the name exactly as typed.
const NAMES = ["Ember", "$& $&", "$1", "a$`b", "c$'d", "$$", "$<n>"];
for (const name of NAMES) {
  const line = (action, before, said) => logBotAction({ log: [], players: [{}, {}, {}], setupIndex: 0, ...before }, { log: [said] }, action, "p0", name).log.at(-1);
  assert.equal(line({ type: "setupRoad" }, { phase: "setupRoad" }, `${name} lays a path.`), `Bot built a path for ${name}.`, `path line for ${JSON.stringify(name)}`);
  assert.equal(line({ type: "setupSettle" }, { phase: "setupSettle" }, `${name} raises an outpost.`), `Bot built an outpost for ${name}.`, `outpost line for ${JSON.stringify(name)}`);
  assert.equal(line({ type: "roll" }, { phase: "rollOff" }, `${name} rolls a 5.`), `Bot rolled for ${name}: roll-off die 5.`, `roll-off line for ${JSON.stringify(name)}`);
}
console.log(`bot lines: ${NAMES.length} names, three lines each, carry the name as typed`);

// Names without emoji shorten exactly as before.
assert.equal(shortName("Jarrod"), "Jar");
assert.equal(shortName("Al"), "Al");
assert.equal(shortName("Seat 2"), "S2");
assert.equal(shortName("Élodie"), "Élo");
assert.equal(shortName("E\u0301lodie"), "E\u0301l", "a letter with a separate accent is one character of two units");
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
];
for (const [name, short] of CASES) {
  assert.ok(whole(shortName(name)), `${JSON.stringify(name)} is cut inside a character: ${JSON.stringify(shortName(name))}`);
  assert.equal(shortName(name), short, `short form of ${JSON.stringify(name)}`);
}
const clash = shortNames([{ name: `${FIRE}${WAVE}Ember` }, { name: `${FIRE}${WAVE}Eddy` }]);
assert.deepEqual(clash, [`${FIRE}1`, `${FIRE}2`], "two names with one short form fall back to a whole first character and the seat");
console.log(`short seat names: ${CASES.length} emoji names keep whole characters, plain names are unchanged`);
console.log("name-characters-prove: OK");
