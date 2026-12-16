// The table-code alphabet is written three times: server/host.mjs (ALPHABET, the codes the host makes),
// src/lib/utils.ts (alphabet) and src/lib/net/proto.ts (JOIN_CODE, the pattern the client accepts).
// This proof checks they agree. The host cannot be imported without starting it, so both literals are read as text.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JOIN_CODE } from "@/lib/net/proto";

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

console.log(`code-alphabet-prove: ok (${host.length} characters: ${host})`);
