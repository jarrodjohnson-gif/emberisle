import { create } from "zustand";
import { createGame, type GameOptions } from "./board";
import { logBotAction } from "./ai";
import { applyAction, legalCities, legalRoads, legalSettle, publicVP, stealTargets, teamOf, turnRules, victoryTarget } from "./rules";

const BANNER_MS = 2500;
let bannerTimer: ReturnType<typeof setTimeout> | null = null;
function clearBanner() {
  if (bannerTimer) clearTimeout(bannerTimer);
  bannerTimer = null;
}
function showBanner(set: (p: { banner: string | null }) => void, text: string) {
  clearBanner();
  set({ banner: text });
  bannerTimer = setTimeout(() => set({ banner: null }), BANNER_MS);
}

// An award that changed hands between two states, as one line, or null.
function awardLine(before: GameState | null, after: GameState) {
  // After a win the next state is a rematch's new game (#266): nobody lost anything.
  if (!before || before.phase === "over") return null;
  const who = (id: string | null) => after.players.find((p) => p.id === id)?.name ?? "Nobody";
  if (after.longestRoad !== before.longestRoad) {
    return after.longestRoad ? `${who(after.longestRoad)} holds the longest path` : `${who(before.longestRoad)} loses the longest path`;
  }
  if (after.largestArmy !== before.largestArmy) return `${who(after.largestArmy)} holds the largest army`;
  return null;
}

// The roll-off's new log lines as one banner ("Dune rolls a 4. · Dune places first, then …"), or null.
function rollOffLine(before: GameState | null, after: GameState) {
  if (before?.phase !== "rollOff") return null;
  const lines = newLog(before.log, after.log);
  return lines.length ? lines.join(" · ") : null;
}

// The table sounds a change of state makes, with their volume (#303, #609): the same diff serves practice, hotseat, and the
// host's pushes, so a bot's placement knocks like yours. `mine` is whether this browser's seat took the action (a fortune
// bought by someone else is a touch quieter).
function soundsFor(before: GameState | null, after: GameState, mine: boolean, victim = false): [SoundName, number][] {
  if (!before) return [];
  const out: [SoundName, number][] = [];
  const built = (s: GameState, kind: "outpost" | "stronghold") => s.vertices.filter((v) => v.building?.kind === kind).length;
  const paths = (s: GameState) => s.edges.filter((e) => e.path).length;
  if (after.dice && !before.dice) out.push(["dice_land", 1]);
  else if (built(after, "stronghold") > built(before, "stronghold")) out.push(["stronghold_place", 1]);
  else if (built(after, "outpost") > built(before, "outpost")) out.push(["outpost_place", 1]);
  else if (paths(after) > paths(before)) out.push(["path_place", 1]);
  else if ((after.deckLeft ?? after.deck.length) < (before.deckLeft ?? before.deck.length)) out.push(["card_buy", mine ? 1 : 0.6]);
  else if (after.playedCard && !before.playedCard) out.push(["card_play", 1]);
  // A new game moves the wayfarer back to the desert: only a move within the same game is a sound. The host strips the seed
  // from pushed states, so the same game is "not over before, same island, the turn count never fell".
  const sameGame = before.phase !== "over" && after.turn >= before.turn && after.hexes.every((h, i) => sameLand(h, before.hexes[i]));
  // The one set against (a piece on the new hex) hears robbed_fah in its place; everyone else keeps the usual cue.
  // One point from the target, by public points only (a held point fortune is never counted, so it cannot leak). Once per player.
  if (sameGame && after.robberHex !== before.robberHex) out.push(victim ? ["robbed_fah", 1] : ["wayfarer_move", 1]);
  return out;
}

// #2120: a hex a seat reveals at a fog table changes its terrain on the same island, so a veiled side never counts.
const sameLand = (h: GameState["hexes"][number], b: GameState["hexes"][number] | undefined) => h.veiled || b?.veiled || h.terrain === b?.terrain;

// A board's identity for "this game": the host strips the seed, and a new island lays its hexes differently.
const gameSig = (g: GameState) => g.hexes.map((h) => `${h.terrain}${h.pip ?? ""}`).join();

// Match point (target - 1 public points) fires once per player per game: losing and regaining Longest Path or Largest Army
// does not repeat it. `claimed` is the sig of the game it counts for and the players already announced.
const claimed: { sig: string; pids: string[] } = { sig: "", pids: [] };
let matchLine: string | null = null;

// The players whose public points first reach target - 1 in this change, claimed for this game. Public points only, so a
// held point fortune can neither trigger it nor leak through it.
function claimMatchPoints(before: GameState, after: GameState) {
  // A pair wins on its points together, so no one seat has a match point.
  if (before.phase === "over" || after.phase === "over" || after.extras?.teams) return [];
  const sig = gameSig(after);
  if (claimed.sig !== sig) Object.assign(claimed, { sig, pids: [] });
  const line = victoryTarget(after) - 1;
  const out = after.players.filter((p) => !claimed.pids.includes(p.id) && publicVP(after, p.id) >= line && publicVP(before, p.id) < line);
  claimed.pids.push(...out.map((p) => p.id));
  return out;
}

// The banner for the match point the last `hear` claimed (once), or null.
export function takeMatchPointLine() {
  const line = matchLine;
  matchLine = null;
  return line;
}

// The board the start sting last played for, kept for the tab session so a reload mid-setup does not replay it.
const START_KEY = "emberisle-start-sig";
let startSig = "";
function startedSig() {
  if (startSig) return startSig;
  try {
    return (startSig = sessionStorage.getItem(START_KEY) ?? "");
  } catch {
    return "";
  }
}
function rememberStart(sig: string) {
  startSig = sig;
  try {
    sessionStorage.setItem(START_KEY, sig);
  } catch {
    // storage can be blocked; the sting still plays once for this page
  }
}

// Knocks waiting for their piece to land (#438). Leaving the table or starting a game drops them, so none plays late.
const knocks = new Set<ReturnType<typeof setTimeout>>();
function clearKnocks() {
  for (const t of knocks) clearTimeout(t);
  knocks.clear();
}

// The host's playback projection (#1045): `{ gameId, song }` on the final state frame. Only a shared catalogue ID names a
// clip; anything else (a removed or unknown song, a malformed frame, none at all) is no pick, so the old cues play.
const songOf = (o: unknown) => {
  const { gameId, song } = (o ?? {}) as { gameId?: unknown; song?: string };
  return typeof gameId == "string" && Object.hasOwn(SONG_SOUNDS, song!) ? SONG_SOUNDS[song!] : undefined;
};

// Play the sound for a state change, and the your-turn chime when the turn comes round to this browser's seat
// (not in hotseat, where every seat is this browser).
export function hear(before: GameState | null, after: GameState, me: string, mode: GameStore["mode"], reconnect?: boolean, outcome?: unknown) {
  const victim =
    mode !== "hotseat" && !!before && before.current !== me && after.vertices.some((v) => v.building?.playerId === me && v.hexes.includes(after.robberHex));
  const cue = haptics.player?.(before, after, me, mode) ?? play;
  if (before && after.winner && !before.winner) {
    // The banner buzz is felt at once; only the choice of sting waits for the lazy trade-sound chunk.
    if (me && (mode === "hotseat" || teamOf(after, after.winner).includes(me))) haptics.buzz?.(HAPTIC_MS.win);
    // End music: once per live game end, after the sting; a reload into a finished game stays quiet. Leaving the end screen
    // (the menu, a rematch, a new game) cancels both, including while this chunk loads.
    const scope = foregroundScope;
    void tradeSounds.then((m) => scope === foregroundScope && m?.gameEnd(before, after, me, mode, songOf(outcome)));
  } else {
    for (const [sound, volume] of soundsFor(before, after, mode === "hotseat" || after.current === me, victim)) {
      // A piece knocks when it lands, not when it is picked (#438); reduced motion has no fall, so it knocks at once.
      const land = sound in LAND_MS && !calmMotion() ? LAND_MS[sound as keyof typeof LAND_MS] : 0;
      if (land) {
        const t = setTimeout(() => {
          knocks.delete(t);
          cue(sound, volume);
        }, land);
        knocks.add(t);
      } else cue(sound, volume);
    }
  }
  // A new game (the lobby's Start, a rematch): the sting plays once, for a seat; the first roll cuts it off.
  // Keyed on the board: a bot may already have rolled first (seq > 0), and a reconnect into setup must not replay it.
  if (before?.phase === "over" && after.phase !== "over") cancelForeground();
  if (mode === "online" && me && (!before || before.phase === "over") && (after.phase === "rollOff" || after.phase === "setupSettle") && startedSig() !== gameSig(after)) {
    rememberStart(gameSig(after));
    playForeground("game_start", "start");
  }
  matchLine = null;
  if (before && before.phase !== "over" && after.turn >= before.turn && after.hexes.every((h, i) => sameLand(h, before.hexes[i]))) {
    const reached = claimMatchPoints(before, after);
    if (reached[0]) {
      playForeground("match_point", "match");
      matchLine = `${reached[0].name} reached ${publicVP(after, reached[0].id)} points — one to win`;
    }
  }
  if (mode !== "hotseat" && after.current === me && after.phase !== "over" && (reconnect || (before && before.current !== me))) cue("your_turn");
}

// The game log the dock shows (#305): a line of `state.log` or a host `log` message, stamped when this browser saw it.
export interface GameLogLine {
  at: number;
  text: string;
}
export const GAME_LOG_MAX = 200;
// How long an online log line waits for the state of its move.
const LOG_WAIT_MS = 50;
const WATER_KEY = "emberisle-water";
const VIEW_KEY = "emberisle-view";
const BOARD_KEY = "emberisle-board-look";
const SIDE_KEY = "emberisle-controls-side";

// The engine keeps only the last 200 log lines (rules.ts `log`), so once the log is full its length never grows and
// `after.slice(before.length)` would be empty. The new lines are what follows the longest tail of the old log that
// the new one still starts with.
export function newLog(before: string[], after: string[]) {
  for (let k = Math.min(before.length, after.length); k > 0; k--) {
    if (before.slice(-k).every((line, i) => line === after[i])) return after.slice(k);
  }
  return after;
}

function stamp(lines: string[]): GameLogLine[] {
  const at = Date.now();
  return lines.map((text) => ({ at, text }));
}

export function appendLog(log: GameLogLine[], lines: string[]) {
  return lines.length ? [...log, ...stamp(lines)].slice(-GAME_LOG_MAX) : log;
}

