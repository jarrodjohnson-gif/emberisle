// Table sounds in the browser (docs/BUILD_BIBLE.md §7, #303). The files are the CC0 Kenney wavs in public/audio/,
// named as in server/cue.mjs. Nothing plays before the first pointer or key gesture (browsers refuse autoplay), and a
// missing or blocked file is silent, never a thrown error or a console error.
import { useSyncExternalStore } from "react";
import { steady } from "./lazy";
import { getSeaSounds, getSeaVolume, subscribeSeaSounds } from "./sea-setting";
import { categoryGain, subscribeSoundMix, type SoundCategory } from "./sound-settings";
import type { ExtraSoundName } from "./sound-extra";
import type { Bag } from "./net/table";
import { boot } from "./lazy";

const FILES = {
  dice_land: "drop_001.wav",
  path_place: "drop_002.wav",
  outpost_place: "drop_003.wav",
  stronghold_place: "bong_001.wav",
  card_buy: "open_001.wav",
  card_play: "scratch_001.wav",
  trade_yes: "confirmation_001.wav",
  trade_no: "error_002.wav",
  ui_click: "click_001.wav",
  ui_back: "back_001.wav",
  ui_error: "error_001.wav",
  win: "pluck_001.wav",
  your_turn: "your_turn.wav",
  // The last 5 s of your turn online (#661): a tick for each of 5..1, a knock at 0.
  timer_tick: "timer_tick.wav",
  timer_final: "timer_final.wav",
  chip_gain: "click_005.wav",
  gain_tick: "click_002.wav",
  // Synthesised by scripts/make-sounds.mjs (docs/design/sound.md).
  wayfarer_move: "wayfarer_move.wav",
  trade_offer: "trade_offer.wav",
  chat_send: "chat_send.wav",
  chat_recv: "chat_recv.wav",
  // A tap on the sea (#616): a normal table clip, paced and burst-dropped like the rest.
  plop: "plop.wav",
  // The player the wayfarer is set against hears this instead of wayfarer_move (the owner's clip).
  robbed_fah: "robbed_fah.mp3",
  // Music: a short sting when a game starts (cut off by the first roll), when a player is one point from winning, and for the
  // seats that did not win.
  game_start: "game_start.mp3",
  match_point: "match_point.mp3",
  game_lose: "game_lose.mp3",
  // The chat soundboard (server/chat.mjs SOUNDBOARD): a tap plays on every seat's page.
  sb_wololo: "sb_wololo.mp3",
  sb_win_reaction: "sb_win_reaction.mp3",
  sb_airhorn: "sb_airhorn.mp3",
  sb_quit_touchin: "sb_quit_touchin.mp3",
  sb_only_wood: "sb_only_wood.mp3",
  sb_plump_sheep: "sb_plump_sheep.mp3",
  sb_perfect: "sb_perfect.mp3",
  // End-of-game music: starts a moment after the win or loss sting, stops when the end screen is left or a new game starts.
  end_music: "end_music.mp3",
  board_bong: "bong_001.wav",
  // Keep game sound mappings from store.ts and mixer coverage after removing their soundboard chips (#1131).
  board_plop: "plop.wav",
  board_pluck: "pluck_001.wav",
  // #667: a tap on a hex that places nothing. Pasture uses a short baa; the rest are synthesised (make-sounds.mjs).
  tap_forest: "tap_forest.wav",
  tap_hills: "tap_hills.wav",
  tap_fields: "tap_fields.wav",
  tap_mountains: "tap_mountains.wav",
  tap_waste: "tap_waste.wav",
} as const;

