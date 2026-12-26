import type { Bag, Seat } from "@/lib/net/table";
import type { GameState } from "@/lib/game/types";
import { afterOutcome, foregroundScope, playForeground, playTradePlease } from "./sound";

type Play = typeof import("./sound").play;
type SoundName = Parameters<Play>[0];

// A peek's seats carry no name (docs/design/color-peek.md).
const isDiggler = (name = "") => /luck(e|y|ie)?digg?ler|pickle|isa+c/.test(name.toLowerCase().replace(/[^a-z]/g, ""));

export function offerChime(play: Play, from: string, fromName: string, me: string, give: Bag, want: Bag) {
  if (give.timber! >= 3) play("three_wood");
  else if (give.timber && fromName.toLowerCase().trim() == "daking") play("daking_wood");
  else if (want.timber && give.wool) play("sheep_for_wood");
  else if (want.timber && give.ore) play("stone_for_wood");
  else if (!playTradePlease(play, from, want) && from != me) play("trade_offer");
}

export function diggerBell(play: Play, before: Seat[], after: Seat[], me: string) {
  if (after.some((s) => (before[0] || s.id == me) && isDiggler(s.name) && !before.some((b) => b.id == s.id && isDiggler(b.name)))) play("lucke_diggler");
}

// The winner's chosen song plays for everyone present, and end music waits for it to end. With no pick, Isaac's name still
// plays his own song (DECISIONS-archive 2026-10-19) and, as before, no end music; anyone else hears win or game_lose.
// `song` is the clip store.ts resolved from the host's playback projection (#1045), or undefined for no pick. A song that
// fails to start gives way to that same default, once (#1942).
// The store calls this only when `after.winner` is new, and the rules set `winner` and phase "over" together.
export function gameEnd(_before: GameState, after: GameState, me: string, mode: string, song?: SoundName) {
  const named = after.players.some((p) => p.id == after.winner && isDiggler(p.name));
  const isaac = !song && named;
  const solo = mode != "hotseat" && me;
  const plain = named ? "isaac_win" : solo && after.winner && after.winner != me ? "game_lose" : "win";
  playForeground(song ?? plain, "outcome", 1, undefined, song ? () => playForeground(plain, "outcome") : undefined);
  if (solo && after.winner && !isaac) endMusic(1500);
}

// End music `ms` after the outcome, or when the outcome clip ends if that is later. A cancel, or silenced music, in between
// drops it.
export function endMusic(ms: number) {
  const scope = foregroundScope;
  setTimeout(() => scope === foregroundScope && afterOutcome(() => scope === foregroundScope && playForeground("end_music", "end")), ms);
}