function recall(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

// A table-menu choice: saved for the next visit (storage can be blocked; the choice still holds for this page), and the patch to set.
function remember<T>(key: string, patch: T, v: string): T {
  try {
    localStorage.setItem(key, v);
  } catch {
    // keep the page's choice
  }
  return patch;
}

function savedWater(): WaterPath | null {
  const v = recall(WATER_KEY);
  return v === "crystal" || v === "simple" ? v : null;
}

// Absent, invalid or unreadable storage means Jelly (#760).
const savedBoardLook = (): LandLook => (recall(BOARD_KEY) === "classic" ? "classic" : "jelly");

// Which side a sideways phone's control column sits on (owner, 2026-12-01: "Buttons should be on right side since im right
// handed"). Absent, invalid or unreadable storage means left, the side the column has always had.
export type ControlsSide = "left" | "right";
const savedSide = (): ControlsSide => (recall(SIDE_KEY) === "right" ? "right" : "left");
// styles.css reads it from the root (the sheets' shift past the column), so the attribute follows the store.
function markSide(side: ControlsSide) {
  const root = typeof document === "undefined" ? undefined : document.documentElement;
  if (root) root.dataset["controls"] = side;
}
markSide(savedSide());

// The table's camera in play (#597) as the player chose it, or null for the default for the screen's shape.
function savedView(): PlayView | null {
  const v = recall(VIEW_KEY);
  return v === "diorama" || v === "overhead" ? v : null;
}

// The board as it would be with these paths laid, so the second pick of a path fortune can glow (#184).
function withPaths(state: GameState, edgeIds: string[], pid: string): GameState {
  if (!edgeIds.length) return state;
  return { ...state, edges: state.edges.map((e) => (edgeIds.includes(e.id) ? { ...e, path: pid } : e)) };
}
import { chooseBotAction, chooseTradeAsk, shouldAcceptTrade } from "./ai";
import { PLAYER_COLORS, RESOURCES, type Action, type BuildMode, type Extra, type GameState, type FogMode, type NumberTokens, type Resource, type VictoryTarget, type WayfarerMode } from "./types";
import type { FeedEnvelope } from "./feed";
import type { Bag, ChatLine, Legal, Me, ProfileCardReply, Reaction, Rematch, Seat, TableClient, TableEvents, TttMsg } from "@/lib/net/table";
import type { ProfileAttachment } from "@/lib/net/profiles";
import { chunk } from "@/lib/lazy";
import { PROTO } from "@/lib/net/proto";
import { hostTags } from "@/lib/net/host-tags";
import { hostUrl } from "@/lib/net/host-url";
import { readMutedSeats } from "@/lib/muted-seats";
import { HAPTIC_MS } from "@/lib/haptic-durations";
import { cancelForeground, foregroundScope, haptics, play, playForeground, resetTradePlease, type SoundName } from "@/lib/sound";
import { calmMotion, LAND_MS } from "@/lib/scene/landing";
import { captureRobbery, type PublicRobbery } from "./robbery";
import type { WaterPath, WaterStatus } from "@/lib/scene/crystal-water";
import type { PlayView } from "@/lib/scene/mobile-fit";
import type { LandLook } from "@/lib/scene/land-appearance";
import { SONG_SOUNDS } from "@/lib/profile-song-sounds";

const tradeSounds = import("../trade-sound").catch(() => null);

// The ask-the-table offer every seat is looking at (docs/BUILD_BIBLE.md 4.4). `until` is when a bot's offer runs out
// (20 s); it is null for a person's offer, which holds until it is answered (#1245). The toast never shows a countdown
// for either (#1507, owner q1517-bot-offer-stall A).
interface OpenOffer {
  tradeId: string;
  from: string;
  fromName: string;
  give: Bag;
  want: Bag;
  until: number | null;
  counter?: true | undefined;
}

export interface TradeCounter {
  tradeId: string;
  counterId: string;
  by: string;
  name: string;
  give: Bag;
  want: Bag;
}
type CounterClose = { tradeId: string; counterId: string; by: string; why: "no" | "back" | "gone" };

// #1609: five or six seats deal the expanded island. expanded.ts loads only then, and registers the paired turn rules
// (`turnRules.paired`) before the game exists, so no action reaches an expanded state without them. Only the newest deal
// lands: another start, Back on the Play page, or leaving a game (`dropDeal`) while the module is on its way drops the
// earlier one. A failed load says so, and the next press asks again (chunk retries the file).
const expanded = chunk(() => import("./expanded"));
// The table extras' rules (extras.ts) load the same way, only when one is on, and bring expanded.ts with them. A rematch gives the finished game and `was`
// (addExtras). The tray's line comes with them, so the tray has its full height from its first frame. Without the line the game
// still starts, and the tray asks for it again each turn.
export const extrasRow = chunk(() => import("@/components/game/ExtrasRow"));
const extras = chunk(() => Promise.all([import("./extras"), extrasRow.prefetch()]).then(([m]) => m));
export const rulesFor = (big: unknown, on: unknown) => (on ? extras : big ? expanded : null);
let deals = 0;
// What the page says when a part of the game could not be fetched.
const LOST = { error: "Could not load. Try again.", toast: "Could not load. Try again." };
export const dropDeal = () => deals++;
function deal(o: GameOptions, go: (s: GameState) => void, old?: GameState | null, was?: string[]) {
  const n = ++deals;
  const start = (s: GameState) => {
    // The older saved game goes now, not once the chunk that saves this one is here (#3099).
    remember(PRACTICE_KEY, 0, "");
    go(s);
    void practiceSave.prefetch();
  };
  const on = useGame.getState().extrasChoice;
  const rules = rulesFor(o.humans.length + o.bots > 4, on[0]);
  if (!rules) return start(createGame(o));
  rules.load().then(
    (m) => n === deals && start(m.createAnyGame(o, on, old, was)),
    () => n === deals && useGame.setState(LOST),
  );
}

// The client is needed only for discovery or an explicit online journey.
const tableModule = chunk(() => import("@/lib/net/table"));

// #767: a finished game's profile result as the host sent it. `wins` is keyed by player id for each seat that started bound to
// a profile that still exists: its committed total, or null while the host is still saving it. Empty when every such profile
// was deleted, so each row reads "Not tracked". Anything malformed is dropped, never guessed.
// `runEnded` is the rivals extra's line for a win that ended a run.
export type GameResult = { tracked: boolean; wins: Record<string, number | null>; runEnded?: string | undefined };
// #1156: a host from before the setting sends none and deals the official spiral, which is the generator's default.
const tokensFrom = (value: unknown): NumberTokens => (value === "random" ? "random" : "official");

// A table's own settings, as the host sends them with the welcome and with every seat list.
const tableRules = ({ victoryTarget, wayfarerMode, numberTokens, variant, fog, extras }: Parameters<TableEvents["welcome" | "seats"]>[0]) => ({
  tableVictoryTarget: victoryTarget === 7 ? (7 as const) : (10 as const),
  tableWayfarerMode: wayfarerMode ?? "on",
  tableNumberTokens: tokensFrom(numberTokens),
  tableVariant: variant,
  tableFog: fog === "on" ? ("on" as const) : ("off" as const),
  tableExtras: extras ?? [],
});

function gameResult(r: unknown): GameResult | null {
  const v = r as Partial<GameResult> | null;
  if (!v || typeof v !== "object" || typeof v.tracked !== "boolean" || !v.wins || typeof v.wins !== "object") return null;
  if (!Object.values(v.wins).every((n) => n === null || (Number.isSafeInteger(n) && (n as number) >= 0))) return null;
  return v as GameResult;
}

// The window listeners that wake a backing-off table; one connection at a time, so one remover.
let stopWake: (() => void) | null = null;
export function clearWake() {
  stopWake?.();
  stopWake = null;
}
let outcomeTimer: ReturnType<typeof setTimeout> | null = null;

// Practice runs the ask-the-table offer here, as host.mjs does online (#363): a bot answers BOT_ANSWER_MS to twice that
// after the ask. A bot's offer nobody takes closes after OFFER_MS; a person's holds until answered (#1245). The timers
// belong to the open offer.
const BOT_ANSWER_MS = 1000;
const OFFER_MS = 20000;
// People first (#850), as host.mjs: a bot's Yes waits this long, or until every person asked has said No.
const PEOPLE_FIRST_MS = 8000;
export let offerTimers: ReturnType<typeof setTimeout>[] = [];
let peopleUntil = 0;
// Bots that said Yes inside the people-first window, in the order they said it.
let heldYes: string[] = [];
let offerSeq = 0;
const counterModule = chunk(() => import("./practice-counter"));
let practiceCounter: typeof import("./practice-counter") | undefined;
// `${turn}:${bot}` of the last bot turn that had its one chance to ask the table.
export let botAsked = "";
export const setBotAsked = (turn: string) => (botAsked = turn);
// #2048: the bank trades one tap still owes online, each sent on the state the previous one produced (table.ts `act`):
// the push whose hand holds `got` of the kind just asked for. Any other action of ours, or a new socket, drops them.
let bankRest: { trades: Extract<Action, { type: "bankTrade" }>[]; want: Resource; got: number; turn: number; current: string } | null = null;
// #3083: the move this page sent online that the host has not answered yet. Until then the page still shows the table from
// before it, so a second tap is held: nothing is sent, and nothing is said. The host answers every move, by a state with a
// new `seq` or by an error; a new socket and leaving end the wait too. `discard`: other players discard at the same time,
// so only a state in which this player owes nothing answers it.
let sent: { seq: number; discard: boolean } | null = null;
type TradeDraft = Record<"give" | "want", Record<Resource, number>>;
const NONE = { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0 };
const NO_GOODS: TradeDraft = { give: NONE, want: NONE };
// #3087: the offer this page asked the table online and has not seen on it yet. If it does not get there, the sheet comes back
// with its goods. Bound to its connection, so another table never opens it; the player opening or closing the sheet ends it.
let asked: ({ net: TableClient; seq: number; turn: number } & TradeDraft) | null = null;
const AWAY = "Reconnecting…";
// A move, a trade message and a more-time vote return what the client's `act` says, though their types hide it: false is not sent.
const unsent = (went: unknown) => went === false && (useGame.getState().refuse(AWAY), true);
// The last proposal every bot was explicitly declined, keyed only by bot and named goods.
export const botDeclined = new Map<string, { give: Bag; want: Bag }>();
function clearOfferTimers() {
  for (const t of offerTimers) clearTimeout(t);
  offerTimers = [];
  heldYes = [];
  if (outcomeTimer) clearTimeout(outcomeTimer);
  outcomeTimer = null;
}

// #3086: what a player asks for outside the moves of a turn. The table client drops these unsent when a seat is won back, so
// while the connection is down they are refused instead: a late Ready or Start could start a game nobody expects.
const REFUSED_DOWN = ["ready", "start", "setVictoryTarget", "addBot", "removeBot", "again", "wantAgain", "need", "react", "sound", "ttt"] as const;

const clearPlay = (): Partial<GameStore> => ({
  error: null,
  announcement: null,
  toast: null,
  banner: null,
  buildMode: "none",
  roadPicks: [],
  pendingPlace: null,
  pendingSteal: null,
  offer: null, counters: [], counterUsed: [], counterClosed: null,
  declined: [],
  tradeOutcome: null,
  tradeTaker: null,
  tradeOpen: false,
  tradeOpener: null,
  tradeDraft: NO_GOODS,
  menuFor: null,
  legal: null,
  turnTimer: null,
  gameResult: null,
  tableVariant: undefined,
  rematchChoice: undefined,
});

const clearTable = (): Partial<GameStore> => ({
  ...clearPlay(),
  screen: "title",
  serverSha: null,
  state: null,
  net: null,
  peeking: false,
  seats: [],
  code: "",
  spectator: false,
  watching: 0,
  chat: [],
  reactions: [],
  unread: 0,
  chatDraft: "",
  gameLog: [],
  lobbyLog: "",
  seatId: "",
  isHost: false,
  hosting: null,
  ttt: null,
});

export type Screen = "title" | "lobby" | "play";

interface GameStore {
  screen: Screen;
  name: string;
  // null until the player picks a swatch; see savedColor().
  color: string | null;
  mode: "ai" | "hotseat" | "online";
  serverSha: string | null;
  table: string;
  localId: string;
  host: boolean;
  state: GameState | null;
  error: string | null;
  // Bumped on every refused move, so the same error twice is announced twice (#380).
  errorSeq: number;
  // Need refusals only; monotonic for this store lifetime, so unrelated errors never discard an in-flight selection.
  needError: number;
  // Nonpersisted settlement identity for local Need clearing; narration and ordinary gains never advance it.
  localTrade: number;
  // Said to a screen reader (and sounded) without a line on screen: a short build's tap is answered by its chip (#535).
  announcement: string | null;
  buildMode: BuildMode;
  // Edges picked so far for a path fortune (buildMode "roadCard"); sent together as one playRoad.
  roadPicks: string[];
  howTo: boolean;
  /** The element that opened How to play; Safari does not focus buttons on click, so activeElement cannot be trusted. */
  howToOpener: HTMLElement | null;
  // The Costs card (the building-costs card that comes with the board game), opened from the Table menu.
  costs: boolean;
  costsOpener: HTMLElement | null;
  // #766: the title's profile client, set when its sheet first opens. It gives Host and Join a credential only for its own
  // confirmed host, at the moment of sending; nothing of it reaches game state or the saved seat.
  profile: ProfileAttachment | null;
  // #1352: what the title chip shows while a profile is signed in on this page: name and colour only, never a credential, login
  // or ID. The profile sheet's chunk keeps it current (docs/design/title-profile-bootstrap.md); it starts null on every load.
  profileChip: { displayName: string; color: string; pinMustChange: boolean; offline: boolean } | null;
  // #767: the host's word on a finished online game's profile result, or null (no profiled seat, or not over).
  gameResult: GameResult | null;
  toast: string | null;
  // One line everyone reads for a moment: the roll and who got what, or an award changing hands (#188).
  banner: string | null;
  // While typing the name may be empty; commitName (host, join, play, blur) trims it and falls back to "Ember".
  setName: (n: string) => void;
  commitName: () => string;
  setColor: (c: string) => void;
  setHowTo: (v: boolean, opener?: HTMLElement | null) => void;
  setCosts: (v: boolean, opener?: HTMLElement | null) => void;
  setBuildMode: (m: BuildMode) => void;
  wayfarerChoices: Partial<Record<"ai" | "online" | "hotseat", WayfarerMode>>;
  setWayfarerChoice: (context: "ai" | "online" | "hotseat", mode: WayfarerMode) => void;
  tableWayfarerMode: WayfarerMode;
  // #1156: how an online table this tab opens lays its number tokens (set in Game options, SeatChoice.tsx), and how the joined table lays them.
  numberTokensChoice: NumberTokens;
  tableNumberTokens: NumberTokens;
  // #2120: fog of war for an online table this tab opens (set in SeatChoice.tsx), and the joined table's setting.
  fogChoice: FogMode;
  tableFog: FogMode;
  // The table extras: this title's switches for the next game, and the joined table's setting.
  extrasChoice: Extra[];
  tableExtras: Extra[];
  // #1609: the seats Play with bots and Pass and play deal, set from Game options (SeatChoice); absent is four.
  seatCount?: number;
  startAi: () => void;
  startHotseat: (count: number) => void;
  loadState: (s: GameState, localId: string, host: boolean, table?: string) => void;
  // True from page load while a saved seat at a table in play is being reclaimed: the loading screen shows, not the title.
  restoring: boolean;
  goTitle: () => void;
  dispatch: (action: Action, asId?: string, automated?: boolean) => { ok: boolean; state?: GameState; error?: string };
  // One tap's bank trades, one per kind (#1925): applied at once locally; online, one per state push in the same turn (#2048).
  bankTrades: (trades: Extract<Action, { type: "bankTrade" }>[], automated?: boolean) => boolean;
  runBots: (endOnly?: boolean) => void;
  pickHex: (id: string) => void;
  pickVertex: (id: string) => void;
  pickEdge: (id: string) => void;
  // Coarse pointers pick a mark first and confirm it with the Place chip (docs/design/mobile-camera-touch.md).
  pendingPlace: { kind: "hex" | "vertex" | "edge"; id: string } | null;
  setPendingPlace: (p: { kind: "hex" | "vertex" | "edge"; id: string } | null) => void;
  confirmPlace: () => void;
  // A refused action says why (the status line, the screen reader, the error cue).
  refuse: (message: string) => void;
  // The same cue and announcement as `refuse`, with no line on the HUD: the caller shows the message itself.
  refuseQuietly: (message: string) => void;
  highlights: () => { vertices: string[]; edges: string[]; hexes: string[] };
  // Set when a robber/knight hex has 2+ steal targets and needs the player to pick one.
  pendingSteal: { hexId: string; kind: "moveRobber" | "playKnight"; targets: string[] } | null;
  chooseSteal: (playerId: string) => void;
  // Online table (docs/design/online-client.md)
  net: TableClient | null;
  // True when `net` is the pre-join peek connection (docs/design/color-peek.md), not a seated or rejoining one.
  peeking: boolean;
  connectionHealth: import("@/lib/net/table").ConnectionHealth;
  code: string;
  isHost: boolean;
  // #3333: this player's own table that is still open, after the host refused a second one. The secret is its host seat's.
  hosting: { code: string; secret: string } | null;
  tableVictoryTarget: VictoryTarget;
  // #1611: set at an expanded table (five or six seats), from its seat list.
  tableVariant?: "expanded" | undefined;
  // #1611: the host is choosing how to rematch an expanded game with fewer than five at the table, from these.
  rematchChoice?: Rematch[] | undefined;
  setVictoryTarget: (value: VictoryTarget) => void;
  seats: Seat[];
  legal: Legal | null;
  // The host's turn timer (#344): when it fires on this tab's clock, whose seat it is, and the host's own value
  // (`deadline`) that tells one window from the next. Null when none is armed.
  // `host` is the host's clock on the push that opened this window (0 when the push carried none).
  turnTimer: { at: number; player: string; deadline: number; host: number } | null;
  // The host clock minus this one, as best this tab has measured it (0 before any push). A push shows the skew less the time it
  // spent on the way, so the largest one seen is the closest. The chip and its final-countdown cues count down by it (#1664);
  // `at` only tells one window from the next.
  clockSkew: number;
  lobbyLog: string;
  hostTable: (visibility?: "open" | "private") => void;
  joinTable: (code: string) => void;
  // Ask which colors a lobby already holds, on a connection of its own, before the player joins.
  peekTable: (code: string) => void;
  // Watch a started table read-only (docs/design/spectator.md): no seat, no actions, no chat input, no rejoin.
  watchTable: (code: string) => void;
  // True from a `welcome {spectator:true}` until the Title; every seat-only action returns at once while it is set.
  spectator: boolean;
  // Bumped by the first game state after each welcome, in the same update that loads it (a join, a page-load rejoin or a
  // reconnect). The turn moment and gain lines take that state as their baseline and say nothing about it.
  synced: number;
  // #3262: the seat that last had the device in pass and play; null after a load. Another seat's hand waits for its tap (covered).
  seen: string | null;
  // A welcome has come and its first state has not: loadState bumps `synced`.
  resync: boolean;
  // How many spectators the table has, from `seats {watching}` (#347).
  watching: number;
  // This seat's lobby tic-tac-toe game, as the host last sent it (#1263); null after each welcome.
  ttt: TttMsg | null;
  // Sit back down in the seat this browser held (localStorage), e.g. after a reload (#196).
  rejoinTable: () => boolean;
  // #3333: go back to the table in `hosting`, or end it for everyone.
  rejoinHosted: () => void;
  closeHosted: () => void;
  setReady: (value: boolean) => void;
  // Lobby: change this seat's name (the host validates and answers with `seats`) and remember it for the title.
  renameSeat: (name: string) => void;
  // Lobby, host only: seat a bot, or take the bot at seat `id` away.
  addBot: () => void;
  removeBot: (id: string) => void;
  startTable: () => void;
  // A rematch (#266): online the host asks for it; hotseat deals it here, the last winner first. `choice` answers the
  // host's rematch choice at an expanded table (#1611).
  playAgain: (choice?: Rematch | "dismiss") => void;
  // #1411: an online player who is not the host says they want another game, or takes it back.
  wantAgain: (value: boolean) => void;
  // Table chat (docs/design/chat.md)
  // This tab's seat id (s0...), from welcome. localId is the player id once the game starts.
  seatId: string;
  chat: ChatLine[];
  reactions: Reaction[];
  chatOpen: boolean;
  unread: number;
  // #2051: GapChat (the chat card over the sideways column) is mounted, so the lines on screen are read.
  gapChat: boolean;
  setGapChat: (v: boolean) => void;
  chatDraft: string;
  setChatOpen: (v: boolean) => void;
  setChatDraft: (v: string) => void;
  sendChat: (text: string) => void;
  // A soundboard tap: the host checks the id and the pace, and every seat hears it (README: sound).
  sendSound: (id: string) => void;
  sendReact: (emote: string, to?: string) => void;
  // The whole game log, for the dock (#305): the new lines of `state.log` after each local action, and the host's `log` messages online.
  gameLog: GameLogLine[];
  // The sea (docs/design/crystal-water.md): the player's saved Water choice (null lets the GPU probe decide), and what the
  // renderer actually shows.
  waterChoice: WaterPath | null;
  setWaterChoice: (v: WaterPath) => void;
  water: WaterStatus | null;
  // The camera in play, from the table menu, remembered like the water: the tilted diorama or the overhead board; null
  // until the player picks, which leaves the renderer's default (overhead on a portrait screen, the diorama otherwise).
  viewChoice: PlayView | null;
  // The view the renderer shows in play now, chosen or default.
  playView: PlayView;
  setViewChoice: (v: PlayView) => void;
  // The board look (#760): this browser's local choice, and a load failure with its Retry as the renderer reports it.
  boardLook: LandLook;
  setBoardLook: (v: LandLook) => void;
  // The sideways column's side, from the table menu; this browser's own choice.
  controlsSide: ControlsSide;
  setControlsSide: (v: ControlsSide) => void;
  // #2030: the HUD's seat strip and menu sit over the sideways column (Hud.tsx sets it; the renderer reads it). Not saved.
  headOverColumn: boolean;
  setHeadOverColumn: (v: boolean) => void;
  boardFail: { text: string; retry: () => void } | null;
  // Ask-the-table trades (docs/BUILD_BIBLE.md 4.4): the open offer, who has said No to it, and the asker's closing line.
  offer: OpenOffer | null;
  declined: string[];
  counters: TradeCounter[];
  counterUsed: string[];
  counterClosed: CounterClose | null;
  // False when it did not go out.
  counterTrade: (tradeId: string, give: Bag, want: Bag) => Promise<void> | boolean;
  answerCounter: (tradeId: string, counterId: string, yes: boolean) => Promise<void> | boolean;
  cancelCounter: (tradeId: string, counterId: string) => Promise<void> | boolean;
  tradeOutcome: string | null;
  tradeTaker: string | null;
  tradeOpen: boolean;
  // Who opened the panel, so focus can go back there on close (Safari does not focus buttons on click, #302).
  tradeOpener: HTMLElement | null;
  // #3087: the goods the sheet opens with: those of an offer that did not reach the table, or none.
  tradeDraft: TradeDraft;
  setTradeOpen: (v: boolean, opener?: HTMLElement | null) => void;
  // #488: counts the commits that land a lazily loaded dock or panel after its flag above flipped, so the island measures
  // the hole it leaves once more (IslandCanvas keys its measure on chatOpen, tradeOpen and this). It only ever grows.
  chromeSeq: number;
  chromeLanded: () => void;
  // False when the offer did not go out; the sheet is then still open.
  askTable: (give: Bag, want: Bag) => boolean;
  answerTrade: (yes: boolean) => void;
  // The asker takes back its own open offer (#1245).
  cancelTrade: () => void;
  // The player whose action menu is open in the HUD rail or seat strip (docs/design/chat.md "The player action menu").
  menuFor: string | null;
  openMenu: (id: string | null) => void;
}

const CHAT_OPEN_KEY = "emberisle-chat-open";
// The host, the table code and this seat's secret from the last welcome, so a reload or a new tab can rejoin (#196).
const SEAT_KEY = "emberisle-seat";
const here = (url = hostUrl(location)) => new URL(url).href;

// A seat saved on another ?host= is not this host's: it reads as none, so its secret never goes here (#2049).
// An entry from before the host was saved has none, and passes once: its next welcome writes the host.
export function savedSeat(url?: string, key = SEAT_KEY): { code: string; secret: string } | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const v = JSON.parse(raw) as { host?: unknown; code?: unknown; secret?: unknown };
    return typeof v.code === "string" && typeof v.secret === "string" && (v.host === undefined || v.host === here(url)) ? { code: v.code, secret: v.secret } : null;
  } catch {
    return null;
  }
}

