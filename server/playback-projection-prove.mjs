// #2152: fixed-input checks for readPlayback and playbackOf, with no host.
import assert from "node:assert/strict";
import { readPlayback, playbackOf } from "./outcome-playback.mjs";

let passed = 0;
function check(name, fn) { fn(); console.log("ok", name); passed++; }

const roster = (players) => ({ gameId: "g1", players });
const profiles = (byId, dead = []) => ({
  tombstoned: (id) => dead.includes(id),
  profile: (id) => byId[id] ?? null,
});
const seats = [{ pid: "p1", profileId: "a" }, { pid: "p2", profileId: "b" }];
const songs = { a: { winSongId: "isaac-win" }, b: { winSongId: "isaac-win" } };

check("winner with a valid song", () => {
  assert.deepEqual(readPlayback(roster(seats), "p1", profiles(songs)), { gameId: "g1", song: "isaac-win" });
});
check("tombstoned profile gives null", () => {
  assert.deepEqual(readPlayback(roster(seats), "p1", profiles(songs, ["a"])), { gameId: "g1", song: null });
});
check("unknown winSongId gives null", () => {
  assert.equal(readPlayback(roster(seats), "p1", profiles({ a: { winSongId: "evil" } })).song, null);
});
check("missing winSongId gives null", () => {
  assert.equal(readPlayback(roster(seats), "p1", profiles({ a: {} })).song, null);
});
check("winner without profileId gives null", () => {
  assert.equal(readPlayback(roster([{ pid: "p1" }]), "p1", profiles(songs)).song, null);
});
check("non-string profileId gives null", () => {
  assert.equal(readPlayback(roster([{ pid: "p1", profileId: 7 }]), "p1", profiles({ 7: songs.a })).song, null);
});
check("winner not in roster gives null", () => {
  assert.equal(readPlayback(roster(seats), "p9", profiles(songs)).song, null);
});
check("profile missing from the store gives null", () => {
  assert.equal(readPlayback(roster(seats), "p1", profiles({})).song, null);
});
check("another seat's song is ignored", () => {
  assert.equal(readPlayback(roster(seats), "p1", profiles({ a: {}, b: songs.b })).song, null);
  assert.equal(readPlayback(roster(seats), "p2", profiles({ a: {}, b: songs.b })).song, "isaac-win");
});

const over = (extra = {}) => ({
  game: { phase: "over" },
  roster: { gameId: "g1" },
  playback: { gameId: "g1", song: "isaac-win", ...extra },
});
check("playbackOf returns exactly gameId and song", () => {
  assert.deepEqual(playbackOf(over({ login: "x", profileId: "a" })), { gameId: "g1", song: "isaac-win" });
  assert.deepEqual(Object.keys(playbackOf(over({ extra: 1 }))), ["gameId", "song"]);
});
check("playbackOf keeps a null song", () => {
  assert.deepEqual(playbackOf({ ...over(), playback: { gameId: "g1", song: null } }), { gameId: "g1", song: null });
});
check("playbackOf is undefined when the phase is not over", () => {
  assert.equal(playbackOf({ ...over(), game: { phase: "play" } }), undefined);
  assert.equal(playbackOf({ ...over(), game: undefined }), undefined);
});
check("playbackOf is undefined without room.playback", () => {
  assert.equal(playbackOf({ ...over(), playback: undefined }), undefined);
});
check("playbackOf is undefined when gameId differs", () => {
  assert.equal(playbackOf({ ...over(), roster: { gameId: "g2" } }), undefined);
  assert.equal(playbackOf({ ...over(), roster: undefined }), undefined);
});

console.log(`playback projection proof: ${passed} checks passed`);
