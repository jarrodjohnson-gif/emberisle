// #3148: a sound answers the tap that plays it. Every clip in public/audio but the two loops starts with at most 20 ms of silence
// (below -45 dBFS) and ends with at most 150 ms, so the music it turned down also comes back on time.
// Also checks the cutting tool on a made-up clip: the check sees the silence, the cut removes it and changes no other sample, a
// second cut changes nothing, and a loop is left alone. Needs ffmpeg.
// Run: npm run audio-silence-prove   (cut with: node scripts/level-audio.mjs --trim)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decode, edges, isLoop, LOOPS, MAX_LEAD, MAX_TAIL, SILENCE_DB, stepGain, trimFile } from "./audio-trim-lib.mjs";

const dir = new URL("../public/audio/", import.meta.url).pathname;
const tmp = mkdtempSync(join(tmpdir(), "audio-silence-prove-"));
const tooLong = ({ lead, tail }) => lead > MAX_LEAD || tail > MAX_TAIL;

// 0.4 s of silence, 1 s of a changing tone, 0.6 s of silence.
for (const [name, rate, channels, codec] of [["a.mp3", 44100, 2, ["libmp3lame", "-b:a", "128k"]], ["b.mp3", 22050, 1, ["libmp3lame", "-b:a", "32k"]], ["c.wav", 44100, 2, ["pcm_s16le"]]]) {
  const file = join(tmp, name);
  const made = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `aevalsrc=0.5*sin(2*PI*(300+400*t)*t):d=1:s=${rate}`, "-af", "adelay=400,apad=pad_dur=0.6", "-ac", String(channels), "-c:a", ...codec, file]);
  assert.equal(made.status, 0, "ffmpeg is installed (apt-get install ffmpeg)");
  const old = decode(file);
  const { lead, tail } = edges(old);
  assert.ok(Math.abs(lead - 0.4) < 0.03 && Math.abs(tail - 0.6) < 0.05 && tooLong({ lead, tail }), `${name}: the check sees 0.4 s and 0.6 s of silence (${lead}, ${tail})`);

  const loop = join(tmp, LOOPS[0] + name.slice(1));
  copyFileSync(file, loop);
  assert.equal(trimFile(loop).trimmed, false, `${name}: a loop is not cut`);
  assert.ok(readFileSync(loop).equals(readFileSync(file)), `${name}: a loop keeps its bytes`);

  const { after, trimmed } = trimFile(file);
  assert.ok(trimmed && !tooLong(after), `${name}: the cut brings both ends within the limits (${after.lead}, ${after.tail})`);
  // Line the two up on their first audible sample: everything the new file holds is what the old file held there.
  const now = decode(file);
  const shift = (edges(old).first - after.first) * channels;
  assert.ok(now.pcm.every((v, i) => Math.abs(v - old.pcm[shift + i]) < 1e-6), `${name}: the cut changes no sample it keeps`);
  assert.equal(after.last - after.first, edges(old).last - edges(old).first, `${name}: the sound is as long as before`);

  const once = readFileSync(file);
  assert.equal(trimFile(file).trimmed, false, `${name}: a second cut does nothing`);
  assert.ok(readFileSync(file).equals(once), `${name}: a second cut keeps the bytes`);

  if (name.endsWith(".mp3")) {
    stepGain(file, -2);
    const quieter = decode(file);
    assert.ok(quieter.length === now.length && quieter.pcm.every((v, i) => Math.abs(v - now.pcm[i] / Math.SQRT2) < 1e-5), `${name}: two volume steps down is 3 dB and nothing else`);
    stepGain(file, 2);
    assert.ok(readFileSync(file).equals(once), `${name}: two steps back up gives the same bytes`);
  }
}
console.log("ok the cut: silence is seen and removed, no kept sample changes, twice is the same as once, a loop is left alone, a volume step changes only the volume");

const files = readdirSync(dir).filter((f) => /\.(mp3|wav)$/.test(f)).sort();
assert.ok(files.length >= 40, `found the audio files (${files.length})`);
for (const l of LOOPS) assert.ok(files.includes(`${l}.mp3`), `${l}.mp3 is still a file here`);
const bad = [];
for (const f of files.filter((f) => !isLoop(f))) {
  const e = edges(decode(join(dir, f)));
  console.log(`${f.padEnd(24)} before the sound ${e.lead.toFixed(3)} s, after it ${e.tail.toFixed(3)} s`);
  if (tooLong(e)) bad.push(`${f}: ${e.lead.toFixed(3)} s before the sound, ${e.tail.toFixed(3)} s after it`);
}
assert.deepEqual(bad, [], `every clip has at most ${MAX_LEAD} s of silence (below ${SILENCE_DB} dBFS) before its sound and ${MAX_TAIL} s after it`);
console.log(`audio-silence-prove ok: ${files.length - LOOPS.length} clips, ${LOOPS.length} loops skipped`);