// The table code whose game this browser last saw in play (#543). A reload with a seat at that table goes to a branded
// loading screen and straight to the board: it never passes through the title or the lobby on the way.
const LIVE_KEY = "emberisle-seat-live";

function inPlayAtSavedSeat() {
  try {
    const seat = savedSeat();
    return !!seat && [seat.code, `${here()} ${seat.code}`].includes(localStorage.getItem(LIVE_KEY)!);
  } catch {
    return false;
  }
}

// #3099, #3202: the saved practice or pass and play game (practice-save.ts). PRACTICE_TAB is this tab's own mark: the seed of the game it is playing.
export const PRACTICE_KEY = "emberisle-practice-save";
export const PRACTICE_TAB = "emberisle-practice";
const practiceSave = chunk(() => import("./practice-save"));

// This page load is a reload of a tab with a practice game. A join or watch link in the URL wins. Keep index.html's test alike.
function practiceHere() {
  try {
    return !!sessionStorage.getItem(PRACTICE_TAB) && !/[?&](code|watch)=/i.test(location.search);
  } catch {
    return false;
  }
}

// The title is up, or the table's drawing failed: a reload of this tab opens the title.
export function leavePractice() {
  try {
    sessionStorage.removeItem(PRACTICE_TAB);
  } catch {
    // storage can be blocked
  }
}

