// #2347: tableCard, seatProfile and watchRefusal called directly, in Node, with a stub store and a recording send. They decide which
// profile fields leave the host for other players; this proof fails if a field added to the stored record reaches them. Run from the repo root:
// node --import ./server/register.mjs server/profile-card-prove.mjs
//  1. tableCard with allowed=false: one profileError slowDown, whatever else is wrong.
//  2. tableCard with visible=null: notAtTable.
//  3. tableCard with a profileId that is not a string, or not in visible: notFound.
//  4. tableCard with an id in visible that the store does not know: notFound.
//  5. tableCard, allowed and visible: one tableProfileCard with exactly profileId, displayName and catchphrase; id echoed.
//  6. seatProfile: exactly profileId and displayName for a known id; exactly { profileId } for an unknown one.
//  7. watchRefusal: code "watcher" and a non-empty message.
//  8. tableCard with a 65-character request id: echoed as null.
import assert from "node:assert/strict";
import { seatProfile, tableCard, watchRefusal } from "./profile-protocol.mjs";

const A = "0d6f4a1e-3b2c-4c8d-9e7f-1a2b3c4d5e6f";
const B = "7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d";
const record = {
  id: A,
  login: "ember-login",
  displayName: "Ember",
  catchphrase: "Burn bright",
  color: "#ff0000",
  backupColor: "#00ff00",
  winSongId: "song-1",
  devices: [{ id: "d1", tokenHash: "secret" }],
  verifier: "verifier-secret",
  budgets: { pin: 5 },
  mediaBindings: { winSong: "bound" },
  pinMustChange: true,
};
const store = { profile: (id) => (id === A ? record : undefined) };
const ws = {};
const run = (msg, visible, allowed = true) => {
  const sent = [];
  tableCard(store, (to, m) => sent.push({ to, m }), ws, msg, visible, allowed);
  return sent;
};
const only = (sent) => {
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, ws);
  return sent[0].m;
};
const refused = (sent, code, id) => {
  const m = only(sent);
  assert.equal(m.type, "profileError");
  assert.equal(m.code, code);
  assert.equal(m.id, id);
  assert.equal(typeof m.message, "string");
  assert.ok(m.message.length > 0);
};
const passed = [];
const ok = (label) => {
  passed.push(label);
  console.log(`ok ${passed.length} - ${label}`);
};

refused(run({ id: "r1", profileId: A }, null, false), "slowDown", "r1");
refused(run({ id: "r1", profileId: 5 }, new Set(), false), "slowDown", "r1");
refused(run({ id: "r1", profileId: A }, new Set([A]), false), "slowDown", "r1");
refused(run({ id: "x".repeat(65), profileId: 5 }, null, false), "slowDown", null);
ok("allowed=false gives slowDown whatever else is wrong");

refused(run({ id: "r2", profileId: A }, null), "notAtTable", "r2");
ok("no table gives notAtTable");

refused(run({ id: "r3", profileId: 42 }, new Set([A])), "notFound", "r3");
refused(run({ id: "r3", profileId: undefined }, new Set([A])), "notFound", "r3");
refused(run({ id: "r3", profileId: A }, new Set([B])), "notFound", "r3");
ok("non-string or unseen profileId gives notFound");

refused(run({ id: "r4", profileId: B }, new Set([A, B])), "notFound", "r4");
ok("visible id with no stored record gives notFound");

const card = only(run({ id: "r5", profileId: A }, new Set([A])));
assert.equal(card.type, "tableProfileCard");
assert.equal(card.id, "r5");
assert.deepEqual(Object.keys(card.card).sort(), ["catchphrase", "displayName", "profileId"]);
assert.deepEqual(card.card, { profileId: A, displayName: "Ember", catchphrase: "Burn bright" });
ok("card carries exactly profileId, displayName and catchphrase, and echoes the id");

assert.deepEqual(Object.keys(seatProfile(store, A)).sort(), ["displayName", "profileId"]);
assert.deepEqual(seatProfile(store, A), { profileId: A, displayName: "Ember" });
assert.deepEqual(seatProfile(store, B), { profileId: B });
assert.deepEqual(Object.keys(seatProfile(store, B)), ["profileId"]);
ok("seatProfile sends profileId and displayName, or the bare id when unknown");

const w = watchRefusal();
assert.equal(w.code, "watcher");
assert.equal(typeof w.message, "string");
assert.ok(w.message.length > 0);
ok("watchRefusal gives code watcher and a message");

assert.equal(only(run({ id: "x".repeat(65), profileId: A }, new Set([A]))).id, null);
assert.equal(only(run({ id: "x".repeat(64), profileId: A }, new Set([A]))).id, "x".repeat(64));
refused(run({ id: "x".repeat(65), profileId: A }, null), "notAtTable", null);
ok("a 65-character request id is echoed as null");

console.log("profile-card-prove: ok");
