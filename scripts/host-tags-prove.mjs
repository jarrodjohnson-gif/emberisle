// #2478: Node proof for hostTags in src/lib/net/host-tags.ts: the 16 / 8 / 64 caps and the blocked-storage path.
// Run: npm run host-tags-prove
import assert from "node:assert/strict";

const KEY = "emberisle-host-tags";
let store = new Map();
let failGet = false;
let failSet = false;
globalThis.localStorage = {
  getItem: (k) => {
    if (failGet) throw new Error("blocked");
    return store.has(k) ? store.get(k) : null;
  },
  setItem: (k, v) => {
    if (failSet) throw new Error("quota");
    store.set(k, String(v));
  },
};
const reset = () => {
  store = new Map();
  failGet = false;
  failSet = false;
};
const { hostTags } = await import("../src/lib/net/host-tags.ts");

// 1. Empty storage reads as no tags and writes nothing.
reset();
assert.deepEqual(hostTags("a"), []);
assert.equal(store.size, 0, "reading alone writes nothing");
console.log("ok   empty storage: [] and nothing written");

// 2. add returns the tag; the same pair again keeps one copy, first.
reset();
assert.deepEqual(hostTags("a", "t1"), ["t1"]);
hostTags("a", "t2");
assert.deepEqual(hostTags("a", "t1"), ["t1", "t2"], "re-adding moves the tag first, no duplicate");
console.log("ok   add: returned, deduplicated, newest first");

// 3. Tags that are too long or not strings are not stored.
reset();
hostTags("a", "x".repeat(65));
hostTags("a", 7);
hostTags("a", undefined);
hostTags("a", null);
assert.deepEqual(hostTags("a"), [], "bad adds store nothing");
assert.deepEqual(hostTags("a", "y".repeat(64)), ["y".repeat(64)], "64 characters is allowed");
console.log("ok   add: over 64 characters and non-strings refused");

// 4. 17 distinct adds keep the 16 newest across all urls.
reset();
for (let i = 1; i <= 17; i++) hostTags(`u${i}`, `t${i}`);
const kept = JSON.parse(store.get(KEY));
assert.equal(kept.length, 16, "16 kept");
assert.deepEqual(hostTags("u1"), [], "the oldest is dropped");
assert.deepEqual(hostTags("u17"), ["t17"], "the newest is kept");
console.log("ok   cap: 17 adds keep the 16 newest");

// 5. One url returns at most 8 tags, newest first, and never another url's.
reset();
for (let i = 1; i <= 10; i++) hostTags("a", `a${i}`);
hostTags("b", "b1");
assert.deepEqual(hostTags("a"), ["a10", "a9", "a8", "a7", "a6", "a5", "a4", "a3"], "8 newest, newest first");
assert.deepEqual(hostTags("b"), ["b1"], "another url's tags stay apart");
console.log("ok   per host: 8 newest, newest first, urls kept apart");

// 6. Unexpected stored content reads as no tags (bad entries are filtered, bad JSON is []).
for (const raw of ['{"a":1}', "not json", "null", "42"]) {
  reset();
  store.set(KEY, raw);
  assert.deepEqual(hostTags("a"), [], `stored ${raw} reads as no tags`);
}
reset();
store.set(KEY, JSON.stringify([["a", "ok"], ["a", 5], [1, "x"], "a", null, ["a"]]));
assert.deepEqual(hostTags("a"), ["ok"], "only [string, string] entries survive");
console.log("ok   stored junk: filtered or read as []");

// 7. Blocked storage never throws.
reset();
failGet = true;
assert.deepEqual(hostTags("a"), [], "getItem throws");
assert.deepEqual(hostTags("a", "t"), [], "getItem throws on add");
reset();
failSet = true;
assert.deepEqual(hostTags("a", "t"), [], "setItem throws");
console.log("ok   blocked storage: [] and no throw");

console.log("host-tags-prove: ok");