let liveCode = "";
function rememberLive(code: string) {
  if (code === liveCode) return;
  liveCode = code;
  try {
    localStorage.setItem(LIVE_KEY, code);
  } catch {
    // storage can be blocked; a reload then takes the lobby's way back
  }
}

function rememberSeat(seat: { host: string; code: string; secret: string } | null) {
  try {
    if (seat) localStorage.setItem(SEAT_KEY, JSON.stringify(seat));
    else {
      localStorage.removeItem(SEAT_KEY);
      localStorage.removeItem(LIVE_KEY);
      liveCode = "";
    }
  } catch {
    // storage can be blocked; the game still plays, it just cannot rejoin after a reload
  }
}

// #3333: the host seat this browser left in a running game. The host holds it, so the Play page can offer the way back, or
// close the table. Kept apart from SEAT_KEY, which a reload rejoins by itself: leaving on purpose must not do that.
const LEFT_KEY = "emberisle-left-seat";
function rememberLeft(keep: boolean) {
  try {
    const seat = keep && localStorage.getItem(SEAT_KEY);
    if (seat) localStorage.setItem(LEFT_KEY, seat);
    else localStorage.removeItem(LEFT_KEY);
  } catch {
    // storage can be blocked; the Play page then only says that the table is open
  }
}

function savedChatOpen() {
  try {
    return localStorage.getItem(CHAT_OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

// The host keeps 16 characters of a name (server/host.mjs seatName), so the title and the lobby stop there too.
const NAME_MAX = 16;
const NAME_KEY = "emberisle-name";
function savedName() {
  if (typeof window === "undefined") return "Ember";
  try {
    return localStorage.getItem(NAME_KEY) || "Ember";
  } catch {
    return "Ember";
  }
}

// null (not a default swatch) until the player actively picks one, so a fresh tab sends no `color`
// in `hello` and the host's existing free-color assignment runs — otherwise two players who never
// touch the picker would both request the same default color and the second would be rejected.
function savedColor(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const saved = localStorage.getItem("emberisle-color");
    return saved && (PLAYER_COLORS as readonly string[]).includes(saved) ? saved : null;
  } catch {
    return null;
  }
}

// #1350: the open profile card listens here for the host's answer; the lazy card chunk sets and clears `on`.
export const cardReply: { on?: ((msg: ProfileCardReply) => void) | undefined } = {};

// #720: committed changes for bot moments (src/lib/game/bot-moments.ts sets `on`). A note is sent after the change is in the
// store; the listener can never dispatch, delay or refuse it, and a throw is swallowed so play goes on. `deal` changes with
// every new game or table. An action note is practice's own commit; an offer note is a table ask (`automated` is null online,
// where the host does not say); a state note is an online push, `first` after each welcome, with the host's bot event
// envelope when it sent one (#725, docs/design/bot-event-feed.md). `last` keeps the newest state note for a listener that
// mounts after it: the HUD comes up only after the state that puts a watcher or a rejoin on the board.
export type CommitNote =
  | { deal: number; before: GameState; after: GameState; action: Action; actor: string; automated: boolean }
  | { deal: number; offer: { tradeId: string; from: string; fromName: string; give: Bag; want: Bag }; automated: boolean | null }
  | { deal: number; before: GameState | null; after: GameState; first: boolean; feed?: FeedEnvelope | undefined };
export const commitTap: { on?: ((note: CommitNote) => void) | undefined; last?: Extract<CommitNote, { first: boolean }> } = {};
// #1924: a committed local theft's public record (src/lib/game/robbery.ts), sent after the store holds the state. Practice and
// hotseat only: online seats and watchers get none. `gameId` is the deal, so every new game and rematch has its own.
export const robberyTap: { on?: ((robbery: PublicRobbery) => void) | undefined } = {};
function tap(note: CommitNote) {
  if ("first" in note) commitTap.last = note;
  try {
    commitTap.on?.(note);
  } catch {
    // Presentation only: a broken listener never stops the game.
  }
}

// #3262: the seat the device belongs to in pass and play: the first seat still owing a discard, whoever rolled the 7, else the
// seat on turn.
export const holder = (s: GameState) => (s.phase === "discard" && s.players.find((p) => s.discardNeeded[p.id]! > 0)?.id) || s.current;
// True while that seat's hand waits under the "Pass to" cover (PassCover.tsx). A seat with nothing private yet needs none: the
// roll-off and the opening, until its first goods (as HandDock).
export function covered({ mode, state, seen }: GameStore) {
  if (mode !== "hotseat" || !state || state.phase === "over") return false;
  const id = holder(state);
  return id !== seen && (!/^(rollOff|setup)/.test(state.phase) || Object.values(state.players.find((p) => p.id === id)!.resources).some(Boolean));
}

export const useGame = create<GameStore>((set, get) => ({
  screen: "title",
  name: savedName(),
  color: savedColor(),
  mode: "ai",
  serverSha: null,
  table: "",
  localId: "p0",
  host: true,
  state: null,
  error: null,
  announcement: null,
  errorSeq: 0,
  needError: 0,
  localTrade: 0,
  buildMode: "none",
  roadPicks: [],
  howTo: false,
  howToOpener: null,
  costs: false,
  costsOpener: null,
  profile: null,
  profileChip: null,
  gameResult: null,
  toast: null,
  banner: null,
  net: null,
  peeking: false,
  connectionHealth: { status: "Offline", rtt: null },
  code: "",
  isHost: false,
  hosting: null,
  tableVictoryTarget: 10,
  seats: [],
  legal: null,
  turnTimer: null,
  clockSkew: 0,
  lobbyLog: "",
  spectator: false,
  synced: 0,
  seen: null,
  resync: false,
  watching: 0,
  ttt: null,
  pendingSteal: null,
  seatId: "",
  chat: [],
  reactions: [],
  chatOpen: savedChatOpen(),
  unread: 0,
  gapChat: false,
  chatDraft: "",
  gameLog: [],
  waterChoice: savedWater(),
  water: null,
  viewChoice: savedView(),
  playView: "diorama",
  boardLook: savedBoardLook(),
  controlsSide: savedSide(),
  headOverColumn: false,
  boardFail: null,
  offer: null, counters: [], counterUsed: [], counterClosed: null,
  declined: [],
  tradeOutcome: null, tradeTaker: null,
  tradeOpen: false,
  tradeOpener: null,
  tradeDraft: NO_GOODS,
  chromeSeq: 0,
  menuFor: null,
  setName: (n) => {
    const name = Array.from(n).slice(0, NAME_MAX).join("");
    if (name.trim() && typeof window !== "undefined") {
      try {
        localStorage.setItem(NAME_KEY, name.trim());
      } catch {
        // storage can be blocked; name is still set in state
      }
    }
    set({ name });
  },
  commitName: () => {
    const name = get().name.trim() || "Ember";
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem(NAME_KEY, name);
      } catch {
        // storage can be blocked; name is still set in state
      }
    }
    set({ name });
    return name;
  },
  setColor: (c) => {
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem("emberisle-color", c);
      } catch {
        // storage can be blocked; color is still set in state
      }
    }
    set({ color: c });
  },
  setHowTo: (v, opener) => set({ howTo: v, howToOpener: v ? (opener ?? null) : null }),
  setCosts: (v, opener) => set({ costs: v, costsOpener: v ? (opener ?? null) : null }),
  setBuildMode: (m) => set({ buildMode: m, roadPicks: [], pendingSteal: null }),
  wayfarerChoices: {},
  tableWayfarerMode: "on",
  numberTokensChoice: "official",
  tableNumberTokens: "official",
  fogChoice: "off",
  tableFog: "off",
  extrasChoice: [],
  tableExtras: [],
  setWayfarerChoice: (context, mode) => {
    if (get().screen === "title" && ["on", "off"].includes(mode)) set({ wayfarerChoices: { ...get().wayfarerChoices, [context]: mode } });
  },
  startAi: () => {
    resetTradePlease();
    cancelForeground();
    // A table left dialing (a reload with a saved seat) must not pull a practice game back to the lobby.
    clearWake();
    clearBanner();
    clearKnocks();
    get().net?.close();
    // A new game owes nothing to the last one's offer or bot ask.
    clearOfferTimers();
    botAsked = "";
    botDeclined.clear();
    const name = get().commitName();
    // Play again on a finished practice game: every seat keeps its id.
    const old = get().mode === "ai" ? get().state : null;
    deal({ humans: [{ name }], bots: (get().seatCount ?? 4) - 1, wayfarerMode: get().wayfarerChoices.ai ?? "on" }, (state) => {
      set({
        ...clearPlay(),
        screen: "play",
        mode: "ai",
        host: true,
        localId: "p0",
        state,
        gameLog: stamp(state.log),
        net: null,
        peeking: false,
        spectator: false,
      });
      playForeground("game_start", "start");
    }, old);
  },
  startHotseat: (count) => {
    resetTradePlease();
    cancelForeground();
    clearWake();
    clearBanner();
    clearKnocks();
    get().net?.close();
    clearOfferTimers();
    botAsked = "";
    botDeclined.clear();
    const humans = Array.from({ length: count }, (_, i) => ({
      name: i === 0 ? get().commitName() : `Seat ${i + 1}`,
    }));
    deal({ humans, bots: 0, wayfarerMode: get().wayfarerChoices.hotseat ?? "on" }, (state) =>
      set({
        ...clearPlay(),
        screen: "play",
        mode: "hotseat",
        host: true,
        localId: "p0",
        state,
        gameLog: stamp(state.log),
        net: null,
        peeking: false,
        spectator: false,
      }),
    );
  },
  restoring: typeof window !== "undefined" && (inPlayAtSavedSeat() || practiceHere()),
  loadState: (s, localId, host, table) => {
    if (!get().state || (get().state?.phase === "over" && s.phase !== "over") || (table && table !== get().table)) resetTradePlease();
    // A push that leaves the turn alone (a seat rejoining) keeps an open picker, with the host's fresh victims (#1110).
    const { pendingSteal: ps, state: was, legal } = get();
    const targets = ps && was && s.phase === was.phase && s.current === was.current && s.turn === was.turn ? (legal?.steal[ps.hexId] ?? []) : [];
    set({
      restoring: false,
      screen: "play",
      mode: "online",
      state: s,
      localId,
      host,
      table: table ?? get().table,
      error: null,
      announcement: null,
      pendingSteal: ps && targets.length > 1 ? { ...ps, targets } : null,
      resync: false,
      synced: get().resync ? get().synced + 1 : get().synced,
    });
  },
  goTitle: () => {
    bankRest = sent = null;
    dropDeal();
    resetTradePlease();
    cancelForeground();
    // Leaving on purpose frees the seat; only a drop keeps it. A watcher never held one, and the saved seat may be another table's.
    if (!get().spectator) {
      const { mode, state, seats, seatId, isHost } = get();
      if (mode === "online" && state && state.phase !== "over" && (seats.find((s) => s.id === seatId)?.host ?? isHost)) rememberLeft(true);
      rememberSeat(null);
    }
    clearWake();
    clearBanner();
    clearKnocks();
    clearOfferTimers();
    botAsked = "";
    botDeclined.clear();
    get().net?.close();
    set({ ...clearTable(), wayfarerChoices: {}, numberTokensChoice: "official", fogChoice: "off", extrasChoice: [] });
  },
  dispatch: (action, asId, automated = false) => {
    const { state, localId, mode, net, spectator } = get();
    if (!state) return { ok: false, error: "No game." };
    if (spectator) return { ok: false, error: "Watching only." };
    if (mode === "online") {
      if (sent) return { ok: false };
      bankRest = null;
      // The host is the rules; its next state message updates the board.
      if (!net?.act(action)) {
        // #3122: a tap that cannot go out is refused, never kept. What the page sends by itself says nothing.
        if (!automated) get().refuse(AWAY);
        return { ok: false, error: AWAY };
      }
      sent = { seq: state.seq, discard: action.type === "discard" };
      set({ buildMode: "none", roadPicks: [], pendingSteal: null });
      return { ok: true };
    }
    const actor = asId ?? (mode === "hotseat" ? state.current : localId);
    const res = applyAction(state, actor, action);
    if (res.error) {
      set({ announcement: null, error: res.error, toast: res.error, errorSeq: get().errorSeq + 1 });
      play("ui_error");
      return { ok: false, error: res.error };
    }
    const nextState = automated
      ? logBotAction(state, res.state, action, actor, state.players.find((p) => p.id === actor)?.name.replace(/ \(bot\)$/i, "") ?? actor)
      : res.state;
    set({ state: nextState, seen: holder(state), localTrade: get().localTrade + Number(action.type === "bankTrade" || (action.type === "respondTrade" && action.accept)), gameLog: appendLog(get().gameLog, newLog(state.log, nextState.log)), error: null, announcement: null, toast: null, buildMode: "none", roadPicks: [], pendingSteal: null });
    hear(state, nextState, localId, mode);
    tap({ deal: deals, before: state, after: nextState, action, actor, automated });
    const robbery = captureRobbery(`${deals}`, state, res.state, actor, action);
    try {
      if (robbery) robberyTap.on?.(robbery);
    } catch {
      // Presentation only, as `tap`.
    }
    // An offer lives only while its asker still has the turn in `main` and still holds the offered goods (as host.mjs play).
    const open = get().offer;
    if (open) {
      const asker = nextState.players.find((p) => p.id === open.from);
      const turnOver = nextState.current !== open.from || nextState.phase !== "main";
      if (turnOver || RESOURCES.some((r) => (open.give[r] ?? 0) > (asker?.resources[r] ?? 0))) {
        endOffer(set, get, null);
        if (!turnOver) set({ gameLog: appendLog(get().gameLog, [`${asker?.name} spent the offered goods; the offer is withdrawn.`]) });
      }
    }
    const rollOff = rollOffLine(state, nextState);
    if (rollOff) {
      showBanner(set, rollOff);
    } else {
      const swing = awardLine(state, nextState) ?? takeMatchPointLine();
      if (swing) showBanner(set, swing);
    }
    return { ok: true, state: nextState };
  },
  bankTrades: (trades, automated) => {
    const { state, mode, dispatch } = get();
    if (mode !== "online" || !state) return trades.every((t) => dispatch(t).ok);
    const [first, ...rest] = trades;
    if (!dispatch(first!, undefined, automated).ok) return false;
    const held = state.players.find((p) => p.id === get().localId)?.resources[first!.want] ?? 0;
    if (rest.length) bankRest = { trades: rest, want: first!.want, got: held + (first!.count ?? 1), turn: state.turn, current: state.current };
    return true;
  },
  // #3445: `endOnly` is the call with no pause: it ends a bot's turn as its last move lands, and does nothing else. A turn
  // whose roll paid this seat waits for the usual call, or the next bot's roll would take the goods before they fly.
  runBots: (endOnly) => {
    const { state, dispatch, mode } = get();
    // Online, the host runs the bots; a bot move sent as our own intent only draws "Not your turn."
    if (!state || mode === "online" || state.phase === "over") return;
    if (endOnly && (state.phase !== "main" || state.lastProduction?.some((g) => g.player === get().localId))) return;
    if (state.phase === "discard") {
      for (const p of state.players) {
        if (p.kind === "bot" && (state.discardNeeded[p.id] ?? 0) > 0) {
          const a = chooseBotAction(state, p.id);
          if (a) dispatch(a, p.id, true);
          return;
        }
      }
    }
    const cur = state.players.find((p) => p.id === state.current);
    if (cur?.kind !== "bot") return;
    // A bot's own ask is open: its turn waits for the answers, and the offer's close plays on (EmberisleApp re-runs this).
    const { offer } = get();
    if (offer?.from === cur.id) return;
    // Once per bot turn, before its other moves, the bot may ask the table (#363). A partner asks nobody: expanded.ts's
    // pairedTradeAsk, inline here because calling it through the loaded module costs the index chunk more (#1609).
    if (state.phase === "main" && !offer && state.role !== "partner" && botAsked !== `${state.turn}:${cur.id}`) {
      const ask = chooseTradeAsk(state, cur.id, botDeclined.get(cur.id));
      if (endOnly && ask) return;
      botAsked = `${state.turn}:${cur.id}`;
      if (ask) return openOffer(set, get, cur.id, ask.give, ask.want, true);
    }
    const a = (turnRules.bot ?? chooseBotAction)(state, cur.id);
    if (a && (!endOnly || a.type === "endTurn")) dispatch(a, cur.id, true);
  },
  pickHex: (id) => {
    const { state, localId, mode, buildMode, legal, dispatch } = get();
    if (!state) return;
    const actor = mode === "hotseat" ? state.current : localId;
    const kind: "moveRobber" | "playKnight" | null =
      state.phase === "robber" && state.current === actor ? "moveRobber" : buildMode === "knight" ? "playKnight" : null;
    if (!kind) return;
    // Online, the host says whom each hex can rob. Offline, ask the rules the same question (#189).
    const targets = mode === "online" ? (legal?.steal[id] ?? []) : stealTargets(state, id, actor);
    if (id !== state.robberHex && targets.length > 1) {
      set({ pendingSteal: { hexId: id, kind, targets } });
      return;
    }
    set({ pendingSteal: null });
    const stealFrom = targets[0] ?? null;
    if (kind === "moveRobber") dispatch({ type: "moveRobber", hexId: id, stealFrom });
    else dispatch({ type: "playKnight", hexId: id, stealFrom });
  },
  pendingPlace: null,
  setPendingPlace: (p) => set({ pendingPlace: p }),
  refuse: (message) => {
    set({ announcement: null, error: message, toast: message, errorSeq: get().errorSeq + 1 });
    play("ui_error");
  },
  // `error` also draws the HUD's line, so the message goes to `announcement` and an earlier line is cleared: the newest word wins.
  refuseQuietly: (message) => {
    set({ error: null, announcement: message, errorSeq: get().errorSeq + 1 });
    play("ui_error");
  },
  confirmPlace: () => {
    const { pendingPlace: p, pickHex, pickVertex, pickEdge, mode, errorSeq } = get();
    if (!p) return;
    set({ pendingPlace: null });
    if (p.kind === "hex") pickHex(p.id);
    if (p.kind === "vertex") pickVertex(p.id);
    if (p.kind === "edge") pickEdge(p.id);
    // #3122: online, a pick is refused on the spot only when it could not be sent, so it stays for the next tap on Place.
    if (mode === "online" && get().errorSeq !== errorSeq) set({ pendingPlace: p });
  },
  chooseSteal: (playerId) => {
    const { pendingSteal, dispatch } = get();
    if (!pendingSteal) return;
    const { hexId, kind } = pendingSteal;
    const { error } = dispatch({ type: kind, hexId, stealFrom: playerId });
    if (error !== AWAY) set({ pendingSteal: null });
  },
  pickVertex: (id) => {
    const { state, localId, mode, buildMode, dispatch } = get();
    if (!state) return;
    const actor = mode === "hotseat" ? state.current : localId;
    if (state.phase === "setupSettle" && state.current === actor) {
      dispatch({ type: "setupSettle", vertexId: id });
      return;
    }
    if (buildMode === "outpost") dispatch({ type: "buildOutpost", vertexId: id });
    if (buildMode === "stronghold") dispatch({ type: "buildStronghold", vertexId: id });
  },
  pickEdge: (id) => {
    const { state, localId, mode, buildMode, roadPicks, dispatch } = get();
    if (!state) return;
    const actor = mode === "hotseat" ? state.current : localId;
    if (state.phase === "setupRoad" && state.current === actor) {
      dispatch({ type: "setupRoad", edgeId: id });
      return;
    }
    if (buildMode === "path") dispatch({ type: "buildPath", edgeId: id });
    if (buildMode === "roadCard") {
      // One pick at a time, each legal given the ones before it. Two picks play the card; one is
      // enough when no second path is legal or the stock is down to one (rules.ts playRoad).
      if (!legalRoads(withPaths(state, roadPicks, actor), actor, false).includes(id)) return;
      const picks = [...roadPicks, id];
      const me = state.players.find((p) => p.id === actor);
      const canPlaceMore = (me?.pathsLeft ?? 0) > picks.length && legalRoads(withPaths(state, picks, actor), actor, false).length > 0;
      if (picks.length < 2 && canPlaceMore) {
        set({ roadPicks: picks });
        return;
      }
      dispatch({ type: "playRoad", edgeIds: picks });
    }
  },
  highlights: () => {
    const { state, localId, mode, buildMode, legal, roadPicks } = get();
    if (!state || covered(get())) return { vertices: [], edges: [], hexes: [] };
    if (buildMode === "roadCard") {
      // Same rules online and offline: the client holds the whole board, and the host re-checks the play.
      const actor = mode === "hotseat" ? state.current : localId;
      return { vertices: [], edges: legalRoads(withPaths(state, roadPicks, actor), actor, false), hexes: [] };
    }
    if (mode === "online") {
      const l = legal;
      if (!l) return { vertices: [], edges: [], hexes: [] };
      if (state.phase === "setupSettle") return { vertices: l.outpost, edges: [], hexes: [] };
      if (state.phase === "setupRoad") return { vertices: [], edges: l.path, hexes: [] };
      if (state.phase === "robber") return { vertices: [], edges: [], hexes: l.wayfarer };
      if (buildMode === "knight") return { vertices: [], edges: [], hexes: state.hexes.filter((h) => h.id !== state.robberHex).map((h) => h.id) };
      if (buildMode === "outpost") return { vertices: l.outpost, edges: [], hexes: [] };
      if (buildMode === "stronghold") return { vertices: l.stronghold, edges: [], hexes: [] };
      if (buildMode === "path") return { vertices: [], edges: l.path, hexes: [] };
      return { vertices: [], edges: [], hexes: [] };
    }
    const actor = mode === "hotseat" ? state.current : localId;
    if (state.current !== actor && state.phase !== "discard") {
      return { vertices: [], edges: [], hexes: [] };
    }
    if (state.phase === "setupSettle") return { vertices: legalSettle(state, actor, true), edges: [], hexes: [] };
    if (state.phase === "setupRoad") return { vertices: [], edges: legalRoads(state, actor, true), hexes: [] };
    if (state.phase === "robber" || buildMode === "knight") {
      return { vertices: [], edges: [], hexes: state.hexes.filter((h) => h.id !== state.robberHex).map((h) => h.id) };
    }
    if (buildMode === "outpost") return { vertices: legalSettle(state, actor, false), edges: [], hexes: [] };
    if (buildMode === "stronghold") return { vertices: legalCities(state, actor), edges: [], hexes: [] };
    if (buildMode === "path") return { vertices: [], edges: legalRoads(state, actor, false), hexes: [] };
    return { vertices: [], edges: [], hexes: [] };
  },
  hostTable: (visibility) => {
    get().commitName();
    const wayfarerMode = get().wayfarerChoices.online ?? "on";
    const numberTokens = get().numberTokensChoice;
    const fog = get().fogChoice === "on" ? "on" : undefined;
    const on = get().extrasChoice;
    // #1611: five or six on the Play page's Seats choice open an expanded table.
    const variant = (get().seatCount ?? 4) > 4 ? "expanded" : undefined;
    // The host tags ride on the hello beside the options, so a second table of this browser's is refused (#944).
    connect(set, get, (t, me, url) => t.open(me, { wayfarerMode, numberTokens, visibility, variant, fog, extras: on[0] && on, hostTags: hostTags(url) } as Parameters<TableClient["open"]>[1]));
  },
  joinTable: (code) => {
    get().commitName();
    // A color the peek showed taken at this table is sent as no color, so the host seats the first free one.
    const { code: peeked, seats, profileChip } = get();
    const color = profileChip?.color ?? get().color;
    const free = color && !(peeked === code.toUpperCase() && seats.some((s) => s.color === color));
    connect(set, get, (t, me) => t.join(code, { ...me, color: free ? me.color : undefined }));
  },
  peekTable: (code) => {
    const { screen, net, peeking } = get();
    if (screen !== "title") return;
    // A non-peek `net` is the page-load rejoin; a peek queued on it would reach a seated socket and come back "not ready".
    if (!net && stopWake && !peeking) return;
    if (net) return peeking ? net.peek(code) : undefined;
    connect(set, get, (t) => t.peek(code), "peek");
  },
  watchTable: (code) => connect(set, get, (t) => t.watch(code), "watch"),
  rejoinTable: () => {
    const seat = savedSeat();
    if (!seat) return false;
    connect(set, get, (t) => t.rejoin(seat.code, seat.secret), "quiet");
    return true;
  },
  rejoinHosted: () => {
    const { hosting } = get();
    if (!hosting) return;
    // From here it is a page-load rejoin: the loading screen, then straight to the board (#543).
    rememberSeat({ host: here(), ...hosting });
    set({ restoring: true });
    get().rejoinTable();
  },
  closeHosted: () => {
    const { hosting } = get();
    if (hosting) connect(set, get, (t) => t.closeTable(hosting.code, hosting.secret));
  },
  setVictoryTarget: (value) => {
    if (!get().spectator) get().net?.setVictoryTarget(value);
  },
  setReady: (value) => {
    if (!get().spectator) get().net?.ready(value);
  },
  renameSeat: (n) => {
    if (get().spectator) return;
    const name = Array.from(n.trim()).slice(0, NAME_MAX).join("");
    if (!name) return;
    set({ name });
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem(NAME_KEY, name);
      } catch {
        // storage can be blocked; name is still set in state
      }
    }
    get().net?.rename(name);
  },
  addBot: () => {
    if (!get().spectator) get().net?.addBot();
  },
  removeBot: (id) => {
    if (!get().spectator) get().net?.removeBot(id);
  },
  startTable: () => {
    if (!get().spectator) get().net?.start();
  },
  wantAgain: (value) => {
    if (!get().spectator) get().net?.wantAgain(value);
  },
  playAgain: (choice) => {
    const { mode, state, net, spectator } = get();
    if (spectator) return;
    if (mode === "online") return net?.again(choice);
    if (mode !== "hotseat" || state?.phase !== "over") return;
    resetTradePlease();
    cancelForeground();
    clearBanner();
    clearKnocks();
    clearOfferTimers();
    const winner = state.players.find((p) => p.id === state.winner)!;
    const ordered = [winner, ...state.players.filter((p) => p !== winner)];
    // Five or six seats keep the expanded island, and each player keeps its seat number and colour (createExpandedGame).
    deal({ humans: ordered, bots: 0, winnerFirst: true, wayfarerMode: state.wayfarerMode ?? "on", victoryTarget: state.victoryTarget }, (next) =>
      set({
        ...clearPlay(),
        state: next,
        localId: "p0",
        gameLog: appendLog(get().gameLog, next.log),
      }),
      state, ordered.map((p) => p.id),
    );
  },
  setChatOpen: (v) => {
    try {
      localStorage.setItem(CHAT_OPEN_KEY, v ? "1" : "0");
    } catch {
      // storage can be blocked; the dock still works for this page
    }
    set(v ? { chatOpen: true, unread: 0 } : { chatOpen: false });
  },
  setGapChat: (v) => set(v ? { gapChat: true, unread: 0 } : { gapChat: false }),
  setChatDraft: (v) => set({ chatDraft: v }),
  setWaterChoice: (v) => set(remember(WATER_KEY, { waterChoice: v }, v)),
  setControlsSide: (v) => {
    markSide(v);
    set(remember(SIDE_KEY, { controlsSide: v }, v));
  },
  setHeadOverColumn: (v) => set((s) => (s.headOverColumn === v ? s : { headOverColumn: v })),
  setViewChoice: (v) => set(remember(VIEW_KEY, { viewChoice: v }, v)),
  setBoardLook: (v) => set(remember(BOARD_KEY, { boardLook: v }, v)),
  sendChat: (text) => {
    const { spectator, net } = get();
    if (spectator || !net) return;
    net.say(text);
    play("chat_send");
  },
  sendSound: (id) => {
    const { spectator, net } = get();
    if (spectator || !net) return;
    net.sound(id);
  },
  sendReact: (emote, to) => {
    if (!get().spectator) get().net?.react(emote, to);
  },
  setTradeOpen: (v, opener) => {
    asked = null;
    set({ tradeOpen: v, tradeOpener: v ? (opener ?? null) : null, tradeDraft: NO_GOODS });
  },
  chromeLanded: () => set({ chromeSeq: get().chromeSeq + 1 }),
  askTable: (give, want) => {
    const { mode, state, localId, spectator, net } = get();
    // #3083: held, so the sheet stays open with its goods and the next tap asks.
    if (spectator || (mode === "online" && sent)) return false;
    if (mode === "online") {
      if (!net || unsent(net.ask(give, want))) return false;
      asked = { net, seq: state!.seq, turn: state!.turn, give: { ...NONE, ...give }, want: { ...NONE, ...want } };
      set({ tradeOpen: false });
      return true;
    }
    // Practice: the store is the host, so it refuses what host.mjs `ask` refuses.
    const me = state?.players.find((p) => p.id === localId);
    const error =
      state?.phase !== "main" || state.current !== localId
        ? "Not your turn."
        : state.role === "partner"
          ? "No player trades on a partner turn."
          : RESOURCES.some((r) => (give[r] ?? 0) > (me?.resources[r] ?? 0))
            ? "You lack those goods."
            : RESOURCES.every((r) => !give[r] && !want[r])
              ? "Offer something."
              : null;
    if (error) {
      get().refuse(error);
      return false;
    }
    set({ tradeOpen: false });
    openOffer(set, get, localId, give, want);
    return true;
  },
  answerTrade: (yes) => {
    const { offer, net, spectator, mode, localId } = get();
    if (!offer || spectator) return;
    if (mode === "online") return void unsent(net?.answer(offer.tradeId, yes));
    const error = respond(set, get, localId, yes);
    if (error) {
      get().refuse(error);
    }
  },
  cancelTrade: () => {
    const { offer, net, spectator, mode, localId } = get();
    if (!offer || spectator || offer.from !== localId) return;
    if (mode === "online") return void (sent || unsent(net?.cancel(offer.tradeId)));
    endOffer(set, get, null);
  },
  counterTrade: (...args) => counterAction("make", ...args),
  answerCounter: (...args) => counterAction("answer", ...args),
  cancelCounter: (...args) => counterAction("cancel", ...args),
  openMenu: (id) => {
    set({ menuFor: id });
  },
}));

