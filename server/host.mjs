import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { WebSocketServer } from "ws";
import { chooseBotAction, chooseRecoveryAction, logBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { createFeed, envelope as feedEnvelope, markAfter, recordAsk, recordCommit, recordRobbery } from "../src/lib/game/feed.ts";
// Also registers the paired turns, so applyAction can play a restored five or six seat game (#1605, #1610).
import { createExpandedGame, EXPANDED_COLORS, EXPANDED_COORDS, PARTNER_NO_TRADE, pairedAcceptTrade, pairedTradeAsk } from "../src/lib/game/expanded.ts";
import { hexesInRadius } from "../src/lib/game/hex.ts";
import { applyAction, bankShort, legalCities, legalRoads, legalSettle, playable, stealTargets, totalVP, validBag } from "../src/lib/game/rules.ts";
import { COST, PLAYER_COLORS, RESOURCES, RESOURCE_LABEL } from "../src/lib/game/types.ts";
import { JOIN_CODE, PROTO } from "../src/lib/net/proto.ts";
import { allow, cleanText, loadEmotes, remember, SOUNDBOARD } from "./chat.mjs";
import { HELD_EXIT, heldBy, heldLine, lockFolders, portFree } from "./data-lock.mjs";
import { PROFILE_TYPES, profileGate, profileHandler, seatCredential, seatProfile, tableCard, watchRefusal } from "./profile-protocol.mjs";
import { fingerprint, openProfiles, ProfileError, redactOutcome, redactRows, redactText, UUID } from "./profiles.mjs";
import { advanceRoomNeeds, restoredNeed, validNeeds } from "./needs.mjs";
import { FOG, fogOn, revealedFor, revealedLoad, syncReveals, wayfarerMoved } from "./fog.mjs";
import { ipKey } from "./ip-key.mjs";
import { openStatic } from "./static.mjs";
import { openMetrics } from "./metrics.mjs";
import { getOpenTables, maybeReleaseOpenSlot, registerOpenTable, unregisterOpenTable } from "./open-table.mjs";
import { drawTableCode } from "./table-code.mjs";
import { OUTCOME_V, isTime, openJournal, validOutcome, writeDurable } from "./result-journal.mjs";
import { playbackOf, readPlayback } from "./outcome-playback.mjs";
import { extensionBudget, turnExtensions } from "./turn-extension.mjs";
import { backupFolders, backupRooms, redactBackups } from "./room-backup.mjs";
import { closeTtt, resendTtt, tictactoe, TTT_CAP, TTT_RATE, TTT_TYPES } from "./tictactoe.mjs";
import { viewFor, watchView } from "./views.mjs";
// finish-prove imports viewFor from the host (#1287).
export { viewFor };

// The running host's checkout, regardless of the shell's cwd. Archives and hosts without git report dev (#913).
const SERVER_SHA = (() => {
  try {
    if (!existsSync(new URL("../.git", import.meta.url))) return "dev";
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: new URL("..", import.meta.url), stdio: ["ignore", "pipe", "ignore"], encoding: "utf8" }).trim();
  } catch { return "dev"; }
})();

