// #3099: the one saved game of this device: a practice game, or a pass and play one (#3202). It loads as such a game starts, or
// when a page opens with a save, and keeps the newest game in localStorage: written at every change of the game and as the page
// is hidden, removed as the game ends or is left. An open trade offer is not kept. A save this build cannot read is removed,
// and never reaches the table. Pass and play shows the hand of the seat that moves, and that seat is part of the state, so a
// restored game shows the hand that was on screen and no other.
import { losses } from "@/components/game/chunks";
import { PRACTICE_KEY, PRACTICE_TAB, botAsked, botDeclined, clearWake, leavePractice, rulesFor, setBotAsked, useGame, type GameLogLine } from "./store";
import { RESOURCES, type GameState } from "./types";

// Raise this when a saved game from an older build could no longer be played on.
const VERSION = 1;

export interface PracticeSave {
  state: GameState;
  log: GameLogLine[];
  // The bot turn that already had its one ask, and the last proposal of each bot that every seat declined (store.ts).
  asked: string;
  // The page that wrote it, so a resume's first write differs from the save it read and takes it over from the older tab.
  page: string;
  declined: [string, NonNullable<ReturnType<typeof botDeclined.get>>][];
}

// FNV-1a: a save cut short or changed by anything but this file does not match its own sum.
function sum(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

type Game = ReturnType<typeof useGame.getState>;
const practising = (s: Game) => (s.mode !== "online" && s.screen === "play" ? s.state : null);

function remove() {
  try {
    localStorage.removeItem(PRACTICE_KEY);
  } catch {
    // storage can be blocked; then nothing was saved either
  }
}

// The game this tab has taken the save for, and what it last wrote (null once a write failed). Another tab may have gone on
// with the same game, left it or started a new one since: then the save is not what this tab wrote, and this tab, the older
// one, plays on unsaved. Only a new deal or a resume takes the save over.
const page = Math.random().toString(36);
let marked: number | undefined;
let last: string | null = null;
const ours = () => localStorage.getItem(PRACTICE_KEY) === last;

function write() {
  const game = useGame.getState();
  const state = practising(game);
  if (!state || state.phase === "over") return;
  const body = JSON.stringify({ state, log: game.gameLog, asked: botAsked, page, declined: [...botDeclined] } satisfies PracticeSave);
  try {
    const taken = marked === state.seed;
    if (taken && !ours()) return;
    // The tab playing this game goes straight back to it after a reload; any other tab offers it on the title.
    // Marked once a game: a table whose drawing failed drops its mark (TableRecoveryBoundary) while the bots play on.
    if (!taken) sessionStorage.setItem(PRACTICE_TAB, `${(marked = state.seed)}`);
    const text = `${VERSION}:${sum(body)}:${body}`;
    last = null;
    localStorage.setItem(PRACTICE_KEY, text);
    last = text;
  } catch {
    // Full or blocked: the game plays on unsaved, and an older game must not come back in its place.
    remove();
  }
}

// Every seat a person's: pass and play.
const shared = (s: GameState) => s.players.every((p) => p.kind === "human");

// What a game needs to be drawn and played on. The sum already refuses damage; this refuses a game of another shape.
function playable({ state: s, log, asked, declined }: PracticeSave) {
  const ids = s.players.map((p) => p.id);
  const count = (n: unknown) => Number.isInteger(n) && (n as number) >= 0;
  return (
    ["rollOff", "setupSettle", "setupRoad", "roll", "discard", "robber", "main"].includes(s.phase) &&
    [s.rng, s.seq, s.turn].every(count) &&
    ids.includes(s.current) &&
    (s.phase !== "discard" || ids.some((id) => s.discardNeeded[id]! > 0)) &&
    s.players.every((p) => p.kind === (p.id === "p0" || shared(s) ? "human" : "bot") && RESOURCES.every((r) => count(p.resources[r])) && count(p.hidden.knight)) &&
    RESOURCES.every((r) => count(s.bank[r])) &&
    s.hexes.some((h) => h.id === s.robberHex) &&
    s.vertices.length > 0 &&
    s.edges.length > 0 &&
    [s.deck, s.log, log, declined].every(Array.isArray) &&
    typeof asked === "string"
  );
}

// The saved game, or null. `seed` asks for that game only.
export function readPractice(seed?: string | null): PracticeSave | null {
  try {
    const raw = localStorage.getItem(PRACTICE_KEY);
    if (!raw) return null;
    const [, version, check, body] = /^(\d+):(\w+):(.*)$/s.exec(raw) ?? [];
    if (version === `${VERSION}` && body && sum(body) === check) {
      const save = JSON.parse(body) as PracticeSave;
      if (playable(save)) return seed == null || `${save.state.seed}` === seed ? save : null;
    }
  } catch {
    // Not a save: removed below.
  }
  remove();
  return null;
}

// The saved game goes back on the table: this tab's own after a reload (`auto`), else the newest. `live` turns false when the
// player has gone elsewhere meanwhile. False when there is no such save; a failed load rejects.
export async function resume(live: () => boolean, auto?: boolean) {
  const read = () => readPractice(auto ? sessionStorage.getItem(PRACTICE_TAB) : null);
  let save = read();
  const { net } = useGame.getState();
  // Five or six seats, and a game with extras, need their rules before any move (store.ts deal). In pass and play the discard bar covers the
  // roller's hand while another seat discards (styles.css), so the bar comes first, or that hand would show until it is here.
  // Another tab may play on meanwhile.
  if (save) {
    // After a file that failed to load, the title reloads itself once (lazy.ts reloadOnStaleChunk). With this tab marked, a press
    // on Continue game outlives that reload: the new page goes on to the game.
    try {
      sessionStorage.setItem(PRACTICE_TAB, `${save.state.seed}`);
    } catch {
      // storage can be blocked, and then the title never reloads itself
    }
    try {
      await (rulesFor(save.state.variant, save.state.extras)?.load());
      await (shared(save.state) && losses.load());
      save = read();
    } finally {
      // No game came of it, or not this one: a game dealt meanwhile keeps its own mark.
      if (!practising(useGame.getState())) leavePractice();
    }
  }
  if (!save) {
    if (live()) useGame.setState({ restoring: false });
    return false;
  }
  const { state, log, asked, declined } = save;
  const mode = shared(state) ? "hotseat" : "ai";
  // Hosting or joining meanwhile opened a connection of its own.
  if (!live() || useGame.getState().net !== net) return true;
  // The page is at its title or still opening, so nothing of another game is left to clear: only a table still dialing.
  clearWake();
  const { synced, wayfarerChoices } = useGame.getState();
  net?.close();
  setBotAsked(asked);
  botDeclined.clear();
  for (const [bot, terms] of declined) botDeclined.set(bot, terms);
  useGame.setState({
    screen: "play",
    mode,
    host: true,
    localId: "p0",
    state,
    gameLog: log,
    net: null,
    peeking: false,
    spectator: false,
    error: null,
    announcement: null,
    toast: null,
    restoring: false,
    // The turn moment and gain lines take this state as their baseline, as after a welcome.
    synced: synced + 1,
    seen: null,
    // Play again deals the same table.
    seatCount: state.players.length,
    extrasChoice: state.extras?.on ?? [],
    wayfarerChoices: { ...wayfarerChoices, [mode]: state.wayfarerMode ?? "on" },
  });
  return true;
}

useGame.subscribe((s, p) => {
  const now = practising(s);
  const was = practising(p);
  if (now === was) return;
  if (now && now.phase !== "over") return write();
  // Over or left. What another tab saved since stays.
  try {
    if (ours()) remove();
  } catch {
    // storage can be blocked
  }
  leavePractice();
  marked = undefined;
});
// The log and a bot's declined ask can change without the game changing.
window.addEventListener("pagehide", write);
document.addEventListener("visibilitychange", write);
write();