// Kept for the sound proof's legacy label assertion; the UI list lives in Reactions.tsx.
export const SOUNDBOARD = [
  { id: "robbed_fah", label: "Fah", clip: "robbed_fah" },
  { id: "sb_wololo", label: "Wololo", clip: "sb_wololo" },
  { id: "sb_win_reaction", label: "GG!", clip: "sb_win_reaction" },
  { id: "sb_airhorn", label: "Airhorn", clip: "sb_airhorn" },
  { id: "sb_quit_touchin", label: "Quit touchin' me", clip: "sb_quit_touchin" },
  { id: "sb_only_wood", label: "Wood please", clip: "sb_only_wood" },
  { id: "sb_perfect", label: "Perfect", clip: "sb_perfect" },
  { id: "bong", label: "Bong", clip: "board_bong" },
] as const satisfies readonly { id: string; label: string; clip: keyof typeof FILES }[];

// Levels live in the files, not here (#1073, docs/design/sound.md Decision 3): every table effect, every reaction and soundboard
// clip and every piece of music was leveled by type (scripts/level-audio.mjs), so each plays at volume 1 unless a caller asks
// for less on purpose (a bystander's echo, the paying-piece tick). The player's mixer (sound-settings.ts) still scales a category.

export type SoundName = keyof typeof FILES | ExtraSoundName;

// Board soundboard buttons are memes; only plain board touches belong to touch. Match point is a meme (#669).
export function soundCategory(name: SoundName): SoundCategory {
  if (/^tap_|^plop$/.test(name)) return "touch";
  if (/^sb_|^board_|^robbed_fah$|^match_point$/.test(name)) return "memes";
  if (/^game_|^end_music|^isaac_win/.test(name)) return "music";
  return "game";
}

const MUTED_KEY = "emberisle-muted";
const clips = new Map<string, HTMLAudioElement>();
const gains = new WeakMap<HTMLAudioElement, [number, SoundCategory]>();
export let unlocked = false;
let muted = savedMuted();
const listeners = new Set<() => void>();

function save(key: string, value: string | false) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // storage can be blocked; the toggle still holds for this page
  }
}

function savedMuted() {
  try {
    return localStorage.getItem(MUTED_KEY) === "1";
  } catch {
    return false;
  }
}

// The optional phone module registers these callbacks before bootstrap exposes UI or rejoin events.
export const haptics: Partial<typeof import("./haptics").api> = {};

if (typeof window !== "undefined") {
  const unlock = () => {
    unlocked = true;
    // Nothing plays before the first press, so nothing needs pausing before it. Adding the same listener twice adds one.
    window.document?.addEventListener("visibilitychange", syncLong);
    syncMusic();
    syncAmbience();
  };
  window.addEventListener("pointerdown", unlock, { once: true, capture: true, passive: true });
  window.addEventListener("keydown", unlock, { once: true, capture: true, passive: true });
  // #3330: every button clicks as it goes down, or on Enter and Space. `data-press` changes that: "back" plays ui_back, and
  // "silent" and "none" are for a button whose own action plays a sound. A refused press stays quiet here, and the trade
  // tokens play their own click (TradeResource.tsx).
  const press = (e: PointerEvent | KeyboardEvent) => {
    // No `closest`: the press landed on the document or window itself, or a proof sent a bare event.
    const b = (e?.target as Element | null)?.closest?.<HTMLElement>("button, summary, [role='button']");
    if (!b || ("key" in e ? e.repeat || (e.key !== "Enter" && e.key !== " ") : e.button)) return;
    if (b.matches(":disabled, [aria-disabled='true'], [data-press='silent'], [data-press='none'], .trade-add, .trade-remove")) return;
    play(b.dataset.press ? "ui_back" : "ui_click");
  };
  // After `unlock`, so the first press of the visit is heard too.
  window.addEventListener("pointerdown", press, { capture: true, passive: true });
  window.addEventListener("keydown", press, { capture: true, passive: true });
}
// Hidden: another tab or app is in front, or the screen is off (#3114). A test page may have no document.
const hidden = () => !!window.document?.hidden;

export function isMuted() {
  return muted;
}