const PORT = Number(process.env.PORT ?? 8787);
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const rooms = new Map();
const metrics = openMetrics(); // numbers only, read at GET /metrics (#2399)
const avatars = new Map(); // avatarId -> { body }
const AVATAR_BYTES = 256 * 1024;
// A finite number from the environment, with blank values treated as unset.
function envNum(name, fallback) {
  const raw = process.env[name]?.trim();
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

function envMs(name, fallback) {
  const n = envNum(name, fallback);
  return n >= 0 ? n : fallback;
}
// Every picture belongs to one seat and a seat holds one picture, so a table carries at most 4 x 256 KB (#369).
// These two cap the whole host: a full store refuses (503) rather than evict a seated player's picture.
const AVATAR_MAX = envNum("AVATAR_MAX", 128);
const AVATAR_STORE_BYTES = envNum("AVATAR_STORE_BYTES", 16 * 1024 * 1024);
const ROOM_MAX = envNum("ROOM_MAX", 64);
// Opening a table is metered host-wide: a burst of OPEN_CAP, one more every OPEN_REFILL_MS (G10). A game night opens a
// handful of tables; a loop of fresh sockets, each opening one, hits this long before it fills ROOM_MAX. Per-socket
// counting cannot catch it (the flood is many sockets) and per-address cannot either (the tunnel gives every player one).
const OPEN_CAP = envNum("OPEN_CAP", 8);
const OPEN_REFILL_MS = Math.max(1, envNum("OPEN_REFILL_MS", 30 * 1000));
// In front of that, a client that reaches the host directly (not from loopback, where the tunnel and a local proxy sit and
// every player shares one address) gets its own small bucket by address, so one address cannot hold the shared one at zero (#581).
const OPEN_IP_CAP = envNum("OPEN_IP_CAP", 3);
const OPEN_IP_MS = Math.max(1, envNum("OPEN_IP_MS", 60 * 1000));
const openIps = new Map();
function ipBucket(key, now) {
  if (openIps.size > 1024) for (const [k, b] of openIps) if (now - b.at > OPEN_IP_CAP * OPEN_IP_MS) openIps.delete(k);
  let b = openIps.get(key);
  if (!b) openIps.set(key, (b = { tokens: OPEN_IP_CAP, at: now }));
  return b;
}
const opens = { tokens: OPEN_CAP, at: Date.now() };
// Per-address throttle for GET /tables (same allow() shape as peek/list: burst then refill).
// Slightly above the WS peek burst so two title tabs can poll without 429 noise in the console.
const httpListBuckets = new Map();
const TABLES_CAP = 10;
const TABLES_RATE = 2;
// Watchers per room (docs/design/spectator.md). A watcher has no seat and is never saved; 0 turns watching off.
const SPECTATOR_MAX = envNum("SPECTATOR_MAX", 8);
// A watcher coming or going is logged to the table at most this often per room, so a watch-and-close loop cannot
// flood the log; the `watching` count on `seats` is always exact.
const WATCH_LOG_MS = 5000;
// A seat's non-chat messages (ready, start, intents, trades): a burst of 20, refilled 4 a second. A person or a bot
// client stays far under this; a flood does not. Chat keeps its own 5-per-5s bucket. The proofs raise it through env.
const ACT_CAP = envNum("ACT_CAP", 20);
const ACT_RATE = envNum("ACT_RATE", 4);
// A dropped player keeps the seat: the bot takes over after the grace, the seat is let go after the hold
// (docs/research/rejoin.md). The proofs shorten both through env.
const GRACE_MS = envMs("GRACE_MS", 90 * 1000);
const HOLD_MS = envMs("HOLD_MS", 10 * 60 * 1000);
const LOBBY_HOLD_MS = envMs("LOBBY_HOLD_MS", 90 * 1000);
// Both ride on a seat's welcome so the client's redials stop before the hold runs out, never after it (G7, #528).
const HOLD_INFO = { holdMs: HOLD_MS, lobbyHoldMs: LOBBY_HOLD_MS };
// A connected player who stops taking their turn: after this long the host's bot makes that one move for the
// seat and the seat stays human (#344, Jarrod's call on #324). A dropped seat follows GRACE_MS instead, never this.
const TURN_MS = envMs("TURN_MS", 120 * 1000);
const TURN_TOTAL_MS = envMs("TURN_TOTAL_MS", 6 * TURN_MS);
const TURN_EXTENSION_MS = envMs("TURN_EXTENSION_MS", 60_000);
// A bot seat answers a table ask after BOT_ANSWER_MS to twice that, so its Yes or No lands like a person's (#363).
const BOT_ANSWER_MS = envMs("BOT_ANSWER_MS", 1000);
// People first (#850): a bot's Yes waits this long, or until every person asked has said No. A bot's No does not wait.
const PEOPLE_FIRST_MS = envMs("PEOPLE_FIRST_MS", 8000);
// A bot's table offer closes after this if nobody takes it (#1245: a person's offer has no run-out).
const OFFER_MS = envMs("OFFER_MS", 20000);
// Every socket is pinged this often; one that has not answered the last ping is cut, so a phone that
// locked or changed Wi-Fi frees its seat for the rejoin instead of holding it half-open (#202, #113).
const PING_MS = envMs("PING_MS", 30 * 1000);
// How long a seat's open socket has to answer when a rejoin with its secret arrives (#3054). Under the client's 10 s rejoin deadline.
const REJOIN_PONG_MS = 3000;
// The ping only cuts a socket whose kernel stops answering. A client that answers pings but never reads (a frozen phone,
// a throttled background tab, a watcher that never reads) would keep every frame for its table queued here, so a socket
// whose unsent backlog passes this many bytes is cut too (#2339): a seat is held like any other drop, a watcher leaves.
const SEND_BACKLOG_MAX = envMs("SEND_BACKLOG_MAX", 4 * 1024 * 1024);
// Compressed updates (#3089). Only `state` messages are packed (send, pushState). A seat's `welcome`, every profile message and
// all the rest go out plain, so a secret never shares a compressor with text other people choose.
// A state is nearly the last one again, so each socket keeps its compressor between states (context takeover) with the full
// 32 KB window, which reaches back over the whole last state. That costs about 200 KB per packed socket, so at most
// DEFLATE_MAX sockets get it; the next one is served plain. Two jobs run at once, so packing never takes every thread the room saves need.
// `maxPayload` below still counts a client's message after unpacking.
const DEFLATE_MAX = envNum("DEFLATE_MAX", 400);
const DEFLATE = {
  concurrencyLimit: 2,
  clientNoContextTakeover: true,
  zlibDeflateOptions: { level: 6, memLevel: 5, chunkSize: 4 * 1024 },
  zlibInflateOptions: { chunkSize: 1024 },
};
// What browsers offer. Any other offer is dropped, so that client is served plain, as before, and never refused.
const DEFLATE_OFFER = /^permessage-deflate(\s*;\s*client_max_window_bits)?$/i;
// Every room is saved to ROOMS/<code>.json after each change and reloaded on boot, so a host PC
// that sleeps or a Node crash does not end the game. Rooms saved more than a day ago are dropped.
const ROOMS = path.resolve(process.env.ROOMS_DIR ?? fileURLToPath(new URL("./rooms/", import.meta.url)));
// A room is written at most once every SAVE_MS, so 50 quick actions are a handful of writes, not 50 (G5). A change to a room
// not written for that long, such as a chat or a move at the pace people play, is written at once (#3050); one that comes
// sooner waits out the rest of SAVE_MS. SIGTERM, SIGINT and a normal exit flush every dirty room at once. A change is safe
// only once its write has landed, so kill -9 can lose a change made in the last SAVE_MS plus the time of its write (or, if
// the disk is slower than SAVE_MS, of the write before it too). These writes are not synced to the disk itself, so a power
// cut can lose more. A new table's first write still waits SAVE_MS. The proofs shorten it through env.
const SAVE_MS = envMs("SAVE_MS", 250);
// #3059: a table whose write failed is tried again after SAVE_MS, then twice as long each time up to this, until one lands.
const SAVE_RETRY_MAX_MS = envMs("SAVE_RETRY_MAX_MS", 10_000);
// A table that still cannot be saved gets one log line in this long.
const SAVE_LOG_MS = envMs("SAVE_LOG_MS", 60 * 1000);
const ROOM_TTL = 24 * 60 * 60 * 1000;
// Stamped on every saved room. Shape 3 (#1610) adds the five and six seat game: `game.variant` and the paired-turn fields
// `primary`, `role` and `activation`. load() reads a shape-2 room as classic, unchanged, and rewrites it as shape 3 once it
// validates. It drops a file older than shape 2 (or unstamped). A newer file, or one whose game does not validate, is kept
// aside as `<code>.json.unsupported`, never deleted.
const ROOM_SHAPE = 3;
// The oldest shape this host reads.
const LEGACY_SHAPE = 2;
// A seat's soundboard taps are at least this far apart (the host's word; the client greys the buttons for the same time).
const SOUND_MS = envMs("SOUND_MS", 3000);
// A seat's accepted renames are at least this far apart, on top of the ordinary action limit.
const RENAME_MS = envMs("RENAME_MS", 2000);
// Profiles (#762) live beside the rooms, in a private store only this host writes. PROFILES_DEV=1 lets a loopback page sign in
// over plain ws:// for local development; every other plaintext link stays guest-only (docs/design/profiles.md).
const PROFILES = path.resolve(process.env.PROFILES_DIR ?? fileURLToPath(new URL("./profiles/", import.meta.url)));
const PROFILES_DEV = process.env.PROFILES_DEV === "1";
// Pending outcomes of finished games (#889): one durable file per game id, in a folder of their own, apart from the rooms and
// outside the profile store's directory, so no room cleanup ever removes one. Result recording (#890) consumes them.
const RESULTS = path.resolve(process.env.RESULTS_DIR ?? fileURLToPath(new URL("./results/", import.meta.url)));
// One host per data folder (#3112), settled before anything below opens, sweeps, copies or writes a file in one. The first
// look only reads, so a host that cannot run leaves every folder as it was.
function stopHeld(owner) {
  if (!owner) return;
  console.error(heldLine(owner));
  process.exit(HELD_EXIT);
}
function stopBusy() {
  console.error(`Port ${PORT} is busy: another host or program is using it. Close it, or give this host its own PORT, ROOMS_DIR, RESULTS_DIR and PROFILES_DIR.`);
  process.exit(1);
}
stopHeld(await heldBy([ROOMS, RESULTS]));
if (!(await portFree(PORT))) stopBusy();
stopHeld(await lockFolders([ROOMS, RESULTS]));
// Proof-only fault points (#889). RESULT_FAULT="room-before:fail:2,journal-after:exit" fails that commit point N times
// (default once), or kills the host there with no exit flush, as a crash or power cut would. The points are start-, room-
// and journal-, each -before or -after its durable write, receipt-, before or after the profile store's result
// transaction (#890), and redact-, before or after each startup rewrite of a pending outcome, room or file kept for repair for a deleted profile (#891, #1393).
// timer-<table code>-<kind> fails inside the guard of that table's timer (#3053).
const FAULTS = new Map(
  String(process.env.RESULT_FAULT ?? "")
    .split(",")
    .filter(Boolean)
    .map((s) => {
      const [point, act = "fail", n = "1"] = s.split(":");
      return [point, { act, n: Number(n) }];
    }),
);
function fault(point) {
  const f = FAULTS.get(point);
  if (!f || !(f.n > 0)) return;
  f.n -= 1;
  if (f.act === "exit") process.kill(process.pid, "SIGKILL");
  throw new Error(`injected fault at ${point}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// #3053: every timer that acts on one room runs behind this guard, because an error in a timer is an uncaught exception and
// would end the process, and with it every other table. A failed timer is logged in one line and tried again a second later,
// so the table does not hang; TIMER_FAILS failures in a row of one timer (a kind and its seat) close that table only. An
// error outside a room still ends the process.
const TIMER_FAILS = 3;
const TIMER_RETRY_MS = 1000;
// `retry` is what a second try runs when it must differ from `fn`; it gets the game as it was before the failure. `who` is
// a player or seat id, never a name or a secret.
function roomTimer(room, kind, who, fn, ms, retry = fn) {
  return setTimeout(() => guarded(room, kind, who, fn, retry), ms);
}

function guarded(room, kind, who, fn, retry = fn, again = false) {
  if (room.closed) return;
  const { game } = room;
  const key = who ? `${kind} ${who}` : kind;
  // A second try that works does not clear the count: a timer that fails every time it fires must still reach the limit.
  const worked = () => {
    if (!again) room.timerFails?.delete(key);
  };
  const failed = (err) => {
    if (room.closed) return;
    const n = (room.timerFails?.get(key) ?? 0) + 1;
    (room.timerFails ??= new Map()).set(key, n);
    console.error(`table ${room.code}: ${key} timer failed (${n} of ${TIMER_FAILS}): ${errorLine(room, err)}`);
    if (n < TIMER_FAILS) {
      setTimeout(() => guarded(room, kind, who, () => {
        const done = retry(game);
        resume(room);
        return done;
      }, retry, true), TIMER_RETRY_MS);
      return;
    }
    closeFailing(room).catch((e) => console.error(`table ${room.code}: could not close cleanly: ${errorLine(room, e)}`));
  };
  try {
    fault(`timer-${room.code}-${kind}`);
    const done = fn();
    if (done instanceof Promise) done.then(worked, failed);
    else worked();
  } catch (err) {
    failed(err);
  }
}

// An error in one line for the log: its name, its message up to anything that could be quoted table data, and where it was
// thrown. Seat secrets are masked, so no secret, hand or game is ever logged.
function errorLine(room, err) {
  if (!(err instanceof Error)) return "not an Error";
  let text = `${err.name}: ${String(err.message).split(/[\n{[]/)[0].slice(0, 200)}`;
  for (const seat of room.seats) if (seat?.secret) text = text.replaceAll(seat.secret, "***");
  const at = String(err.stack).match(/\n\s+at (?:(\S+) \()?\S*?([^/\\\s]+:\d+):\d+\)?/);
  return at ? `${text} (at ${at[1] ? `${at[1]}, ` : ""}${at[2]})` : text;
}

// After a failed timer: the bots play on and every seat gets the state and its turn window again. As in takeOver, nothing
// runs with nobody connected; a rejoin does it.
function resume(room) {
  if (!room.game || room.closed || !room.seats.some((s) => s.ws)) return;
  const seen = room.game.log;
  runBots(room);
  for (const line of newLog(seen, room.game.log)) say(room, line);
  pushState(room);
}
// The built client (npm run build). DIST lets a proof point the host at a small temp folder.
const DIST = path.resolve(process.env.DIST ?? fileURLToPath(new URL("../dist/", import.meta.url)));
// One address carries the page, the socket and the avatars, so a single tunnel reaches all three.
const serveStatic = openStatic(DIST);
// EMOTES_DIR swaps the sticker folder for a proof (scripts/fixtures/stickers). It must be an existing folder, is read only by
// loadEmotes (same name rules, nothing else is served from it), and holds at most the tray's 24 stickers.
const EMOTES_DIR = process.env.EMOTES_DIR
  ? path.resolve(process.env.EMOTES_DIR)
  : fileURLToPath(new URL("../src/assets/emotes/", import.meta.url));
if (process.env.EMOTES_DIR && !statSync(EMOTES_DIR, { throwIfNoEntry: false })?.isDirectory()) {
  console.error(`EMOTES_DIR ${EMOTES_DIR} is not a folder`);
  process.exit(1);
}
const EMOTES = loadEmotes(EMOTES_DIR);
if (EMOTES.size > 24) {
  console.error(`EMOTES_DIR ${EMOTES_DIR} has ${EMOTES.size} stickers, at most 24`);
  process.exit(1);
}

function code() {
  return drawTableCode(ALPHABET, randomInt, (out) => rooms.has(out));
}

// Every frame to a client goes out here. terminate() fires "close" later, so leave() runs as for any other drop.
function ship(ws, raw, pack = false) {
  const packed = pack && ws.packs;
  ws.send(raw, { compress: packed });
  metrics.counters.messagesOut++;
  if (packed) countUnread(ws, raw.length);
  if (ws.bufferedAmount > SEND_BACKLOG_MAX || ws.shipped - ws.read > SEND_BACKLOG_MAX) ws.terminate();
}

// Packed states are so small that the system's own buffers hide a client that stopped reading from `bufferedAmount` for a
// long time. So the plain size of what was packed is counted too: a ping carries the count, and its pong says it was read.
function countUnread(ws, bytes) {
  ws.shipped += bytes;
  if (ws.shipped - ws.asked < SEND_BACKLOG_MAX / 4) return;
  ws.asked = ws.shipped;
  ws.ping(String(ws.asked));
}

function heardPong(ws, data) {
  ws.alive = true;
  const n = Number(String(data));
  if (n > ws.read && n <= ws.asked) ws.read = n;
}

function send(ws, msg) {
  if (ws && msg.type === "error") ws.refused = true;
  if (ws && ws.readyState === ws.OPEN) ship(ws, JSON.stringify(msg), msg.type === "state");
}

function broadcast(room, msg) {
  const raw = JSON.stringify(msg);
  for (const seat of room.seats) if (seat.ws && seat.ws.readyState === seat.ws.OPEN) ship(seat.ws, raw);
  for (const ws of room.watchers) if (ws.readyState === ws.OPEN) ship(ws, raw);
}

function say(room, text) {
  broadcast(room, { type: "log", text });
}

// The engine keeps only the last 200 log lines (rules.ts `log`), so once the log is full its length never grows and
// `after.slice(before.length)` is empty (#319: the winner line never reached a seat). The new lines are what follows
// the longest tail of the old log that the new one still starts with.
function newLog(before, after) {
  for (let k = Math.min(before.length, after.length); k > 0; k--) {
    if (before.slice(-k).every((line, i) => line === after[i])) return after.slice(k);
  }
  return after;
}

function seatsOf(room) {
  return room.seats.map((s) => ({
    id: s.id,
    name: s.name,
    color: s.color,
    avatarId: s.avatarId,
    ready: s.ready,
    host: s.id === room.host,
    away: !s.bot && !s.ws,
    bot: Boolean(s.bot),
    player: s.pid ?? null,
    // #1411: only a seat that said it wants another game; the screen gives the host and bots their tick itself.
    ...(s.again ? { again: true } : {}),
    needs: [...(s.needs?.kinds ?? [])],
    url: s.avatarId ? `/avatars/${s.avatarId}.jpg` : null,
    // A guest seat carries no profile field at all (#764).
    ...(s.profileId ? { profile: seatProfile(profiles, s.profileId) } : {}),
  }));
}

// The frozen roster of one game (#764, profiles.md "Exactly-once recording"): a fresh game UUID, the start time and, per
// starting player, its seat, bound profile, starting name and colour and human/bot class, in game player order. Set at start
// and at each rematch, and saved with the room; durable result recording reads this, never the live seats. Nothing is counted.
const ROSTER_V = 1;
const COUNT_POLICY = 1;
// `order` is the starting seats, each with its new game pid. The roster is written durably before the game is put in place.
function freezeRoster(order) {
  const players = order.map((s) => ({ pid: s.pid, seat: s.id, profileId: (!s.bot && s.profileId) || null, name: s.name, color: s.color, kind: s.bot ? "bot" : "human" }));
  // Guests count as humans toward eligibility; a game needs two humans at its start to count.
  return { v: ROSTER_V, gameId: randomUUID(), startedAt: Date.now(), policy: COUNT_POLICY, eligible: players.filter((p) => p.kind === "human").length >= 2, players };
}

// The frozen outcome of a finished tracked game (#889, profiles.md "Exactly-once recording"), computed once at the win and
// never rebuilt from live seats: the roster's rows with the rules engine's winner and final points, and whether the bot
// played an originally human seat at any point (`assisted`, from takeover).
function freezeOutcome(game, roster, assisted, endedAt) {
  return {
    v: OUTCOME_V,
    gameId: roster.gameId,
    startedAt: roster.startedAt,
    endedAt: Math.max(endedAt, roster.startedAt),
    policy: roster.policy,
    eligible: roster.eligible,
    victoryTarget: game.victoryTarget ?? 10,
    winner: game.winner,
    players: roster.players.map((p) => ({ pid: p.pid, seat: p.seat, profileId: p.profileId, name: p.name, color: p.color, kind: p.kind, points: totalVP(game, p.pid), won: p.pid === game.winner, assisted: assisted.includes(p.pid) })),
  };
}

// What a table sees of a finished game's profile result (#767, profiles.md "Profile and Wins surfaces"), keyed by game player
// id for each starting seat that was bound to a profile. An untracked game (legacy, invalid or not eligible) says so. A tracked
// one gives each profile's committed win total once the profile store holds this game's receipt, and null while it is saving.
// Read from the store, never counted here, so a repeated push cannot add a win. No profiled seat, no field. A deleted
// profile (#891) is left out, so its row ends as "Not tracked", never "Saving record…" for good.
function resultOf(room) {
  if (room.game?.phase !== "over" || !room.roster) return undefined;
  const rows = room.roster.players.filter((p) => p.profileId);
  if (!rows.length) return undefined;
  const tracked = room.roster.eligible && room.outcome?.gameId === room.roster.gameId;
  const recorded = tracked && Boolean(profiles.receipt(room.roster.gameId));
  const wins = {};
  for (const p of rows) {
    if (profiles.tombstoned(p.profileId)) continue;
    const n = recorded ? profiles.committedWins(p.profileId) : null;
    if (!recorded || n !== null) wins[p.pid] = n;
  }
  return { tracked, wins };
}

// A saved outcome that is not this roster's is dropped; the load freezes a fresh one from the terminal snapshot instead.
function loadOutcome(o, roster) {
  return o && roster && validOutcome(o) && o.gameId === roster.gameId ? o : null;
}

// A finished tracked game whose final room and pending outcome are not yet both durable: no terminal state goes out (#889).
function unsettled(room) {
  return room.game?.phase === "over" && Boolean(room.roster) && room.settled !== room.roster.gameId;
}

// A saved roster that does not match its game is dropped, leaving that game untracked; a legacy room has none (#764).
// Its rows are in starting order and the roll-off reorders the game's players, so a row matches by player id, once each (#1650).
function loadRoster(r, game) {
  if (!game || r === undefined || r === null) return null;
  const pids = new Set(game.players.map((p) => p.id));
  const row = (p) => p && typeof p === "object" && pids.delete(p.pid) && typeof p.seat === "string" && (p.profileId === null || (typeof p.profileId === "string" && UUID.test(p.profileId))) && typeof p.name === "string" && typeof p.color === "string" && (p.kind === "human" || p.kind === "bot");
  const ok = typeof r === "object" && r.v === ROSTER_V && typeof r.gameId === "string" && UUID.test(r.gameId) && isTime(r.startedAt) && Number.isSafeInteger(r.policy) && typeof r.eligible === "boolean" && Array.isArray(r.players) && r.players.length === game.players.length && r.players.every(row);
  const ids = ok ? r.players.map((p) => p.profileId).filter(Boolean) : [];
  if (ok && new Set(ids).size === ids.length) return r;
  console.error("bad roster in room file; this game is not tracked");
  return null;
}

// The profile ids a table socket can see: the bound seats of its current room and that game's frozen roster.
function visibleProfiles(room) {
  return new Set([...room.seats.map((s) => s.profileId), ...(room.roster?.players ?? []).map((p) => p.profileId)].filter(Boolean));
}

function seatsMsg(room) {
  return { type: "seats", code: room.code, seats: seatsOf(room), watching: room.watchers.size, victoryTarget: room.victoryTarget ?? room.game?.victoryTarget ?? 10, wayfarerMode: room.wayfarerMode ?? room.game?.wayfarerMode ?? "on", numberTokens: tokensOf(room), ...expandedTag(room), ...fogTag(room), ...(room.choose ? { choose: room.choose } : {}) };
}

// A room's variant (#1611; six-players.md, "Lobby and network limits"): fixed when the table opens, before the first seat
// and its colour. An expanded room seats five or six on the six-colour palette; a classic one keeps three or four and the
// classic palette exactly. Only the rematch prompt may change it (accepted decision 7). Classic rooms carry no field at
// all, on the wire or on disk, so they stay byte for byte as before.
const expandedRoom = (room) => room.variant === "expanded";
const expandedTag = (room) => (expandedRoom(room) ? { variant: "expanded" } : {});
// #1156: how the table lays its number tokens, fixed when the table opens: the official spiral (the default) or Random.
// Anything else reads as Random: a room saved before the setting had its board dealt at random, so it stays Random.
const NUMBERS_FIXED = "The host chooses the number tokens in the lobby.";
const NUMBER_TOKENS = ["official", "random"];
const tokensOf = (room) => (room.numberTokens === "official" ? "official" : "random");
// #2120: fog of war (Option A) is fixed when the table opens. Off tables carry no field, on the wire or on disk.
const fogTag = (room) => (fogOn(room) ? { fog: "on" } : {});
const paletteOf = (room) => (expandedRoom(room) ? EXPANDED_COLORS : PLAYER_COLORS);
const seatRange = (room) => (expandedRoom(room) ? [5, 6] : [3, 4]);
// Clients that can show the expanded island say so in every hello (`caps`). Raising PROTO would not do: older protocol
// versions are still let in. A client without it is refused at every way into an expanded room, before anything of the
// room reaches it, and a held seat stays held.
const UPDATE = "Update Emberisle to join this table.";
const canExpand = (msg) => Array.isArray(msg.caps) && msg.caps.includes("expanded");
// A page without `fog` cannot draw a veiled hex (#2120): it is refused at a fog table the same way.
const canFog = (msg) => Array.isArray(msg.caps) && msg.caps.includes("fog");
function refusesClient(ws, room, msg) {
  if ((!expandedRoom(room) || canExpand(msg)) && (!fogOn(room) || canFog(msg))) return false;
  send(ws, { type: "error", update: true, message: UPDATE });
  return true;
}

function publish(room) {
  if (room.game) extensions(room).sync();
  broadcast(room, seatsMsg(room));
  save(room);
}

// A watcher came or went: the count goes out, nothing is saved (a watcher is never on disk), and the log line is coalesced.
function watchersChanged(room, text) {
  const now = Date.now();
  if (!(now - (room.watchSaid ?? 0) < WATCH_LOG_MS)) {
    room.watchSaid = now;
    say(room, text);
  }
  broadcast(room, seatsMsg(room));
}

// Sockets, timers and the open trade offer stay in memory; everything else goes to disk.
function save(room) {
  if (!rooms.has(room.code)) return;
  room.dirty = true;
  if (!room.saveTimer && !room.saving) scheduleFlush(room);
}

// The next write goes out SAVE_MS after the last one began, or right after the current step if that has already passed (#3050).
// After a failed write it waits out `retryMs` instead (#3059); a change made meanwhile goes with that try.
function scheduleFlush(room) {
  const now = performance.now();
  room.wroteAt ??= now;
  room.saveTimer = roomTimer(room, "save", null, () => flush(room), Math.max(0, room.wroteAt + Math.max(SAVE_MS, room.unsaved?.retryMs ?? 0) - now));
}

// A write of this table failed (#3059). The log gets one line when that starts and one every SAVE_LOG_MS while it lasts, with
// the table and the error code only. A table that fails, works and fails again inside SAVE_LOG_MS adds no line of its own.
function saveFailed(room, err) {
  const now = performance.now();
  const bad = (room.unsaved ??= { tries: 0, retryMs: 0, said: false });
  bad.tries++;
  bad.retryMs = Math.min(bad.retryMs * 2 || Math.max(SAVE_MS, 1), SAVE_RETRY_MAX_MS);
  room.wroteAt = now; // the wait starts now, not when the failed write began
  if (now - (room.saveSaidAt ?? -Infinity) < SAVE_LOG_MS) return;
  room.saveSaidAt = now;
  bad.said = true;
  const code = err?.code ?? err?.name ?? "unknown error";
  console.error(bad.tries === 1 ? `save failed: table ${room.code} (${code}); trying again until it works` : `save failed: table ${room.code} still not saved after ${bad.tries} tries (${code})`);
}

function saveWorked(room) {
  if (room.unsaved?.said) console.log(`save works again: table ${room.code}, after ${room.unsaved.tries} failed tries`);
  room.unsaved = null;
}

// `over` replaces fields for a room about to be: start and rematch write their new game before putting it in place (#889).
function snapshot(room, over = {}) {
  room = { ...room, ...over };
  return JSON.stringify({
    code: room.code,
    visibility: room.visibility ?? "private",
    host: room.host,
    next: room.next,
    botDeclined: room.botDeclined ?? {},
    recoveryPids: [...new Set(room.recoveryPids ?? [])].slice(-recoveryCap(room.game)),
    chat: room.chat,
    chatSeq: room.chatSeq,
    game: room.game,
    victoryTarget: room.victoryTarget ?? room.game?.victoryTarget ?? 10,
    wayfarerMode: room.wayfarerMode ?? room.game?.wayfarerMode ?? "on",
    // A room from before the setting has none and stays as it was saved: no field reads as Random.
    ...(room.numberTokens ? { numberTokens: tokensOf(room) } : {}),
    ...expandedTag(room),
    // #2124: the table's one shared set of revealed hexes, saved with the room. The full map is in `game`, which never leaves the host whole.
    ...(fogOn(room) ? { fog: "on", revealedHexIds: room.revealedHexIds ?? [] } : {}),
    seats: room.seats.map(({ id, name, color, ready, pid, secret, bot, turnDeadline, turnStartedAt, needs, extension, profileId }) => ({ id, name, color, ready, pid, secret, ...(bot ? { bot: true } : {}), ...(needs ? { needs } : {}), turnDeadline: turnDeadline ?? null, turnStartedAt: turnStartedAt ?? null, extension, ...(profileId ? { profileId } : {}) })),
    // Optional versioned metadata (#764): no ROOM_SHAPE bump, so a legacy room loads with no roster and is not tracked.
    roster: room.roster ?? null,
    // The frozen outcome once the game is over, and the pids the bot played for (#889). Optional, like the roster.
    outcome: room.outcome ?? null,
    assisted: room.assisted ?? [],
    shape: ROOM_SHAPE,
    savedAt: Date.now(),
  });
}

// One write at a time per room: changes that land mid-write set `dirty` again and the next write follows.
// Write then rename, so a crash mid-write never leaves half a room behind.
// `room.saving` is the write in flight, if any; commitRoom shares it, so the two never race on one room file. It is cleared as
// soon as it settles: a caller that waits in `while (room.saving) await room.saving` spins on a settled promise and stops the
// whole host (#3143). So a write's own cleanup is part of the promise.
async function flush(room) {
  room.saveTimer = null;
  // A durable commit is in flight: it reschedules this write when it is done.
  if (!room.dirty || !rooms.has(room.code) || room.saving) return;
  room.dirty = false;
  const file = path.join(ROOMS, `${room.code}.json`);
  const tmp = `${file}.tmp`;
  const began = (room.wroteAt = performance.now());
  const run = (async () => {
    try {
      const json = snapshot(room);
      await mkdir(ROOMS, { recursive: true });
      await writeFile(tmp, json);
      await rename(tmp, file);
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  })();
  room.saving = run;
  try {
    await run;
    metrics.save.add(performance.now() - began);
    saveWorked(room);
  } catch (err) {
    room.dirty = true;
    metrics.counters.saveFailures++;
    if (!room.dropped) saveFailed(room, err);
  }
  room.saving = null;
  // The table closed while the write was in flight: the rename may have landed after unsave(), so remove it again.
  if (room.dropped) unsave(room);
  else if (room.dirty) scheduleFlush(room);
}

// The awaited, durable room write (#889): it waits out the write in flight, then writes the snapshot with a file sync,
// rename and directory sync, and resolves only once that is on disk. `save(room)` is never such an acknowledgment.
// With `over`, it writes the room as it is about to be (a new game) without touching the live room's pending changes.
async function commitRoom(room, label, over) {
  while (room.saving) await room.saving.catch(() => {});
  if (!over) {
    clearTimeout(room.saveTimer);
    room.saveTimer = null;
    room.dirty = false;
  }
  const began = (room.wroteAt = performance.now());
  const run = (async () => {
    fault(`${label}-before`);
    await writeDurable(ROOMS, `${room.code}.json`, snapshot(room, over));
    fault(`${label}-after`);
  })();
  room.saving = run;
  try {
    await run;
    metrics.save.add(performance.now() - began);
    saveWorked(room);
  } catch (err) {
    metrics.counters.saveFailures++;
    // A new game that could not be written is refused and its caller logs that; the table itself has no change to retry.
    if (over) room.wroteAt = performance.now();
    else {
      room.dirty = true;
      if (!room.dropped) saveFailed(room, err);
    }
    throw err;
  } finally {
    room.saving = null;
    if (room.dropped) unsave(room);
    else if (room.dirty && !room.saveTimer) scheduleFlush(room);
  }
}

// Synchronous, for the end of the process: every room with a change not yet on disk (or a write in flight) is written now.
// A room that cannot be written, or whose temp file cannot be removed either, never keeps the others from being saved (#3059).
function flushAll() {
  for (const room of rooms.values()) {
    if (!room.dirty && !room.saving) continue;
    clearTimeout(room.saveTimer);
    room.saveTimer = null;
    room.dirty = false;
    const file = path.join(ROOMS, `${room.code}.json`);
    const tmp = `${file}.tmp`;
    try {
      mkdirSync(ROOMS, { recursive: true });
      writeFileSync(tmp, snapshot(room));
      renameSync(tmp, file);
    } catch (err) {
      console.error(`save failed: table ${room.code} (${err?.code ?? err?.name ?? "unknown error"}); its newest changes are lost, the host is stopping`);
      try {
        rmSync(tmp, { force: true });
      } catch {}
    }
  }
}
process.on("exit", flushAll);
for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143]]) process.on(sig, () => process.exit(code));

function unsave(room) {
  room.dropped = true;
  clearTimeout(room.saveTimer);
  room.saveTimer = null;
  rmSync(path.join(ROOMS, `${room.code}.json`), { force: true });
  rmSync(path.join(ROOMS, `${room.code}.json.tmp`), { force: true });
}

// The saved roster of a parsed room file, or null; a file too broken to check is null here and is judged below as before.
function savedRoster(saved) {
  try {
    return saved?.game && Array.isArray(saved.game.players) ? loadRoster(saved.roster, saved.game) : null;
  } catch {
    return null;
  }
}

// A recovery pid is a game seat the bot took over, so a room keeps at most one per player: four at a classic table (#1610).
function recoveryCap(game) {
  return Math.max(4, Array.isArray(game?.players) ? game.players.length : 0);
}

const count = (n) => Number.isSafeInteger(n) && n >= 0;
const PAIRED = ["primary", "role", "activation"];
const FORTUNES = ["knight", "road", "plenty", "monopoly", "vp"];
const CLASSIC_COORDS = hexesInRadius(2);
// A game with none of these was never a game.
const GAME_PARTS = ["players", "vertices", "edges", "seq", "phase"];
const PHASES = ["rollOff", "setupSettle", "setupRoad", "roll", "discard", "robber", "main", "over"];

// What every saved game holds, classic or expanded (#3055): each check says what is damaged, or null. The first host that
// wrote a room this one still reads (shape 2, 2026-10-03) already saved all of it. Fields that came later are never asked
// for here: a good save may lack them.
function playersProblem(g) {
  if (!Array.isArray(g.players) || !g.players.every((p) => p && typeof p.id === "string" && (p.kind === "human" || p.kind === "bot") && p.hidden && p.boughtThisTurn)) return "bad players";
  const ids = g.players.map((p) => p.id);
  return new Set(ids).size !== ids.length || !ids.includes(g.current) ? "bad players" : null;
}

function islandProblem(g, coords, name) {
  const hexes = Array.isArray(g.hexes) ? g.hexes : [];
  const ids = new Set(hexes.map((h) => h?.id));
  if (hexes.length !== coords.length || !coords.every((c) => ids.has(`${c.q},${c.r}`))) return `not the ${name} island`;
  return Array.isArray(g.vertices) && Array.isArray(g.edges) ? null : "bad board";
}

function inventoryProblem(g) {
  if (!RESOURCES.every((r) => count(g.bank?.[r])) || !Array.isArray(g.deck) || !g.deck.every((k) => FORTUNES.includes(k))) return "bad inventory";
  if (!g.players.every((p) => FORTUNES.every((k) => count(p.hidden[k]) && count(p.boughtThisTurn[k])))) return "bad fortunes";
  if (!g.players.every((p) => RESOURCES.every((r) => count(p.resources?.[r])))) return "bad hands";
  if (!g.discardNeeded || typeof g.discardNeeded !== "object") return "bad discards";
  return Array.isArray(g.log) ? null : "bad log";
}

// Why a saved game cannot be read as its room shape says, or null (#1610). A shape-2 game is classic: absent `variant`
// means classic, as in every game saved before #1604. A classic game has no variant, no paired-turn fields and at most four
// players; a variant is never inferred from the seat count. An expanded game carries the one variant this host knows, its
// 30-hex island, five or six players, and a paired-turn state that names its own actor.
function gameProblem(g, shape) {
  if (g === null) return null;
  if (!g || typeof g !== "object") return "no game";
  const missing = GAME_PARTS.find((k) => !(k in g));
  if (missing) return `a game without ${missing}`;
  if (!PHASES.includes(g.phase)) return "bad phase";
  if (!Array.isArray(g.players)) return "bad players";
  if (g.variant === undefined) {
    if (PAIRED.some((k) => k in g)) return "paired-turn fields in a classic game";
    if (g.players.length > 4) return `${g.players.length} players in a classic game`;
    return playersProblem(g) ?? islandProblem(g, CLASSIC_COORDS, "classic") ?? inventoryProblem(g);
  }
  if (shape === LEGACY_SHAPE) return "a variant in a shape-2 room";
  const players = playersProblem(g);
  if (players) return players;
  const ids = g.players.map((p) => p.id);
  const v = g.variant;
  if (v?.kind !== "expanded" || v.version !== 1 || v.turns?.rule !== "paired" || v.turns.version !== 1) return `unknown variant ${JSON.stringify(v)}`;
  if (ids.length < 5 || ids.length > 6) return `${ids.length} players in an expanded game`;
  const island = islandProblem(g, EXPANDED_COORDS, "expanded");
  if (island) return island;
  const hexes = new Map(g.hexes.map((h) => [h?.id, h]));
  if (!Array.isArray(v.wastes) || v.wastes.length !== 2 || !v.wastes.every((id) => hexes.get(id)?.terrain === "waste")) return "bad wastes";
  if (v.spiral !== undefined && (!hexes.has(v.spiral?.start) || (v.spiral.direction !== 1 && v.spiral.direction !== -1))) return "bad spiral";
  const inventory = inventoryProblem(g);
  if (inventory) return inventory;
  if (g.role === undefined) {
    // Setup: the paired turns start when it ends.
    if (g.primary !== undefined || g.activation !== undefined || !["rollOff", "setupSettle", "setupRoad"].includes(g.phase)) return "no turn role after setup";
    return null;
  }
  const at = ids.indexOf(g.primary);
  if (at < 0 || !Number.isSafeInteger(g.activation) || g.activation < 1) return "bad paired turn";
  const actor = g.role === "primary" ? g.primary : g.role === "partner" ? ids[(at + 3) % ids.length] : null;
  if (g.current !== actor) return `bad paired turn: ${g.current} acts as ${g.role}`;
  return null;
}

// A person's seat in a started game plays one of its players, or its owner would come back to a board with no hand (#3055).
// A null seat is judged below, and the message names the seat only, because the seat holds its secret.
function seatProblem(saved) {
  if (!saved.game) return null;
  const at = saved.seats.findIndex((s) => s && !s.bot && !saved.game.players.some((p) => p.id === s.pid));
  return at < 0 ? null : `seat ${at} plays nobody in the game`;
}

// Why a saved room's variant (#1611) cannot be read, or null. A room saved without one is classic, unless its game is an
// expanded one: a room file from before #1611 (piece 7's proofs write such rooms) takes its game's own variant. Only a
// shape-3 room may say expanded, and its game, once dealt, must be the same variant.
function variantProblem(saved) {
  const v = saved.variant;
  if (v === undefined) return null;
  if (v !== "expanded" && v !== "classic") return `unknown room variant ${JSON.stringify(v)}`;
  if (v === "expanded" && saved.shape === LEGACY_SHAPE) return "an expanded room in a shape-2 file";
  if (saved.game && Boolean(saved.game.variant) !== (v === "expanded")) return `a ${v} room holding a ${saved.game.variant ? "expanded" : "classic"} game`;
  return null;
}

// A room file this host must not read as it stands: set aside for recovery by hand, never deleted (#1610), and never
// overwritten by a later room with the same code.
function keepAside(file, name, why) {
  // #1654: the first free name, <code>.json.unsupported, then .1, .2 and so on, so a file set aside never lands on one kept
  // before (a timestamp could repeat within a millisecond).
  let kept = `${file}.unsupported`;
  for (let n = 1; existsSync(kept); n++) kept = `${file}.${n}.unsupported`;
  // A rename that fails (a read-only disk) must not stop the host from starting: the file stays where it is. load() has already
  // parsed it and skips it for this boot; the next boot reads and refuses it again.
  try {
    renameSync(file, kept);
    console.error(`unsupported room file: ${name} (${why}); kept as ${path.basename(kept)}`);
  } catch (e) {
    console.error(`unsupported room file: ${name} (${why}); left in place, could not set it aside: ${e.message}`);
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

// Remove orphan temp files left by an earlier process before reconciliation, redaction or listening (#1474).
// The room backups are swept too: a host killed inside redactBackups() leaves one that can name a deleted profile (#3061).
function sweepOrphans() {
  if (profiles.reason === "locked") return;
  let swept = 0;
  for (const dir of [ROOMS, RESULTS, PROFILES, ...backupFolders(ROOMS)]) {
    let list;
    try {
      list = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of list) {
      if (!name.endsWith(".tmp")) continue;
      const m = name.match(/\.(\d+)\.[0-9a-zA-Z]+\.tmp$/);
      if (m) {
        const pid = Number(m[1]);
        if (pid !== process.pid && alive(pid)) {
          console.log(`storage: kept orphan ${name} (pid ${pid} is alive)`);
          continue;
        }
      }
      try {
        rmSync(path.join(dir, name), { force: true });
        swept++;
      } catch (err) {
        console.error(`cannot remove orphan ${name}: ${err.message}`);
      }
    }
  }
  if (swept) console.log(`storage: swept ${swept} orphan temp file(s)`);
}

// Rebuild every saved room. Nobody is connected yet, so each seat is held as if it had just dropped.
// Startup reconciliation (#889) comes first for each file, before expiry, any shape check, play or listen: a terminal room
// whose pending outcome never reached disk gets one now, frozen from that snapshot, and a nonterminal room for a game that
// already finished is fenced from play and kept aside for repair. A failed repair write stops the host before it listens.
async function load() {
  sweepOrphans();
  let names;
  try {
    names = readdirSync(ROOMS);
  } catch {
    names = [];
  }
  let repaired = 0;
  let fenced = 0;
  // Profile deletion (#891) left these for the host: before anything is recorded or served, each pending outcome naming a
  // deleted profile is rewritten without it, one durable file at a time. An interrupted pass resumes on the next start.
  const gone = profiles.tombstoned;
  if (!profiles.ready) console.error(`profiles: store unavailable (${profiles.reason}); pending outcomes and saved rooms keep any deleted profile until a start with the store available redacts them`);
  let redacted = 0;
  // Files kept only for repair by hand (#1393) are redacted too. A fenced room keeps its suffix, so it never plays again, and
  // an unreadable pending outcome keeps its name, so it still fences its game.
  for (const [dir, name] of [...journal.unreadable().map((id) => [journal.dir, `${id}.json`]), ...names.filter((n) => n.endsWith(".json.fenced") || n.endsWith(".unsupported")).map((n) => [ROOMS, n])]) {
    let text;
    try {
      text = readFileSync(path.join(dir, name), "utf8");
    } catch (err) {
      console.error(`profiles: cannot read ${name} to redact deleted profiles (${err.message})`);
      continue;
    }
    const clean = redactText(text, gone);
    if (clean === null) continue;
    fault("redact-before");
    await writeDurable(dir, name, clean);
    redacted++;
    console.log(`profiles: redacted a deleted profile from ${name}, kept for repair`);
    fault("redact-after");
  }
  for (const o of journal.pending()) {
    const clean = redactOutcome(o, gone);
    if (!clean) continue;
    fault("redact-before");
    await journal.replace(clean);
    redacted++;
    console.log(`profiles: redacted a deleted profile from the pending outcome of game ${o.gameId}`);
    fault("redact-after");
  }
  for (const name of names.filter((n) => n.endsWith(".json"))) {
    const file = path.join(ROOMS, name);
    let saved;
    try {
      saved = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      console.error("unreadable room file:", name);
      continue;
    }
    let roster = savedRoster(saved);
    if (roster && saved.game.phase === "over") {
      // An outcome that cannot be frozen or does not validate leaves the game untracked; only a failed write stops startup.
      try {
        saved.outcome = loadOutcome(saved.outcome, roster) ?? freezeOutcome(saved.game, roster, Array.isArray(saved.assisted) ? saved.assisted : [], Number.isSafeInteger(saved.savedAt) ? saved.savedAt : Date.now());
        if (!validOutcome(saved.outcome)) throw new Error("bad outcome");
      } catch (err) {
        console.error(`results: room ${name} holds a finished game whose outcome is not valid (${err.message}); this game is not tracked`);
        saved.roster = null;
        saved.outcome = null;
        roster = null;
      }
    }
    // A saved room is a stale roster to the deletion tombstones (#891): its frozen rows and outcome lose a deleted profile,
    // fingerprinted first, and its seat drops the binding but keeps playing. The file is rewritten before it is used.
    const outcome = roster && saved.outcome ? redactOutcome(saved.outcome, gone) : null;
    if (outcome) saved.outcome = outcome;
    let changed = Boolean(outcome);
    if (roster && redactRows(roster.players, gone)) changed = true;
    for (const s of Array.isArray(saved?.seats) ? saved.seats : []) {
      if (typeof s?.profileId !== "string" || !gone(s.profileId)) continue;
      delete s.profileId;
      changed = true;
    }
    if (changed) {
      fault("redact-before");
      await writeDurable(ROOMS, name, JSON.stringify(saved));
      redacted++;
      console.log(`profiles: redacted a deleted profile from room ${name}`);
      fault("redact-after");
    }
    if (roster && saved.game.phase === "over") {
      // A recorded game (#890) is not journalled again; a room whose outcome is not the recorded one is reported, not counted.
      const receipt = profiles.receipt(roster.gameId);
      if (receipt) {
        if (receipt.fingerprint !== fingerprint(saved.outcome)) console.error(`results: room ${name} holds game ${roster.gameId} with an outcome that differs from its recorded receipt; the receipt stands`);
      } else if (!journal.ready(roster.gameId)) {
        await journal.put(saved.outcome);
        repaired++;
        console.log(`results: repaired the pending outcome of game ${roster.gameId} from room ${name}`);
      }
    } else if (roster && (journal.has(roster.gameId) || profiles.receipt(roster.gameId))) {
      console.error(`results: room ${name} holds game ${roster.gameId} at ${saved.game.phase}, but that game already finished; fenced from play and kept as ${name}.fenced`);
      renameSync(file, `${file}.fenced`);
      fenced++;
      continue;
    }
    // A newer host wrote this: kept for it, whatever its age or fields (#1610).
    if (typeof saved?.shape === "number" && saved.shape > ROOM_SHAPE) {
      keepAside(file, name, `shape ${saved.shape}, this host reads ${LEGACY_SHAPE} to ${ROOM_SHAPE}`);
      continue;
    }
    if (typeof saved?.code !== "string" || !Array.isArray(saved.seats) || !(Date.now() - saved.savedAt < ROOM_TTL) || saved.seats.length === 0) {
      rmSync(file, { force: true });
      continue;
    }
    if (saved.shape !== ROOM_SHAPE && saved.shape !== LEGACY_SHAPE) {
      console.error(`stale room file: ${name} (shape ${saved.shape}, want ${LEGACY_SHAPE})`);
      rmSync(file, { force: true });
      continue;
    }
    const g = saved.game;
    // Only an object with no part of a game in it is dropped; a game that lost some of its parts is kept aside below (#3055).
    if (g && typeof g === "object" && !GAME_PARTS.some((k) => k in g)) {
      console.error(`bad game in room file: ${name}`);
      rmSync(file, { force: true });
      continue;
    }
    const problem = gameProblem(g, saved.shape) ?? variantProblem(saved) ?? seatProblem(saved);
    if (problem) {
      keepAside(file, name, problem);
      continue;
    }
    // A file that parses but does not rebuild (a null seat, say) is skipped like one that does not parse.
    let room;
    try {
      // A lobby bot seat is a full practice bot, not a held human seat, so it is never a recovery pid.
      const seatPids = new Set(saved.seats.filter((seat) => !seat?.bot).map((seat) => seat?.pid).filter((pid) => typeof pid === "string"));
      const legacyRecovery = (saved.game?.players ?? []).filter((p) => p.kind === "bot" && seatPids.has(p.id)).map((p) => p.id);
      room = {
        ...saved,
        offer: null,
        offerTimer: null,
        botDeclined: saved.botDeclined ?? {},
        visibility: saved.visibility === "open" ? "open" : "private",
        wayfarerMode: saved.wayfarerMode === "off" ? "off" : "on",
        numberTokens: NUMBER_TOKENS.includes(saved.numberTokens) ? saved.numberTokens : undefined,
        // A room saved before fog of war has no field and plays Off.
        fog: saved.fog === "on" ? "on" : undefined,
        revealedHexIds: saved.fog === "on" ? revealedLoad(saved.revealedHexIds) : undefined,
        variant: saved.variant ?? (g?.variant ? "expanded" : "classic"),
        // Legacy hosted snapshots had no practice-bot seats, so a bot linked to a held seat means takeover.
        recoveryPids: [...new Set([...(Array.isArray(saved.recoveryPids) ? saved.recoveryPids : []), ...legacyRecovery])].slice(-recoveryCap(saved.game)),
        roster,
        assisted: Array.isArray(saved.assisted) ? saved.assisted.filter((pid) => typeof pid === "string") : [],
        seats: [],
        watchers: new Set(),
      };
      delete room.savedAt;
      // Reconciled above: a terminal tracked room loads with its frozen outcome already journalled, so it is settled.
      room.outcome = loadOutcome(saved.outcome, room.roster);
      room.settled = room.outcome && (journal.ready(room.outcome.gameId) || profiles.receipt(room.outcome.gameId)) ? room.outcome.gameId : null;
      for (const [i, s] of saved.seats.entries()) {
        // #1236: name the seat and the field only. The message is logged, and the seat holds its secret.
        if (typeof s?.id !== "string") throw new Error(`bad seat ${i}: id`);
        if (typeof s.secret !== "string") throw new Error(`bad seat ${i}: secret`);
        // Avatars live in memory only, so a restored seat has none.
        // G9: the saved window rides in `resume` until the seat is back and waited on; older files have none.
        const at = (n) => (Number.isFinite(n) ? n : null);
        // A saved window belongs to the saved turn (#1612, #1661), so a restart mid turn keeps its budget.
        room.seats.push({ ...s, needs: restoredNeed(s.needs), turnDeadline: null, turnStartedAt: at(s.turnStartedAt), resume: at(s.turnDeadline), turnKey: g && turnOf(g), avatarId: null, ws: null, bucket: { tokens: 5, at: Date.now() }, act: { tokens: ACT_CAP, at: Date.now() } });
      }
      // A profile binding must be a UUID on a human seat, once per room; anything else leaves that seat a guest (#764).
      const bound = new Set();
      for (const seat of room.seats) {
        // A redacted backup restored by hand (#2997) holds null: a guest seat, not a bad binding.
        if (seat.profileId === null) delete seat.profileId;
        if (seat.profileId === undefined) continue;
        if (typeof seat.profileId !== "string" || !UUID.test(seat.profileId) || seat.bot || bound.has(seat.profileId)) {
          console.error(`bad profile binding in room file: ${name}`);
          delete seat.profileId;
        } else bound.add(seat.profileId);
      }
    } catch (err) {
      console.error("unreadable room file:", name, err.message);
      continue;
    }
    // Every seat comes back held, and a held seat is not ready (#280).
    if (!room.game) for (const seat of room.seats) seat.ready = Boolean(seat.bot);
    for (const seat of room.seats) if (!seat.bot) hold(room, seat);
    if (!room.seats.some((s) => !s.bot)) {
      rmSync(file, { force: true });
      continue;
    }
    // A validated shape-2 room is rewritten as shape 3 with nothing else changed, in one atomic write. If the write fails the
    // original file stays as it was, the room still plays, and its next save writes shape 3.
    if (saved.shape === LEGACY_SHAPE) {
      try {
        await writeDurable(ROOMS, name, JSON.stringify({ ...saved, shape: ROOM_SHAPE }));
        console.log(`migrated room file: ${name} (shape ${LEGACY_SHAPE} to ${ROOM_SHAPE}, classic)`);
      } catch (err) {
        console.error(`cannot migrate room file ${name}: ${err.message}`);
      }
    }
    room.wroteAt = -Infinity; // it is already on disk, so its first change is written at once (#3050)
    rooms.set(room.code, room);
  }
  if (rooms.size) console.log(`restored ${rooms.size} room(s): ${[...rooms.keys()].join(" ")}`);
  console.log(`results: ${journal.pending().length} pending outcome(s) kept for recording, ${repaired} repaired from rooms, ${fenced} room(s) fenced`);
  if (redacted) console.log(`profiles: deletion redaction finished in ${redacted} file(s)`);
}

function affords(player, cost) {
  return Object.entries(cost).every(([r, n]) => player.resources[r] >= n);
}

// What `you` may do right now. Empty lists mean hide the button (build bible 4.2).
export function legalFor(game, you) {
  const me = game.players.find((p) => p.id === you);
  const out = { outpost: [], path: [], stronghold: [], wayfarer: [], steal: {}, discard: 0, actions: [] };
  if (!me || game.phase === "over") return out;
  if (game.phase === "discard") {
    out.discard = game.discardNeeded[you] ?? 0;
    if (out.discard > 0) out.actions.push("discard");
    return out;
  }
  if (game.current !== you) return out;
  if (game.phase === "setupSettle") out.outpost = legalSettle(game, you, true);
  if (game.phase === "setupRoad") out.path = legalRoads(game, you, true);
  if (game.phase === "roll" || game.phase === "rollOff") out.actions.push("roll");
  if (game.phase === "robber") out.wayfarer = game.hexes.filter((h) => h.id !== game.robberHex).map((h) => h.id);
  if (game.phase === "main") {
    if (me.pathsLeft > 0 && affords(me, COST.path)) out.path = legalRoads(game, you, false);
    if (me.outpostsLeft > 0 && affords(me, COST.outpost)) out.outpost = legalSettle(game, you, false);
    if (me.strongholdsLeft > 0 && affords(me, COST.stronghold)) out.stronghold = legalCities(game, you);
    if (affords(me, COST.card) && game.deck.length > 0) out.actions.push("buy");
    out.actions.push("trade", "pass");
  }
  if ((game.phase === "roll" || game.phase === "main") && !game.playedCard) {
    for (const card of ["knight", "road", "plenty", "monopoly"]) {
      if (playable(me, card) > 0 && (card === "knight" || game.phase === "main")) out.actions.push(`play:${card}`);
    }
  }
  // Moving the wayfarer and playing a knight both need to know whom each hex can rob.
  if (game.phase === "robber" || out.actions.includes("play:knight")) {
    for (const h of game.hexes) {
      if (h.id === game.robberHex) continue;
      const targets = stealTargets(game, h.id, you);
      if (targets.length) out.steal[h.id] = targets;
    }
  }
  return out;
}

// #725 (docs/design/bot-event-feed.md): the public bot event feed. One bounded list per game, in memory only and never in the
// snapshot. A restored room has none until it is first used, so a host restart always gets a new `gameId`.
const feedOf = (room) => (room.feed ??= createFeed(randomBytes(16).toString("hex")));
// A `state` to a socket whose hello listed `feed` carries the events since that socket's last `state`, and moves its mark.
// Any other socket gets the message unchanged, byte for byte.
function withFeed(room, ws, caps, msg) {
  if (!caps?.includes("feed") || ws.readyState !== ws.OPEN) return msg;
  const feed = feedOf(room);
  msg.feed = feedEnvelope(feed, ws.feedMark, msg.game.seq);
  ws.feedMark = markAfter(feed, msg.game.seq);
  return msg;
}

// A player who leaves mid-game is played by the practice bot so the table never hangs.
function runBots(room) {
  for (let i = 0; i < 500 && room.game.phase !== "over"; i++) {
    const g = room.game;
    const waiting =
      g.phase === "discard"
        ? g.players.find((p) => p.kind === "bot" && (g.discardNeeded[p.id] ?? 0) > 0)
        : g.players.find((p) => p.kind === "bot" && p.id === g.current);
    if (!waiting) return;
    // A bot's own ask is open: its turn waits for the answers, and the offer's close plays on (botsOn).
    if (room.offer?.from === waiting.id) return;
    // Once per bot turn, before its other moves, the bot may ask the table (#363). A partner asks nobody (#1611): the
    // paired-turn choice is the classic one whenever the game has no partner activation.
    const recovery = (room.recoveryPids ?? []).includes(waiting.id);
    // Keyed by activation under paired turns (#1612): a seat's partner activation must not use up its own turn's ask.
    const asked = `${g.turn}:${waiting.id}${g.role ? `:${g.activation}` : ""}`;
    if (!recovery && g.phase === "main" && !room.offer && room.botAsked !== asked) {
      room.botAsked = asked;
      const ask = pairedTradeAsk(g, waiting.id, room.botDeclined?.[waiting.id]);
      if (ask) {
        openOffer(room, waiting.id, ask.give, ask.want);
        // The ask is the last thing in its slice and makes no commit: its seq is the game's.
        recordAsk(feedOf(room), g.seq, waiting.id, room.offer.tradeId, ask.give, ask.want);
        return;
      }
    }
    const action = recovery ? chooseRecoveryAction(g, waiting.id) : chooseBotAction(g, waiting.id);
    if (recovery && !action) return;
    const next = action && applyAction(g, waiting.id, action);
    if (!next || next.error) {
      if (recovery) return;
      const pass = applyAction(g, waiting.id, { type: "endTurn" });
      if (pass.error) return;
      room.game = logBotAction(g, pass.state, { type: "endTurn" }, waiting.id, room.seats.find((s) => s.pid === waiting.id)?.name ?? waiting.name.replace(/ \(bot\)$/i, ""));
    } else {
      const seatName = room.seats.find((s) => s.pid === waiting.id)?.name ?? waiting.name.replace(/ \(bot\)$/i, "");
      room.game = logBotAction(g, next.state, action, waiting.id, seatName);
      recordCommit(feedOf(room), g, room.game, action, waiting.id);
      recordRobbery(feedOf(room), g, room.game, action, waiting.id);
      wayfarerMoved(room, g);
    }
    if (advanceRoomNeeds(room, g, room.game, action?.type === "bankTrade")) publish(room);
  }
}

// The game waits on `pid` when legalFor gives it anything to do: the current seat in setup, roll, main or robber,
// and every seat that owes a discard. Any phase that waits on one seat (a roll-off, say) is covered the same way.
function waitedOn(game, pid) {
  const l = legalFor(game, pid);
  return l.actions.length > 0 || l.outpost.length > 0 || l.path.length > 0 || l.stronghold.length > 0 || l.wayfarer.length > 0;
}

function disarmTurn(seat) {
  clearTimeout(seat.turnTimer);
  seat.turnTimer = null;
  seat.turnDeadline = null;
}

// Every connected human seat the game waits on gets TURN_MS from the moment it became waited on. An accepted action
// from the seat disarms it first (play), so its window restarts, but never past TURN_TOTAL_MS from `turnStartedAt`
// (G3: acting forever can't hold the table); a dropped seat is disarmed (hold) and left to GRACE_MS. The budget
// outlives a drop and rejoin within the turn (only a turn that moves on clears it), and a window saved before a host
// restart (`resume`, G9) is kept: the remainder is armed, and one that ran out while the host was down, or has under
// RESUME_MIN_MS left, is spent at once so a timeout never lands mid-rejoin.
const RESUME_MIN_MS = Math.min(5000, TURN_MS / 10);
// The turn a window and budget belong to: the activation under paired turns, else the round and whose turn it is, so a
// discard owed in another seat's turn is not part of the seat's own. Setup and the roll-off stay in round 0, so there
// the seat's roll-off roll and each setup step (an outpost and its path) are a turn of their own (#1671). A roll-off roll
// is keyed by `seq`, so a re-roll after a tie is a new turn even when the same seats tie twice and the saved roll-off is
// the same (#1681); only the seat to roll is waited on, and its roll is the only move, so `seq` holds within one roll.
const turnOf = (game) => (game.role ? game.activation : `${game.turn}:${game.current}${game.phase === "rollOff" ? `:rollOff:${game.seq}` : game.phase.startsWith("setup") ? `:setup:${game.setupIndex}` : ""}`);
function armTurns(room) {
  for (const seat of room.seats) {
    const bonus = extensionBudget(seat, room.game, TURN_EXTENSION_MS).extra;
    const human = room.game?.players.find((p) => p.id === seat.pid)?.kind === "human";
    const waited = human && waitedOn(room.game, seat.pid);
    // Each turn starts its own window and budget, even when bots played every turn between two of this seat's, so no
    // state push saw it unwaited in between (#1612, #1661).
    if (waited && seat.turnKey !== turnOf(room.game)) {
      disarmTurn(seat);
      seat.turnStartedAt = null;
      seat.resume = null;
      seat.turnKey = turnOf(room.game);
    }
    if (!waited) {
      seat.turnStartedAt = null;
      seat.resume = null;
    }
    if (!seat.ws || !waited) disarmTurn(seat);
    else if (!seat.turnTimer) {
      const now = Date.now();
      const resume = seat.resume ?? null;
      seat.resume = null;
      seat.turnStartedAt ??= now;
      // A window that ran out while the host was down is spent on a 0 ms timer, not inline, so the other seats in this
      // loop are still armed and turnOut's own move does not re-enter armTurns mid-loop.
      const spent = resume !== null && resume - now < RESUME_MIN_MS;
      const ms = spent ? 0 : resume !== null ? resume - now : Math.max(0, Math.min(TURN_MS, seat.turnStartedAt + TURN_TOTAL_MS + bonus - now));
      seat.turnDeadline = now + ms;
      seat.turnTimer = turnTimer(room, "turn", seat, ms);
    }
  }
}

// A bot action as the client would have sent it, so the timer's move runs through play() like any other.
function toIntent(action) {
  switch (action?.type) {
    case "roll":
      return { type: "roll" };
    case "setupSettle":
      return { type: "place", kind: "outpost", id: action.vertexId };
    case "setupRoad":
      return { type: "place", kind: "path", id: action.edgeId };
    case "moveRobber":
      return { type: "rob", hexId: action.hexId, stealFrom: action.stealFrom };
    case "discard":
      return { type: "discard", cards: action.resources };
    default:
      return null;
  }
}

// The window ran out: the host's bot makes one move for the seat (a roll, a halved discard, a wayfarer move, a setup
// placement; in main it passes and spends nothing). The seat stays human, and its next move is its own.
function turnOut(room, seat) {
  seat.turnTimer = null;
  seat.turnDeadline = null;
  if (!seat.ws || !waitedOn(room.game, seat.pid)) return;
  const intent = room.game.phase === "main" ? { type: "pass" } : toIntent(chooseBotAction(room.game, seat.pid));
  // A phase the bot has no move for yet: wait another window rather than send a move play() would refuse.
  if (!intent) return armTurns(room);
  metrics.counters.turnOut++;
  say(room, `${seat.name} took too long; the table moved on.`);
  play(seat.ws, room, intent, true);
}

// A second try makes the move only if the first one changed nothing and no new window was armed since.
function turnTimer(room, kind, seat, ms) {
  const timer = roomTimer(room, kind, seat.pid, () => turnOut(room, seat), ms, (game) => {
    if (seat.turnTimer === timer) disarmTurn(seat);
    if (room.game === game && !seat.turnTimer) turnOut(room, seat);
  });
  return timer;
}

// Timer votes share the existing host clock and never dispatch a gameplay action.
function extensions(room) {
  return room.extensions ??= turnExtensions(room, {
    extensionMs: TURN_EXTENSION_MS,
    voteMs: envMs("TURN_VOTE_MS", 15_000),
    timer: (fn, ms) => roomTimer(room, "vote", null, fn, ms),
    changed: () => {
      broadcast(room, { type: "turnExtension", ...extensions(room).state() });
      save(room);
      queueMicrotask(() => guarded(room, "vote-push", null, () => { if (rooms.has(room.code) && room.game) pushState(room); }));
    },
    extend: (seat, ms) => {
      clearTimeout(seat.turnTimer);
      seat.turnDeadline += ms;
      seat.turnTimer = turnTimer(room, "extension", seat, Math.max(0, seat.turnDeadline - Date.now()));
    },
  });
}

// The soonest armed window at the table, or null.
function deadlineOf(room) {
  return room.seats.reduce((d, s) => (s.turnDeadline && (!d || s.turnDeadline < d) ? s.turnDeadline : d), null);
}

function pushState(room) {
  // Recovery during rejoin or takeover can finish a game too. Release before publishing it.
  maybeReleaseOpenSlot(room);
  if (room.game?.phase === "over") {
    for (const seat of room.seats) {
      clearTimeout(seat.graceTimer);
      seat.graceTimer = null;
    }
  }
  armTurns(room);
  extensions(room).sync();
  syncReveals(room);
  // The soonest armed window, and whose it is, so every HUD can count it down (#345). `serverNow` lets a client
  // whose clock is off still land on the host's moment.
  const soonest = room.seats.reduce((d, s) => (s.turnDeadline && (!d || s.turnDeadline < d.turnDeadline) ? s : d), null);
  const turnDeadline = soonest?.turnDeadline ?? null;
  const result = resultOf(room);
  const outcome = playbackOf(room);
  save(room);
  // The one terminal gate (#889): every route to the win (a move, a timer, a bot, takeover, rejoin) publishes through here,
  // and a finished tracked game goes out only once its final room and its pending outcome are both durable.
  if (unsettled(room)) {
    settle(room).catch((err) => console.error("result settle failed:", err));
    return;
  }
  for (const seat of room.seats) {
    if (!seat.ws) continue;
    send(seat.ws, withFeed(room, seat.ws, seat.caps, {
      type: "state",
      you: seat.pid,
      game: viewFor(room.game, seat.pid, revealedFor(room)),
      legal: legalFor(room.game, seat.pid),
      actionStamp: actionStamp(room, seat.ws),
      turnExtension: extensions(room).state(),
      turnDeadline,
      turnPlayer: soonest?.pid ?? null,
      serverNow: Date.now(),
      result,
      outcome,
    }));
  }
  // Every seat has the state an accepted action led to. A win waits for its durable save above, and that wait counts (#2399).
  if (room.actedAt !== undefined) {
    metrics.broadcast.add(performance.now() - room.actedAt);
    room.actedAt = undefined;
  }
  if (!room.watchers.size) return;
  const watched = { type: "state", you: null, game: watchView(room.game, revealedFor(room)), legal: legalFor(room.game, null), turnExtension: extensions(room).state(), turnDeadline, turnPlayer: soonest?.pid ?? null, serverNow: Date.now(), result, outcome };
  const raw = JSON.stringify(watched);
  // Watchers with the feed share one string per mark: every watcher at the same mark gets the same envelope (#725).
  const byMark = new Map();
  for (const ws of room.watchers) {
    if (ws.readyState !== ws.OPEN) continue;
    if (!ws.caps?.includes("feed")) {
      ship(ws, raw, true);
      continue;
    }
    const m = ws.feedMark;
    const key = m ? `${m.game}:${m.seq}:${m.n}` : "";
    if (!byMark.has(key)) byMark.set(key, JSON.stringify(withFeed(room, ws, ws.caps, { ...watched })));
    else ws.feedMark = markAfter(feedOf(room), watched.game.seq);
    ship(ws, byMark.get(key), true);
  }
}

// The awaitable terminal transition (#889, profiles.md "Exactly-once recording" steps 1-4). The outcome is frozen once, at
// the first call, before any write can carry the over state. Then the final room snapshot is committed, then the
// independent pending outcome; a failure of either withholds the final state and rematch, says so at the table, and retries
// with bounded backoff, reusing the same frozen outcome. A second caller while this runs only waits for it to publish.
async function settle(room) {
  const id = room.roster.gameId;
  if (room.settling === id) return;
  // The playback projection (#1045) is read once, here, at the first settle of this game; a later profile edit or a retry
  // below does not change it.
  if (room.playback?.gameId !== id) room.playback = readPlayback(room.roster, room.game.winner, profiles);
  if (room.outcome?.gameId !== id) {
    // A validation error never goes away by retrying: leave this game untracked and publish it, as for a legacy room.
    try {
      room.outcome = freezeOutcome(room.game, room.roster, room.assisted ?? [], Date.now());
      if (!validOutcome(room.outcome)) throw new Error("bad outcome");
    } catch (err) {
      console.error(`results: game ${id} has an outcome that is not valid (${err.message}); it is not tracked`);
      room.outcome = null;
      room.roster = null;
      if (rooms.get(room.code) === room && room.game) pushState(room);
      return;
    }
  }
  room.settling = id;
  let told = false;
  for (let wait = 250; ; wait = Math.min(wait * 2, 10_000)) {
    try {
      // A dropped room has no file to commit, but its outcome is still journalled.
      if (rooms.get(room.code) === room) await commitRoom(room, "room");
      await journal.put(room.outcome);
      break;
    } catch (err) {
      console.error(`result save failed for game ${id}:`, err.message);
      if (!told && rooms.get(room.code) === room) {
        told = true;
        say(room, "Couldn't save the result. Retrying…");
      }
      await sleep(wait);
    }
  }
  room.settling = null;
  room.settled = id;
  if (rooms.get(room.code) === room && room.game) pushState(room);
  recordPending();
}

// Result recording (#890, profiles.md "Exactly-once recording" steps 5 and 6). Each pending outcome goes through the profile
// store's one serialized transaction (receipt, result rows, aggregates), and its journal file is removed only after that
// commits. A replay finds the receipt and only clears the file; a receipt with another fingerprint is reported and the file
// is kept for repair. A game that credits no profile writes nothing and its file stays, as #889 left it. Transient failures
// retry with bounded backoff on one timer. With the store unavailable nothing is tried; the files wait for the next start.
const recording = new Map();
const unrecordable = new Set();
let recordTimer = null;
let recordWait = 250;
async function recordAttempt(o) {
  const id = o.gameId;
  try {
    const out = await profiles.recordOutcome(o);
    // Nothing credited: resultOf already left out every deleted profile, so the table's line has nothing to wait for.
    if (out === "excluded") return true;
    // The table's win screen swaps "Saving record…" for the committed totals.
    for (const room of rooms.values()) if (room.roster?.gameId === id && room.game?.phase === "over") pushState(room);
    await journal.done(id);
    console.log(out === "duplicate" ? `results: game ${id} was already recorded; its pending outcome is cleared` : `results: recorded game ${id}`);
    return true;
  } catch (err) {
    if (err instanceof ProfileError && (err.code === "conflict" || err.code === "invalid")) {
      unrecordable.add(id);
      console.error(`results: game ${id} ${err.code === "conflict" ? "does not match its recorded receipt" : "cannot be counted"}; nothing changed, and its pending outcome is kept for repair`);
      return true;
    }
    console.error(`results: recording game ${id} failed (${err.message}); kept for retry`);
    return false;
  }
}
function recordOne(o) {
  if (unrecordable.has(o.gameId)) return true;
  let run = recording.get(o.gameId);
  if (!run) {
    run = recordAttempt(o).finally(() => recording.delete(o.gameId));
    recording.set(o.gameId, run);
  }
  return run;
}
async function recordPending() {
  if (!profiles.ready) return;
  const ok = await Promise.all(journal.pending().map(recordOne));
  if (ok.every(Boolean)) {
    recordWait = 250;
    return;
  }
  if (recordTimer || !profiles.ready) return;
  recordTimer = setTimeout(() => {
    recordTimer = null;
    recordPending();
  }, recordWait);
  recordWait = Math.min(recordWait * 2, 10_000);
}

// A connection-bound baseline for gameplay intents. Rejoin/restart gets a new connection id even when
// the game has not advanced; a rematch rotates it too, since turn/seq start over on the new island.
function actionStamp(room, ws) {
  ws.actionConnection ??= randomBytes(16).toString("hex");
  const { turn, seq, phase, current } = room.game;
  // #3108: the first table of this discard phase that this connection was given. `turn` counts rounds, so the player on
  // turn is part of the key.
  if (phase !== "discard") ws.discardFrom = null;
  else if (ws.discardFrom?.turn !== turn || ws.discardFrom.current !== current) ws.discardFrom = { turn, current, seq };
  return { turn, baseSeq: seq, connection: ws.actionConnection };
}

function freshAction(ws, room, msg) {
  const stamp = actionStamp(room, ws);
  const seen = (ws.seat.actionCids ??= []);
  // Discards and offer replies from other seats can race with progress in the same turn.
  // Their rules still validate the outstanding discard/offer; connection and cid prevent replays.
  const parallel = ws.seat.pid !== room.game.current && ["discard", "tradeAnswer", "tradeCounter", "tradeCounterCancel", "turnExtensionAsk", "turnExtensionAnswer"].includes(msg.type);
  // #3108: the player on turn may discard from an older table of this discard phase: only other players' discards can
  // have changed it since. A table from before the roll is still refused.
  const ownDiscard = msg.type === "discard" && ws.seat.pid === room.game.current && room.game.phase === "discard" &&
    room.game.discardNeeded[ws.seat.pid] > 0 && msg.baseSeq >= ws.discardFrom.seq;
  if (
    ws.seat.ws !== ws ||
    typeof msg.cid !== "string" || msg.cid.length === 0 || msg.cid.length > 64 ||
    !Number.isSafeInteger(msg.turn) || msg.turn !== stamp.turn ||
    !Number.isSafeInteger(msg.baseSeq) || msg.baseSeq < 0 || msg.baseSeq > stamp.baseSeq ||
    (!parallel && !ownDiscard && msg.baseSeq !== stamp.baseSeq) ||
    msg.connection !== stamp.connection || seen.includes(msg.cid)
  ) {
    send(ws, { type: "error", message: "The table has updated. Please try again." });
    // A finished game still being saved is not resent: the terminal gate publishes it once it is durable (#889).
    if (unsettled(room)) return false;
    // Resync this seat only. Refusing an intent must not rearm any clock, run bots, or write a room.
    const soonest = room.seats.reduce((d, s) => (s.turnDeadline && (!d || s.turnDeadline < d.turnDeadline) ? s : d), null);
    send(ws, withFeed(room, ws, ws.seat.caps, {
      type: "state", you: ws.seat.pid, game: viewFor(room.game, ws.seat.pid, revealedFor(room)),
      legal: legalFor(room.game, ws.seat.pid), actionStamp: stamp,
      turnExtension: extensions(room).state(), turnDeadline: soonest?.turnDeadline ?? null, turnPlayer: soonest?.pid ?? null, serverNow: Date.now(),
      result: resultOf(room), outcome: playbackOf(room),
    }));
    return false;
  }
  // Consume once before dispatch, including a rules refusal: retrying is a new intent with a new cid.
  // The bounded seat ledger also covers asks/declines, which do not advance game.seq.
  seen.push(msg.cid);
  if (seen.length > 32) seen.shift();
  return true;
}

function gains(before, after) {
  const out = [];
  for (const p of after.players) {
    const was = before.players.find((x) => x.id === p.id);
    for (const r of RESOURCES) {
      const d = p.resources[r] - was.resources[r];
      if (d > 0) out.push({ player: p.id, name: p.name, resource: r, amount: d });
    }
  }
  return out;
}

// The seat whose welcome carried this secret, in whichever room.
function seatOf(secret) {
  if (typeof secret !== "string" || !secret) return null;
  const given = Buffer.from(secret);
  const same = (s) => {
    const own = Buffer.from(s.secret);
    return own.length === given.length && timingSafeEqual(own, given);
  };
  for (const room of rooms.values()) {
    const seat = room.seats.find((s) => !s.bot && same(s));
    if (seat) return { room, seat };
  }
  return null;
}

function storeBytes() {
  let n = 0;
  for (const a of avatars.values()) n += a.body.length;
  return n;
}

function forgetAvatar(seat) {
  if (seat.avatarId) avatars.delete(seat.avatarId);
  seat.avatarId = null;
}

// #2399: a loopback connection that no proxy relayed, the rule OPEN_IP_CAP uses. The tunnel also connects from loopback, but it
// always adds these headers and keeps the public host name, so a player who comes through it is never taken for the person at the
// host PC.
function fromThisMachine(req) {
  const relayed = ["cf-connecting-ip", "x-forwarded-for", "forwarded"].some((name) => req.headers[name] !== undefined);
  const here = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host ?? "");
  return here && !relayed && Boolean(req.socket.remoteAddress) && ipKey(req.socket.remoteAddress) === null;
}

function route(req, res) {
  // #368: a target like "//" or "//[" makes new URL throw, which used to take the whole host down.
  const url = URL.parse(req.url, "http://127.0.0.1");
  if (!url) {
    res.writeHead(400);
    res.end();
    return;
  }
  if (req.method === "POST" && url.pathname === "/avatars") {
    // #369: only a seated player uploads, keyed by the secret from their welcome, and the picture becomes that
    // seat's own: it goes when the seat goes, and nobody else's hello can claim it. The host picks the id.
    const found = seatOf(req.headers["x-seat-secret"]);
    // Cut the socket once the answer is out, so a body still coming in is not read and the client still sees the status.
    const refuse = (status) => {
      res.writeHead(status, { connection: "close" });
      res.end(() => req.destroy());
    };
    if (!found) return refuse(403);
    const { room, seat } = found;
    if (!allow(seat.act, Date.now(), ACT_CAP, ACT_RATE)) return refuse(429);
    // Bytes this seat's current picture holds; its replacement frees them. Read again at the end, since the body
    // arrives over time and another upload may have landed meanwhile.
    const held = () => (seat.avatarId ? avatars.get(seat.avatarId).body.length : 0);
    if (avatars.size - (held() ? 1 : 0) >= AVATAR_MAX) return refuse(503);
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > AVATAR_BYTES) {
        res.writeHead(413, { connection: "close" });
        res.end();
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (res.headersSent) return;
      // The seat was let go, or its room dropped, while the body was still coming: nothing would ever free it.
      if (rooms.get(room.code) !== room || !room.seats.includes(seat)) return res.writeHead(410).end();
      const body = Buffer.concat(chunks);
      // Served as image/jpeg, so only JPEG bytes (SOI marker) are kept.
      if (size < 3 || body[0] !== 0xff || body[1] !== 0xd8 || body[2] !== 0xff) return res.writeHead(400).end();
      if (avatars.size - (held() ? 1 : 0) >= AVATAR_MAX || storeBytes() - held() + size > AVATAR_STORE_BYTES) return res.writeHead(503).end();
      forgetAvatar(seat);
      const id = randomBytes(8).toString("hex");
      avatars.set(id, { body });
      seat.avatarId = id;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ avatarId: id, url: `/avatars/${id}.jpg` }));
      publish(room);
    });
    req.on("error", () => {});
    return;
  }
  const got = url.pathname.match(/^\/avatars\/(.+)\.jpg$/);
  if ((req.method === "GET" || req.method === "HEAD") && got && avatars.has(got[1])) {
    const body = avatars.get(got[1]).body;
    res.writeHead(200, {
      "content-type": "image/jpeg",
      "content-length": body.length,
      "x-content-type-options": "nosniff",
    });
    res.end(req.method === "HEAD" ? undefined : body);
    return;
  }
  if ((req.method === "GET" || req.method === "HEAD") && url.pathname === "/tables") {
    // Same allow() throttle shape as the WS peek/list bucket (#833 review).
    const key = ipKey(req.socket.remoteAddress, req.headers["cf-connecting-ip"]) ?? "loopback";
    const now = Date.now();
    let bucket = httpListBuckets.get(key);
    if (!bucket) httpListBuckets.set(key, (bucket = { tokens: TABLES_CAP, at: now }));
    if (httpListBuckets.size > 1024) for (const [k, b] of httpListBuckets) if (now - b.at > 60_000) httpListBuckets.delete(k);
    if (!allow(bucket, now, TABLES_CAP, TABLES_RATE)) {
      res.writeHead(429, {
        "content-type": "application/json",
        "access-control-allow-origin": "*",
        "cache-control": "no-cache",
        "retry-after": "1",
      });
      res.end(req.method === "HEAD" ? undefined : "[]");
      return;
    }
    const body = JSON.stringify(getOpenTables());
    res.writeHead(200, {
      "content-type": "application/json",
      "content-length": Buffer.byteLength(body),
      "access-control-allow-origin": "*",
      "cache-control": "no-cache",
    });
    res.end(req.method === "HEAD" ? undefined : body);
    return;
  }
  if (req.method === "GET" && url.pathname === "/metrics" && fromThisMachine(req)) {
    const seated = [...rooms.values()].reduce((n, room) => n + room.seats.filter((s) => !s.bot).length, 0);
    const watchers = [...rooms.values()].reduce((n, room) => n + room.watchers.size, 0);
    // Tables whose newest change is not on disk: waiting for its write, in one, or failing (#3059).
    const unsaved = [...rooms.values()].filter((room) => room.dirty || room.saving).length;
    const body = JSON.stringify(metrics.read({ rooms: rooms.size, seated, watchers, sockets: wss.clients.size, unsaved }));
    res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body), "cache-control": "no-store" });
    res.end(body);
    return;
  }
  if (req.method === "GET" || req.method === "HEAD") {
    void serveStatic(req, res);
    return;
  }
  res.writeHead(404);
  res.end();
}

// No single request may crash the host and drop every table.
const server = http.createServer((req, res) => {
  try {
    route(req, res);
  } catch (e) {
    console.error("http request failed:", e);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
// Node keeps only the first 1,000 or so headers and drops the rest silently, so padding could hide cf-connecting-ip from the checks
// that trust it. 0 keeps them all; Node's own 16 KB limit on the header block still bounds a request.
server.maxHeadersCount = 0;

const wss = new WebSocketServer({ server, maxPayload: 16 * 1024, perMessageDeflate: DEFLATE });
let packing = 0;
// Runs before ws reads the upgrade: past the cap, or for an offer ws might refuse, the client's offer is taken away.
server.prependListener("upgrade", (req) => {
  if (packing >= DEFLATE_MAX || !DEFLATE_OFFER.test(req.headers["sec-websocket-extensions"] ?? "")) delete req.headers["sec-websocket-extensions"];
});
const profiles = openProfiles(PROFILES, { colors: PLAYER_COLORS, fault });
const onProfile = profileHandler(profiles, send);
const journal = openJournal(RESULTS, { fault });

// A name is the join key for the away marker, chat mentions and the log, so it is cleaned and made unique.
function seatName(room, raw, fallback, except = null) {
  const base = typeof raw === "string" ? Array.from(raw.replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/ {2,}/g, " ").trim()).slice(0, 16).join("").trimEnd() : "";
  const name = base || fallback;
  const taken = (n) => room.seats.some((s) => s !== except && s.name.toLowerCase() === n.toLowerCase());
  if (!taken(name)) return name;
  for (let i = 2; ; i++) {
    const tag = ` ${i}`;
    const next = Array.from(name).slice(0, 16 - tag.length).join("").trimEnd() + tag;
    if (!taken(next)) return next;
  }
}

// Only a swatch of the room's palette is accepted, since the colour reaches inline styles; anything else, a classic
// purple at an expanded table included, gets the first free one (accepted decision 6).
function seatColor(room, raw) {
  const palette = paletteOf(room);
  if (palette.includes(raw)) return raw;
  return palette.find((c) => !room.seats.some((s) => s.color === c));
}

// A seat's host tag is a one-way digest of its secret, sent with every welcome. The browser sends its tags back when it
// opens another table, so the host can tell who already holds a host seat. A tag never sits anyone down (#944).
const hostTag = (secret) => createHash("sha256").update(`host-tag:${secret}`).digest("hex").slice(0, 32);

// One live table per host player (#944): a player who holds the host seat of a table whose game is not over, with
// someone connected, can't open another. The player is the verified profile, or the tags this browser was given here.
// The result is null, or the refusal. It names the table (#3333) only to the profile that hosts it, or, when its host has no
// profile, to the browser that holds the host seat's tag, so another profile on the same browser learns no code.
function hostingAlready(profileId, tags) {
  const mine = new Set(Array.isArray(tags) ? tags.slice(0, 8).filter((t) => typeof t === "string") : []);
  if (!profileId && !mine.size) return null;
  for (const room of rooms.values()) {
    if (room.game?.phase === "over" || !room.seats.some((s) => s.ws)) continue;
    const host = room.seats.find((s) => s.id === room.host);
    if (!host || !((profileId && host.profileId === profileId) || mine.has(hostTag(host.secret)))) continue;
    return { type: "error", message: "You're already hosting a table.", ...((host.profileId ?? profileId) === profileId ? { table: room.code } : {}) };
  }
  return null;
}

// closeTable {code, secret}, from a socket with no seat (#3333): a host who left ends the table for everyone. The host
// seat's secret is the only way in, as for a rejoin: a profile or a host tag alone closes nothing.
function closeTable(ws, msg) {
  const room = rooms.get(String(msg.code || "").toUpperCase());
  if (room) {
    const seat = room.seats.find((s) => !s.bot && s.secret === msg.secret);
    if (!seat || seat.id !== room.host) return send(ws, { type: "error", message: "Only the host can close the table." });
    // A game is being written to disk: it is in place or refused in a moment (#889).
    if (room.busy) return send(ws, { type: "error", message: "The table has updated. Please try again." });
    dropRoom(room);
  }
  send(ws, { type: "tableClosed" });
}

function openTable(ws, msg) {
  if (msg.wayfarerMode !== undefined && !["on", "off"].includes(msg.wayfarerMode)) return send(ws, { type: "error", message: "Choose Wayfarer On or Off." });
  if (msg.numberTokens !== undefined && !NUMBER_TOKENS.includes(msg.numberTokens)) return send(ws, { type: "error", message: "Choose Official spiral or Random number tokens." });
  if (msg.fog !== undefined && !FOG.includes(msg.fog)) return send(ws, { type: "error", message: "Choose Fog of war On or Off." });
  if (msg.fog === "on" && !canFog(msg)) return send(ws, { type: "error", update: true, message: UPDATE });
  if (msg.variant !== undefined && msg.variant !== "classic" && msg.variant !== "expanded") return send(ws, { type: "error", message: "Choose 4, 5 or 6 seats." });
  if (msg.variant === "expanded" && !canExpand(msg)) return send(ws, { type: "error", update: true, message: UPDATE });
  if (rooms.size >= ROOM_MAX) return send(ws, { type: "error", message: "The host is full." });
  // An optional profile, verified before the table opens; a refusal opens nothing (#764).
  const profile = seatCredential(profiles, ws, msg, () => false);
  if (profile?.code) return send(ws, { type: "error", ...profile });
  const hosting = hostingAlready(profile?.profileId, msg.hostTags);
  if (hosting) return send(ws, hosting);
  const now = Date.now();
  const mine = ws.ipKey ? ipBucket(ws.ipKey, now) : null;
  if (mine && !allow(mine, now, OPEN_IP_CAP, 1000 / OPEN_IP_MS)) return send(ws, { type: "error", message: "You have opened several tables lately. Try again in a minute." });
  if (!allow(opens, now, OPEN_CAP, 1000 / OPEN_REFILL_MS)) {
    if (mine) mine.tokens += 1;
    return send(ws, { type: "error", message: "Too many new tables right now. Try again in a minute." });
  }
  const visibility = msg.visibility === "open" ? "open" : "private";
  const room = { victoryTarget: 10, wayfarerMode: msg.wayfarerMode ?? "on", numberTokens: msg.numberTokens ?? "official", variant: msg.variant ?? "classic", ...(msg.fog === "on" ? { fog: "on", revealedHexIds: [] } : {}), visibility, code: code(), seats: [], game: null, host: null, next: 0, offer: null, offerTimer: null, botDeclined: {}, chat: [], chatSeq: 0, watchers: new Set() };
  rooms.set(room.code, room);
  const seat = {
    id: `s${room.next++}`,
    name: seatName(room, msg.name, "Ember"),
    color: seatColor(room, msg.color),
    // A picture is set by POST /avatars with this seat's secret, never by hello (#369).
    avatarId: null,
    ready: false,
    ws,
    caps: Array.isArray(msg.caps) ? msg.caps.filter((c) => typeof c === "string") : [],
    bucket: { tokens: 5, at: Date.now() },
    act: { tokens: ACT_CAP, at: Date.now() },
    secret: randomBytes(16).toString("hex"),
    ...(profile ? { profileId: profile.profileId } : {}),
  };
  room.seats.push(seat);
  room.host = seat.id;
  if (visibility === "open") registerOpenTable(room);
  ws.room = room;
  ws.seat = seat;
  send(ws, { type: "welcome", proto: PROTO, serverSha: SERVER_SHA, serverNow: Date.now(), code: room.code, you: seat.id, host: true, chat: room.chat, secret: seat.secret, hostTag: hostTag(seat.secret), ...HOLD_INFO, victoryTarget: room.victoryTarget ?? room.game?.victoryTarget ?? 10, wayfarerMode: room.wayfarerMode ?? room.game?.wayfarerMode ?? "on", numberTokens: tokensOf(room), ...expandedTag(room), ...fogTag(room) });
  say(room, `${seat.name} sat down.`);
  publish(room);
}

function sitDown(ws, msg) {
  const room = rooms.get(String(msg.code || "").toUpperCase());
  if (!room) return send(ws, { type: "error", message: "No table with that code" });
  if (refusesClient(ws, room, msg)) return;
  if (room.game || room.busy) return send(ws, { type: "error", message: "Game already started." });
  if (room.seats.length >= seatRange(room)[1]) return send(ws, { type: "error", message: "Table full." });
  const color = seatColor(room, msg.color);
  if (!color || room.seats.some((s) => s.color === color)) return send(ws, { type: "error", message: "Color taken." });
  // One profile, one seat: a seat it holds, live or held, is never recovered or doubled by the credential (#764).
  const profile = seatCredential(profiles, ws, msg, (id) => room.seats.some((s) => s.profileId === id));
  if (profile?.code) return send(ws, { type: "error", ...profile });
  const seat = {
    id: `s${room.next++}`,
    name: seatName(room, msg.name, "Tide"),
    color,
    avatarId: null,
    ready: false,
    ws,
    caps: Array.isArray(msg.caps) ? msg.caps.filter((c) => typeof c === "string") : [],
    bucket: { tokens: 5, at: Date.now() },
    act: { tokens: ACT_CAP, at: Date.now() },
    secret: randomBytes(16).toString("hex"),
    ...(profile ? { profileId: profile.profileId } : {}),
  };
  room.seats.push(seat);
  ws.room = room;
  ws.seat = seat;
  send(ws, { type: "welcome", proto: PROTO, serverSha: SERVER_SHA, serverNow: Date.now(), code: room.code, you: seat.id, host: false, chat: room.chat, secret: seat.secret, hostTag: hostTag(seat.secret), ...HOLD_INFO, victoryTarget: room.victoryTarget ?? room.game?.victoryTarget ?? 10, wayfarerMode: room.wayfarerMode ?? room.game?.wayfarerMode ?? "on", numberTokens: tokensOf(room), ...expandedTag(room), ...fogTag(room) });
  say(room, `${seat.name} sat down.`);
  publish(room);
}

// hello {code, watch:true} on a started table: no seat, no secret, read-only (docs/design/spectator.md, #347).
function watch(ws, msg) {
  const room = rooms.get(String(msg.code || "").toUpperCase());
  if (!room) return send(ws, { type: "error", message: "No table with that code" });
  if (refusesClient(ws, room, msg)) return;
  if (!room.game) return send(ws, { type: "error", message: "Not started yet." });
  // A watcher never attaches a profile (#764); its credential is refused, not looked at.
  if (msg.credential !== undefined && msg.credential !== null) return send(ws, { type: "error", ...watchRefusal() });
  if (room.watchers.size >= SPECTATOR_MAX) return send(ws, { type: "error", message: "Table is full to watch." });
  room.watchers.add(ws);
  ws.watch = room;
  // Stored the way seats store theirs, so a watcher can ask for the bot event feed (#725).
  ws.caps = Array.isArray(msg.caps) ? msg.caps.filter((c) => typeof c === "string") : [];
  send(ws, { type: "welcome", proto: PROTO, serverSha: SERVER_SHA, serverNow: Date.now(), code: room.code, spectator: true, chat: room.chat, victoryTarget: room.victoryTarget ?? room.game?.victoryTarget ?? 10, wayfarerMode: room.wayfarerMode ?? room.game?.wayfarerMode ?? "on", numberTokens: tokensOf(room), ...expandedTag(room), ...fogTag(room) });
  watchersChanged(room, "Someone is watching.");
  // A finished game still being saved reaches this watcher with everyone else, through the terminal gate (#889).
  if (unsettled(room)) return;
  const soonest = room.seats.reduce((d, s) => (s.turnDeadline && (!d || s.turnDeadline < d.turnDeadline) ? s : d), null);
  send(ws, withFeed(room, ws, ws.caps, { type: "state", you: null, game: watchView(room.game, revealedFor(room)), legal: legalFor(room.game, null), turnExtension: extensions(room).state(), turnDeadline: deadlineOf(room), turnPlayer: soonest?.pid ?? null, serverNow: Date.now(), result: resultOf(room), outcome: playbackOf(room) }));
}

// The durable start write (#889, profiles.md "Exactly-once recording"): the new game, its UUID, start time and frozen
// roster reach disk, synced, before the game is put in place, so no game message goes out first. While it is written the
// room is busy (no second start, again or lobby change), and a table that changed meanwhile is told to try again. A failed
// write keeps the lobby or the finished game as it was. Returns false when the new game was not put in place.
// `variant` is the room's after this start: only the rematch choice changes it (#1611). A seat takes its player's colour,
// which differs from the seat's only when the classic map is picked at an expanded table.
async function durableStart(ws, room, order, game, unchanged, variant = room.variant) {
  const seats = order.map((s, i) => ({ ...s, pid: game.players[i].id, color: game.players[i].color }));
  const roster = freezeRoster(seats);
  const before = room.game;
  room.busy = true;
  try {
    await commitRoom(room, "start", { game, roster, outcome: null, assisted: [], botDeclined: {}, recoveryPids: [], seats, variant, ...(fogOn(room) ? { revealedHexIds: [] } : {}) });
  } catch (err) {
    console.error("start save failed:", err.message);
    save(room);
    send(ws, { type: "error", message: "Couldn't save the new game. Try again." });
    return false;
  } finally {
    room.busy = false;
  }
  if (rooms.get(room.code) !== room || room.game !== before || !unchanged()) {
    // The file now holds a game that is not in place; the next save puts the room back as it is.
    save(room);
    send(ws, { type: "error", message: "The table changed. Try again." });
    return false;
  }
  seats.forEach((s, i) => Object.assign(order[i], { pid: s.pid, color: s.color }));
  room.variant = variant;
  room.game = game;
  // Every new game, first deal and rematch alike, starts a feed with a new id: each socket's next state is a baseline.
  room.feed = createFeed(randomBytes(16).toString("hex"));
  room.roster = roster;
  room.outcome = null;
  room.playback = null;
  room.settled = null;
  room.assisted = [];
  room.botDeclined = {};
  room.recoveryPids = [];
  if (fogOn(room)) room.revealedHexIds = [];
  return true;
}

async function startGame(ws, room) {
  const n = room.seats.length;
  if (ws.seat.id !== room.host) return send(ws, { type: "error", message: "Only the host can start." });
  if (room.busy) return send(ws, { type: "error", message: "Game already started." });
  const [least, most] = seatRange(room);
  if (n < least || n > most) return send(ws, { type: "error", message: `Need ${least} or ${most} at the table.` });
  if (room.seats.some((s) => !s.ready)) return send(ws, { type: "error", message: "Not everyone is ready." });
  // Exactly the seats at the table: five people are never filled to six. Seat numbers follow the lobby rows.
  const game = (expandedRoom(room) ? createExpandedGame : createGame)({ humans: room.seats.map((s) => ({ name: s.name })), bots: 0, victoryTarget: room.victoryTarget ?? 10, wayfarerMode: room.wayfarerMode ?? "on", numberTokens: tokensOf(room) });
  const order = [...room.seats];
  order.forEach((s, i) => {
    s.needs = undefined;
    game.players[i].color = s.color;
    if (s.bot) game.players[i].kind = "bot";
  });
  const isLive = (s) => s.bot || (s.ws && s.ws.readyState === s.ws.OPEN);
  if (!(await durableStart(ws, room, order, game, () => room.host === ws.seat.id && room.seats.length === order.length && order.every((s, i) => room.seats[i] === s && s.ready && isLive(s))))) return;
  closeTtt(room.seats, "start", null, send);
  for (const seat of room.seats) if (seat.ws) seat.ws.actionConnection = randomBytes(16).toString("hex");
  say(room, "Roll for first place.");
  const seen = room.game.log;
  runBots(room);
  for (const line of newLog(seen, room.game.log)) say(room, line);
  pushState(room);
}

// Lobby only. The host seats a practice bot (the same one that plays a dropped seat in a game) in the next free seat; it is
// ready, has no socket and no hold timers, and a secret nobody is ever told.
function addBot(ws, room) {
  if (ws.seat.id !== room.host) return send(ws, { type: "error", message: "Only the host can add a bot." });
  if (room.game) return send(ws, { type: "error", message: "Game already started." });
  if (room.seats.length >= seatRange(room)[1]) return send(ws, { type: "error", message: "Table full." });
  const seat = {
    id: `s${room.next++}`,
    name: seatName(room, "Bot", "Bot"),
    color: seatColor(room),
    avatarId: null,
    ready: true,
    bot: true,
    ws: null,
    bucket: { tokens: 5, at: Date.now() },
    act: { tokens: ACT_CAP, at: Date.now() },
    secret: randomBytes(16).toString("hex"),
  };
  room.seats.push(seat);
  say(room, `${seat.name} sat down.`);
  publish(room);
}

function removeBot(ws, room, msg) {
  if (ws.seat.id !== room.host) return send(ws, { type: "error", message: "Only the host can remove a bot." });
  if (room.game) return send(ws, { type: "error", message: "Game already started." });
  const seat = room.seats.find((s) => s.bot && s.id === msg.id);
  if (!seat) return send(ws, { type: "error", message: "No such bot." });
  room.seats = room.seats.filter((s) => s !== seat);
  say(room, `${seat.name} left.`);
  publish(room);
}

// Lobby only: the game copies the names when it starts. The same cleaning as hello; a name already taken at the table gets a number.
function renameSeat(ws, room, msg) {
  if (room.game) return send(ws, { type: "error", message: "Names are fixed once the game starts." });
  const now = Date.now();
  if (now - (ws.seat.renamedAt ?? 0) < RENAME_MS) return send(ws, { type: "error", message: "Slow down." });
  const before = ws.seat.name;
  const name = seatName(room, msg.name, "", ws.seat);
  if (!name) return send(ws, { type: "error", message: "Pick a name." });
  if (name === before) return publish(room);
  ws.seat.name = name;
  ws.seat.renamedAt = now;
  say(room, `${before} is now ${name}.`);
  publish(room);
}

// `again` (#266, docs/design/rematch.md): a new island at the same table. The last winner places first and the rest
// roll off behind it (Jarrod, 2026-10-03). Seats with no socket are let go; watchers stay and get the new game.
// #889: the finished game's pending outcome is durable before `again` can replace it, and the new game, with its own UUID
// and roster, is durable before its first message. The room is busy meanwhile, so no second again lands on a stale game.
// #1611 (six-players.md, "Lobby and network limits"; accepted decision 7 and Jarrod's answers A to E of 2026-11-06 on
// #666): an expanded table with five or six at it keeps the expanded island, each seat its number and colour. With fewer,
// the host chooses (`choice`), and nothing changes until then: fill with bots up to five and play expanded, or play the
// classic map with those present (offered only with three or four, C). The choice rides on the seat list, so every seat
// and watcher sees that the host is choosing (A); it has no timeout and "dismiss" closes it (B).
async function rematch(ws, room, choice) {
  if (ws.seat.id !== room.host) return send(ws, { type: "error", message: "Only the host can start." });
  if (room.game?.phase !== "over") return send(ws, { type: "error", message: "Game is not over." });
  if (room.busy) return send(ws, { type: "error", message: "Game is not over." });
  if (unsettled(room)) return send(ws, { type: "error", message: "Couldn't save the result. Retrying…" });
  // Cancel first, at any table: it only closes the choice, so a seat that came back meanwhile never turns it into a start.
  if (choice === "dismiss") {
    if (!room.choose) return;
    room.choose = null;
    return publish(room);
  }
  const isLive = (s) => s.bot || (s.ws && s.ws.readyState === s.ws.OPEN);
  const live = room.seats.filter(isLive);
  if (!expandedRoom(room) || live.length >= 5) {
    if (live.length < 3) return send(ws, { type: "error", message: "Need 3 or 4 at the table." });
    return replay(ws, room, live, isLive, room.variant);
  }
  const choices = live.length >= 3 ? ["bots", "classic"] : ["bots"];
  if (!choices.includes(choice)) {
    room.choose = choices;
    return publish(room);
  }
  return replay(ws, room, live, isLive, choice === "bots" ? "expanded" : "classic");
}

// The next game for the `live` seats, as a `variant` game. An expanded game under five seats takes bots, numbered with the
// lowest free seat numbers (E). A classic game picked at an expanded table makes the room classic for later rematches; each
// seat keeps its colour if the classic palette has it, else takes the first free classic slot (D). Seat numbers are kept.
async function replay(ws, room, live, isLive, variant) {
  const old = room.game;
  const winner = live.find((s) => s.pid === old.winner);
  const numberOf = new Map(old.players.map((p) => [p.id, p.seat]));
  const bots = [];
  const free = [1, 2, 3, 4, 5, 6].filter((n) => !live.some((s) => numberOf.get(s.pid) === n));
  while (variant === "expanded" && live.length + bots.length < 5) {
    const all = { seats: [...live, ...bots] };
    bots.push({ id: `s${room.next++}`, name: seatName(all, "Bot", "Bot"), color: EXPANDED_COLORS.find((c) => !all.seats.some((s) => s.color === c)), avatarId: null, ready: true, bot: true, ws: null, bucket: { tokens: 5, at: Date.now() }, act: { tokens: ACT_CAP, at: Date.now() }, secret: randomBytes(16).toString("hex"), no: free[bots.length] });
  }
  const colors = new Map();
  if (variant !== "expanded" && expandedRoom(room)) {
    for (const s of live) if (PLAYER_COLORS.includes(s.color)) colors.set(s, s.color);
    for (const s of live) if (!colors.has(s)) colors.set(s, PLAYER_COLORS.find((c) => ![...colors.values()].includes(c)));
  }
  const order = [...(winner ? [winner, ...live.filter((s) => s !== winner)] : live), ...bots];
  const game = (variant === "expanded" ? createExpandedGame : createGame)({ humans: order.map((s) => ({ name: s.name })), bots: 0, winnerFirst: Boolean(winner), victoryTarget: room.victoryTarget ?? old.victoryTarget ?? 10, wayfarerMode: room.wayfarerMode ?? old.wayfarerMode ?? "on", numberTokens: tokensOf(room) });
  order.forEach((s, i) => {
    s.needs = undefined;
    game.players[i].color = colors.get(s) ?? s.color;
    const n = s.no ?? numberOf.get(s.pid);
    if (n) game.players[i].seat = n;
    if (s.bot) game.players[i].kind = "bot";
  });
  const unchanged = () => {
    const now = room.seats.filter(isLive);
    return now.length === live.length && live.every((s) => now.includes(s));
  };
  // Seats get new pids, so no offer (or a bot's answer timer on it) may outlive the old game.
  if (room.offer) broadcast(room, { type: "tradeClosed", tradeId: room.offer.tradeId });
  closeOffer(room);
  if (!(await durableStart(ws, room, order, game, unchanged, variant))) return;
  for (const seat of room.seats) {
    if (live.includes(seat)) continue;
    clearTimeout(seat.graceTimer);
    clearTimeout(seat.holdTimer);
    disarmTurn(seat);
    forgetAvatar(seat);
    seat.ws = null;
  }
  for (const b of bots) delete b.no;
  room.seats = [...live, ...bots];
  room.choose = null;
  // #1411: every "play again" was for the game that just ended.
  for (const seat of room.seats) seat.again = undefined;
  for (const seat of room.seats) seat.turnKey = undefined;
  // A finished open room is listed again for its rematch, beside any newer open table (#986, #944).
  if (room.visibility === "open") registerOpenTable(room);
  for (const seat of room.seats) if (seat.ws) seat.ws.actionConnection = randomBytes(16).toString("hex");
  for (const b of bots) say(room, `${b.name} sat down.`);
  say(room, winner ? `${winner.name} won last time and places first. The rest roll for their order.` : "Roll for first place.");
  const seen = room.game.log;
  runBots(room);
  for (const line of newLog(seen, room.game.log)) say(room, line);
  publish(room);
  pushState(room);
}

// Build bible section 10 intents -> rules.ts actions.
function toAction(game, msg) {
  switch (msg.type) {
    case "roll":
      return { type: "roll" };
    case "place":
      if (msg.kind === "outpost") {
        return { type: game.phase === "setupSettle" ? "setupSettle" : "buildOutpost", vertexId: msg.id };
      }
      if (msg.kind === "path") return { type: game.phase === "setupRoad" ? "setupRoad" : "buildPath", edgeId: msg.id };
      if (msg.kind === "stronghold") return { type: "buildStronghold", vertexId: msg.id };
      return null;
    case "buy":
      return { type: "buyCard" };
    case "play":
      if (msg.card === "knight") return { type: "playKnight", hexId: msg.hexId, stealFrom: msg.stealFrom ?? null };
      if (msg.card === "road") return { type: "playRoad", edgeIds: msg.ids ?? [] };
      if (msg.card === "plenty") return { type: "playPlenty", resources: msg.resources ?? [] };
      if (msg.card === "monopoly") return { type: "playMonopoly", resource: msg.resource };
      return null;
    case "rob":
      return { type: "moveRobber", hexId: msg.hexId, stealFrom: msg.stealFrom ?? null };
    case "discard":
      return { type: "discard", resources: msg.cards ?? msg.resources ?? {} };
    case "tradeBank":
      if (msg.count !== undefined && !(Number.isInteger(msg.count) && msg.count > 0)) return null;
      return { type: "bankTrade", give: msg.give, want: msg.take ?? msg.want, count: msg.count };
    case "pass":
      return { type: "endTurn" };
    default:
      return null;
  }
}

function closeOffer(room) {
  if (room.offerTimer) clearTimeout(room.offerTimer);
  for (const t of room.offer?.botTimers ?? []) clearTimeout(t);
  room.offerTimer = null;
  room.offer = null;
}

// A bot's ask paused its turn in runBots; once that offer is gone the bots play on. With nobody connected they wait,
// as in takeOver, and a rejoin runs them. True when it pushed the state.
function botsOn(room, offer) {
  if (room.game.players.find((p) => p.id === offer.from)?.kind !== "bot" || !room.seats.some((s) => s.ws)) return false;
  const seen = room.game.log;
  const phase = room.game.phase;
  runBots(room);
  for (const line of newLog(seen, room.game.log)) say(room, line);
  if (room.game.phase === "over" && phase !== "over") {
    maybeReleaseOpenSlot(room);
  }
  pushState(room);
  return true;
}

// Opens the table offer for `from`, closing any earlier one. Every other bot seat answers it after a short delay.
function openOffer(room, from, give, want) {
  if (room.offer) broadcast(room, { type: "tradeClosed", tradeId: room.offer.tradeId });
  closeOffer(room);
  const tradeId = `t${room.game.seq}-${(room.offerSeq = (room.offerSeq ?? 0) + 1)}`;
  // #1245 (owner q-trade-hold B): a person's offer holds until it is answered, declined by all, cancelled, or their turn
  // ends; it has no run-out (until and seconds are null). A bot's offer keeps the run-out, so a bot never stalls the table.
  // #1507 (owner q1517-bot-offer-stall A): no card shows a countdown for any offer; `seconds` stays on the wire only.
  const runOut = room.game.players.find((p) => p.id === from)?.kind === "bot";
  const offer = (room.offer = { tradeId, from, give, want, declined: new Set(), counters: new Map(), counterUsed: new Set(), counter: room.game.players.find((p) => p.id === from)?.kind === "bot" || room.seats.find((seat) => seat.pid === from)?.caps?.includes("counter") === true, botTimers: [], until: runOut ? Date.now() + OFFER_MS : null });
  if (runOut) {
    room.offerTimer = roomTimer(room, "offer", from, () => {
      for (const counter of [...offer.counters.values()]) botCounterAnswer(room, offer, counter);
      if (room.offer !== offer) return;
      closeOffer(room);
      broadcast(room, { type: "tradeClosed", tradeId });
      botsOn(room, offer);
    }, OFFER_MS);
  }
  broadcast(room, { type: "tradeOffer", tradeId, from, give, want, seconds: runOut ? OFFER_MS / 1000 : null, ...(offer.counter ? { counter: true } : {}) });
  offer.peopleUntil = Date.now() + PEOPLE_FIRST_MS;
  offer.heldYes = [];
  offer.botTimers.push(roomTimer(room, "people-first", null, () => releaseHeld(room, offer), PEOPLE_FIRST_MS));
  for (const p of room.game.players) {
    if (p.kind !== "bot" || p.id === from) continue;
    offer.botTimers.push(roomTimer(room, "bot-answer", p.id, () => botAnswer(room, offer, p.id), BOT_ANSWER_MS + randomInt(BOT_ANSWER_MS + 1)));
  }
}

// The seat may have been taken back by its player, or the offer closed, while the bot was "thinking".
function botAnswer(room, offer, pid) {
  if (room.offer !== offer || room.game.players.find((p) => p.id === pid)?.kind !== "bot") return;
  const recovery = (room.recoveryPids ?? []).includes(pid);
  // Every bot says No on a partner activation, which the rules refuse a player trade on (#1611).
  const yes = !recovery && pairedAcceptTrade(room.game, pid, offer);
  if (yes && peopleWaiting(room, offer)) return void offer.heldYes.push(pid);
  respond(room, pid, yes);
}

function peopleWaiting(room, offer) {
  if (Date.now() >= offer.peopleUntil) return false;
  return offer.counters.size > 0 || room.game.players.some((p) => p.kind !== "bot" && p.id !== offer.from && !offer.declined.has(p.id));
}

// Held Yeses go in the order the bots gave them, so the first bot to say Yes still takes it.
function releaseHeld(room, offer) {
  // Each Yes leaves the list only once it is answered, so a second try after an error (#3053) still finds it.
  while (offer.heldYes.length) {
    if (room.offer !== offer) return;
    const pid = offer.heldYes[0];
    const bot = room.game.players.find((p) => p.id === pid)?.kind === "bot";
    // The bot may have lost the goods while its Yes was held. Then it is a No: the table hears it and the offer can close.
    if (bot && respond(room, pid, true) && room.offer === offer) respond(room, pid, false);
    offer.heldYes.shift();
  }
}

function ask(ws, room, msg) {
  const actor = ws.seat.pid;
  if (room.game.phase !== "main" || room.game.current !== actor) {
    return send(ws, { type: "error", message: "Cannot trade now." });
  }
  // A partner may trade with the bank, never the table (#1611; six-players.md, paired turns).
  if (room.game.role === "partner") return send(ws, { type: "error", message: PARTNER_NO_TRADE });
  if (!validBag(msg.give) || !validBag(msg.want)) return send(ws, { type: "error", message: "Bad trade." });
  const asker = room.game.players.find((p) => p.id === actor);
  if (RESOURCES.some((r) => (msg.give[r] ?? 0) > asker.resources[r])) return send(ws, { type: "error", message: "You lack those goods." });
  if (RESOURCES.every((r) => !msg.give[r] && !msg.want[r])) return send(ws, { type: "error", message: "Offer something." });
  openOffer(room, actor, msg.give, msg.want);
}

// The asker takes back its own open offer (#1245): with no run-out on a person's offer, this is the way out of one nobody
// answers. Closes it for the whole table with no taker.
function cancelOffer(ws, room, msg) {
  const offer = room.offer;
  if (!offer || offer.from !== ws.seat.pid || (msg.tradeId && msg.tradeId !== offer.tradeId)) {
    return send(ws, { type: "error", message: "Offer is gone." });
  }
  closeOffer(room);
  broadcast(room, { type: "tradeClosed", tradeId: offer.tradeId });
}

function answer(ws, room, msg) {
  const actor = ws.seat.pid;
  const offer = room.offer;
  if (!offer || actor === offer.from || (msg.tradeId && msg.tradeId !== offer.tradeId)) {
    return send(ws, { type: "error", message: "Offer is gone." });
  }
  const error = respond(room, actor, Boolean(msg.yes ?? msg.accept));
  if (error) send(ws, { type: "error", message: error });
}

// `actor`'s Yes or No to the open offer, from a person or a bot seat. Returns an error for that seat, if any.
function respond(room, actor, yes) {
  const before = room.game;
  const offer = room.offer;
  if (!yes) {
    // A "No" is told to the whole table. The offer stays open for seats that have not answered and
    // closes once every other seat, person or bot, has declined.
    if (offer.declined.has(actor)) return;
    offer.declined.add(actor);
    const player = room.game.players.find((p) => p.id === actor);
    const name = player.name;
    broadcast(room, { type: "tradeDeclined", tradeId: offer.tradeId, by: actor, name });
    const recovery = (room.recoveryPids ?? []).includes(actor);
    const line = recovery ? `Bot declined a trade for ${room.seats.find((s) => s.pid === actor)?.name ?? name.replace(/ \(bot\)$/i, "")}.` : `${name} declines.`;
    if (recovery) {
      room.game = { ...room.game, log: [...room.game.log.slice(-199), line] };
      save(room);
    }
    say(room, line);
    const askees = room.game.players.filter((p) => p.id !== offer.from);
    if (askees.every((p) => offer.declined.has(p.id)) && !offer.counters.size) {
      if (room.game.players.find((p) => p.id === offer.from)?.kind === "bot") {
        (room.botDeclined ??= {})[offer.from] = { give: offer.give, want: offer.want };
      }
      closeOffer(room);
      broadcast(room, { type: "tradeClosed", tradeId: offer.tradeId });
      botsOn(room, offer);
    } else if (!peopleWaiting(room, offer)) releaseHeld(room, offer);
    return;
  }
  const offered = applyAction(room.game, offer.from, { type: "offerTrade", to: actor, give: offer.give, want: offer.want });
  // Every offerTrade refusal is the asker's (wrong phase, short of the goods), so the offer is dead for the whole table.
  if (offered.error) {
    closeOffer(room);
    broadcast(room, { type: "tradeClosed", tradeId: offer.tradeId });
    botsOn(room, offer);
    return "Offer is gone.";
  }
  const accepted = applyAction(offered.state, actor, { type: "respondTrade", accept: true });
  if (accepted.error) return accepted.error;
  closeOffer(room);
  const tradeLines = newLog(room.game.log, accepted.state.log).filter((line) => !line.includes(" offers a trade to "));
  room.game = { ...accepted.state, log: [...room.game.log, ...tradeLines].slice(-200) };
  if (advanceRoomNeeds(room, before, room.game, true)) publish(room);
  for (const line of tradeLines) say(room, line);
  // The asker's trade went through: that is their action, so their window restarts (pushState re-arms it).
  const asker = room.seats.find((s) => s.pid === offer.from);
  if (asker) disarmTurn(asker);
  broadcast(room, { type: "tradeClosed", tradeId: offer.tradeId, taker: actor });
  if (!botsOn(room, offer)) pushState(room);
}

// Counter terms are public and always from the original asker's side. They live only with the offer.
const bagWords = (bag) => RESOURCES.filter((r) => bag[r]).map((r) => `${bag[r]} ${RESOURCE_LABEL[r].toLowerCase()}`).join(", ");
const counterEvent = (offer, counter) => ({ type: "tradeCounter", tradeId: offer.tradeId, counterId: counter.counterId, by: counter.by, name: counter.name, give: counter.give, want: counter.want });
const payable = (player, bag) => player && RESOURCES.every((r) => (bag[r] ?? 0) <= player.resources[r]);
const nonempty = (bag) => RESOURCES.some((r) => (bag[r] ?? 0) > 0);
const sameBag = (a, b) => RESOURCES.every((r) => (a[r] ?? 0) === (b[r] ?? 0));

function counterClosed(room, offer, counter, why) {
  if (room.offer !== offer || !offer.counters.delete(counter.counterId)) return;
  clearTimeout(counter.timer);
  broadcast(room, { type: "tradeCounterClosed", tradeId: offer.tradeId, counterId: counter.counterId, why });
  if (room.game.players.filter((p) => p.id !== offer.from).every((p) => offer.declined.has(p.id)) && !offer.counters.size) {
    if (room.game.players.find((p) => p.id === offer.from)?.kind === "bot") {
      (room.botDeclined ??= {})[offer.from] = { give: offer.give, want: offer.want };
    }
    closeOffer(room);
    broadcast(room, { type: "tradeClosed", tradeId: offer.tradeId });
    botsOn(room, offer);
  } else if (!peopleWaiting(room, offer)) releaseHeld(room, offer);
}

function counterAsk(ws, room, msg) {
  const offer = room.offer;
  const by = ws.seat.pid;
  if (!offer || msg.tradeId !== offer.tradeId) return send(ws, { type: "error", message: "Offer is gone." });
  if (room.game.phase !== "main" || room.game.role === "partner") return send(ws, { type: "error", message: "Cannot trade now." });
  if (!offer.counter || !ws.seat.caps?.includes("counter") || by === offer.from || offer.counterUsed.has(by)) return send(ws, { type: "error", message: "Bad trade." });
  if (!validBag(msg.give) || !validBag(msg.want) || !nonempty(msg.give) || !nonempty(msg.want) || RESOURCES.some((r) => msg.give[r] && msg.want[r]) || (sameBag(msg.give, offer.give) && sameBag(msg.want, offer.want))) return send(ws, { type: "error", message: "Bad trade." });
  if (!payable(room.game.players.find((p) => p.id === by), msg.want)) return send(ws, { type: "error", message: "You lack those goods." });
  const counter = { counterId: `${offer.tradeId}-c${offer.counterUsed.size + 1}`, by, name: ws.seat.name, give: { ...msg.give }, want: { ...msg.want } };
  offer.counterUsed.add(by);
  offer.counters.set(counter.counterId, counter);
  broadcast(room, counterEvent(offer, counter));
  const asker = room.game.players.find((p) => p.id === offer.from);
  say(room, `${counter.name} counters ${asker.name.replace(/ \(bot\)$/i, "")}: ${bagWords(counter.want)} for ${bagWords(counter.give)}.`);
  if (asker.kind === "bot") {
    counter.timer = roomTimer(room, "counter-answer", offer.from, () => botCounterAnswer(room, offer, counter), BOT_ANSWER_MS + randomInt(BOT_ANSWER_MS + 1));
    offer.botTimers.push(counter.timer);
  }
}

function settleCounter(room, offer, counter, yes) {
  if (!yes) return counterClosed(room, offer, counter, "no");
  const asker = room.game.players.find((p) => p.id === offer.from);
  const sender = room.game.players.find((p) => p.id === counter.by);
  if (!payable(asker, counter.give)) return "You lack those goods.";
  if (!payable(sender, counter.want)) return counterClosed(room, offer, counter, "gone");
  const offered = applyAction(room.game, offer.from, { type: "offerTrade", to: counter.by, give: counter.give, want: counter.want });
  if (offered.error) return "Cannot trade now.";
  const accepted = applyAction(offered.state, counter.by, { type: "respondTrade", accept: true });
  if (accepted.error) return accepted.error;
  const before = room.game;
  closeOffer(room);
  const lines = newLog(before.log, accepted.state.log).filter((line) => !line.includes(" offers a trade to "));
  room.game = { ...accepted.state, log: [...before.log, ...lines].slice(-200) };
  if (advanceRoomNeeds(room, before, room.game, true)) publish(room);
  for (const line of lines) say(room, line);
  const seat = room.seats.find((s) => s.pid === offer.from);
  if (seat) disarmTurn(seat);
  broadcast(room, { type: "tradeClosed", tradeId: offer.tradeId, taker: counter.by });
  if (!botsOn(room, offer)) pushState(room);
}

function botCounterAnswer(room, offer, counter) {
  if (room.offer !== offer || !offer.counters.has(counter.counterId) || room.game.players.find((p) => p.id === offer.from)?.kind !== "bot") return;
  const error = settleCounter(room, offer, counter, pairedAcceptTrade(room.game, offer.from, { from: counter.by, give: counter.want, want: counter.give }));
  if (error && room.offer === offer) counterClosed(room, offer, counter, "no");
}

function counterAnswer(ws, room, msg) {
  const offer = room.offer;
  const counter = offer?.counters.get(msg.counterId);
  if (!offer || msg.tradeId !== offer.tradeId || !counter || offer.from !== ws.seat.pid) return send(ws, { type: "error", message: "Offer is gone." });
  if (room.game.role === "partner" || room.game.phase !== "main") return send(ws, { type: "error", message: "Cannot trade now." });
  const error = settleCounter(room, offer, counter, msg.yes === true);
  if (error) send(ws, { type: "error", message: error });
}

function counterCancel(ws, room, msg) {
  const offer = room.offer;
  const counter = offer?.counters.get(msg.counterId);
  if (!offer || msg.tradeId !== offer.tradeId || !counter || counter.by !== ws.seat.pid) return send(ws, { type: "error", message: "Offer is gone." });
  counterClosed(room, offer, counter, "back");
}

function talk(ws, room, msg) {
  const seat = ws.seat;
  if (!allow(seat.bucket, Date.now())) return send(ws, { type: "error", message: "Slow down." });
  if (msg.type === "sound") {
    // One tap per seat every SOUND_MS, on top of the chat bucket, so a clip cannot be spammed at the table.
    if (typeof msg.id !== "string" || !SOUNDBOARD.has(msg.id)) return send(ws, { type: "error", message: "Unknown sound." });
    const now = Date.now();
    if (now - (seat.soundAt ?? 0) < SOUND_MS) return send(ws, { type: "error", message: "Slow down." });
    seat.soundAt = now;
    const line = { id: room.chatSeq++, seat: seat.id, player: seat.pid ?? null, name: seat.name, color: seat.color, text: `🔊 ${SOUNDBOARD.get(msg.id)}`, sound: msg.id, at: now };
    remember(room.chat, line, 30);
    broadcast(room, { type: "chat", ...line });
    save(room);
    return;
  }
  if (msg.type === "chat") {
    const text = cleanText(msg.text);
    if (text === null) return;
    const line = { id: room.chatSeq++, seat: seat.id, player: seat.pid ?? null, name: seat.name, color: seat.color, text, at: Date.now() };
    remember(room.chat, line, 30);
    broadcast(room, { type: "chat", ...line });
    save(room);
    return;
  }
  // Keep the six exact emoji in sync with emotes.ts; chat-prove exercises every picker entry.
  const emoji = new Set(["😠", "😊", "👏", "😂", "🔥", "🐑"]);
  if (!EMOTES.has(msg.emote) && !emoji.has(msg.emote)) return;
  let to = typeof msg.to === "string" ? msg.to : null;
  if (to && !room.seats.some((s) => s.id === to || s.pid === to)) to = null;
  broadcast(room, { type: "react", seat: seat.id, player: seat.pid ?? null, emote: msg.emote, to, at: Date.now() });
}

function play(ws, room, msg, automated = false) {
  const before = room.game;
  const action = toAction(before, msg);
  if (!action) return send(ws, { type: "error", message: "not ready" });
  const next = applyAction(before, ws.seat.pid, action);
  if (next.error) {
    return send(ws, { type: "error", message: next.error });
  }
  room.game = automated
    ? logBotAction(before, next.state, action, ws.seat.pid, room.seats.find((s) => s.pid === ws.seat.pid)?.name ?? ws.seat.name)
    : next.state;
  // A person's theft, or a timed-out person's, is public too: the robbery record rides the feed (#725, leaf 3).
  recordRobbery(feedOf(room), before, room.game, action, ws.seat.pid);
  wayfarerMoved(room, before);
  if (advanceRoomNeeds(room, before, room.game, action.type === "bankTrade")) publish(room);
  disarmTurn(ws.seat);
  // A roll-off die is not a production roll: its lines reach every seat through the log below.
  if (msg.type === "roll" && before.phase === "roll") {
    const [a, b] = room.game.dice;
    const paid = gains(before, room.game);
    const short = bankShort(room.game);
    broadcast(room, { type: "rolled", dice: [a, b], sum: a + b, gains: paid, short });
    // No summary line here (#687): the log loop below says the roll's own lines, "<name> rolled <sum>!" then the goods line.
  }
  // An offer lives only while its asker still has the turn in `main` and still holds the offered goods. Checked before
  // the bots play, so a bot never sees the stale offer of a seat that just passed.
  const open = room.offer;
  let withdrawn = null;
  if (open) {
    const asker = room.game.players.find((p) => p.id === open.from);
    const turnOver = room.game.current !== open.from || room.game.phase !== "main";
    const spent = RESOURCES.some((r) => (open.give[r] ?? 0) > asker.resources[r]);
    if (turnOver || spent) {
      closeOffer(room);
      broadcast(room, { type: "tradeClosed", tradeId: open.tradeId });
      if (!turnOver) withdrawn = `${asker.name} spent the offered goods; the offer is withdrawn.`;
    }
  }
  runBots(room);
  for (const line of newLog(before.log, room.game.log)) say(room, line);
  if (withdrawn) say(room, withdrawn);
  if (room.game.phase === "over" && before.phase !== "over") {
    maybeReleaseOpenSlot(room);
  }
  pushState(room);
}

wss.on("connection", (ws, req) => {
  ws.ipKey = ipKey(req.socket.remoteAddress, req.headers["cf-connecting-ip"]);
  ws.profileGate = profileGate(req, PROFILES_DEV);
  // An over-limit frame (maxPayload) raises 'error' on this one socket; with no listener here,
  // Node's default behavior is to throw and take down the whole host. One bad frame must only
  // close that socket (ws already sends close code 1009) and never the other tables.
  ws.on("error", () => {});
  ws.alive = true;
  ws.bucket = { tokens: 5, at: Date.now() };
  ws.packs = ws.extensions !== "";
  ws.shipped = ws.asked = ws.read = 0;
  if (ws.packs) packing++;
  ws.on("pong", (data) => heardPong(ws, data));
  ws.on("message", (raw) => {
    metrics.counters.messagesIn++;
    ws.heardAt = performance.now();
    try {
      handle(ws, raw);
    } catch (err) {
      // One bad message must never take down every table on this host.
      console.error("message failed:", err);
      send(ws, { type: "error", message: "not ready" });
    }
  });
  ws.on("close", () => {
    if (ws.packs) packing--;
    try {
      leave(ws);
    } catch (err) {
      console.error("leave failed:", err);
    }
  });
});

// A watcher's frame, read only far enough to see whether it is a tableProfileCard request (#764).
function cardRequest(raw) {
  try {
    const msg = JSON.parse(String(raw));
    return msg && typeof msg === "object" && msg.type === "tableProfileCard" ? msg : null;
  } catch {
    return null;
  }
}

// Card reads have their own per-socket bucket: a burst of 10, two a second.
function cardAllowed(ws) {
  const now = Date.now();
  return allow((ws.cardBucket ??= { tokens: 10, at: now }), now, 10, 2);
}

function handle(ws, raw) {
  // Watchers retain their pre-parse budget, including malformed frames and health probes.
  if (ws.watch && !allow(ws.bucket, Date.now())) return;
  let msg;
  try {
    msg = JSON.parse(String(raw));
  } catch {
    return send(ws, { type: "error", message: ws.watch ? "Watching only." : "not ready" });
  }
  if (!msg || typeof msg !== "object") return send(ws, { type: "error", message: ws.watch ? "Watching only." : "not ready" });
  // Health has no room/state access, action bucket, publish, save, or game timer side effects.
  // Unauthenticated probes consume the same budget as hello/peek, and never earn a reply.
  if (msg.type === "healthPing") {
    if (!ws.room && !ws.watch) { allow(ws.bucket, Date.now()); return; }
    if (typeof msg.nonce !== "string" || !/^[a-f0-9]{32}$/.test(msg.nonce)) return;
    const now = performance.now();
    // Two arrivals may bunch when network delay changes; sustained replies stay at one per 30 seconds.
    ws.healthBucket ??= { tokens: 2, at: now };
    if (!allow(ws.healthBucket, now, 2, 1 / 30)) return;
    return send(ws, { type: "healthPong", nonce: msg.nonce });
  }
  if (ws.watch) {
    // Preserve main's public-card read after the separately bounded health probe; the pre-parse budget was charged above.
    const card = cardRequest(raw);
    if (card) return tableCard(profiles, send, ws, card, rooms.get(ws.watch.code) === ws.watch && ws.watch.watchers.has(ws) ? visibleProfiles(ws.watch) : null, cardAllowed(ws));
    return send(ws, { type: "error", message: "Watching only." });
  }
  // Profile frames have their own connection and limits (#762); a profile connection never opens, joins or watches a table.
  if (PROFILE_TYPES.has(msg.type)) return onProfile(ws, msg);
  if (ws.profileSocket) return send(ws, { type: "error", message: "not ready" });
  // A seat's card read is scoped to its own live seat at its current table; a seatless socket sees no cards (#764).
  if (msg.type === "tableProfileCard") {
    const room = ws.room;
    const here = room && rooms.get(room.code) === room && ws.seat?.ws === ws && room.seats.includes(ws.seat);
    return tableCard(profiles, send, ws, msg, here ? visibleProfiles(room) : null, cardAllowed(ws));
  }
  if (!ws.room) {
    // A socket with no seat has no seat.bucket; this one throttles the pre-seat frames (docs/design/color-peek.md).
    const ok = allow(ws.bucket, Date.now());
    if (msg.type === "list") return ok ? send(ws, { type: "openTables", tables: getOpenTables() }) : undefined;
    if (msg.type === "peek") return ok ? peek(ws, msg) : undefined;
    if (msg.type === "closeTable" && ok) return closeTable(ws, msg);
    if (!ok && (msg.type === "closeTable" || msg.type === "create" || msg.type === "join" || msg.type === "hello")) return send(ws, { type: "error", message: "Slow down." });
    // G2: a hello on a protocol newer than this host, or on a version that is not a whole number, is refused before it opens,
    // takes or watches a table. No proto counts as 0 (a page from before G2) and is still let in for now.
    const proto = msg.proto ?? 0;
    if ((msg.type === "create" || msg.type === "join" || msg.type === "hello") && !(Number.isSafeInteger(proto) && proto >= 0 && proto <= PROTO)) {
      return send(ws, { type: "error", proto: PROTO, message: `Unknown protocol version; this table speaks protocol ${PROTO}. Reload to update.` });
    }
    if (msg.type === "hello" && msg.watch === true) return watch(ws, msg);
    // hello with no code opens a table; hello with a code sits down (build bible 2.3, 10).
    if (msg.type === "create" || (msg.type === "hello" && !msg.code)) return openTable(ws, msg);
    if (msg.wayfarerMode !== undefined) return send(ws, { type: "error", message: "Wayfarer mode is fixed when the table is created." });
    if (msg.numberTokens !== undefined) return send(ws, { type: "error", message: NUMBERS_FIXED });
    if (msg.type === "hello" && typeof msg.secret === "string") return rejoin(ws, msg);
    if (msg.type === "join" || msg.type === "hello") return sitDown(ws, msg);
    return send(ws, { type: "error", message: "not ready" });
  }
  const room = ws.room;
  if (msg.type === "leave") return leaveOnPurpose(ws, room);
  if (msg.wayfarerMode !== undefined || msg.type === "setWayfarerMode") return send(ws, { type: "error", message: "Wayfarer mode is fixed when the table is created." });
  if (msg.numberTokens !== undefined) return send(ws, { type: "error", message: NUMBERS_FIXED });
  if (msg.type === "chat" || msg.type === "react" || msg.type === "sound") return talk(ws, room, msg);
  if (TTT_TYPES.has(msg.type)) {
    const now = Date.now();
    ws.seat.tttBucket ??= { tokens: TTT_CAP, at: now };
    if (!allow(ws.seat.tttBucket, now, TTT_CAP, TTT_RATE)) return send(ws, { type: "error", message: "Slow down." });
    if (room.game || room.busy) return send(ws, { type: "error", message: "Games close when the table starts." });
    const error = tictactoe(room, ws.seat, msg, send);
    return error ? send(ws, { type: "error", message: error }) : undefined;
  }
  if (!allow(ws.seat.act, Date.now(), ACT_CAP, ACT_RATE)) return send(ws, { type: "error", message: "Slow down.", ...(msg.type === "need" ? { request: "need" } : {}) });
  // A new game is being written to disk (#889): nothing else changes the table until it is in place or refused.
  if (room.busy) return send(ws, { type: "error", message: "The table has updated. Please try again.", ...(msg.type === "need" ? { request: "need" } : {}) });
  if (msg.type === "need") {
    if (!room.game || room.game.phase === "over") return send(ws, { type: "error", message: "Needs are available during a game.", request: "need" });
    if (!validNeeds(msg.kinds)) return send(ws, { type: "error", message: "Choose up to two different goods.", request: "need" });
    ws.seat.needs = msg.kinds.length ? { kinds: [...msg.kinds], turnsLeft: 2 } : undefined;
    return publish(room);
  }
  if (msg.type === "setVictoryTarget") {
    if (ws.seat.id !== room.host) return send(ws, { type: "error", message: "Only the host can choose the target." });
    if (room.game && room.game.phase !== "over") return send(ws, { type: "error", message: "The target is fixed for this game." });
    if (msg.value !== 7 && msg.value !== 10) return send(ws, { type: "error", message: "Choose 7 or 10 points." });
    room.victoryTarget = msg.value;
    return publish(room);
  }
  // #1156, owner answer B: the host may change the number tokens in the lobby, and between games, like the target.
  if (msg.type === "setNumberTokens") {
    if (ws.seat.id !== room.host) return send(ws, { type: "error", message: "Only the host can choose the number tokens." });
    if (room.game && room.game.phase !== "over") return send(ws, { type: "error", message: "Number tokens are fixed for this game." });
    if (!NUMBER_TOKENS.includes(msg.value)) return send(ws, { type: "error", message: "Choose Official spiral or Random number tokens." });
    room.numberTokens = msg.value;
    return publish(room);
  }
  if (msg.type === "ready") {
    const value = Boolean(msg.value);
    if (ws.seat.ready === value) return;
    ws.seat.ready = value;
    return publish(room);
  }
  // #1411: a seat says it wants another game. Only while a game is over; it never starts, blocks or delays the rematch.
  if (msg.type === "wantAgain") {
    if (room.game?.phase !== "over") return send(ws, { type: "error", message: "Game is not over." });
    const value = msg.value === true;
    if (Boolean(ws.seat.again) === value) return;
    ws.seat.again = value || undefined;
    return publish(room);
  }
  if (msg.type === "rename") return renameSeat(ws, room, msg);
  if (msg.type === "addBot") return addBot(ws, room);
  if (msg.type === "removeBot") return removeBot(ws, room, msg);
  if (msg.type === "start") return room.game ? send(ws, { type: "error", message: "Game already started." }) : void startGame(ws, room).catch((err) => console.error("start failed:", err));
  if (msg.type === "again") return void rematch(ws, room, msg.choice).catch((err) => console.error("again failed:", err));
  if (!room.game) return send(ws, { type: "error", message: "not ready" });
  if (!freshAction(ws, room, msg)) return void metrics.counters.actionsRefused++;
  // Every refusal of an intent is one `error` frame to its sender, so that is what tells a refused action from an accepted one.
  ws.refused = false;
  room.actedAt ??= ws.heardAt;
  try {
    intent(ws, room, msg);
  } finally {
    // An action that pushed no state has no broadcast to time. A win still being saved is timed when it goes out.
    if (!unsettled(room)) room.actedAt = undefined;
  }
  metrics.counters[ws.refused ? "actionsRefused" : "actionsAccepted"]++;
}

// One fresh gameplay intent from a seat: a time vote, a table trade or a move.
function intent(ws, room, msg) {
  if (msg.type === "turnExtensionAsk" || msg.type === "turnExtensionAnswer") {
    const error = msg.type === "turnExtensionAsk" ? extensions(room).ask(ws.seat, msg) : extensions(room).answer(ws.seat, msg);
    if (error) return send(ws, { type: "error", message: error });
    return; // The extension changed callback publishes the updated state.
  }
  if (msg.type === "tradeCounter") return counterAsk(ws, room, msg);
  if (msg.type === "tradeCounterAnswer") return counterAnswer(ws, room, msg);
  if (msg.type === "tradeCounterCancel") return counterCancel(ws, room, msg);
  if (msg.type === "tradeAsk") return ask(ws, room, msg);
  if (msg.type === "tradeAnswer") return answer(ws, room, msg);
  if (msg.type === "tradeCancel") return cancelOffer(ws, room, msg);
  return play(ws, room, msg);
}

// Answers which seats a lobby holds, without sitting down (docs/design/color-peek.md). The asker has no seat, so it gets
// what dims the swatches and nothing more: no names or pictures for whoever holds the code (G10). Those come with the
// `seats` broadcast after sitting down.
function peek(ws, msg) {
  const code = typeof msg.code === "string" ? msg.code.toUpperCase() : "";
  if (!JOIN_CODE.test(code)) return;
  const room = rooms.get(code);
  const seats = room && !room.game ? room.seats.map((s) => ({ id: s.id, color: s.color, ready: s.ready })) : [];
  // An expanded lobby names its six swatches, so a joiner can tell which are there to take; a classic peek is as before.
  send(ws, { type: "seats", code, seats, ...(room && !room.game && expandedRoom(room) ? { palette: EXPANDED_COLORS } : {}) });
}

// A rejoin found the seat's old socket still open. It may be a live second tab, or a link that died without closing, as when a
// phone moves from wifi to mobile data (#3054). Ping it: a pong means the seat is taken, silence cuts it, which frees the seat
// like any other drop, and then the rejoin goes ahead.
function checkOldSocket(ws, msg, old) {
  if (ws.checking) return;
  ws.checking = true;
  const done = (next) => {
    clearTimeout(timer);
    old.off("pong", alive);
    old.off("close", gone);
    ws.checking = false;
    if (ws.readyState !== ws.OPEN) return;
    try {
      next();
    } catch (err) {
      console.error("rejoin failed:", err);
      send(ws, { type: "error", message: "not ready" });
    }
  };
  const alive = () => done(() => send(ws, { type: "error", message: "Seat is taken." }));
  // Added after the connection's own "close" listener, so leave() has already held the seat. The socket may have sat down
  // elsewhere while it waited.
  const gone = () => done(() => ws.room || ws.watch || rejoin(ws, msg));
  const timer = setTimeout(() => old.terminate(), REJOIN_PONG_MS);
  old.on("pong", alive);
  old.on("close", gone);
  old.ping();
}

// hello {code, secret} puts a dropped player back in their own seat, even after the bot took over.
function rejoin(ws, msg) {
  const room = rooms.get(String(msg.code || "").toUpperCase());
  if (!room) return send(ws, { type: "error", message: "No table with that code" });
  // Before the seat is touched: a refused rejoin leaves the seat held, its timers running, for an updated page.
  if (refusesClient(ws, room, msg)) return;
  const seat = room.seats.find((s) => !s.bot && s.secret === msg.secret);
  if (!seat) return send(ws, { type: "error", message: "Seat is gone." });
  if (seat.ws && seat.ws.readyState === seat.ws.OPEN) return checkOldSocket(ws, msg, seat.ws);
  clearTimeout(seat.graceTimer);
  clearTimeout(seat.holdTimer);
  seat.graceTimer = seat.holdTimer = null;
  seat.ws = ws;
  seat.caps = Array.isArray(msg.caps) ? msg.caps.filter((c) => typeof c === "string") : [];
  seat.gone = null;
  metrics.counters.rejoins++;
  // Restore discovery after a reload, beside any newer open table.
  if (room.visibility === "open" && room.game?.phase !== "over") registerOpenTable(room);
  ws.room = room;
  ws.seat = seat;
  send(ws, { type: "welcome", proto: PROTO, serverSha: SERVER_SHA, serverNow: Date.now(), code: room.code, you: seat.id, host: seat.id === room.host, chat: room.chat, secret: seat.secret, hostTag: hostTag(seat.secret), ...HOLD_INFO, victoryTarget: room.victoryTarget ?? room.game?.victoryTarget ?? 10, wayfarerMode: room.wayfarerMode ?? room.game?.wayfarerMode ?? "on", numberTokens: tokensOf(room), ...expandedTag(room), ...fogTag(room) });
  say(room, `${seat.name} is back.`);
  publish(room);
  resendTtt(seat, send);
  if (!room.game) return;
  const p = room.game.players.find((x) => x.id === seat.pid);
  if (p?.kind === "bot") {
    room.game = { ...room.game, players: room.game.players.map((x) => (x === p ? { ...x, kind: "human", name: seat.name } : x)) };
  }
  room.recoveryPids = (room.recoveryPids ?? []).filter((pid) => pid !== seat.pid);
  // Other seats may have become bots while nobody was here to watch them play.
  const seen = room.game.log;
  const open = room.offer;
  runBots(room);
  for (const line of newLog(seen, room.game.log)) say(room, line);
  pushState(room);
  // An ask the bots just opened was broadcast to this socket already; only one open from before is re-sent.
  if (open && room.offer === open) resendOffer(ws, room, seat, open);
}

// A seat back inside an open ask sees the offer again with what is left of its window, then every No it missed, so its
// panel matches the table (#576). After the state, so the client has the names. The asker gets it back too (#1245): a
// person's offer holds, so the asker needs its card and Cancel again after a reload.
function resendOffer(ws, room, seat, offer) {
  const seconds = offer.until === null ? null : Math.max(0, Math.floor((offer.until - Date.now()) / 1000));
  send(ws, { type: "tradeOffer", tradeId: offer.tradeId, from: offer.from, give: offer.give, want: offer.want, seconds, ...(offer.counter ? { counter: true } : {}) });
  for (const by of offer.declined) {
    send(ws, { type: "tradeDeclined", tradeId: offer.tradeId, by, name: room.game.players.find((p) => p.id === by).name });
  }
  for (const counter of offer.counters.values()) send(ws, counterEvent(offer, counter));
}

function dropRoom(room) {
  shutRoom(room);
  unsave(room);
}

// The last step for a table whose timers keep failing (#3053). Its room file is renamed as it stands, never rewritten or
// deleted, so the game can be repaired by hand and the next start does not load it.
async function closeFailing(room) {
  shutRoom(room);
  console.error(`table ${room.code}: closed after ${TIMER_FAILS} failures in a row`);
  // A write in flight would put the file back after the rename.
  while (room.saving) await room.saving.catch(() => {});
  const name = `${room.code}.json`;
  if (existsSync(path.join(ROOMS, name))) keepAside(path.join(ROOMS, name), name, "its timers kept failing");
  // From here on a late durable write of this room removes its own file, as after unsave().
  room.dropped = true;
}

// Ends the table in memory: no timer of it runs again, nobody sits at it or watches it, and it is not saved again.
function shutRoom(room) {
  room.closed = true;
  rooms.delete(room.code);
  clearTimeout(room.saveTimer);
  room.saveTimer = null;
  unregisterOpenTable(room);
  room.extensions?.close();
  closeOffer(room);
  for (const seat of room.seats) {
    clearTimeout(seat.graceTimer);
    clearTimeout(seat.holdTimer);
    clearTimeout(seat.turnTimer);
    forgetAvatar(seat);
    const { ws } = seat;
    if (!ws) continue;
    ws.room = ws.seat = seat.ws = null;
    send(ws, { type: "error", message: "The table closed." });
    ws.close();
  }
  for (const ws of room.watchers) {
    send(ws, { type: "error", message: "The table closed." });
    ws.close();
  }
  room.watchers.clear();
}

// A seat with no socket: the bot takes it after the grace (in a game), and it is let go after the hold.
function hold(room, seat) {
  seat.ws = null;
  seat.gone = Date.now();
  // #1411: back before the next game, a player says again whether they want it.
  seat.again = undefined;
  // A rejoin clears both timers below, but not a second try after one of them failed (#3053): that one checks here.
  const { gone } = seat;
  const stillGone = (fn) => () => {
    if (!seat.ws && seat.gone === gone) fn();
  };
  // A dropped seat is the grace timer's business, never the turn timer's (#344).
  disarmTurn(seat);
  if (room.game) extensions(room).sync();
  if (room.game && room.game.phase !== "over" && seat.pid) seat.graceTimer = roomTimer(room, "takeover", seat.pid, () => takeOver(room, seat), GRACE_MS, stillGone(() => takeOver(room, seat)));
  seat.holdTimer = roomTimer(room, "hold", seat.pid ?? seat.id, () => letGo(room, seat), room.game ? HOLD_MS : LOBBY_HOLD_MS, stillGone(() => letGo(room, seat)));
  // Free the open-list slot when nobody is connected so a finished or abandoned table cannot block a new open host.
  maybeReleaseOpenSlot(room);
}

// The host role goes to the first seat with a socket; with none, to the first held seat.
function handOffHost(room) {
  const next = room.seats.find((s) => s.ws) ?? room.seats.find((s) => !s.bot);
  room.host = next.id;
  say(room, `${next.name} is now the host.`);
}

// The grace is over: the practice bot plays the seat so the table never waits longer than that.
function takeOver(room, seat) {
  seat.graceTimer = null;
  if (!room.game || room.game.phase === "over") return;
  const p = room.game.players.find((x) => x.id === seat.pid);
  if (!p || p.kind === "bot") return;
  metrics.counters.takeOver++;
  if (room.offer?.from === seat.pid) {
    const tradeId = room.offer.tradeId;
    closeOffer(room);
    broadcast(room, { type: "tradeClosed", tradeId });
  }
  room.recoveryPids = [...new Set([...(room.recoveryPids ?? []), seat.pid])].slice(-recoveryCap(room.game));
  // Assistance is marked for the outcome and never cleared by a rejoin; the frozen roster keeps the seat human (#889).
  room.assisted = [...new Set([...(room.assisted ?? []), seat.pid])];
  room.game = { ...room.game, players: room.game.players.map((x) => (x === p ? { ...x, kind: "bot", name: `${x.name} (bot)` } : x)) };
  const offer = room.offer;
  if (offer) {
    for (const counter of [...offer.counters.values()]) if (counter.by === seat.pid) counterClosed(room, offer, counter, "gone");
  }
  seat.needs = undefined;
  say(room, `${seat.name} is played by the bot until they return.`);
  publish(room);
  // The seat was a person's when the offer opened, so no bot timer answers for it. The bot says No here, as it does to every
  // offer while it stands in, or the offer would wait for this seat for good (#3200).
  if (offer && room.offer === offer) respond(room, seat.pid, false);
  // With nobody connected, the bots wait too: a rejoin runs them.
  if (!room.seats.some((s) => s.ws)) return;
  const seen = room.game.log;
  runBots(room);
  for (const line of newLog(seen, room.game.log)) say(room, line);
  pushState(room);
}

// The hold is over: the seat is let go for good. The bot keeps playing the player.
function letGo(room, seat) {
  metrics.counters.letGo++;
  clearTimeout(seat.graceTimer);
  forgetAvatar(seat);
  closeTtt([seat], "left", seat, send);
  room.seats = room.seats.filter((s) => s !== seat);
  if (!room.seats.some((s) => !s.bot)) return dropRoom(room);
  if (!room.game) say(room, `${seat.name} left.`);
  if (room.host === seat.id) handOffHost(room);
  publish(room);
}

// The Leave button in the lobby: the seat goes now, so it never blocks Start. A dropped socket is held instead
// (leave), so a locked phone keeps its seat. In a game, Leave is a drop like any other: the seat is held for a rejoin.
function leaveOnPurpose(ws, room) {
  if (room.game) return;
  const seat = ws.seat;
  if (seat.ws !== ws) return;
  ws.room = ws.seat = null;
  seat.ws = null;
  letGo(room, seat);
  maybeReleaseOpenSlot(room);
}

function leave(ws) {
  if (ws.watch) {
    const room = ws.watch;
    ws.watch = null;
    if (!room.watchers.delete(ws) || !rooms.has(room.code)) return;
    watchersChanged(room, "A watcher left.");
    return;
  }
  const room = ws.room;
  if (!room) return;
  const seat = ws.seat;
  // A socket replaced by a rejoin closing late must not touch the seat it no longer holds.
  if (seat.ws !== ws) return;
  if (room.game && seat.pid) {
    hold(room, seat);
    say(room, `${seat.name} lost connection.`);
    publish(room);
    return;
  }
  // In the lobby the seat is held too, so a locked phone keeps its seat; it cannot be ready while away.
  seat.ready = false;
  hold(room, seat);
  say(room, `${seat.name} lost connection.`);
  // A held host hands the role to a live seat now and does not get it back on return.
  if (room.host === seat.id && room.seats.some((s) => s.ws)) handOffHost(room);
  publish(room);
}

// terminate() fires "close", so leave() holds the seat and starts the grace like any other drop.
const pinger = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) {
      ws.terminate();
      continue;
    }
    ws.alive = false;
    ws.ping();
  }
}, PING_MS);
pinger.unref();
wss.on("close", () => clearInterval(pinger));

// The saved rooms are copied aside before load() can rewrite, rename or drop one (#2400).
// This must stay synchronous: load() sweeps temp files first, and an await before it lets the profile store start a write
// whose temp file the sweep would then delete.
backupRooms(ROOMS);
await load();
await redactBackups(ROOMS, profiles.tombstoned);
// Pending outcomes are replayed once before the host listens (#890); anything left retries in the background.
await recordPending();
// The port was free at the start; another program can still have taken it since. First in line, because the socket server
// throws the same error.
server.prependOnceListener("error", (e) => {
  if (e.code === "EADDRINUSE") stopBusy();
  throw e;
});
server.listen(PORT, () => console.log(`host listening ${server.address().port}`));
