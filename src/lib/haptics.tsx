// #542: loaded only for a supported coarse pointer, before rejoin or the first interactive render.
import { useSyncExternalStore } from "react";
import { Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HAPTIC_MS } from "@/lib/haptic-durations";
import { haptics, unlocked, play, type SoundName } from "@/lib/sound";
import { newLog, useGame } from "@/lib/game/store";
import type { GameState } from "@/lib/game/types";

function available() {
  try { return typeof navigator.vibrate == "function" && matchMedia("(pointer: coarse)").matches; }
  catch { return false; }
}

const KEY = "emberisle-haptics";
const readOn = () => {
  try { return localStorage.getItem(KEY) != "0"; } catch { return true; }
};
let on = readOn();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const isHapticsOn = () => on;
function setHaptics(value: boolean) {
  on = value;
  try { localStorage.setItem(KEY, value ? "1" : "0"); } catch { /* keep the page's choice */ }
  for (const listener of listeners) listener();
}

if (typeof window != "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key == KEY || e.key == null) {
      const next = readOn();
      if (next != on) {
        on = next;
        for (const listener of listeners) listener();
      }
    }
  });
}

// #3349: the Haptics switch alone decides. Muting the sound leaves the buzzes on.
function vibrate(pattern: number | readonly number[]) {
  if (unlocked && on && available()) {
    try { navigator.vibrate(pattern as number | number[]); } catch { /* an embedding may forbid vibration */ }
  }
}
export function buzz(ms: number) {
  if (typeof ms == "number" && ms > 0 && ms < 1 / 0) vibrate(ms);
}
const turn = () => buzz(HAPTIC_MS.yourTurn);
const pay = (own?: boolean) => { if (own) buzz(HAPTIC_MS.pay); };
// Both local practice and socket offers enter this store field. Install before bootstrap starts either source.
const unsubscribeOffers = useGame.subscribe((state, previous) => {
  if (previous.code && state.code != previous.code) return;
  const offer = state.offer;
  if (offer && offer != previous.offer && offer.from != state.localId && !state.spectator) buzz(HAPTIC_MS.tradeOffer);
});
import.meta.hot?.dispose(unsubscribeOffers);

// #3349: what this change did to this seat, or undefined. It reads the log lines rules.ts applyAction writes, not the hands:
// one online state can carry several bot moves, and the names at a table are unique. On a shared phone (hotseat) every seat's 7 and award counts, but not a
// robbery, because the victim is not the one holding it.
function happened(before: GameState | null, after: GameState, me: string, hotseat: boolean) {
  if (!before || before.phase == "over" || !me) return;
  if (after.winner) return hotseat || after.winner == me ? undefined : HAPTIC_MS.loss;
  const won = (now: string | null, was: string | null) => now && now != was && (hotseat || now == me);
  if (won(after.longestRoad, before.longestRoad) || won(after.largestArmy, before.largestArmy)) return HAPTIC_MS.award;
  const lines = newLog(before.log, after.log);
  if (hotseat) return lines.some((line) => line.endsWith(" rolled 7!")) ? HAPTIC_MS.seven : undefined;
  const name = after.players.find((p) => p.id == me)?.name;
  if (lines.some((line) => line.includes(`1 good; ${name} loses 1 good`))) return HAPTIC_MS.robbed;
  // Your own 7, or anyone's that makes you discard.
  if (lines.includes(`${name} rolled 7!`) || (after.discardNeeded[me] && !before.discardNeeded[me])) return HAPTIC_MS.seven;
  // A trade with a player, not with the bank or a dock.
  if (lines.some((line) => !/ to (the bank|a dock) for /.test(line) && (line.startsWith(`${name} traded `) || (line.includes(" traded ") && line.includes(` to ${name} for `))))) return HAPTIC_MS.tradeDone;
}

// Decorate the existing cue player, so the same landing callback still owns audio and motor timing.
function player(before: GameState | null, after: GameState, me: string, mode: string) {
  const hotseat = mode == "hotseat";
  const ownsPiece = hotseat || (me && before && (
    after.edges.some((edge, i) => edge.path == me && !before.edges[i]?.path) ||
    after.vertices.some((vertex, i) => vertex.building?.playerId == me && vertex.building.kind != before.vertices[i]?.building?.kind)
  ));
  const ownFortune = hotseat || (me && before?.current == me);
  // A new vibration cuts the one before it off, so a cue of this same moment (the fortune that won the army, the turn that
  // comes round) stays still after it. A landing piece is later and still buzzes.
  const event = happened(before, after, me, hotseat);
  if (event) vibrate(event);
  return (sound: SoundName, volume?: number) => {
    play(sound, volume);
    if (!event && sound == "your_turn") buzz(HAPTIC_MS.yourTurn);
    if (ownsPiece && (sound == "path_place" || sound == "outpost_place" || sound == "stronghold_place")) buzz(HAPTIC_MS.land);
    if (!event && ownFortune && sound == "card_play") buzz(HAPTIC_MS.fortune);
    if (me && sound == "win") buzz(HAPTIC_MS.win);
  };
}

function Row() {
  const enabled = useSyncExternalStore(subscribe, isHapticsOn, () => false);
  if (!available()) return null;
  return (
    <Button variant="ghost" className="h-11 w-full justify-start gap-3 px-3 text-body font-medium" data-testid="haptics-toggle" aria-pressed={enabled} silent onClick={() => { setHaptics(!enabled); play("ui_click"); }}>
      <Smartphone className="size-4.5 shrink-0 text-muted" />
      Haptics <span className="menu-value capitalize">{enabled ? "on" : "off"}</span>
    </Button>
  );
}

// Import completion includes registration, so bootstrap cannot expose an event before these callbacks exist.
export const api = { available, buzz, turn, pay, player, row: <Row /> };
Object.assign(haptics, api);
