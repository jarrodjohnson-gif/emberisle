// Cuts the silence before and after a clip (#3148), used by level-audio.mjs and audio-silence-prove.mjs. Needs ffmpeg.
// Silence is a run of samples below -45 dBFS on every channel. A clip may start with 20 ms of it and end with 150 ms.
//
// An mp3 is not encoded again. Whole frames are dropped, and the Info header's own "encoder delay" and "padding" fields, which
// players already skip for gapless playback, take the cut to the sample. A few frames stay in front of the cut because the first
// audible frame is decoded with their help. Every cut is decoded and compared with the old file before it is kept.
import { spawnSync } from "node:child_process";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

export const SILENCE_DB = -45;
export const MAX_LEAD = 0.02;
export const MAX_TAIL = 0.15;
// These two play in a loop, so their ends must meet as they are.
export const LOOPS = ["amb_sea", "old_tower_inn_loop"];
export const isLoop = (file) => LOOPS.includes(basename(file).replace(/\.(mp3|wav)$/, ""));

const ff = (cmd, args) => {
  const r = spawnSync(cmd, args, { maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")}: ${String(r.stderr).slice(-400)}`);
  return r.stdout;
};

export function decode(file) {
  const [rate, channels] = String(ff("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=sample_rate,channels", "-of", "csv=p=0", file])).trim().split(",").map(Number);
  const raw = ff("ffmpeg", ["-v", "error", "-i", file, "-f", "f32le", "-"]);
  const pcm = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  return { rate, channels, pcm, length: pcm.length / channels };
}

// The loudest channel at sample i.
const peakAt = ({ pcm, channels }, i) => {
  let p = 0;
  for (let c = 0; c < channels; c++) p = Math.max(p, Math.abs(pcm[i * channels + c]));
  return p;
};

// First and last sample at or above the silence line, and the silence outside them in seconds.
export function edges(audio) {
  const line = 10 ** (SILENCE_DB / 20);
  let first = 0, last = audio.length - 1;
  while (first < audio.length && peakAt(audio, first) < line) first++;
  if (first === audio.length) throw new Error("the clip is silent all through");
  while (peakAt(audio, last) < line) last--;
  return { first, last, lead: first / audio.rate, tail: (audio.length - 1 - last) / audio.rate };
}

// The quietest sample in [from, to], so the clip does not start or stop on a step.
function quietest(audio, from, to) {
  let best = from;
  for (let i = from; i <= to; i++) if (peakAt(audio, i) < peakAt(audio, best)) best = i;
  return best;
}

// Where to cut: [start, end) in samples. An edge already within its limit stays where it is.
export function cutPoints(audio) {
  const { first, last, lead, tail } = edges(audio);
  const ms = (n) => Math.round((n * audio.rate) / 1000);
  return {
    start: lead > MAX_LEAD ? quietest(audio, first - ms(18), first - ms(10)) : 0,
    end: tail > MAX_TAIL ? quietest(audio, last + ms(125), last + ms(145)) + 1 : audio.length,
  };
}

const KBPS = { 1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], 2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] };
// A layer III frame header at `at`: its length in bytes and samples.
function frameAt(buf, at) {
  const version = (buf[at + 1] >> 3) & 3; // 3 = MPEG-1, 2 = MPEG-2, 0 = MPEG-2.5
  if (buf[at] !== 0xff || (buf[at + 1] & 0xe0) !== 0xe0 || version === 1 || ((buf[at + 1] >> 1) & 3) !== 1) throw new Error(`no mp3 frame at byte ${at}`);
  const one = version === 3;
  const kbps = KBPS[one ? 1 : 2][buf[at + 2] >> 4];
  const rate = [44100, 48000, 32000][(buf[at + 2] >> 2) & 3] / (one ? 1 : version === 2 ? 2 : 4);
  if (!kbps || !rate) throw new Error(`unreadable mp3 frame at byte ${at}`);
  const mono = buf[at + 3] >> 6 === 3;
  return { bytes: Math.floor(((one ? 144 : 72) * kbps * 1000) / rate) + ((buf[at + 2] >> 1) & 1), samples: one ? 1152 : 576, info: at + 4 + (one ? (mono ? 17 : 32) : mono ? 9 : 17), one, channels: mono ? 1 : 2 };
}

// CRC-16 as the Info header uses it.
function crc16(buf) {
  let crc = 0;
  for (const b of buf) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >> 1) ^ 0xa001 : crc >> 1;
  }
  return crc;
}

const DECODER_DELAY = 529; // samples every player skips on top of the header's encoder delay

// An mp3's parts: the tag before it, its Info frame (`x` and `enc` are where the header and the encoder's part start in it), and
// its sound frames.
function readMp3(file) {
  const old = readFileSync(file);
  let at = old.toString("latin1", 0, 3) === "ID3" ? 10 + ((old[6] << 21) | (old[7] << 14) | (old[8] << 7) | old[9]) : 0;
  const head = old.subarray(0, at);
  const { bytes: infoBytes, samples, info } = frameAt(old, at);
  // Magic, flags (all four fields present), frames, bytes, seek table, quality: 120 bytes, then the encoder's 36.
  if (old.toString("latin1", info, info + 4) !== "Info" || old.readUInt32BE(info + 4) !== 15) throw new Error(`${file}: needs a constant bit rate mp3 with a full Info header`);
  const infoFrame = Buffer.from(old.subarray(at, at + infoBytes));
  const x = info - at, enc = x + 120;
  const frames = [];
  for (at += infoBytes; at < old.length; ) {
    const f = frameAt(old, at);
    if (at + f.bytes > old.length) throw new Error(`${file}: the last frame is cut short`);
    frames.push(old.subarray(at, at + f.bytes));
    at += f.bytes;
  }
  if (infoFrame.readUInt32BE(x + 8) !== frames.length) throw new Error(`${file}: the header says ${infoFrame.readUInt32BE(x + 8)} frames, the file has ${frames.length}`);
  return { old, head, infoFrame, x, enc, frames, samples };
}

