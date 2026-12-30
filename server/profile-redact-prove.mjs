// #2340: the three deleted-profile redaction functions in profiles.mjs, called directly, in Node. profile-deletion-prove
// runs them end to end on a real host; this proof checks their edge cases one by one. Run from the repo root:
// node --import ./server/register.mjs server/profile-redact-prove.mjs
//  1. redactRows: the deleted profile's row loses its id and name and keeps the rest; the kept row is untouched; with no
//     deleted row it returns false and changes nothing.
//  2. redactOutcome: a redacted copy carrying the original fingerprint, the input unchanged; null when no row names D.
//  3. redactText: D at depth 3 (inside an array inside an object) loses its id and name; the result parses; K stays.
//  4. redactText: D only in a field other than profileId replaces the whole text.
//  5. redactText: text that does not parse but holds D is replaced whole; one without D gives null.
//  6. redactText: nothing names D gives null.
//  7. redactText: D in capitals or mixed case goes the same way, in a profileId field, in another field and in text that does
//     not parse. Every other entry stays exactly as it was, K in capitals too.
import assert from "node:assert/strict";
import { DELETED_NAME, fingerprint, redactOutcome, redactRows, redactText } from "./profiles.mjs";

const D = "0d6f4a1e-3b2c-4c8d-9e7f-1a2b3c4d5e6f";
const K = "7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d";
const gone = (id) => id === D;
const WHOLE = JSON.stringify({ redacted: "this file named a deleted profile" });
const row = (profileId, name, color, points, result) => ({ profileId, name, color, kind: "human", points, result });
const passed = [];
const ok = (label) => {
  passed.push(label);
  console.log(`ok ${passed.length} - ${label}`);
};

// 1. redactRows
{
  const rows = [row(D, "Dana", "red", 10, "won"), row(K, "Kit", "blue", 7, "lost")];
  const keptBefore = structuredClone(rows[1]);
  assert.equal(redactRows(rows, gone), true, "redactRows returns true when a row names D");
  assert.deepEqual(rows[0], { profileId: null, name: DELETED_NAME, color: "red", kind: "human", points: 10, result: "won" }, "D's row keeps colour, kind, points and result");
  assert.equal(DELETED_NAME, "Deleted player");
  assert.deepEqual(rows[1], keptBefore, "K's row is untouched");
  const only = [row(K, "Kit", "blue", 7, "lost"), { profileId: null, name: "Guest", color: "white", kind: "bot", points: 3, result: "lost" }];
  const onlyBefore = structuredClone(only);
  assert.equal(redactRows(only, gone), false, "redactRows returns false with no D row");
  assert.deepEqual(only, onlyBefore, "no D row: nothing changes");
  ok("redactRows: D's row loses id and name only, K's row untouched, false and no change without D");
}

// 2. redactOutcome
{
  const outcome = { gameId: "g1", eligible: true, players: [row(D, "Dana", "red", 10, "won"), row(K, "Kit", "blue", 7, "lost")], endedAt: "2026-12-01T00:00:00.000Z" };
  const before = structuredClone(outcome);
  const hash = fingerprint(outcome);
  const out = redactOutcome(outcome, gone);
  assert.ok(out && out !== outcome, "redactOutcome returns a new object");
  assert.deepEqual(outcome, before, "redactOutcome does not mutate its input");
  assert.equal(out.fingerprint, hash, "the copy carries fingerprint(original)");
  assert.equal(out.players[0].profileId, null);
  assert.equal(out.players[0].name, DELETED_NAME);
  assert.deepEqual(out.players[1], before.players[1], "K's row survives in the copy");
  assert.equal(fingerprint(out), hash, "fingerprint(redacted) is still the original hash");
  const clean = { gameId: "g2", eligible: true, players: [row(K, "Kit", "blue", 7, "won")] };
  const cleanBefore = structuredClone(clean);
  assert.equal(redactOutcome(clean, gone), null, "null when no row names D");
  assert.deepEqual(clean, cleanBefore, "the clean outcome is not changed");
  ok("redactOutcome: redacted copy with the original fingerprint, input not mutated, null without D");
}