export function setMuted(v: boolean) {
  muted = v;
  if (v) cancelForeground();
  syncVolumes();
  syncMusic();
  syncAmbience();
  save(MUTED_KEY, v && "1");
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function useMuted() {
  return useSyncExternalStore(subscribe, isMuted, () => false);
}

export const hapticsAvailable = () => haptics.available?.() ?? false;
export const haptic = (ms: number) => { haptics.buzz?.(ms); };

// A clip never starts twice within GAP_MS of its last request (a burst is one sound), and clips start at least GAP_MS apart
// in the order asked, so a bot round of five moves is five separate sounds. A backlog past MAX_QUEUE is dropped, not played late.
// The UI clips answer a person's own press, so a quick second press still clicks: they are paced but never dropped as a burst.
const GAP_MS = 150;
const MAX_QUEUE = 8;
const UI: ReadonlySet<SoundName> = new Set<SoundName>(["ui_click", "ui_back", "ui_error"]);
const asked = new Map<SoundName, number>();
const queue: [SoundName, number, SoundCategory, (number | undefined)?][] = [];
let pacing = false;

function pump() {
  let next = queue.shift();
  // A foreground request cancelled or cut off while it waited here starts nothing and takes no slot.
  while (next && next[3] !== undefined && owner?.token !== next[3]) next = queue.shift();
  if (!next) {
    pacing = false;
    return;
  }
  pacing = true;
  start(...next);
  setTimeout(pump, GAP_MS);
}

const extra = steady(() => import("./sound-extra"));
let extraFiles: Partial<Record<ExtraSoundName, string>> | null = null;
const pendingExtra = new Set<SoundName>();
// `token` marks a foreground request: it starts only while it still owns the channel, and its end or refusal is reported.
function start(name: SoundName, volume: number, category: SoundCategory, token?: number) {
  const gain = volume * categoryGain(category);
  // Music off (the saved switch) silences the stings too, not only the track.
  if (muted || !gain || (category === "music" && !bgOn)) return void finish(token);
  // A long clip asked for on a hidden page is dropped, never started late on the return.
  if (token !== undefined && owner?.role !== "board" && hidden()) return void finish(token);
  const file = FILES[name as keyof typeof FILES] ?? extraFiles?.[name as ExtraSoundName];
  if (!file) {
    if (extraFiles) return void finish(token);
    pendingExtra.add(name);
    void extra.now().then((m) => {
      if (m) extraFiles = m.EXTRA_FILES;
      else pendingExtra.delete(name);
      // A cancelled or replaced foreground request starts nothing, and leaves the wait for a newer request of the same clip.
      if ((token === undefined || owner?.token === token) && pendingExtra.delete(name)) start(name, volume, category, token);
      else finish(token);
    });
    return;
  }
  try {
    // The first roll cuts the game-start sting off.
    if (name === "dice_land") {
      const sting = clips.get("game_start");
      if (sting && owner?.clip === sting) owner = null;
      sting?.pause();
    }
    const key = category === soundCategory(name) ? name : `${name}:${category}`;
    let clip = clips.get(key);
    if (!clip || clip.error) {
      clip = new Audio(`${import.meta.env.BASE_URL}audio/${file}`);
      clips.set(key, clip);
      clip.addEventListener("pause", interrupted);
      if (DUCKERS.has(name)) for (const e of ["play", "pause", "ended"]) clip.addEventListener(e, duckMusic);
    }
    gains.set(clip, [volume, category]);
    clip.currentTime = 0;
    setLevel(clip, gain);
    if (token !== undefined) {
      owner!.clip = clip;
      clip.addEventListener("ended", () => finish(token), { once: true });
      clip.addEventListener("error", () => finish(token), { once: true });
    }
    // An AbortError is a pause() while the file still loads (the page was hidden), not a refusal: syncLong() starts it again.
    clip.play()?.catch((e) => { if (e?.name !== "AbortError") finish(token); });
  } catch {
    // a blocked or unsupported file stays quiet
    finish(token);
  }
}

// One long clip at a time (docs/design/profiles.md, "Curated media and playback"; #1044). A request below the clip that is
// playing is dropped, never queued. A request at or above it cuts that clip off for good. Only end music waits, and only for
// its outcome (trade-sound.ts gameEnd). Mute, a silenced category, hiding the results, Leave and a new game cancel all of it.
// Every request owns a token, so a late play refusal, ended event or file import from a cancelled or replaced clip starts
// nothing. The background loop stays separate (it ducks under these, as before).
type Foreground = "outcome" | "start" | "match" | "board" | "end";
const RANK: Record<Foreground, number> = { outcome: 4, start: 3, match: 2, board: 1, end: 0 };
type Owner = { role: Foreground; category: SoundCategory; token?: number; clip?: HTMLAudioElement; then?: () => void; fail?: (() => void) | undefined };
let owner: Owner | null = null;
let tokens = 0;

const audible = (category: SoundCategory) => unlocked && !muted && categoryGain(category) > 0 && (category !== "music" || bgOn);
// A clip still loading its file counts as playing; a paused or finished one does not, except an outcome held on a hidden page:
// a soundboard tap does not replace it, and its end music still waits.
const playing = () => !!owner && (!owner.clip || (!owner.clip.paused && !owner.clip.ended) || (owner.role === "outcome" && hidden()));

// A clip that stops without having ended never started: the play() refusal, a file error. Its `fail` fallback (the default outcome clip, #1942) plays once instead, and whatever
// waited behind the clip waits for that. A request cancelled or replaced meanwhile no longer owns the channel and does nothing.
function finish(token?: number) {
  if (token === undefined || owner?.token !== token) return;
  const { then, fail, clip } = owner;
  owner = null;
  if (clip?.ended === false) fail?.();
  if (then) afterOutcome(then);
}

function cutOff() {
  const clip = owner?.clip;
  owner = null;
  if (clip) {
    clip.pause();
    clip.currentTime = 0;
  }
}

// A foreground request goes through play()'s burst filter and pacing queue like any clip. It takes the channel only once
// that gate admits it, so a request the gate drops never cuts the playing clip off.
let handoff: Owner | undefined;

export function playForeground(name: SoundName, role: Foreground, volume = 1, category = soundCategory(name), fail?: () => void) {
  if (!audible(category) || (playing() && RANK[owner!.role] > RANK[role])) return;
  handoff = { role, category, fail };
  play(name, volume, category);
  handoff = undefined;
}

// Run `then` when the outcome clip ends, or at once when no outcome clip plays (end music waits behind its outcome).
export function afterOutcome(then: () => void) {
  if (playing() && owner!.role === "outcome") owner!.then = then;
  else then();
}

export function cancelForeground() {
  foregroundScope++;
  cutOff();
}

// Async callers (a lazy chunk, a timer) check this did not change before they start a clip: a cancel in between means the
// table moved on. A live binding, read without a call.
export let foregroundScope = 0;

export function play(name: SoundName, volume = 1, category = soundCategory(name)) {
  if (!unlocked || muted || !categoryGain(category) || typeof Audio === "undefined") return;
  // Paying pieces are already staggered by the renderer at 90 ms, capped at eight per roll. The general 150 ms
  // burst filter would silently lose every other tick; play these directly at their visual onset.
  if (name === "gain_tick") { start(name, volume, category); return; }
  const now = Date.now();
  if ((!UI.has(name) && now - (asked.get(name) ?? -GAP_MS) < GAP_MS) || queue.length >= MAX_QUEUE) return;
  asked.set(name, now);
  if (handoff) {
    cutOff();
    owner = handoff;
    handoff.token = ++tokens;
  }
  queue.push([name, volume, category, handoff?.token]);
  if (!pacing) pump();
}

// Expire quiet sender/clip keys and bound memory across tables. Ordinary four-seat tables use at most 16 keys.
const tradePlease = new Map<string, number>();
export const resetTradePlease = () => tradePlease.clear();

export function playTradePlease(cue: typeof play, from: string, want: Bag) {
  const requested = Object.entries(want).filter(([, count]) => (count ?? 0) > 0);
  if (requested.length !== 1) return false;
  const resource = requested[0]![0]; // length 1 (tested above)
  const clip: SoundName | undefined = resource === "timber" ? "sb_only_wood" : resource === "wool" ? "sb_sheep_please" : resource === "grain" ? "sb_grain_please" : resource === "clay" ? "sb_brick_please" : undefined;
  if (!clip) return false;
  const now = Date.now();
  for (const [key, at] of tradePlease) if (now - at >= 3000 || now < at) tradePlease.delete(key);
  const key = `${from}:${clip}`;
  if (!tradePlease.has(key)) {
    if (tradePlease.size >= 64) tradePlease.delete(tradePlease.keys().next().value!);
    tradePlease.set(key, now);
    cue(clip, 1, "game");
  }
  return true;
}

// Start a clip after `ms`; stop(name) cancels it before then. One pending start per clip.
const later = new Map<SoundName, ReturnType<typeof setTimeout>>();
export function playLater(name: SoundName, volume: number, ms: number) {
  const old = later.get(name);
  if (old) clearTimeout(old);
  later.set(name, setTimeout(() => {
    later.delete(name);
    play(name, volume);
  }, ms));
}

// Stop a clip that is playing (the end music, when its screen is left or the sound is muted).
export function stop(name: SoundName) {
  // A clip still waiting (its delay, lazy load, or place in the pacing queue) is cancelled too.
  pendingExtra.delete(name);
  const wait = later.get(name);
  if (wait) clearTimeout(wait);
  later.delete(name);
  for (let i = queue.length - 1; i >= 0; i--) if (queue[i]![0] === name) finish(queue.splice(i, 1)[0]![3]);
  for (const [key, clip] of clips) if (key === name || key.startsWith(`${name}:`)) {
    clip.pause();
    clip.currentTime = 0;
  }
}

// The your-turn chime, with a short buzz on phones that have a motor (#542: 15 ms, was 30).
export function yourTurn() {
  play("your_turn");
  haptics.turn?.();
}

// The two long background files, the music and the sea (#3176). A download that runs flat out on a slow line leaves every move
// and chat line waiting behind it, so there they come quietly, below. On any other line they come as they always did.
// The line is judged by the big files this page has just downloaded: slow if none of them made 100 bytes a ms, the wait
// for the first byte included (a fast line with a 200 ms round trip makes about 140). On a later visit they come from the
// browser's cache and say nothing, so the page's own round trip to the host decides: over 200 ms.
export function slowLine() {
  const big = (performance.getEntriesByType("resource") as PerformanceResourceTiming[]).filter((e) => e.transferSize > 5e4);
  const [page] = performance.getEntriesByType("navigation") as PerformanceResourceTiming[];
  return big.every((e) => e.transferSize / e.duration < 100) && (big.length > 0 || page?.responseStart! - page?.requestStart! > 200);
}

// On a slow line a file comes after the board is drawn, one file at a time, while music is on: a small piece, then a rest as
// long as the piece took, so about half the line stays free. After a lost connection, or while the host restarts, the same
// piece is asked for again. The browser's cache keeps the pieces, and only the first asks the host if the file has changed.
let line = Promise.resolve() as Promise<unknown> as Promise<Blob>;
export const fetchQuietly = (file: string) =>
  (line = line.then(async () => {
    let got = new Blob();
    for (let more = true, rest = 0; more; ) {
      await new Promise((r) => setTimeout(r, rest));
      const from = Date.now();
      const at = got.size;
      rest = 2000;
      if (audible("music") && boot.scenes) try {
        const res = await fetch(`${import.meta.env.BASE_URL}audio/${file}`, { headers: { range: `bytes=${at}-${at + 24575}` }, cache: at ? "force-cache" : "default" });
        const part = await res.blob();
        // Asked again only while the host is away (a 5xx). A short piece, a whole file (200) or a refusal (a 404, or a 416 past
        // the end) ends it, so what waits behind this file gets its turn.
        more = part.size === 24576 || res.status > 499;
        if (res.ok) {
          got = new Blob([res.status === 206 ? got : "", part], part); // the piece names the type
          rest = Date.now() - from;
        }
      } catch {
        // asked again after the rest
      }
    }
    return got;
  }));

// Background music (#814, #1279): "Medieval: The Old Tower Inn" (docs/design/sound.md). The file is fetched on the first
// start, after the first gesture, never before, and is not part of any JS chunk. It plays while the screen wants it (the
// title, the lobby and play, not the end screen), unless muted or switched off; it dips under the stings.
const MUSIC_FILE = "old_tower_inn_loop.mp3";
// Not a constant: music that comes late, on a slow line, starts near 0 and rises to this (syncMusic).
export let BG_VOLUME = 0.12;
const BG_DUCK = 0.3;
const DUCKERS: ReadonlySet<SoundName> = new Set<SoundName>(["game_start", "match_point", "game_lose", "end_music"]);
const MUSIC_KEY = "emberisle-music";
let bg: HTMLAudioElement | null = null;
let bgWanted = false;
let bgOn = savedMusicOn();
let retrying = false;

function savedMusicOn() {
  try {
    return localStorage.getItem(MUSIC_KEY) !== "0";
  } catch {
    return true;
  }
}

export function isMusicOn() {
  return bgOn;
}

export function useMusicOn() {
  return useSyncExternalStore(subscribe, isMusicOn, () => true);
}

export function setMusicOn(v: boolean) {
  bgOn = v;
  if (!v) stop("end_music");
  save(MUSIC_KEY, !v && "0");
  if (!v) dropSilenced();
  syncVolumes();
  syncMusic();
  syncAmbience();
  for (const l of listeners) l();
}

// The screen says whether the table wants music now; the other conditions are checked here.
export function setMusicWanted(v: boolean) {
  bgWanted = v;
  syncMusic();
}

// Quieter while any of the stings plays; back to full when the last one ends or is cut off.
function duckMusic() {
  if (!bg) return;
  let ducked = false;
  for (const n of DUCKERS) {
    const c = clips.get(n);
    if (c && !c.paused && !c.ended && levels.get(c)! > 0) ducked = true;
  }
  setLevel(bg, BG_VOLUME * (ducked ? BG_DUCK : 1) * categoryGain("music"));
}

const musicDue = () => bgWanted && bgOn && unlocked && !muted && !!categoryGain("music") && !hidden();

// The long clip a hidden page or an interruption stopped, and may go on. Soundboard clips play on while hidden.
const heldClip = () => (owner && owner.role !== "board" && owner.clip?.paused && !owner.clip.ended ? owner.clip : undefined);

// #3114: a hidden page pauses the music and the long clip; a visible one lets both go on from where they stopped.
function syncLong() {
  if (hidden()) {
    if (owner?.role !== "board") owner?.clip?.pause();
  } else heldClip()?.play()?.catch(onNextPress);
  syncMusic();
}

// Something else paused the music on a visible page (a phone call, the headset): the next press brings it back. Our own
// pauses never get here: by the time their event arrives the music is not due, or it plays again.
function interrupted() {
  if (!hidden() && ((musicDue() && bg?.paused) || heldClip())) onNextPress();
}

// The browser refused, or something interrupted: once more on the next press or key.
function onNextPress() {
  if (retrying) return;
  retrying = true;
  const again = () => {
    retrying = false;
    syncLong();
  };
  window.addEventListener("pointerup", again, { once: true, passive: true });
  window.addEventListener("keydown", again, { once: true, passive: true });
}

function syncMusic() {
  if (typeof Audio === "undefined") return;
  if (!musicDue()) {
    if (bg) {
      bg.pause();
      if (!bgWanted) bg.currentTime = 0;
    }
    return;
  }
  try {
    if (!bg) {
      // On a slow line the element has no file yet. It is still told to play in the tap, below, as iOS asks, and an element that
      // was told so starts by itself once it has its file.
      if (slowLine()) {
        bg = new Audio();
        // Not 0: Safari lets a silent play() through outside a gesture without unlocking the element, and then pauses it when the
        // file comes. A play() it can hear is refused there, and tried again as the press ends (below).
        BG_VOLUME = 0.005;
        // It may come in the middle of a turn, so it fades in: a small step at each tick of its own clock, about 6 s in all.
        bg.ontimeupdate = () => { BG_VOLUME = Math.min(0.12, BG_VOLUME + 0.005); duckMusic(); };
        void fetchQuietly(MUSIC_FILE).then((file) => { bg!.src = URL.createObjectURL(file); });
      } else bg = new Audio(`${import.meta.env.BASE_URL}audio/${MUSIC_FILE}`);
      bg.loop = true;
      bg.addEventListener("pause", interrupted);
    }
    duckMusic();
    bg.play()?.catch(onNextPress);
  } catch {
    // a blocked or unsupported file stays quiet
  }
}

function syncVolumes() {
  for (const clip of clips.values()) {
    const [volume, category] = gains.get(clip)!;
    setLevel(clip, muted || (category === "music" && !bgOn) ? 0 : volume * categoryGain(category));
  }
}
// A silenced category ends its long clip for good, and silenced music drops a waiting end music, so turning it back up
// never resumes a tail.
function dropSilenced() {
  if (owner && !audible(owner.category)) cutOff();
  if (!audible("music")) foregroundScope++;
}
subscribeSoundMix(() => { dropSilenced(); syncVolumes(); syncMusic(); syncAmbience(); });

// #662: the sea-and-wind ambience at AMB_VOLUME under the Music and ambience level and the Sea sounds volume (#1163),
// after the first gesture, while the Sea sounds switch is on, unless muted or Music is off. ambience.ts pauses it on a
// hidden tab; it and its file load on its first start.
export const AMB_VOLUME = 0.12;
const amb = steady(() => import("./ambience"));
let ambAsked = false;
const ambienceLevel = () => (unlocked && !muted && bgOn && getSeaSounds() ? AMB_VOLUME * categoryGain("music") * getSeaVolume() : 0);
subscribeSeaSounds(syncAmbience);
function syncAmbience() {
  if (!ambienceLevel() && !ambAsked) return;
  ambAsked = true;
  void amb.until(() => true).then((m) => m?.sync(ambienceLevel()));
}

// #667: a tap on a hex that places nothing plays that terrain's clip, at most once per TOUCH_GAP_MS. Only a sheep
// hex (Pasture, "wool") baas. The renderer calls this for a plain tap only: never for a drag, a pinch or an armed placement.
const TOUCH_GAP_MS = 400;
const TOUCH_CLIP: Record<string, SoundName> = {
  wool: "tap_pasture",
  timber: "tap_forest",
  clay: "tap_hills",
  grain: "tap_fields",
  ore: "tap_mountains",
  waste: "tap_waste",
};
let touchedAt = -TOUCH_GAP_MS;
export function touchHex(terrain: string) {
  const clip = TOUCH_CLIP[terrain];
  if (!clip || !unlocked || muted) return;
  const now = Date.now();
  if (now - touchedAt < TOUCH_GAP_MS) return;
  touchedAt = now;
  play(clip);
}

// #3156: iPhones and iPads ignore `volume`, so there sound-gain.ts sets the level through Web Audio too. `levels` holds what
// was asked for, because the element can't be read back there.
const levels = new WeakMap<HTMLAudioElement, number>();
let gain: typeof import("./sound-gain") | undefined;
function setLevel(clip: HTMLAudioElement, level: number) {
  levels.set(clip, level);
  clip.volume = level;
  gain?.setGain(clip, level);
}
// Found by trying it. WebKit shows the written value at first and puts the old one back in a later task, so look after a wait.
const probe = typeof window === "undefined" ? undefined : window.document?.createElement?.("audio");
if (probe) {
  probe.volume = 0.5;
  setTimeout(() => {
    if (probe.volume !== 0.5) void import("./sound-gain").then((m) => { gain = m; m.start(() => { syncVolumes(); duckMusic(); }); }, () => {});
  }, 100);
}
