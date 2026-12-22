// #2331: the profile field cleaners (cleanLine, normLogin, validPin, normCode) called directly, not through a host.
import assert from "node:assert/strict";
import { CODE_ALPHABET, cleanLine, normCode, normLogin, validPin } from "./profiles.mjs";

// 1. cleanLine
assert.equal(cleanLine("ab\x07c", 16), "abc", "control characters go");
assert.equal(cleanLine("ab\u200Bc", 16), "abc", "format characters go");
assert.equal(cleanLine("a    b", 16), "a b", "runs of spaces collapse");
assert.equal(cleanLine("  hi  ", 16), "hi", "trimmed");
assert.equal(Array.from(cleanLine("😀".repeat(20), 16)).length, 16, "an emoji counts once");
assert.equal(cleanLine("a".repeat(65), 16), null, "longer than 4 * max");
assert.equal(cleanLine(5, 16), null, "not a string");
assert.equal(cleanLine(null, 16), null, "null");

// 2. normLogin
assert.equal(normLogin(" Ember-Isle "), "ember-isle");
for (const bad of ["ab", "a".repeat(25), "a--b", "-ab", "ab-", "é12", "a".repeat(65), 12345]) assert.equal(normLogin(bad), null, `login ${String(bad)}`);

// 3. validPin
assert.equal(validPin("1234"), true);
for (const bad of ["123", "12345", "12a4", "١٢٣٤", 1234]) assert.equal(validPin(bad), false, `pin ${String(bad)}`);

// 4. normCode
assert.equal(normCode("ab2-cd3"), "AB2CD3");
assert.equal(normCode(" 2345 67 "), "234567");
for (const c of CODE_ALPHABET) assert.equal(normCode(c.repeat(6)), c.repeat(6), `symbol ${c}`);
for (const c of "01ILOU") assert.equal(normCode(c.repeat(6)), null, `refused ${c}`);
assert.equal(normCode("A".repeat(33)), null, "33 characters");
assert.equal(normCode(234567), null, "not a string");

console.log("profile-normalise-prove: ok");