// The file again, with its sizes and checksums brought up to date.
function joinMp3({ head, infoFrame, x, enc }, frames, delay, padding) {
  const body = Buffer.concat(frames);
  const h = Buffer.from(infoFrame);
  h.writeUInt32BE(frames.length, x + 8);
  h.writeUInt32BE(h.length + body.length, x + 12);
  for (let i = 0; i < 100; i++) h[x + 16 + i] = Math.floor((i * 256) / 100);
  h.writeUIntBE(delay * 4096 + padding, enc + 21, 3);
  h.writeUInt32BE(h.length + body.length, enc + 28);
  h.writeUInt16BE(crc16(body), enc + 32);
  h.writeUInt16BE(crc16(h.subarray(0, enc + 34)), enc + 34);
  return Buffer.concat([head, h, body]);
}

function trimMp3(file, audio, { start, end }) {
  const mp3 = readMp3(file);
  const { frames, samples } = mp3;
  const delay = mp3.infoFrame.readUIntBE(mp3.enc + 21, 3) >> 12;

  const from = delay + DECODER_DELAY + start, to = delay + DECODER_DELAY + end;
  const stop = Math.min(frames.length, Math.ceil(to / samples));
  const want = audio.pcm.subarray(start * audio.channels, end * audio.channels);
  // Keep as few frames before the cut as still decode to exactly the old samples.
  for (let drop = Math.floor((from - DECODER_DELAY) / samples); drop >= 0; drop--) {
    const newDelay = from - DECODER_DELAY - drop * samples;
    if (newDelay > 4095) break;
    writeFileSync(file, joinMp3(mp3, frames.slice(drop, stop), newDelay, stop * samples + DECODER_DELAY - to));
    const got = decode(file).pcm;
    if (got.length === want.length && got.every((v, i) => Math.abs(v - want[i]) < 1e-6)) return;
  }
  writeFileSync(file, mp3.old);
  throw new Error(`${file}: no cut decodes to the same sound`);
}

function trimWav(file, audio, { start, end }) {
  const tmp = `${file}.trim.wav`;
  ff("ffmpeg", ["-v", "error", "-y", "-i", file, "-map_metadata", "-1", "-af", `atrim=start_sample=${start}:end_sample=${end}`, "-c:a", "pcm_s16le", tmp]);
  const out = readFileSync(tmp);
  const got = decode(tmp).pcm;
  unlinkSync(tmp);
  const want = audio.pcm.subarray(start * audio.channels, end * audio.channels);
  if (got.length !== want.length || !got.every((v, i) => v === want[i])) throw new Error(`${file}: the cut changed the sound`);
  writeFileSync(file, out);
}

// Trims `file` in place. Returns the silence before and after the cut, and whether anything was cut. A loop, and a clip already
// within the limits, keeps its exact bytes, so running this twice changes nothing.
export function trimFile(file) {
  const audio = decode(file);
  const before = { ...edges(audio), seconds: audio.length / audio.rate };
  const cut = cutPoints(audio);
  if (isLoop(file) || (cut.start === 0 && cut.end === audio.length)) return { before, after: before, trimmed: false };
  (file.endsWith(".wav") ? trimWav : trimMp3)(file, audio, cut);
  const now = decode(file);
  return { before, after: { ...edges(now), seconds: now.length / now.rate }, trimmed: true };
}

export const GAIN_STEP_DB = 20 * Math.log10(2 ** 0.25); // 1.5 dB, the only volume step an mp3 has

// Turns an mp3 up or down by whole steps, without encoding it again: every frame carries its volume as a number, and only that
// number changes. Decoded and compared before it is kept.
export function stepGain(file, steps) {
  const mp3 = readMp3(file);
  const before = decode(file).pcm;
  const frames = mp3.frames.map((frame) => {
    const out = Buffer.from(frame);
    const { one, channels } = frameAt(out, 0);
    if (!(out[1] & 1)) throw new Error(`${file}: frames with a checksum are not supported`);
    // Side information: a preamble, then one block for each channel, twice in MPEG-1. The volume is 8 bits, 21 bits into a block.
    const preamble = one ? (channels === 1 ? 9 + 5 + 4 : 9 + 3 + 8) : 8 + channels;
    for (let block = 0; block < channels * (one ? 2 : 1); block++) {
      const bit = 32 + preamble + block * (one ? 59 : 63) + 21;
      const at = bit >> 3, shift = 8 - (bit & 7);
      const pair = out.readUInt16BE(at);
      const gain = (pair >> shift) & 255;
      if (gain + steps < 0 || gain + steps > 255) throw new Error(`${file}: ${steps} steps is out of range`);
      out.writeUInt16BE((pair & ~(255 << shift)) | ((gain + steps) << shift), at);
    }
    return out;
  });
  const lengths = mp3.infoFrame.readUIntBE(mp3.enc + 21, 3);
  writeFileSync(file, joinMp3(mp3, frames, lengths >> 12, lengths & 4095));
  const got = decode(file).pcm;
  const ratio = 2 ** (steps / 4);
  if (got.length === before.length && got.every((v, i) => Math.abs(v - before[i] * ratio) < 1e-5)) return;
  writeFileSync(file, mp3.old);
  throw new Error(`${file}: the volume change altered the sound`);
}
