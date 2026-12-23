// The table-code alphabet is written three times: server/host.mjs (ALPHABET, the codes the host makes),
// src/lib/utils.ts (alphabet) and src/lib/net/proto.ts (JOIN_CODE, the pattern the client accepts).
// This proof checks they agree. The host cannot be imported without starting it, so both literals are read as text.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JOIN_CODE } from "@/lib/net/proto";
import { blockedCode, drawTableCode } from "../server/table-code.mjs";

function literal(file, re) {
  const m = readFileSync(new URL(`../${file}`, import.meta.url), "utf8").match(re);
  assert.ok(m, `${file}: alphabet literal not found`);
  return m[1];
}
const host = literal("server/host.mjs", /const ALPHABET = "([^"]*)"/);
const utils = literal("src/lib/utils.ts", /const alphabet = "([^"]*)"/);

// 1. The two literals agree and are a clean 32-character alphabet.
assert.equal(host, utils, `host.mjs ALPHABET "${host}" differs from utils.ts alphabet "${utils}"`);
assert.equal(host.length, 32, `alphabet is ${host.length} characters, not 32`);
assert.equal(new Set(host).size, host.length, "alphabet repeats a character");
for (const c of "01IO") assert.ok(!host.includes(c), `alphabet contains ${c}`);

// 2. JOIN_CODE accepts every alphabet character and refuses the look-alikes, lower case and wrong lengths.
for (const c of host) assert.ok(JOIN_CODE.test(c.repeat(4)), `JOIN_CODE refuses ${c.repeat(4)}`);
for (const bad of ["0000", "IIII", "abcd", "ABC", "ABCDE"]) assert.ok(!JOIN_CODE.test(bad), `JOIN_CODE accepts ${bad}`);

// 3. A new code never spells a blocked word, plain or with look-alike digits; it is drawn again (#2918).
for (const bad of ["RAPE", "R4P3", "FUCK", "CUNT", "ASSB", "BASS", "A55Z", "XKKK", "FA66", "FA99", "N66A", "CUN7", "7WAT", "JAPS", "HEEB", "HEBE", "KYKE", "GYPS", "TARD", "FCKU", "FKUA"]) assert.ok(blockedCode(bad), `${bad} is not blocked`);
for (const good of ["ABCD", "RAPB", "H7KQ", "EMBR"]) assert.ok(!blockedCode(good), `${good} is blocked`);
const script = [..."RAPE", ..."R4P3", ..."BBBB", ..."CDEF"].map((c) => host.indexOf(c));
let next = 0;
const drawn = drawTableCode(host, () => script[next++], (c) => c === "BBBB");
assert.equal(drawn, "CDEF", `drew ${drawn}, expected the blocked and taken codes to be skipped`);
assert.equal(next, script.length, "did not draw four times");

console.log(`code-alphabet-prove: ok (${host.length} characters: ${host})`);