// #3099: the title's and the page load's way back into the saved practice game.
export const hasPractice = () => !!recall(PRACTICE_KEY);
// Whether the save can be played on; one that can't is removed.
export const checkPractice = () => practiceSave.load().then((m) => !!m.readPractice(), () => true);

// Back into the saved game: on its own after a reload (`auto`), or from the title. False when there is none to go back to.
export function resumePractice(auto?: boolean) {
  const n = ++deals;
  const live = () => n === deals && (!auto || useGame.getState().restoring);
  // A load that hangs must not hold the loading screen: the title offers the game instead, and the late load does nothing.
  if (auto) setTimeout(() => live() && useGame.setState({ restoring: false }), 5000);
  return practiceSave.load().then((m) => m.resume(live, auto)).catch(() => (live() && useGame.setState({ restoring: false, ...LOST }), true));
}

// main.tsx, once a page load. A seat at a table in play goes first.
export const resumeOnLoad = () => practiceHere() && !inPlayAtSavedSeat() && resumePractice(true);

export type Set = (partial: Partial<GameStore>) => void;
export type Get = () => GameStore;

// The open offer is over, taken by `taker` or by nobody: the toast goes, and the asker reads the outcome for a moment.
export function endOffer(set: Set, get: Get, taker: string | null) {
  const { offer, state, declined } = get();
  if (!offer) return;
  clearOfferTimers();
  const takerName = state?.players.find((p) => p.id === taker)?.name ?? "Someone";
  set({ offer: null, counters: [], counterUsed: [], counterClosed: null, declined: [] });
  // Both parties hear a deal in full and the rest of the table softer; only the asker hears a No (#609).
  const me = get().localId;
  if (taker) play("trade_yes", me === taker || me === offer.from ? 1 : 0.5);
  else if (state?.players.every((p) => p.id === offer.from || declined.includes(p.id))) play("corn_no");
  else if (me === offer.from) play("trade_no");
  // Every receiver gets the resolved offer as one brief log line, with no response controls.
  set({ tradeTaker: taker, tradeOutcome: taker ? `${takerName} takes it.` : "Nobody took it." });
  outcomeTimer = setTimeout(() => set({ tradeOutcome: null, tradeTaker: null }), BANNER_MS);
}

