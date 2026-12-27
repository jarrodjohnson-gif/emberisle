// #3156: iPhones and iPads ignore HTMLMediaElement.volume, so there every clip and the music get their level from a Web Audio
// gain instead. sound.ts loads this chunk only where it found that `volume` can't be set. Each element keeps its own play,
// pause, loop and events; only its output goes through a gain node.
import { isMuted } from "./sound";

const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
let ctx: AudioContext | undefined;
let refresh = () => {};
// The music, muted until it joins: at full level its first moment would be about eight times too loud. If the context does not
// run within GIVE_UP_MS of a press, the music plays as it is.
let held: HTMLAudioElement | undefined;
let gaveUp = false;
let timer: number | undefined;
const GIVE_UP_MS = 1500;
const gains = new WeakMap<HTMLAudioElement, GainNode>();

// iOS starts a context, or restarts one that a phone call or another app interrupted, only inside a gesture. A page that
// comes back gets here through sound.ts, which sets the music's level again as it plays on.
function wake() {
  if (!Ctx || ctx?.state === "running") return;
  try {
    if (!ctx) {
      ctx = new Ctx();
      ctx.onstatechange = () => {
        if (ctx?.state === "running") refresh();
      };
    }
    ctx.resume().catch(() => {});
  } catch {
    // no context: the clips play as they are, at full level
  }
}

export function setGain(el: HTMLAudioElement, level: number) {
  if (level > 0) wake();
  let gain = gains.get(el);
  // An element joined to a context that does not run is silent, so it joins only once the context runs.
  if (!gain && ctx?.state === "running") {
    try {
      gain = ctx.createGain();
      gain.connect(ctx.destination);
      ctx.createMediaElementSource(el).connect(gain);
      gains.set(el, gain);
    } catch {
      // the browser refused: this element plays as it is
    }
  }
  if (gain) gain.gain.value = level;
  // Only the music loops. A context that runs without the join means the browser refused it.
  if (!el.loop) return;
  if (!gain && Ctx && !gaveUp && ctx?.state !== "running") (held = el).muted = true;
  else release();
}

function release() {
  if (held) held.muted = false;
  held = undefined;
}

// `sync` sets every element's level again. It runs whenever the context starts to run, so what already plays joins then.
export function start(sync: () => void) {
  refresh = sync;
  const press = () => {
    if (isMuted()) return;
    wake();
    if (!held) return;
    // iOS lets a muted element play outside a gesture, but pauses it when it is unmuted. A play() inside one lifts that.
    if (!held.paused) held.play().catch(() => {});
    timer ??= window.setTimeout(() => {
      gaveUp = true;
      release();
    }, GIVE_UP_MS);
  };
  for (const type of ["pointerdown", "pointerup", "touchend", "keydown"]) addEventListener(type, press, { capture: true, passive: true });
  sync();
}
