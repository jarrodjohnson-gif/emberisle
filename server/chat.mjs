// Pure chat/reaction validation, kept out of host.mjs so chat-prove.mjs can test it with no socket.
// Design: docs/design/chat.md "Validation".
import { readdirSync } from "node:fs";

// Keep U+200D: it joins emoji such as family and flag sequences.
// #3199: also keep the whole flag of England, Scotland or Wales: a black flag, 3 to 6 invisible tag letters or digits, and the
// end tag. Tag characters anywhere else go, since they could hide text.
const FLAG = "\\u{1F3F4}[\\u{E0030}-\\u{E0039}\\u{E0061}-\\u{E007A}]{3,6}\\u{E007F}";
const CONTROL = new RegExp(`(${FLAG})|(?!\\u200D)[\\p{Cc}\\p{Cf}]`, "gu");
// What the 200 cut leaves of a flag it went through.
const CUT_FLAG = /\u{1F3F4}[\u{E0030}-\u{E007A}]*$/u;
const SPACES = / {2,}/g;
const EMOTE_FILE = /^([a-z0-9-]+)\.(png|webp)$/;

// The soundboard clips a seat may trigger (src/lib/sound.ts SOUNDBOARD). The client holds the files; the host only relays a known id.
export const SOUNDBOARD = new Map([
  ["robbed_fah", "Fah"],
  ["sb_wololo", "Wololo"],
  ["sb_win_reaction", "GG!"],
  ["sb_airhorn", "Airhorn"],
  ["sb_quit_touchin", "Quit touchin' me"],
  ["sb_only_wood", "Wood please"],
  ["sb_plump_sheep", "Plump sheep"],
  ["sb_nice_sheep", "Nice sheep"],
  ["sb_sheep_please", "Sheep please"],
  ["sb_grain_please", "Grain please"],
  ["sb_brick_please", "Brick please"],
  ["sb_perfect", "Perfect"],
  ["sb_real_badman", "Real badman"],
  ["sb_gong", "Gong"],
  ["bong", "Bong"],
]);

export function cleanText(raw) {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(CONTROL, (_, flag) => flag ?? "").replace(SPACES, " ").trim();
  if (!cleaned || !cleaned.replace(/\u200D/g, "").trim()) return null;
  const points = Array.from(cleaned);
  const cut = points.slice(0, 200).join("");
  return /^[\u{E0030}-\u{E007F}]/u.test(points[200] ?? "") ? cut.replace(CUT_FLAG, "").trimEnd() : cut;
}

// A token bucket. By default the shared 5-per-5s one for chat and reactions, refilled at 1 token/second;
// the host passes a larger cap and rate for a seat's non-chat messages.
export function allow(bucket, now, cap = 5, rate = 1) {
  const elapsed = Math.max(0, now - bucket.at);
  bucket.tokens = Math.min(cap, bucket.tokens + (elapsed / 1000) * rate);
  bucket.at = now;
  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
}

export function remember(list, line, limit = 50) {
  list.push(line);
  if (list.length > limit) list.splice(0, list.length - limit);
  return list;
}

export function loadEmotes(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    console.warn(`chat: no emote folder at ${dir}`);
    return new Set();
  }
  const ids = new Set();
  for (const name of names) {
    const m = EMOTE_FILE.exec(name);
    if (m) ids.add(m[1]);
  }
  return ids;
}