// Practice's table offer for `from`, closing any earlier one (host.mjs openOffer). Every other bot answers it after a delay.
function openOffer(set: Set, get: Get, from: string, give: Bag, want: Bag, automated = false) {
  endOffer(set, get, null);
  clearOfferTimers();
  const state = get().state!;
  const tradeId = `t${state.seq}-${++offerSeq}`;
  const fromName = state.players.find((p) => p.id === from)?.name ?? "Someone";
  // #1245 (owner q-trade-hold B): only a bot's offer runs out; a person's holds until answered (host.mjs openOffer).
  const runOut = state.players.find((p) => p.id === from)?.kind === "bot";
  set({ offer: { tradeId, from, fromName, give, want, counter: true, until: runOut ? Date.now() + OFFER_MS : null }, counters: [], counterUsed: [], counterClosed: null, declined: [], tradeOutcome: null, tradeTaker: null });
  const me = get().localId;
  void tradeSounds.then((m) => m?.offerChime(play, from, fromName, me, give, want));
  if (runOut) offerTimers.push(setTimeout(() => {
    if (get().offer?.tradeId !== tradeId) return;
    for (const c of [...get().counters]) practiceCounter?.bot(c);
    if (get().offer?.tradeId === tradeId) endOffer(set, get, null);
  }, OFFER_MS));
  tap({ deal: deals, offer: { tradeId, from, fromName, give, want }, automated });
  for (const p of state.players) {
    if (p.kind !== "bot" || p.id === from) continue;
    const answer = () => {
      if (get().offer?.tradeId !== tradeId) return;
      // Every bot says No during a partner turn, which takes no player trades (pairedAcceptTrade, inline as above).
      const yes = get().state!.role !== "partner" && shouldAcceptTrade(get().state!, p.id, { from, give, want });
      if (yes && peopleWaiting(get)) heldYes.push(p.id);
      else respond(set, get, p.id, yes);
    };
    offerTimers.push(setTimeout(answer, BOT_ANSWER_MS + Math.floor(Math.random() * (BOT_ANSWER_MS + 1))));
  }
  peopleUntil = Date.now() + PEOPLE_FIRST_MS;
  offerTimers.push(setTimeout(() => releaseHeld(set, get), PEOPLE_FIRST_MS));
}

export function peopleWaiting(get: Get) {
  const { offer, state, declined } = get();
  if (!offer || !state || Date.now() >= peopleUntil) return false;
  return get().counters.length > 0 || state.players.some((p) => p.kind !== "bot" && p.id !== offer.from && !declined.includes(p.id));
}

// The first bot to say Yes still takes it (host.mjs releaseHeld).
export function releaseHeld(set: Set, get: Get) {
  for (const id of heldYes.splice(0)) {
    if (!get().offer) return;
    respond(set, get, id, true);
  }
}