// 3. redactText, D at depth 3
{
  const doc = { room: { seats: [{ profileId: K, name: "Kit", color: "blue" }, { profileId: D, name: "Dana", color: "red" }, { profileId: D, color: "green" }] }, code: "ABCD" };
  const text = redactText(JSON.stringify(doc), gone);
  assert.equal(typeof text, "string");
  assert.ok(!text.includes(D), "D is gone from the text");
  assert.ok(!text.includes("Dana"), "D's name is gone from the text");
  const v = JSON.parse(text);
  assert.deepEqual(v.room.seats[0], { profileId: K, name: "Kit", color: "blue" }, "K stays");
  assert.deepEqual(v.room.seats[1], { profileId: null, name: DELETED_NAME, color: "red" }, "D's object loses id and name");
  assert.deepEqual(v.room.seats[2], { profileId: null, color: "green" }, "an object without name gains none");
  assert.equal(v.code, "ABCD");
  ok("redactText: D at depth 3 loses id and name, result parses, K stays");
}

// 4. redactText, D only outside a profileId field
{
  const text = JSON.stringify({ players: [{ profileId: K, name: "Kit" }], note: D });
  assert.equal(redactText(text, gone), WHOLE, "an id outside profileId replaces the whole file");
  const mixed = JSON.stringify({ players: [{ profileId: D, name: "Dana" }], audit: { by: D } });
  assert.equal(redactText(mixed, gone), WHOLE, "a profileId plus a stray copy still replaces the whole file");
  ok("redactText: D outside a profileId field replaces the whole text");
}

// 5. redactText, text that does not parse
{
  const broken = `{"players":[{"profileId":"${D}","name":"Dana"`;
  assert.throws(() => JSON.parse(broken));
  assert.equal(redactText(broken, gone), WHOLE, "unparseable text naming D is replaced whole");
  const brokenClean = `{"players":[{"profileId":"${K}","name":"Kit"`;
  assert.equal(redactText(brokenClean, gone), null, "unparseable text without D gives null");
  ok("redactText: unparseable text with D replaced whole, without D null");
}

// 6. redactText, nothing names D
{
  assert.equal(redactText(JSON.stringify({ players: [{ profileId: K, name: "Kit" }], note: "nothing here" }), gone), null);
  assert.equal(redactText("", gone), null);
  assert.equal(redactText(JSON.stringify({ players: [{ profileId: null, name: "Guest" }] }), gone), null);
  ok("redactText: nothing names D gives null");
}

// 7. redactText, D in capitals or mixed case
{
  const mixed = D.replace(/[a-f]/g, (c, i) => (i % 2 ? c.toUpperCase() : c));
  assert.ok(mixed !== D && mixed !== D.toUpperCase());
  const near = `${D.slice(0, -1)}e`; // one digit from D
  const others = [{ profileId: K, name: "Kit", color: "blue" }, { profileId: K.toUpperCase(), name: "KIT", color: "white" }, { profileId: near.toUpperCase(), name: "Dana", color: "green" }, { profileId: null, name: "Dana", color: "orange" }];
  for (const id of [D, D.toUpperCase(), mixed]) {
    const text = redactText(JSON.stringify({ players: [others[0], { profileId: id, name: "Dana", color: "red" }, ...others.slice(1)], note: K.toUpperCase() }), gone);
    assert.equal(text, JSON.stringify({ players: [others[0], { profileId: null, name: DELETED_NAME, color: "red" }, ...others.slice(1)], note: K.toUpperCase() }), `${id}: only D's entry changes`);
    assert.equal(redactText(JSON.stringify({ players: [others[0]], note: id }), gone), WHOLE, `${id} outside profileId replaces the whole file`);
    assert.equal(redactText(`{"players":[{"profileId":"${id}","name":"Dana"`, gone), WHOLE, `${id} in unparseable text replaces it whole`);
  }
  assert.equal(redactText(JSON.stringify({ players: others, note: near }), gone), null, "without D nothing changes, whatever the case of the other ids");
  ok("redactText: D in any case is removed, every other entry stays as it was");
}

console.log(`profile-redact-prove: ${passed.length} cases passed`);
