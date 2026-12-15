// #2151: every catalogue song has a game-end clip, and the clip file exists. Nothing else ties SONG_SOUNDS to PROFILE_SONGS.
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { PROFILE_SONGS } from "../src/lib/profile-songs.ts";
import { SONG_SOUNDS } from "../src/lib/profile-song-sounds.ts";

const ids = new Set(PROFILE_SONGS.map((song) => song.id));
let passed = 0;
function check(name, fn) { fn(); console.log("ok", name); passed++; }

for (const song of PROFILE_SONGS) {
  check(`${song.id} has a clip in SONG_SOUNDS`, () => assert.equal(typeof SONG_SOUNDS[song.id], "string"));
  check(`${song.id} asset is /audio/<clip>.mp3`, () => assert.equal(song.asset, `/audio/${SONG_SOUNDS[song.id]}.mp3`));
  check(`${song.id} clip file exists and is not empty`, () => assert.ok(statSync(new URL(`../public${song.asset}`, import.meta.url)).size > 0));
}
for (const key of Object.keys(SONG_SOUNDS)) check(`SONG_SOUNDS key ${key} is a catalogue id`, () => assert.ok(ids.has(key)));
console.log(`song-sounds-prove: ${passed} checks passed`);