// `actor`'s Yes or No to practice's open offer, from the person or a bot (host.mjs respond). Returns an error, if any.
function respond(set: Set, get: Get, actor: string, yes: boolean): string | null {
  const { offer, state, declined, gameLog } = get();
  if (!offer || !state || actor === offer.from) return "Offer is gone.";
  if (!yes) {
    // A No is told to the table; the offer closes once every other seat, person or bot, has declined.
    if (declined.includes(actor)) return null;
    const now = [...declined, actor];
    set({ declined: now, gameLog: appendLog(gameLog, [`${state.players.find((p) => p.id === actor)?.name} declines.`]) });
    if (state.players.every((p) => p.id === offer.from || now.includes(p.id)) && !get().counters.length) {
      if (state.players.find((p) => p.id === offer.from)?.kind === "bot") {
        botDeclined.set(offer.from, { give: offer.give, want: offer.want });
      }
      endOffer(set, get, null);
    } else if (!peopleWaiting(get)) releaseHeld(set, get);
    return null;
  }
  const offered = applyAction(state, offer.from, { type: "offerTrade", to: actor, give: offer.give, want: offer.want });
  // Every offerTrade refusal is the asker's (wrong phase, short of the goods), so the offer is dead for the whole table.
  if (offered.error) {
    endOffer(set, get, null);
    return "Offer is gone.";
  }
  const accepted = applyAction(offered.state, actor, { type: "respondTrade", accept: true });
  if (accepted.error) return accepted.error;
  const tradeLines = newLog(state.log, accepted.state.log).filter((line) => !line.includes(" offers a trade to "));
  set({ state: { ...accepted.state, log: [...state.log, ...tradeLines].slice(-200) }, localTrade: get().localTrade + 1, gameLog: appendLog(gameLog, tradeLines) });
  endOffer(set, get, actor);
  return null;
}

function counterAction(...command: import("./practice-counter").CounterCommand): Promise<void> | boolean {
  const { mode, net, spectator } = useGame.getState();
  if (spectator) return true;
  if (mode !== "online") return practiceCounterAction(...command);
  const [kind, tradeId, a, b] = command;
  return !unsent(kind === "make" ? net?.tradeCounter(tradeId, a, b) : kind === "answer" ? net?.tradeCounterAnswer(tradeId, a, b) : net?.tradeCounterCancel(tradeId, a));
}
async function practiceCounterAction(...command: import("./practice-counter").CounterCommand) {
  const deal = deals;
  try { practiceCounter ??= await counterModule.load(); }
  catch { if (deal === deals) useGame.getState().refuse(LOST.error); return; }
  if (deal === deals) practiceCounter.action(...command);
}

// "quiet" is the automatic rejoin on page load: until the first welcome, a dead seat is dropped without telling the player.
// "peek" asks a lobby for its seats before joining (docs/design/color-peek.md): it never seats, toasts, or touches the saved seat.
// "watch" is a spectator (docs/design/spectator.md): no seat and no secret, so a drop never redials and must not erase a
// seat this browser saved for another table.
type ConnectKind = "normal" | "quiet" | "peek" | "watch";
async function connect(set: Set, get: Get, first: (t: TableClient, me: Me, url: string) => void, kind: ConnectKind = "normal") {
  // A new table drops whatever an earlier one (or a local deal) still has on its way (#1611). A peek carries no game.
  if (kind !== "peek") dropDeal();
  clearWake();
  // Not a leave: a rejoin after a crash dials the same seat, which the host must still be holding.
  get().net?.close(false);
  const selectedHost = new URL(window.location.href);
  // #1352: signed in, the seat takes the profile's name and colour in place of the typed ones.
  const chip = get().profileChip;
  const selectedMe: Me = { name: chip?.displayName ?? (get().name.trim() || "Ember"), color: chip?.color ?? get().color ?? undefined, profile: get().profile ?? undefined };
  let cancelled = false;
  let removeListeners = () => {};
  let restoreTimer: ReturnType<typeof setTimeout> | undefined;
  stopWake = () => { cancelled = true; clearTimeout(restoreTimer); removeListeners(); };
  // The original three-second fallback includes time spent fetching the client.
  if (kind === "quiet" && get().restoring) restoreTimer = setTimeout(() => !cancelled && get().restoring && set({ restoring: false }), 3000);
  set({ serverSha: null, net: null, peeking: kind === "peek", connectionHealth: { status: "Reconnecting", rtt: null } });
  const loadFailed = () => {
    if (cancelled) return;
    clearWake();
    const error = "Online play could not load. Try again.";
    set(kind === "peek" ? { peeking: false, connectionHealth: { status: "Offline", rtt: null } } : { restoring: false, error, toast: error, connectionHealth: { status: "Offline", rtt: null } });
  };
  let transport;
  try { transport = await tableModule.load(); } catch { loadFailed(); return; }
  if (cancelled) return;
  const { connectTable, hostUrl } = transport;
  let pending = kind === "quiet";
  let recovery = pending;
  let welcomed = false;
  let outdated: string | null = null;
  let firstState = false;
  let held: Parameters<TableEvents["state"]>[0][] | null = null;
  // The best clock estimate: the largest sample since this socket's welcome or the start of the window shown, whichever is later.
  // A redial starts it over (a rejoin may reach a different host clock); a new window does too, so a clock step heals there.
  let bestSkew = -Infinity;
  // #3385: the host sends a move as a message for each log line and then its state, and a bots' round has twenty of them. The
  // lines wait for that state and go in with it, so the page draws once for the move and not once for every line. A line with
  // no state behind it goes in by itself after LOG_WAIT_MS. Each keeps the time it came, which places it among the chat lines.
  let lines: GameLogLine[] = [];
  let linesTimer: ReturnType<typeof setTimeout> | undefined;
  const addLines = () => {
    clearTimeout(linesTimer);
    const waiting = lines;
    lines = [];
    // A table left meanwhile took its log with it.
    if (waiting.length && get().net === table) set({ lobbyLog: waiting.at(-1)!.text, gameLog: [...get().gameLog, ...waiting].slice(-GAME_LOG_MAX) });
  };
  // #3086: from a drop until the seat is back, and the last name picked meanwhile. Both belong to this one connection, so
  // neither can reach another table.
  let down = false;
  let owedName: string | null = null;
  // #3087: the offer on its way did not get there, as far as this page knows: the sheet is back, if the turn is still on.
  const reopenSheet = () => {
    const { state, localId } = get();
    if (asked?.net === table && state?.phase === "main" && state.current === localId) set({ tradeOpen: true, tradeDraft: asked });
  };
  // It did get there after all: the sheet goes, and the next one starts empty.
  const offerLanded = () => {
    if (asked?.net === table) get().setTradeOpen(false);
  };
  const applyState: TableEvents["state"] = ({ you, game, legal, turnDeadline, turnPlayer, serverNow, result, outcome, feed }) => {
    addLines();
    set({ gameResult: game.phase === "over" ? gameResult(result) : null });
    // A watcher's `you` is null: "" matches no player, so nothing is ever its turn and the your-turn chime never fires.
    const me = you ?? "";
    const rollOff = rollOffLine(get().state, game);
    // hear first: it is what claims a match point, and the banner line is read off that claim on this same state.
    hear(get().state, game, me, "online", firstState, outcome);
    tap({ deal: deals, before: get().state, after: game, first: firstState, feed });
    const swing = awardLine(get().state, game) ?? takeMatchPointLine();
    // The deadline moves onto this clock by the skew the message shows, so a phone minutes off still counts true.
    // Every push carries the same window, and the skew wobbles by however long this tab took to get to the message:
    // the timer we hold stays while the host's deadline is the same, so the chip neither remounts nor announces twice.
    const skew = typeof serverNow === "number" ? serverNow - Date.now() : 0;
    const prev = get().turnTimer;
    const turnTimer = !turnDeadline || !turnPlayer ? null : prev?.deadline === turnDeadline && prev.player === turnPlayer ? prev : { at: turnDeadline - skew, player: turnPlayer, deadline: turnDeadline, host: serverNow as number };
    // A new window starts the estimate over: a new seat waited on, or the same one after a move. A vote that moves the deadline
    // is the same window, and the first state after a welcome keeps the welcome's sample, which a busy page cannot spoil (#1664).
    const fresh = turnTimer !== prev && (!prev || prev.player !== turnPlayer || game.seq !== get().state?.seq);
    const clockSkew = (bestSkew = fresh && !firstState ? skew : Math.max(skew, bestSkew));
    // Back after a drop to a table that moved on: only the offer on its way can have done that, and somebody took it.
    if (firstState && game.seq !== asked?.seq) offerLanded();
    // #3122: a build or a spot picked before the drop is for that turn only.
    if (firstState && get().state && game.turn !== get().state!.turn) set({ buildMode: "none", roadPicks: [], pendingPlace: null });
    firstState = false;
    // An offer belongs to the turn it was asked in: a refusal on a later turn, or in a rematch, is not its answer.
    if (asked?.net === table && (game.current !== me || game.phase !== "main" || game.turn !== asked.turn)) asked = null;
    // The first state after a join or a page-load rejoin seeds the log with what the engine kept, the way practice does.
    set({ legal, turnTimer, clockSkew, gameLog: get().state ? get().gameLog : appendLog(get().gameLog, game.log) });
    // A rematch's new game (#266): drop any half-made move or open panel left over from the win.
    if (get().state?.phase === "over" && game.phase !== "over") {
      clearBanner();
      clearKnocks();
      clearOfferTimers();
      set({ buildMode: "none", roadPicks: [], pendingPlace: null, banner: null, tradeOpen: false, offer: null, counters: [], counterUsed: [], counterClosed: null, declined: [], tradeOutcome: null, tradeTaker: null, menuFor: null, rematchChoice: undefined });
    }
    // Before the state goes in: whoever reacts to it may move at once.
    if (sent && game.seq !== sent.seq && !(sent.discard && game.phase === "discard" && game.discardNeeded[me])) sent = null;
    get().loadState(game, me, get().isHost, get().code);
    if (bankRest && (game.turn !== bankRest.turn || game.current !== bankRest.current || game.phase !== "main")) bankRest = null;
    if (bankRest && game.players.find((p) => p.id === me)?.resources[bankRest.want] === bankRest.got) get().bankTrades(bankRest.trades, true);
    if (recovery && !get().spectator) {
      recovery = false;
      set({ announcement: "Back at the table", toast: "Back at the table", connectionHealth: { status: "Reachable", rtt: get().connectionHealth.rtt } });
    }
    if (!get().spectator) rememberLive(`${here(url)} ${get().code}`);
    if (outdated) set({ announcement: null, error: outdated, toast: outdated });
    if (rollOff) showBanner(set, rollOff);
    else if (swing) showBanner(set, swing);
  };
  let table: TableClient;
  const url = hostUrl(selectedHost);
  try { table = connectTable(url, {
    health: (connectionHealth) => {
      if (recovery && (get().restoring || get().state !== null) && connectionHealth.status === "Reachable") return;
      set({ connectionHealth });
    },
    welcome: (w) => {
      bankRest = sent = null;
      down = false;
      const { proto, serverSha, code, you, host, chat, secret, spectator } = w;
      hostTags(url, (w as { hostTag?: unknown }).hostTag);
      pending = false;
      // An expanded table's island needs expanded.ts, and extras need extras.ts: they start loading now, so the first state rarely waits (#1611).
      void rulesFor(w.variant, w.extras)?.prefetch();
      welcomed = true;
      firstState = true;
      // G2: a host on a newer wire protocol than this page says so where errors go, and keeps saying it after every state.
      outdated = (proto ?? 0) > PROTO ? "This page is out of date. Reload to update." : null;
      clearOfferTimers();
      set({ serverSha: typeof serverSha === "string" && /^(?:[a-f0-9]{7,40}|dev)$/.test(serverSha) ? serverSha : null, resync: true, ...tableRules(w), hosting: null, offer: null, counters: [], counterUsed: [], counterClosed: null, declined: [], tradeOutcome: null, tradeTaker: null });
      if (secret) rememberSeat({ host: here(url), code, secret });
      if (host) rememberLeft(false);
      // A page-load rejoin has no state yet, so it passes through the lobby until the host's state push moves it to play.
      // A mid-game reconnect already holds the game: stay on the board so the HUD keeps its local state.
      const inGame = get().state !== null && get().screen === "play";
      // Chat and game-log lines sort together by this browser's clock, never the host's (#305): the history keeps the
      // stamps of the lines this tab already held, and the rest arrive now, before any log line that follows.
      const known = new Map(get().chat.map((l) => [l.id, l.at]));
      const now = Date.now();
      const history = (chat ?? []).slice(-50).map((l) => ({ ...l, at: known.get(l.id) ?? now }));
      if (spectator) {
        // No lobby for a watcher: the host's first `state`, which follows at once, moves it to the board.
        set({ announcement: null, code, spectator: true, seatId: "", isHost: false, mode: "online", error: outdated, toast: outdated, chat: history, reactions: [], unread: 0 });
        return;
      }
      // A reload at a table that was in play (#543) waits on the loading screen for the state that follows at once, not the
      // lobby; if none comes (the table was reset meanwhile), the lobby is where the seat belongs.
      const restoring = get().restoring;
      // A recovered lobby has no full game state to recover. Its later Start is a new game.
      if (!inGame && !restoring) recovery = false;
      if (restoring)
        setTimeout(() => {
          if (!get().restoring || get().net !== table) return;
          // The lobby is where this seat belongs now; a later reload has no game to wait for, so it skips the splash.
          try {
            localStorage.removeItem(LIVE_KEY);
          } catch {
            // storage can be blocked
          }
          liveCode = "";
          recovery = false;
          set({ restoring: false, screen: "lobby" });
        }, 1500);
      set({ announcement: null, code, spectator: false, seatId: you ?? "", isHost: host ?? false, screen: restoring ? "title" : inGame ? "play" : "lobby", mode: "online", error: outdated, toast: outdated, chat: history, reactions: [], unread: 0, ttt: null });
    },
    // #1664: the welcome is timed from when the hello went out, so a page busy when it comes still measures true, before any state.
    clock: (skew) => set({ clockSkew: (bestSkew = Math.max(skew, bestSkew)) }),
    // The window may have closed while we were away; the next state brings it back rather than a chip stuck at 0:00.
    reconnecting: (attempt) => {
      bankRest = sent = null;
      down = recovery = true;
      firstState = true;
      bestSkew = -Infinity;
      clearOfferTimers();
      set({ announcement: null, error: `Reconnecting… (try ${attempt})`, toast: "Reconnecting…", turnTimer: null, offer: null, counters: [], counterUsed: [], counterClosed: null, declined: [], tradeOutcome: null, tradeTaker: null });
      reopenSheet();
    },
    chat: (line) => {
      const { chat, chatOpen, gapChat, unread, seatId, screen } = get();
      // The lobby box is always open, so only lines that arrive during the game can be unread; a card on screen is read too (#2051).
      const counts = screen === "play" && !chatOpen && !gapChat && line.seat !== seatId;
      set({ chat: [...chat, { ...line, at: Date.now() }].slice(-50), unread: counts ? unread + 1 : unread });
      // Others' lines tick; the sender's echo does not, and nothing ticks under the hands of someone typing in the chat (#609).
      // A soundboard line plays its clip for everyone, the sender too; it is not also a tick.
      // A muted seat's soundboard taps are as silent here as its chat line is hidden.
      if (line.sound) {
        const clip = line.sound.replace(/^(bong|plop|pluck)$/, "board_$1") as SoundName;
        if (!readMutedSeats(get().code).includes(line.seat)) playForeground(clip, "board");
      } else if (line.seat !== seatId && document.activeElement?.id !== "chat-input") play("chat_recv");
    },
    react: (r) => {
      set({ reactions: [...get().reactions, r] });
      setTimeout(() => set({ reactions: get().reactions.filter((x) => x !== r) }), 2000);
    },
    // A peek answers id/color/ready only (G10); the lobby is not shown until the full broadcast after sitting replaces it.
    seats: (msg) => {
      const { code, seats, watching, choose } = msg;
      const before = get().seats;
      const after = seats as Seat[];
      const me = get().localId;
      void tradeSounds.then((m) => m?.diggerBell(play, before, after, me));
      set({ code, seats: seats as Seat[], watching: watching ?? 0, ...tableRules(msg), rematchChoice: choose });
      // #3086: the first seat list after the seat is back. A seat with a `player` is in a game, where names are fixed.
      if (down || owedName === null) return;
      const name = owedName;
      owedName = null;
      if (!after.find((s) => s.id === get().seatId)?.player) table.rename(name);
    },
    // Dice and gain floats present the roll; its words live only in the persistent log.
    rolled: () => {},
    // #1611: an expanded state is shown and applied only once expanded.ts (paired turns) is in, through the same chunk as
    // a local deal. States that come meanwhile wait behind it, in order; a failed load says so and the next state asks again.
    // They hold piece 6's deal token: leaving, another table or a local game meanwhile drops them unapplied.
    // #1612: a held state keeps the host clock offset it arrived with; read after the wait, the countdown ran late by it.
    state: (msg) => {
      // #2120: a fog table's veiled hex comes with no terrain and no pip. The placeholder only fills the type; the board
      // paints fog on every `veiled` hex (#2121) and never reads its terrain.
      if (msg.game.hexes.some((h) => h.veiled)) msg = { ...msg, game: { ...msg.game, hexes: msg.game.hexes.map((h) => (h.veiled ? { ...h, terrain: "waste", pip: null } : h)) } };
      const wait = { ...msg, serverNow: msg.serverNow && msg.serverNow - Date.now() };
      if (held) return void held.push(wait);
      const { variant, extras: on } = msg.game;
      const load = rulesFor(variant, on)?.load();
      if (!load || load.status === "fulfilled") return applyState(msg);
      held = [wait];
      const n = deals;
      load.then(
        () => n === deals && held?.forEach((m) => applyState({ ...m, serverNow: m.serverNow && m.serverNow + Date.now() })),
        () => n === deals && set(LOST),
      ).finally(() => (held = null));
    },
    log: (text) => {
      if (lines.push(...stamp([text])) === 1) linesTimer = setTimeout(addLines, LOG_WAIT_MS);
    },
    ttt: (ttt) => set({ ttt }),
    tradeOffer: ({ tradeId, from, give, want, seconds, counter }) => {
      clearOfferTimers();
      const fromName = get().state?.players.find((p) => p.id === from)?.name ?? "Someone";
      // #1245: a null `seconds` is an offer that holds until answered (no run-out).
      set({ offer: { tradeId, from, fromName, give, want, counter, until: seconds === null ? null : Date.now() + seconds * 1000 }, counters: [], counterUsed: [], counterClosed: null, declined: [], tradeOutcome: null, tradeTaker: null });
      const me = get().localId;
      if (from === me) offerLanded();
      void tradeSounds.then((m) => m?.offerChime(play, from, fromName, me, give, want));
      tap({ deal: deals, offer: { tradeId, from, fromName, give, want }, automated: null });
    },
    tradeDeclined: ({ tradeId, by }) => {
      const { offer, declined } = get();
      if (offer?.tradeId === tradeId && !declined.includes(by)) set({ declined: [...declined, by] });
    },
    tradeClosed: ({ tradeId, taker }) => {
      if (get().offer?.tradeId === tradeId) endOffer(set, get, taker ?? null);
    },
    tradeCounter: (counter) => {
      const { offer, counters, counterUsed, localId } = get();
      if (offer?.tradeId !== counter.tradeId || counters.some((c) => c.counterId === counter.counterId)) return;
      set({ counters: [...counters, counter], counterUsed: [...counterUsed, counter.by], counterClosed: null });
      if (offer.from === localId) play("trade_offer");
    },
    tradeCounterClosed: ({ tradeId, counterId, why }) => {
      const { counters } = get();
      const counter = counters.find((c) => c.tradeId === tradeId && c.counterId === counterId);
      if (counter) set({ counters: counters.filter((c) => c !== counter), counterClosed: { tradeId, counterId, by: counter.by, why } });
    },
    tableProfileCard: (msg) => cardReply.on?.(msg),
    profileError: (msg) => cardReply.on?.(msg),
    tableClosed: () => {
      clearWake();
      table.close();
      rememberLeft(false);
      if (savedSeat(url)?.code === get().hosting?.code) rememberSeat(null);
      set({ net: null, hosting: null, error: null });
    },
    error: (message, request, open) => {
      bankRest = sent = null;
      if (!pending && kind !== "peek") {
        // #3333: this browser holds the seat's secret if it left the table, or if another tab is still at it.
        const mine = open ? [savedSeat(url, LEFT_KEY), savedSeat(url)].find((s) => s?.code === open) : null;
        if (open && !mine) message = `Your table ${open} is still open. Go back to it on the device you used.`;
        set({ hosting: mine ?? null, announcement: null, error: message, toast: message, errorSeq: get().errorSeq + 1, needError: get().needError + Number(request === "need") });
        play("ui_error");
      }
      // The sheet's own needs go out beside its offer; their refusal says nothing about the offer.
      if (request !== "need") reopenSheet();
      // A refused join leaves an unseated socket the host never closes; drop it so the next peek can open its own.
      if ((kind === "normal" || kind === "watch") && !welcomed) {
        clearWake();
        table.close();
        if (get().net === table) set({ net: null, peeking: false });
      }
    },
    closed: (keepSeat, why) => {
      clearWake();
      if (kind === "peek") {
        if (get().net === table) set({ net: null, peeking: false });
        return;
      }
      cancelForeground();
      clearBanner();
      clearKnocks();
      clearOfferTimers();
      if (keepSeat) {
        set({ ...clearTable(), restoring: false, error: "Your seat is open in another tab", toast: "Your seat is open in another tab" });
        return;
      }
      if (kind === "watch") {
        // A watcher holds nothing worth saving, and the seat secret in localStorage may belong to another table.
        set({ ...clearTable(), error: "Lost the table", toast: "Lost the table" });
        return;
      }
      // Another host's seat is not this one's to clear.
      if (savedSeat(url)) rememberSeat(null);
      const err = pending ? (get().restoring ? "Seat is gone." : null) : why ?? "Lost the table";
      set({ ...clearTable(), ...(pending ? { restoring: false } : {}), error: err, toast: err });
    },
  });
  } catch { loadFailed(); return; }
  for (const key of REFUSED_DOWN) {
    const go = table[key] as (...args: unknown[]) => void;
    table[key] = (...args: unknown[]) => (down ? get().refuse(AWAY) : go(...args));
  }
  // #3122: a vote on more time belongs to the turn it was asked in, so it is never kept for later either.
  for (const key of ["requestTurnExtension", "answerTurnExtension"] as const) {
    const go = table[key] as (...args: unknown[]) => boolean;
    table[key] = (...args: unknown[]) => !unsent(go(...args));
  }
  const { rename } = table;
  table.rename = (name) => {
    if (!down) {
      // Newer than a name still kept for the seat list that follows the welcome.
      owedName = null;
      return rename(name);
    }
    // The seat shows the name at once, so a second change starts from it; the host's next seat list has the last word.
    owedName = name;
    set({ seats: get().seats.map((s) => (s.id === get().seatId ? { ...s, name } : s)) });
  };
  // A peek is not the player's action, so it leaves a join error ("Lost the table") on the Title card.
  set(kind === "peek" ? { net: table, peeking: true, mode: "online" } : { net: table, peeking: false, mode: "online", error: null, announcement: null });
  if (kind !== "peek") {
    const online = () => table.wake();
    const visible = () => {
      if (document.visibilityState === "visible") table.wake();
    };
    window.addEventListener("online", online);
    window.addEventListener("visibilitychange", visible);
    removeListeners = () => {
      window.removeEventListener("online", online);
      window.removeEventListener("visibilitychange", visible);
    };
  }
  first(table, selectedMe, url);
}
