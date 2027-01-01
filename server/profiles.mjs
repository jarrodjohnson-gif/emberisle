// Player profiles (#762, docs/design/profiles.md): the host's private store, PIN hashing, device credentials and PIN budgets.
// Socket handling lives in profile-protocol.mjs. Nothing here goes into game, seat or watcher state.
import { createHash, randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, unlinkSync, writeSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { LOGIN, TOKEN } from "../src/lib/net/proto.ts";
import { isProfileSongId } from "../src/lib/profile-songs.ts";

export const SCHEMA = 1;
// "Authentication boundaries": OWASP's scrypt row, one derivation at a time, eight more waiting, overflow refused before hashing.
export const SCRYPT = { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 };
const KEY_LEN = 32;
const SALT_LEN = 16;
export const HASH_QUEUE = 8;
// PIN budgets (#770): five failures per 15 minutes then a 15-minute cooldown, ten per rolling day, thirty per profile for good.
export const WINDOW_MS = 15 * 60 * 1000;
export const WINDOW_FAILS = 5;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const DAY_FAILS = 10;
export const LIFETIME_FAILS = 30;
export const DEVICE_MS = 90 * DAY_MS;
export const DEVICE_MAX = 5;
// Former logins one profile may keep reserved by renaming (#1069, owner decision 2026-11-06).
export const RESERVED_PER_PROFILE = 5;
// Failures against logins nobody holds are kept too (the same answer and the same work), but only this many names.
const UNKNOWN_MAX = 1024;
// The permanent recovery code (#1437, docs/design/recovery-code-1070): six symbols from these thirty, never 0, O, 1, I, L
// or U. Its own budget beside the PIN's: three wrong in 15 minutes then a 15-minute wait, five a rolling day, ten per code.
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CODE_LIMITS = { window: 3, day: 5, life: 10 };
const PIN_LIMITS = { window: WINDOW_FAILS, day: DAY_FAILS, life: LIFETIME_FAILS };
const FILE = "profiles.json";
const LOCK = "writer.lock";

export class ProfileError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

// Display text: controls stripped, spaces collapsed, trimmed, capped (the seat name's own cleaning, server/host.mjs seatName).
export function cleanLine(raw, max) {
  if (typeof raw !== "string" || raw.length > 4 * max) return null;
  return Array.from(raw.replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/ {2,}/g, " ").trim()).slice(0, max).join("").trimEnd();
}

export function normLogin(raw) {
  if (typeof raw !== "string" || raw.length > 64) return null;
  const login = raw.trim().toLowerCase();
  return login.length >= 3 && login.length <= 24 && LOGIN.test(login) ? login : null;
}

export const validPin = (pin) => typeof pin === "string" && /^[0-9]{4}$/.test(pin);
// A typed code: lower case works, spaces and dashes are dropped. Anything outside the thirty symbols is refused.
export function normCode(raw) {
  if (typeof raw !== "string" || raw.length > 32) return null;
  const code = raw.replace(/[\s-]/g, "").toUpperCase();
  return /^[2-9A-HJKMNP-TV-Z]{6}$/.test(code) ? code : null;
}
const newCode = () => Array.from({ length: 6 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
export const digest = (token) => createHash("sha256").update(token).digest("hex");

// Only the owner sees this, and only these fields. Verifiers, devices, budgets and media bindings never leave the store.
// pinMustChange is omitted from the projection when false to preserve the stable OWNER_KEYS allowlist for existing tests.
export function ownerView(p) {
  const out = {
    profileId: p.id,
    displayName: p.displayName,
    login: p.login,
    color: p.color,
    backupColor: p.backupColor,
    catchphrase: p.catchphrase,
    winSongId: isProfileSongId(p.winSongId) ? p.winSongId : null,
  };
  if (p.pinMustChange) out.pinMustChange = true;
  return out;
}

// What a table sees of a profile bound to a seat (#764): the opaque id and display name, nothing else.
export function seatView(p) {
  return { profileId: p.id, displayName: p.displayName };
}

// The public card a table may ask for (#764). No login, colours, devices, budgets or media bindings.
export function publicCard(p) {
  return { profileId: p.id, displayName: p.displayName, catchphrase: p.catchphrase };
}

// Logins are player-chosen keys ("constructor" is a valid one), so every map lookup reads own properties only.
const has = (o, k) => Object.hasOwn(o, k);
const own = (o, k) => (Object.hasOwn(o, k) ? o[k] : undefined);
const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const isStr = (v, max) => typeof v === "string" && Array.from(v).length <= max;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function validGuard(g) {
  return plain(g) && Array.isArray(g.times) && g.times.every(isTime) && plain(g.pending) && Object.values(g.pending).every(isTime) && Number.isSafeInteger(g.lifetime) && g.lifetime >= 0;
}
const validVerifier = (v) => plain(v) && v.alg === "scrypt" && Number.isSafeInteger(v.N) && Number.isSafeInteger(v.r) && Number.isSafeInteger(v.p) && isStr(v.salt, 64) && isStr(v.hash, 64);

// Completed results (#890, profiles.md "Host storage and completed results"). Optional: a store that has recorded nothing
// has none of these maps. `receipts` holds each game's immutable fingerprint, `results` its display rows, and `records` each
// profile's ordered result references with the aggregates committed alongside them.
const HEX64 = /^[0-9a-f]{64}$/;
const count = (n) => Number.isSafeInteger(n) && n >= 0;
function validResults(doc) {
  const { receipts = {}, results = {}, records = {} } = doc;
  if (!plain(receipts) || !plain(results) || !plain(records)) return false;
  for (const [id, r] of Object.entries(receipts)) if (!UUID.test(id) || !plain(r) || !HEX64.test(r.fingerprint) || !isTime(r.at) || !has(results, id)) return false;
  const row = (p) => plain(p) && (p.profileId === null || (typeof p.profileId === "string" && UUID.test(p.profileId))) && typeof p.name === "string" && typeof p.color === "string" && (p.kind === "human" || p.kind === "bot") && Number.isSafeInteger(p.points) && typeof p.won === "boolean" && typeof p.assisted === "boolean";
  for (const [id, r] of Object.entries(results)) {
    if (!UUID.test(id) || !plain(r) || r.gameId !== id || !has(receipts, id) || !isTime(r.startedAt) || !isTime(r.endedAt) || !(r.victoryTarget === null || count(r.victoryTarget))) return false;
    if (!Array.isArray(r.players) || !r.players.every(row)) return false;
  }
  for (const [id, r] of Object.entries(records)) {
    if (!UUID.test(id) || !plain(r) || !Array.isArray(r.history) || new Set(r.history).size !== r.history.length) return false;
    if (!r.history.every((g) => typeof g === "string" && has(results, g) && results[g].players.some((p) => p.profileId === id))) return false;
    if (!["games", "wins", "losses", "streak"].every((k) => count(r[k])) || !(r.lastPlayed === null || isTime(r.lastPlayed))) return false;
  }
  return true;
}

// A store this host did not write, or cannot read, is refused whole: profiles go dark, guests still play, and the file is
// left as it was for repair. An empty leaderboard is never a fallback.
export function validDoc(doc, colors) {
  if (!plain(doc) || doc.schemaVersion !== SCHEMA) return false;
  for (const k of ["profiles", "logins", "reservedLogins", "tombstones", "devices", "unknownLogins"]) if (!plain(doc[k])) return false;
  for (const [id, p] of Object.entries(doc.profiles)) {
    if (!UUID.test(id) || !plain(p) || p.id !== id) return false;
    if (!isStr(p.displayName, 16) || !p.displayName || own(doc.logins, p.login) !== id || !LOGIN.test(p.login)) return false;
    if (!colors.includes(p.color) || !colors.includes(p.backupColor) || p.color === p.backupColor) return false;
    if (!isStr(p.catchphrase, 80) || !(p.winSongId === null || isStr(p.winSongId, 64)) || !(p.mediaKey === null || isStr(p.mediaKey, 64))) return false;
    if (!isTime(p.createdAt) || !isTime(p.updatedAt) || !validGuard(p.guard)) return false;
    const v = p.pin;
    if (!plain(v) || v.alg !== "scrypt" || !Number.isSafeInteger(v.N) || !Number.isSafeInteger(v.r) || !Number.isSafeInteger(v.p) || !isStr(v.salt, 64) || !isStr(v.hash, 64)) return false;
    // pinMustChange and tempPinExpiresAt are optional (default false / null for records written before #763).
    if (p.pinMustChange !== undefined && typeof p.pinMustChange !== "boolean") return false;
    if (p.tempPinExpiresAt !== undefined && p.tempPinExpiresAt !== null && !isTime(p.tempPinExpiresAt)) return false;
    if (p.pinMustChange && !isTime(p.tempPinExpiresAt)) return false;
    // #1437: the recovery code's verifier and its own budget, both optional (absent before this feature).
    if (p.recovery !== undefined && !(validVerifier(p.recovery) && isTime(p.recovery.at))) return false;
    if (p.recoveryGuard !== undefined && !validGuard(p.recoveryGuard)) return false;
  }
  for (const [login, id] of Object.entries(doc.logins)) if (!LOGIN.test(login) || own(doc.profiles, id)?.login !== login) return false;
  for (const [login, id] of Object.entries(doc.reservedLogins)) if (!LOGIN.test(login) || !UUID.test(id) || has(doc.logins, login)) return false;
  for (const [id, at] of Object.entries(doc.tombstones)) if (!UUID.test(id) || !isTime(at) || has(doc.profiles, id)) return false;
  for (const [d, dev] of Object.entries(doc.devices)) {
    if (!/^[0-9a-f]{64}$/.test(d) || !plain(dev) || !has(doc.profiles, dev.profileId) || !isTime(dev.createdAt) || !isTime(dev.expiresAt)) return false;
  }
  for (const [login, g] of Object.entries(doc.unknownLogins)) if (!LOGIN.test(login) || has(doc.logins, login) || !validGuard(g)) return false;
  // Code budgets for unknown logins, and for profiles that have no code yet (so a held login is allowed here).
  const ur = doc.unknownRecovery ?? {};
  if (!plain(ur) || !Object.entries(ur).every(([login, g]) => LOGIN.test(login) && validGuard(g))) return false;
  return validResults(doc);
}

// The counting policy this host knows (host.mjs COUNT_POLICY); an outcome frozen under any other is refused, not guessed at.
const RESULT_POLICY = 1;
export const HISTORY_PAGE = 20;

// The receipt fingerprint: SHA-256 of the frozen outcome with its keys sorted, hashed once, before any redaction. A redacted
// outcome carries that original hash, so a stale unredacted copy of the same game still matches its receipt.
// The embedded hash is trusted unchecked. That is safe only because pending outcomes and room files are written by this host,
// never sent by a client. A hand-edited one is not trusted for a recorded game: it differs from the receipt, so recording
// refuses it as a conflict and nothing changes.
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v !== null && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v);
}
export const fingerprint = (outcome) => (typeof outcome.fingerprint === "string" && HEX64.test(outcome.fingerprint) ? outcome.fingerprint : createHash("sha256").update(canonical(outcome)).digest("hex"));

// Profile deletion (#891, profiles.md "Host administration and privacy"): a deleted profile's display row keeps its colour,
// kind, points and result for the other players, and loses its profile id and name. `gone(id)` says whether id is deleted.
export const DELETED_NAME = "Deleted player";
export function redactRows(rows, gone) {
  let changed = false;
  for (const p of rows) {
    if (typeof p?.profileId !== "string" || !gone(p.profileId)) continue;
    p.profileId = null;
    p.name = DELETED_NAME;
    changed = true;
  }
  return changed;
}
// A redacted copy of a frozen outcome, fingerprinted first, or null when it names no deleted profile.
export function redactOutcome(o, gone) {
  const out = structuredClone(o);
  out.fingerprint = fingerprint(o);
  return redactRows(out.players, gone) ? out : null;
}
// A file kept only for repair by hand (#1393), a fenced room or an unreadable pending outcome, as text. Every object in it
// that names a deleted profile loses its id and name, wherever it sits. If a deleted profile's id is still in the text,
// because it does not parse or holds the id somewhere else, the whole text is replaced. Returns the new text, or null when
// nothing names a deleted profile. A frozen outcome is fingerprinted first, so a restored copy still matches its receipt (#2997).
// The host writes ids in lower case; a file edited by hand may not, so an id counts in any case.
export function redactText(text, deleted) {
  const gone = (id) => deleted(id.toLowerCase());
  let out = null;
  try {
    const v = JSON.parse(text);
    let changed = false;
    const walk = (x) => {
      if (x === null || typeof x !== "object") return;
      // A roster has a gameId and players too, but no endedAt.
      if (x.gameId !== undefined && x.endedAt !== undefined && Array.isArray(x.players) && x.players.some((p) => typeof p?.profileId === "string" && gone(p.profileId))) x.fingerprint = fingerprint(x);
      if (typeof x.profileId === "string" && gone(x.profileId)) {
        x.profileId = null;
        if ("name" in x) x.name = DELETED_NAME;
        changed = true;
      }
      for (const y of Object.values(x)) walk(y);
    };
    walk(v);
    if (changed) out = JSON.stringify(v);
  } catch {}
  if ((out ?? text).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi)?.some(gone)) return JSON.stringify({ redacted: "this file named a deleted profile" });
  return out;
}

// "Which results count": an eligible game credits its starting humans that were bound to a profile. Guests and original bots
// get nothing; a seat the bot finished for keeps its human row and is marked assisted.
const credited = (o) => (o.eligible === true ? o.players.filter((p) => p.kind === "human" && typeof p.profileId === "string") : []);

// Streaks follow host completion time, then game id for equal times, so a late older result lands in its place.
function tally(r, results, profileId) {
  r.history.sort((a, b) => results[a].endedAt - results[b].endedAt || (a < b ? -1 : a > b ? 1 : 0));
  const won = (g) => results[g].players.some((p) => p.profileId === profileId && p.won);
  r.games = r.history.length;
  r.wins = r.history.filter(won).length;
  r.losses = r.games - r.wins;
  let streak = 0;
  for (let i = r.history.length - 1; i >= 0 && won(r.history[i]); i--) streak++;
  r.streak = streak;
  r.lastPlayed = r.games ? results[r.history.at(-1)].endedAt : null;
}

// The owner's aggregates. Win rate is derived, one decimal, and null before the first counted game.
function recordView(r) {
  const games = r?.games ?? 0;
  const wins = r?.wins ?? 0;
  return { games, wins, losses: r?.losses ?? 0, winRate: games ? Math.round((1000 * wins) / games) / 10 : null, streak: r?.streak ?? 0, lastPlayed: r?.lastPlayed ?? null };
}

// One row of the owner's history: final scores and starting names only. No profile ids, seats, pids, seeds or secrets.
function historyRow(res, profileId) {
  const mine = res.players.find((p) => p.profileId === profileId);
  return {
    gameId: res.gameId,
    startedAt: res.startedAt,
    endedAt: res.endedAt,
    durationMs: res.endedAt - res.startedAt,
    victoryTarget: res.victoryTarget,
    won: mine.won,
    points: mine.points,
    assisted: mine.assisted,
    players: res.players.map((p) => ({ name: p.name, color: p.color, kind: p.kind, points: p.points, won: p.won })),
  };
}

// Apply validated text/colour fields to a profile record inside a mutate callback. Login renames are handled separately.
function _applyEditFields(p, f, colors) {
  if (f.winSongId !== undefined) {
    if (f.winSongId !== null && !isProfileSongId(f.winSongId)) throw new ProfileError("invalid");
    p.winSongId = f.winSongId;
  }
  if (f.displayName !== undefined) {
    const v = cleanLine(f.displayName, 16);
    if (!v) throw new ProfileError("invalid");
    p.displayName = v;
  }
  if (f.catchphrase !== undefined) {
    const v = f.catchphrase === null ? "" : cleanLine(f.catchphrase, 80);
    if (v === null) throw new ProfileError("invalid");
    p.catchphrase = v;
  }
  if (f.color !== undefined) {
    if (!colors.includes(f.color)) throw new ProfileError("invalid");
    p.color = f.color;
  }
  if (f.backupColor !== undefined) {
    if (!colors.includes(f.backupColor)) throw new ProfileError("invalid");
    p.backupColor = f.backupColor;
  }
  if ((f.color !== undefined || f.backupColor !== undefined) && p.color === p.backupColor) throw new ProfileError("invalid");
}

const emptyDoc = () => ({ schemaVersion: SCHEMA, profiles: {}, logins: {}, reservedLogins: {}, tombstones: {}, devices: {}, unknownLogins: {} });
const newGuard = () => ({ times: [], pending: {}, lifetime: 0 });

const publishedOwners = new Set();

// Publish a complete, nonempty owner directory. Empty-file PID publication is not exclusive (#1021).
function takeLock(dir) {
  const file = path.join(dir, LOCK);
  let candidate = mkdtempSync(path.join(dir, ".writer-"));
  const owner = `owner-${process.pid}-${randomBytes(12).toString("hex")}`;
  const changed = (e) => ["ENOENT", "EEXIST", "ENOTEMPTY", "ENOTDIR", "EISDIR", "EPERM"].includes(e.code);
  try {
    const fd = openSync(path.join(candidate, owner), "wx", 0o600);
    try {
      writeSync(fd, String(process.pid));
      fsyncSync(fd);
    } finally { closeSync(fd); }
    for (let tries = 0; tries < 4; tries++) {
      try {
        // Rename can replace an empty directory, but never another published, nonempty owner.
        renameSync(candidate, file);
        candidate = null;
        publishedOwners.add(owner);
        // Leave ownership until the process is dead: pending native writes must not outlive exclusion.
        return true;
      } catch (e) { if (!changed(e)) throw e; }
      try {
        const stat = lstatSync(file);
        if (stat.isDirectory()) {
          const entries = readdirSync(file);
          if (entries.length) {
            const match = entries.length === 1 && /^owner-([1-9][0-9]*)-[0-9a-f]{24}$/.exec(entries[0]);
            if (!match) return false;
            const pid = Number(match[1]);
            // A prior process can have our PID after a container restart. Our own published markers stay live.
            const reusedPid = pid === process.pid && !publishedOwners.has(entries[0]);
            if (!Number.isSafeInteger(pid) || (!reusedPid && alive(pid))) return false;
            // A stale contender knows only this unique dead marker. It cannot unlink a new owner's marker.
            unlinkSync(path.join(file, entries[0]));
          }
          rmdirSync(file);
        } else if (stat.isFile()) {
          // Upgrade a dead legacy PID file. An empty/malformed file may still be in publication: refuse it.
          const pid = Number(readFileSync(file, "utf8"));
          if (!Number.isSafeInteger(pid) || pid <= 0 || alive(pid)) return false;
          unlinkSync(file); // If another contender published a directory, unlink refuses it.
        } else return false;
      } catch (e) { if (!changed(e)) throw e; }
    }
    return false;
  } finally {
    if (candidate) rmSync(candidate, { recursive: true, force: true });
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

// A change must hold the host's one thread for the change, not for the whole store (#3179). So a change edits a draft: each
// map (profiles, results...) is a shallow copy made when the change first asks for it, and an entry in it is cloned when the
// change first reads it. Entries nobody read are the committed ones, shared and never written to. Dropping the draft
// undoes everything. To scan many entries without cloning them, read through look(), and never write to what it gives.
const LOOK = Symbol("look");
const look = (map) => map?.[LOOK] ?? map ?? {};
function draftOf(doc) {
  const next = { ...doc };
  const maps = new Map();
  const d = new Proxy(next, {
    get(_, name) {
      if (!plain(next[name])) return next[name];
      if (!maps.has(name)) {
        const live = next[name];
        const copy = (next[name] = { ...live });
        maps.set(name, new Proxy(copy, {
          get(_, k) {
            if (k === LOOK) return copy;
            const v = copy[k];
            if (v === null || typeof v !== "object" || own(live, k) !== v) return v;
            return (copy[k] = structuredClone(v));
          },
        }));
      }
      return maps.get(name);
    },
    // A map the change makes itself (`??= {}`) is all its own.
    set(_, name, v) {
      next[name] = v;
      maps.set(name, v);
      return true;
    },
  });
  return { d, next };
}

// JSON.stringify(doc), in pieces, so the thread is free while each one is written. An entry's text is kept with the entry
// object itself: a change always replaces the object, so its text can't go stale, and it is freed with it.
const PIECE = 64 * 1024;
function* storeText(doc, texts) {
  const textOf = (v) => {
    if (v === null || typeof v !== "object") return JSON.stringify(v);
    let t = texts.get(v);
    if (t === undefined) texts.set(v, (t = JSON.stringify(v)));
    return t;
  };
  let out = "{";
  let comma = "";
  for (const [name, map] of Object.entries(doc)) {
    if (map === undefined) continue;
    out += `${comma}${JSON.stringify(name)}:`;
    comma = ",";
    if (!plain(map)) {
      out += JSON.stringify(map);
      continue;
    }
    let sep = "{";
    for (const k of Object.keys(map)) {
      const t = textOf(map[k]);
      if (t === undefined) continue; // As JSON.stringify leaves out an undefined value.
      out += `${sep}${JSON.stringify(k)}:${t}`;
      sep = ",";
      if (out.length >= PIECE) {
        yield out;
        out = "";
      }
    }
    out += sep === "{" ? "{}" : "}";
  }
  yield `${out}}`;
}

// Temp file, sync, rename, then sync the directory: a commit is acknowledged only once it would survive power loss.
// A rename may have taken effect even when it rejects. Never reuse the old in-memory snapshot after that boundary.
class UncertainProfileWrite extends Error {}

// `pieces` is the file's text, in order; the thread is free between one piece and the next.
async function writeDurable(dir, name, pieces) {
  const tmp = path.join(dir, `.${name}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  const fh = await fs.open(tmp, "wx", 0o600);
  try {
    try {
      await fh.writeFile(pieces);
      await fh.sync();
    } finally {
      await fh.close();
    }
    try {
      await fs.rename(tmp, path.join(dir, name));
      if (process.platform === "win32") return; // Windows cannot sync a directory; result-journal.mjs skips it too.
      const d = await fs.open(dir, "r");
      try {
        await d.sync();
      } finally {
        await d.close();
      }
    } catch (e) {
      throw new UncertainProfileWrite(e.message, { cause: e });
    }
  } catch (e) {
    // Cleanup must preserve the original failure and its retry or fencing behavior.
    await fs.unlink(tmp).catch(() => {});
    throw e;
  }
}

// When the 15-minute window, the day or the lifetime budget refuses another PIN attempt. Reserved attempts count as failures.
// `L` is the PIN's limits unless a recovery code passes its own (CODE_LIMITS).
function refused(g, now, lifetime, L = PIN_LIMITS) {
  const held = Object.keys(g.pending).length;
  if (lifetime && g.lifetime + held >= L.life) return true;
  const day = g.times.filter((t) => now - t < DAY_MS).length;
  if (day + held >= L.day) return true;
  const recent = g.times.filter((t) => now - t < WINDOW_MS).length;
  if (recent + held >= L.window) return true;
  // The fifth failure inside 15 minutes (the third, for a code) starts a 15-minute cooldown from that failure.
  const t = [...g.times].sort((a, b) => a - b);
  for (let i = L.window - 1; i < t.length; i++) if (t[i] - t[i - L.window + 1] < WINDOW_MS && now < t[i] + WINDOW_MS) return true;
  return false;
}

function fail(g, at, lifetime) {
  g.times.push(at);
  if (lifetime) g.lifetime += 1;
}

function prune(d, now) {
  const old = (t) => now - t >= DAY_MS;
  const trim = (g) => (g.times = g.times.filter((t) => !old(t)));
  for (const [k, dev] of Object.entries(look(d.devices))) if (dev.expiresAt <= now) delete d.devices[k];
  for (const [id, p] of Object.entries(look(d.profiles))) {
    if (p.guard.times.some(old)) trim(d.profiles[id].guard);
    if (p.recoveryGuard?.times.some(old)) trim(d.profiles[id].recoveryGuard);
  }
  // Code budgets keep their life count: an unknown login's entry goes only once it holds nothing at all.
  for (const [map, life] of [[d.unknownLogins, false], [d.unknownRecovery, true]]) {
    for (const [login, g] of Object.entries(look(map))) {
      if (g.times.every(old) && !Object.keys(g.pending).length && !(life && g.lifetime)) delete map[login];
      else if (g.times.some(old)) trim(map[login]);
    }
  }
}

// Signs a profile out everywhere.
function dropDevices(d, profileId) {
  for (const [k, v] of Object.entries(look(d.devices))) if (v.profileId === profileId) delete d.devices[k];
}

// Opens the store at `dir`. Always returns a store; `store.ready` is false (and every call refuses) when the directory is held
// by another host, unreadable, or holds a schema this host does not know. `fault(point)` lets a proof fail or kill the host
// at "receipt-before" (inside the result transaction, before its write) and "receipt-after" (once it has committed), and
// likewise at "delete-before" and "delete-after" around the deletion transaction (#891).
export function openProfiles(dir, { colors, clock = Date.now, fault = () => {} } = {}) {
  let doc = null;
  let reason = null;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!takeLock(dir)) reason = "locked";
    else {
      let text = null;
      try {
        text = readFileSync(path.join(dir, FILE), "utf8");
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
      const parsed = text === null ? emptyDoc() : JSON.parse(text);
      if (validDoc(parsed, colors)) doc = parsed;
      else reason = "schema";
    }
  } catch (e) {
    reason = reason ?? "unreadable";
    console.error("profiles: store unavailable:", e.message);
  }
  if (reason) {
    console.error(`profiles: store unavailable (${reason}); guests can still play`);
    if (reason === "locked") console.error(`profiles: lock refused at ${path.join(dir, LOCK)}; stop every host using this store, then remove this lock path and retry`);
  }

  // Writes are serialized across every caller. Each mutation runs on a draft; the live store changes only after the draft is
  // durably on disk, so it stands still while the file is written in pieces. Failures before replacement leave the old
  // snapshot usable; uncertain replacements fence every caller until a clean reload, so no queued write can roll the file
  // back from stale memory.
  let chain = Promise.resolve();
  const texts = new WeakMap();
  function mutate(fn) {
    const run = chain.then(async () => {
      if (!doc) throw new ProfileError("unavailable");
      const { d, next } = draftOf(doc);
      const out = fn(d, clock());
      try {
        await writeDurable(dir, FILE, storeText(next, texts));
      } catch (e) {
        if (e instanceof UncertainProfileWrite) {
          doc = null;
          reason = "unreadable";
        }
        console.error("profiles: write failed:", e.message);
        throw new ProfileError("unavailable");
      }
      doc = next;
      return out;
    });
    chain = run.catch(() => {});
    return run;
  }

  // A crash between reserving an attempt and recording its result leaves the reservation: count it as the failure it may have been.
  if (doc) {
    // Code tries count for life against unknown logins too (#1437), so both kinds of code budget recover as life failures.
    const codeGuards = (d) => [...Object.values(d.profiles).flatMap((p) => (p.recoveryGuard ? [p.recoveryGuard] : [])), ...Object.values(d.unknownRecovery ?? {})];
    const stale = [...Object.values(doc.profiles).map((p) => [p.guard, true]), ...Object.values(doc.unknownLogins).map((g) => [g, false]), ...codeGuards(doc).map((g) => [g, true])];
    if (stale.some(([g]) => Object.keys(g.pending).length)) {
      mutate((d) => {
        for (const p of Object.values(d.profiles)) for (const [rid, at] of Object.entries(p.guard.pending)) (fail(p.guard, at, true), delete p.guard.pending[rid]);
        for (const g of Object.values(d.unknownLogins)) for (const [rid, at] of Object.entries(g.pending)) (fail(g, at, false), delete g.pending[rid]);
        for (const g of codeGuards(d)) for (const [rid, at] of Object.entries(g.pending)) (fail(g, at, true), delete g.pending[rid]);
      }).catch(() => {});
    }
  }

  // The hash queue: one derivation running, HASH_QUEUE waiting. A slot is claimed before any budget is reserved.
  let load = 0;
  const waiting = [];
  let running = false;
  // A creation with a recovery code, and a recovery, claim two places at once (#1437).
  const claim = (n = 1) => (load + n <= 1 + HASH_QUEUE ? ((load += n), true) : false);
  function derive(pin, salt, params) {
    return new Promise((resolve, reject) => {
      waiting.push({ pin, salt, params, resolve, reject });
      pump();
    });
  }
  function pump() {
    if (running || !waiting.length) return;
    running = true;
    const job = waiting.shift();
    const { N, r, p } = job.params;
    const finish = (err, key) => {
      running = false;
      load--;
      if (err) job.reject(err);
      else job.resolve(key);
      pump();
    };
    // Bad stored parameters make scrypt throw at once rather than call back; the queue must still move on.
    try {
      scrypt(job.pin, job.salt, KEY_LEN, { N, r, p, maxmem: SCRYPT.maxmem }, finish);
    } catch (e) {
      finish(e);
    }
  }
  // An unknown login is checked against this, so it costs the same work as a real one.
  const dummy = { alg: "scrypt", N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, salt: randomBytes(SALT_LEN).toString("base64"), hash: randomBytes(KEY_LEN).toString("base64") };

  async function verifier(pin) {
    const salt = randomBytes(SALT_LEN);
    const key = await derive(pin, salt, SCRYPT);
    return { alg: "scrypt", N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, salt: salt.toString("base64"), hash: key.toString("base64") };
  }

  function issue(d, profileId, now) {
    const token = randomBytes(32).toString("base64url");
    d.devices[digest(token)] = { profileId, createdAt: now, expiresAt: now + DEVICE_MS };
    const mine = Object.entries(look(d.devices)).filter(([, v]) => v.profileId === profileId).sort((a, b) => a[1].createdAt - b[1].createdAt);
    for (const [k] of mine.slice(0, Math.max(0, mine.length - DEVICE_MAX))) delete d.devices[k];
    return { token, expiresAt: now + DEVICE_MS };
  }

  const creating = new Set();

  // `recovery`: also make the profile's recovery code (#1437), which the reply carries once. The profile connection always
  // asks for one; a store-level create without it stands for a profile made before the feature.
  async function create(f, { recovery = false } = {}) {
    if (!doc) throw new ProfileError("unavailable");
    const displayName = cleanLine(f.displayName, 16);
    const login = normLogin(f.login);
    const catchphrase = f.catchphrase === undefined || f.catchphrase === null ? "" : cleanLine(f.catchphrase, 80);
    const color = colors.includes(f.color) ? f.color : null;
    if (!displayName || !login || !validPin(f.pin) || f.pinConfirm !== f.pin || !color || catchphrase === null) throw new ProfileError("invalid");
    let backupColor = f.backupColor ?? null;
    if (backupColor !== null && (!colors.includes(backupColor) || backupColor === color)) throw new ProfileError("invalid");
    backupColor ??= colors.find((c) => c !== color);
    // The login is held from here, so a second creation racing this one is refused now, not after both have hashed.
    if (creating.has(login) || has(doc.logins, login) || has(doc.reservedLogins, login)) throw new ProfileError("loginTaken");
    if (!claim(recovery ? 2 : 1)) throw new ProfileError("busy");
    creating.add(login);
    try {
      const code = recovery ? newCode() : null;
      const [pin, codeVerifier] = await Promise.all([verifier(f.pin), code ? verifier(code) : null]);
      return await mutate((d, now) => {
        if (has(d.logins, login) || has(d.reservedLogins, login)) throw new ProfileError("loginTaken");
        const id = randomUUID();
        delete d.unknownLogins[login];
        if (d.unknownRecovery) delete d.unknownRecovery[login];
        d.profiles[id] = { id, displayName, login, color, backupColor, catchphrase, winSongId: null, mediaKey: null, createdAt: now, updatedAt: now, pin, guard: newGuard() };
        if (codeVerifier) Object.assign(d.profiles[id], { recovery: { ...codeVerifier, at: now }, recoveryGuard: newGuard() });
        d.logins[login] = id;
        return { profile: ownerView(d.profiles[id]), ...issue(d, id, now), recoverySetAt: codeVerifier ? now : null, ...(code ? { recoveryCode: code } : {}) };
      });
    } finally {
      creating.delete(login);
    }
  }

  async function login(rawLogin, pinText) {
    if (!doc) throw new ProfileError("unavailable");
    const name = normLogin(rawLogin);
    if (!name || !validPin(pinText)) throw new ProfileError("invalid");
    if (!claim()) throw new ProfileError("busy");
    // Reserve one attempt against every budget, durably, before any hashing.
    let held;
    try {
      held = await mutate((d, now) => {
        prune(d, now);
        const id = own(d.logins, name) ?? null;
        let g;
        if (id) g = d.profiles[id].guard;
        else {
          const keys = Object.keys(d.unknownLogins);
          if (!has(d.unknownLogins, name) && keys.length >= UNKNOWN_MAX) delete d.unknownLogins[keys[0]];
          if (!has(d.unknownLogins, name)) d.unknownLogins[name] = newGuard();
          g = d.unknownLogins[name];
        }
        if (refused(g, now, Boolean(id))) return null;
        const rid = randomUUID();
        g.pending[rid] = now;
        return { id, rid, pin: id ? d.profiles[id].pin : dummy };
      });
    } catch (e) {
      load--;
      throw e;
    }
    if (!held) {
      load--;
      throw new ProfileError("signInFailed");
    }
    let ok = false;
    try {
      const key = await derive(pinText, Buffer.from(held.pin.salt, "base64"), held.pin);
      const want = Buffer.from(held.pin.hash, "base64");
      ok = Boolean(held.id) && key.length === want.length && timingSafeEqual(key, want);
    } catch (e) {
      console.error("profiles: hash failed:", e.message);
    }
    // Stored under older parameters: rehash now that the PIN is known good. A failure here keeps the old verifier.
    let upgraded = null;
    if (ok && (held.pin.N !== SCRYPT.N || held.pin.r !== SCRYPT.r || held.pin.p !== SCRYPT.p) && claim()) upgraded = await verifier(pinText).catch(() => null);
    // The failure is committed before it is answered, so a refusal is never lost to a mutation that threw.
    const out = await mutate((d, now) => {
      const p = held.id ? d.profiles[held.id] : null;
      const g = p ? p.guard : own(d.unknownLogins, name);
      const reservation = g?.pending[held.rid];
      if (g) {
        const at = g.pending[held.rid];
        delete g.pending[held.rid];
        // A success frees its own reservation and nothing else; a failure stays counted in every window.
        if (!ok && at !== undefined) fail(g, at, Boolean(p));
      }
      if (!ok || !p || reservation === undefined || own(d.logins, name) !== p.id || !samePin(p, held)) return null;
      // Expired temporary PIN: the verifier is no longer valid; treat as a failed login.
      // This counts as a guessing failure (contract §4 and §6 of expired-temp-PIN; see localResetPin comment).
      if (p.pinMustChange && p.tempPinExpiresAt !== null && p.tempPinExpiresAt <= now) {
        if (g) fail(g, now, true);
        return null;
      }
      if (upgraded) p.pin = upgraded;
      return { profile: ownerView(p), ...issue(d, p.id, now), recoverySetAt: setAt(p) };
    });
    if (!out) throw new ProfileError("signInFailed");
    return out;
  }

  // The device credential's profile, or null. Never touches PIN budgets.
  function validate(token) {
    if (!doc || typeof token !== "string" || !TOKEN.test(token)) return null;
    const dev = own(doc.devices, digest(token));
    if (!dev || dev.expiresAt <= clock() || !has(doc.profiles, dev.profileId)) return null;
    return dev.profileId;
  }

  function resume(token) {
    if (!doc) throw new ProfileError("unavailable");
    const id = validate(token);
    if (!id) throw new ProfileError("signedOut");
    const p = doc.profiles[id];
    if (p.pinMustChange && p.tempPinExpiresAt <= clock()) throw new ProfileError("signInFailed");
    return { profile: ownerView(p), expiresAt: doc.devices[digest(token)].expiresAt, recoverySetAt: setAt(p) };
  }

  // Revokes this one credential. Other devices and every seat secret are untouched.
  async function logout(token) {
    if (!doc) throw new ProfileError("unavailable");
    if (!validate(token)) return false;
    return mutate((d) => {
      delete d.devices[digest(token)];
      return true;
    });
  }

  // A rejection is returned from mutate, then thrown only after its reservation/budget write commits.
  const editResult = out => {
    if (out.error) throw new ProfileError(out.error);
    return out;
  };
  const samePin = (p, held) => p.pin.hash === held.pin.hash && p.pin.salt === held.pin.salt;
  // When the profile's recovery code was made, or null. Only the owner's own session carries it.
  const setAt = (p) => p.recovery?.at ?? null;
  async function reserveEdit(token, id) {
    return mutate((d, now) => {
      prune(d, now);
      if (validate(token) !== id) return { error: "signedOut" };
      const p = d.profiles[id];
      if (refused(p.guard, now, true)) return { error: "signInFailed" };
      const rid = randomUUID();
      p.guard.pending[rid] = now;
      return { rid, pin: p.pin };
    });
  }
  async function editAttempt(token, id, pinText) {
    if (!claim()) throw new ProfileError("busy");
    let held;
    try { held = await reserveEdit(token, id); }
    catch (e) { load--; throw e; }
    if (held.error) { load--; throw new ProfileError(held.error); }
    let ok = false;
    try {
      const key = await derive(pinText, Buffer.from(held.pin.salt, "base64"), held.pin);
      const want = Buffer.from(held.pin.hash, "base64");
      ok = key.length === want.length && timingSafeEqual(key, want);
    } catch {}
    return { ...held, ok };
  }

  // Login renames require the current PIN; ordinary text edits require an active credential.
  async function profileEdit(token, f) {
    if (!doc) throw new ProfileError("unavailable");
    const id = validate(token);
    if (!id) throw new ProfileError("signedOut");
    if (doc.profiles[id].pinMustChange) throw new ProfileError("mustChangePin");
    if (!plain(f)) throw new ProfileError("invalid");
    _applyEditFields(structuredClone(doc.profiles[id]), f, colors);
    const newLogin = f.login !== undefined ? normLogin(f.login) : undefined;
    if (f.login !== undefined && !newLogin) throw new ProfileError("invalid");
    const isRename = newLogin !== undefined && newLogin !== doc.profiles[id].login;
    if (isRename && !validPin(f.pin)) throw new ProfileError("invalid");
    const held = isRename ? await editAttempt(token, id, f.pin) : null;
    return editResult(await mutate((d, now) => {
      const p = d.profiles[id];
      if (!p) return { error: "signedOut" };
      const at = held ? p.guard.pending[held.rid] : undefined;
      if (held) delete p.guard.pending[held.rid];
      // Recheck after queued writes and hashing: a reset/logout/PIN change may have revoked us.
      if (validate(token) !== id || (held && (at === undefined || !samePin(p, held)))) return { error: "signedOut" };
      if (p.pinMustChange) return { error: "mustChangePin" };
      if (held && p.guard.lifetime >= LIFETIME_FAILS) return { error: "signInFailed" };
      if (held && !held.ok) { fail(p.guard, at, true); return { error: "signInFailed" }; }
      // #1069: renaming back to one of this profile's own former logins releases that reservation. Any other rename adds one,
      // and is refused once the profile holds RESERVED_PER_PROFILE; no old reservation is ever evicted to make room.
      const renaming = isRename && newLogin !== p.login;
      const reclaim = renaming && own(d.reservedLogins, newLogin) === id;
      if (renaming && !reclaim && (has(d.logins, newLogin) || has(d.reservedLogins, newLogin))) return { error: "loginTaken" };
      if (renaming && !reclaim && Object.values(d.reservedLogins).filter((v) => v === id).length >= RESERVED_PER_PROFILE) return { error: "loginLimit" };
      const edited = structuredClone(p);
      try { _applyEditFields(edited, f, colors); }
      catch (e) { if (e instanceof ProfileError) return { error: e.code }; throw e; }
      if (renaming) {
        if (reclaim) delete d.reservedLogins[newLogin];
        delete d.unknownLogins[newLogin];
        if (d.unknownRecovery) delete d.unknownRecovery[newLogin];
        d.reservedLogins[p.login] = id;
        delete d.logins[p.login];
        edited.login = newLogin;
        d.logins[newLogin] = id;
      }
      edited.updatedAt = now;
      d.profiles[id] = edited;
      return { profile: ownerView(edited), expiresAt: d.devices[digest(token)].expiresAt, recoverySetAt: setAt(edited) };
    }));
  }

  // Keep all guessing budgets; revoke every device and issue only the changing device a replacement.
  async function profileChangePin(token, currentPin, newPin, newPinConfirm) {
    if (!doc) throw new ProfileError("unavailable");
    const id = validate(token);
    if (!id) throw new ProfileError("signedOut");
    if (!validPin(currentPin) || !validPin(newPin) || newPin !== newPinConfirm) throw new ProfileError("invalid");
    if (doc.profiles[id].guard.lifetime >= LIFETIME_FAILS) throw new ProfileError("pinLocked");
    // After a local reset the profile has no code: changing the temporary PIN makes a new one (#1437, question 4).
    const code = doc.profiles[id].pinMustChange ? newCode() : null;
    const held = await editAttempt(token, id, currentPin);
    let newVerifier = null;
    let codeVerifier = null;
    let hashBusy = false;
    if (held.ok) {
      if (claim(code ? 2 : 1)) [newVerifier, codeVerifier] = await Promise.all([verifier(newPin).catch(() => null), code ? verifier(code).catch(() => null) : null]);
      else hashBusy = true;
    }
    return editResult(await mutate((d, now) => {
      const p = d.profiles[id];
      if (!p) return { error: "signedOut" };
      const at = p.guard.pending[held.rid];
      delete p.guard.pending[held.rid];
      if (validate(token) !== id || at === undefined || !samePin(p, held)) return { error: "signedOut" };
      if (p.guard.lifetime >= LIFETIME_FAILS) return { error: "pinLocked" };
      if (!held.ok || (p.pinMustChange && p.tempPinExpiresAt <= now)) {
        fail(p.guard, at, true);
        return { error: "signInFailed" };
      }
      if (hashBusy) return { error: "busy" };
      if (!newVerifier) return { error: "unavailable" };
      const minted = Boolean(code && p.pinMustChange);
      if (minted && !codeVerifier) return { error: "unavailable" };
      if (minted) mint(d, p, codeVerifier, now);
      p.pin = newVerifier;
      p.pinMustChange = false;
      p.tempPinExpiresAt = null;
      p.updatedAt = now;
      dropDevices(d, id);
      return { profile: ownerView(p), ...issue(d, id, now), recoverySetAt: setAt(p), ...(minted ? { recoveryCode: code } : {}) };
    }));
  }

  // A new code replaces the old one at once and starts fresh counters: ten tries per code. Code tries this profile took
  // while it had no code (counted like an unknown login's) go with it.
  function mint(d, p, v, now) {
    p.recovery = { ...v, at: now };
    p.recoveryGuard = newGuard();
    if (d.unknownRecovery) delete d.unknownRecovery[p.login];
  }

  // New recovery code (#1437): the signed-in owner, with the current PIN. A wrong PIN counts against the PIN budget, as on
  // Change PIN, so a stolen remembered device can't mint a code. Refused under a PIN life lock and while a temporary PIN
  // waits to be changed (that change makes the code).
  async function newRecoveryCode(token, pinText) {
    if (!doc) throw new ProfileError("unavailable");
    const id = validate(token);
    if (!id) throw new ProfileError("signedOut");
    if (!validPin(pinText)) throw new ProfileError("invalid");
    if (doc.profiles[id].pinMustChange) throw new ProfileError("mustChangePin");
    if (doc.profiles[id].guard.lifetime >= LIFETIME_FAILS) throw new ProfileError("pinLocked");
    const held = await editAttempt(token, id, pinText);
    const code = newCode();
    let codeVerifier = null;
    let hashBusy = false;
    if (held.ok) {
      if (claim()) codeVerifier = await verifier(code).catch(() => null);
      else hashBusy = true;
    }
    return editResult(await mutate((d, now) => {
      const p = d.profiles[id];
      if (!p) return { error: "signedOut" };
      const at = p.guard.pending[held.rid];
      delete p.guard.pending[held.rid];
      if (validate(token) !== id || at === undefined || !samePin(p, held)) return { error: "signedOut" };
      if (p.guard.lifetime >= LIFETIME_FAILS) return { error: "pinLocked" };
      if (!held.ok) {
        fail(p.guard, at, true);
        return { error: "signInFailed" };
      }
      if (p.pinMustChange) return { error: "mustChangePin" };
      if (hashBusy) return { error: "busy" };
      if (!codeVerifier) return { error: "unavailable" };
      mint(d, p, codeVerifier, now);
      p.updatedAt = now;
      return { code, setAt: now };
    }));
  }

  // Forgot your PIN (#1437): the login, its profile's code and a new PIN. Refusals must look and take the same time, so
  // nobody learns which logins are real or have a code:
  //   1. The new PIN's format and confirmation are checked first. A bad one costs no code try and says nothing of the code.
  //   2. A spent or locked budget still runs one hash, against the dummy, then answers like a wrong code.
  //   3. Unknown logins, and profiles with no code yet, count against unknownRecovery[login] with the same 3, 5 and 10.
  // A right code sets the new PIN, signs every other device out and signs this one in. The code stays. It never refills the
  // PIN budget or clears a PIN lock: under a PIN life lock a right code is refused with pinLocked, so only its holder learns
  // of the lock.
  async function recover(rawLogin, rawCode, newPin, newPinConfirm) {
    if (!doc) throw new ProfileError("unavailable");
    const name = normLogin(rawLogin);
    const code = normCode(rawCode);
    if (!name || !code || !validPin(newPin) || newPin !== newPinConfirm) throw new ProfileError("invalid");
    // Two places: the code check, then the new PIN's verifier (given back at once when the code is wrong).
    if (!claim(2)) throw new ProfileError("busy");
    let held;
    try {
      held = await mutate((d, now) => {
        prune(d, now);
        const id = own(d.logins, name) ?? null;
        const p = id ? d.profiles[id] : null;
        let g;
        if (p?.recovery) g = p.recoveryGuard ??= newGuard();
        else {
          const u = (d.unknownRecovery ??= {});
          const keys = Object.keys(u);
          if (!has(u, name) && keys.length >= UNKNOWN_MAX) delete u[keys[0]];
          if (!has(u, name)) u[name] = newGuard();
          g = u[name];
        }
        if (refused(g, now, true, CODE_LIMITS)) return { id: null, rid: null, v: dummy };
        const rid = randomUUID();
        g.pending[rid] = now;
        return p?.recovery ? { id, rid, v: p.recovery } : { id: null, rid, v: dummy };
      });
    } catch (e) {
      load -= 2;
      throw e;
    }
    let ok = false;
    try {
      const key = await derive(code, Buffer.from(held.v.salt, "base64"), held.v);
      const want = Buffer.from(held.v.hash, "base64");
      ok = Boolean(held.id) && key.length === want.length && timingSafeEqual(key, want);
    } catch (e) {
      console.error("profiles: hash failed:", e.message);
    }
    let fresh = null;
    if (ok) fresh = await verifier(newPin).catch(() => null);
    else load--;
    // The failure is committed before it is answered. Hashing ran outside this write, so check again that the login still
    // names this profile and that its code is still the one tested (as samePin does for PINs); else nothing is saved.
    return editResult(await mutate((d, now) => {
      const p = held.id ? own(d.profiles, held.id) : null;
      const g = held.id ? p?.recoveryGuard : own(d.unknownRecovery ?? {}, name);
      const at = held.rid ? g?.pending[held.rid] : undefined;
      if (at !== undefined) {
        delete g.pending[held.rid];
        if (!ok) fail(g, at, true);
      }
      if (!ok || !p || at === undefined || own(d.logins, name) !== p.id || p.recovery?.salt !== held.v.salt || p.recovery?.hash !== held.v.hash) return { error: "recoverFailed" };
      if (p.guard.lifetime >= LIFETIME_FAILS) return { error: "pinLocked" };
      if (!fresh) return { error: "unavailable" };
      p.pin = fresh;
      p.pinMustChange = false;
      p.tempPinExpiresAt = null;
      p.updatedAt = now;
      dropDevices(d, p.id);
      return { profile: ownerView(p), ...issue(d, p.id, now), recoverySetAt: p.recovery.at };
    }));
  }

  // Local admin only: clear all failure counters and the lifetime lock, revoke all devices, and issue a temporary
  // 4-digit PIN that must be changed before ordinary profile access. The returned plaintext PIN must be shown
  // only to the verified owner through a private channel; it expires after 15 minutes.
  //
  // Expired-temporary-PIN contract: when tempPinExpiresAt passes without a successful changePin —
  //   1. The previous PIN is NOT restored.
  //   2. Revoked devices are NOT restored.
  //   3. Ordinary profile access is NOT granted.
  //   4. The temporary verifier becomes invalid: login fails with signInFailed.
  //   5. Profile remains recoverable only by another verified local reset.
  //   6. Failure budgets stay cleared from the reset; expiry itself does NOT add to lifetime count.
  async function localResetPin(profileId) {
    if (!doc) throw new ProfileError("unavailable");
    if (!has(doc.profiles, profileId)) throw new ProfileError("notFound");
    const tempPin = String(randomInt(10000)).padStart(4, "0");
    if (!claim()) throw new ProfileError("busy");
    const pin = await verifier(tempPin);
    return mutate((d, now) => {
      const p = d.profiles[profileId];
      if (!p) throw new ProfileError("notFound");
      // Clear all failure budgets and the lifetime lock.
      p.guard = newGuard();
      // Delete the recovery code and its counters (#1437); changing the temporary PIN makes a new one.
      delete p.recovery;
      delete p.recoveryGuard;
      if (d.unknownRecovery) delete d.unknownRecovery[p.login];
      // Revoke all devices.
      dropDevices(d, profileId);
      // Set temp PIN and require change before ordinary access.
      p.pin = pin;
      p.pinMustChange = true;
      p.tempPinExpiresAt = now + 15 * 60 * 1000;
      p.updatedAt = now;
      return { tempPin, expiresAt: p.tempPinExpiresAt };
    });
  }

  // Local admin only (#891): what deleting this profile touches, for the owner to check before confirming.
  function deletionPreview(profileId) {
    if (!doc) throw new ProfileError("unavailable");
    if (typeof profileId !== "string" || !has(doc.profiles, profileId)) throw new ProfileError("notFound");
    const p = doc.profiles[profileId];
    return {
      profileId,
      displayName: p.displayName,
      login: p.login,
      createdAt: p.createdAt,
      devices: Object.values(doc.devices).filter((v) => v.profileId === profileId).length,
      games: recordOf(profileId)?.games ?? 0,
      resultRows: Object.values(doc.results ?? {}).filter((r) => r.players.some((x) => x.profileId === profileId)).length,
      winSongId: p.winSongId,
      mediaKey: p.mediaKey,
    };
  }

  // Local admin only (#891): one serialized transaction, so it never interleaves with a result commit. The UUID tombstone,
  // device revocation and login reservation land in the same durable write as the redaction of every stored result row,
  // so no restart sees a half-deleted store. Receipts and the other players' rows and records are not touched. Pending
  // outcomes and saved rooms live outside this store; the host redacts them against the tombstone before it serves anything.
  async function deleteProfile(profileId) {
    if (!doc) throw new ProfileError("unavailable");
    if (typeof profileId !== "string" || !has(doc.profiles, profileId)) throw new ProfileError("notFound");
    const out = await mutate((d, now) => {
      const p = own(d.profiles, profileId);
      if (!p) throw new ProfileError("notFound");
      d.tombstones[profileId] = now;
      dropDevices(d, profileId);
      delete d.logins[p.login];
      d.reservedLogins[p.login] = profileId;
      delete d.profiles[profileId];
      if (d.records) delete d.records[profileId];
      let rows = 0;
      const mine = (x) => x.profileId === profileId;
      for (const [g, r] of Object.entries(look(d.results))) if (r.players.some(mine) && redactRows(d.results[g].players, (id) => id === profileId)) rows++;
      fault("delete-before");
      return { resultRows: rows };
    });
    fault("delete-after");
    return out;
  }

  // Steps 5 and 6 of "Exactly-once recording": one serialized transaction inserts the game's unique receipt, its result rows
  // and every credited profile's aggregates, or nothing at all. The live store, and so every query, changes only once that
  // is durable. Returns "excluded" for a game that credits no profile (nothing is written), "duplicate" when the receipt
  // already holds this fingerprint, and "committed". A different fingerprint for a recorded game is ProfileError("conflict")
  // and changes nothing; an unknown policy or a profile bound twice in one game is ProfileError("invalid").
  // A profile that no longer exists gets no attribution; its row keeps no profile id. A deleted one (#891) loses its name too,
  // so a stale outcome replayed after deletion cannot bring it back.
  async function recordOutcome(o) {
    if (o.policy !== RESULT_POLICY) throw new ProfileError("invalid");
    const rows = credited(o);
    if (!rows.length) return "excluded";
    if (new Set(rows.map((p) => p.profileId)).size !== rows.length) throw new ProfileError("invalid");
    if (!doc) throw new ProfileError("unavailable");
    const fp = fingerprint(o);
    const seen = (d) => (d.receipts && has(d.receipts, o.gameId) ? d.receipts[o.gameId] : null);
    if (seen(doc)) {
      if (seen(doc).fingerprint !== fp) throw new ProfileError("conflict");
      return "duplicate";
    }
    const out = await mutate((d, now) => {
      if (seen(d)) {
        if (seen(d).fingerprint !== fp) throw new ProfileError("conflict");
        return "duplicate";
      }
      const live = new Set(rows.map((p) => p.profileId).filter((id) => has(d.profiles, id)));
      d.receipts ??= {};
      d.results ??= {};
      d.records ??= {};
      d.receipts[o.gameId] = { fingerprint: fp, at: now };
      d.results[o.gameId] = {
        gameId: o.gameId,
        startedAt: o.startedAt,
        endedAt: o.endedAt,
        victoryTarget: count(o.victoryTarget) ? o.victoryTarget : null,
        players: o.players.map((p) => ({
          profileId: rows.includes(p) && live.has(p.profileId) ? p.profileId : null,
          name: typeof p.profileId === "string" && has(d.tombstones, p.profileId) ? DELETED_NAME : p.name,
          color: p.color,
          kind: p.kind,
          points: p.points,
          won: p.won,
          assisted: p.assisted,
        })),
      };
      for (const id of live) {
        const r = has(d.records, id) ? d.records[id] : (d.records[id] = { games: 0, wins: 0, losses: 0, streak: 0, lastPlayed: null, history: [] });
        r.history.push(o.gameId);
        tally(r, look(d.results), id);
      }
      fault("receipt-before");
      return "committed";
    });
    if (out === "committed") fault("receipt-after");
    return out;
  }

  // Owner-only reads (#890): the credential's own profile, never another's, and only from the committed store.
  function owner(token) {
    if (!doc) throw new ProfileError("unavailable");
    const id = validate(token);
    if (!id) throw new ProfileError("signedOut");
    if (doc.profiles[id].pinMustChange) throw new ProfileError("mustChangePin");
    return id;
  }
  const recordOf = (id) => (doc.records && has(doc.records, id) ? doc.records[id] : null);

  // Newest first, HISTORY_PAGE rows a page. `before` is the last game id of the previous page; `next` is null on the last.
  function ownHistory(token, before) {
    const id = owner(token);
    if (!(before === undefined || before === null || (typeof before === "string" && UUID.test(before)))) throw new ProfileError("invalid");
    const list = recordOf(id)?.history ?? [];
    const end = before ? list.indexOf(before) : list.length;
    if (end < 0) throw new ProfileError("invalid");
    const page = list.slice(Math.max(0, end - HISTORY_PAGE), end).reverse();
    return { rows: page.map((g) => historyRow(doc.results[g], id)), next: end > HISTORY_PAGE ? page.at(-1) : null };
  }

  // The group Wins board (#767, profiles.md "Profile and Wins surfaces"): every profile with a counted game, by wins
  // descending, games ascending, then id. Equal wins share a rank. Aggregates and display names only, HISTORY_PAGE rows a
  // page; `after` is the number of rows already shown. No id, login, colour or history leaves the store.
  // The offset is not a snapshot: a game committing between two page loads can move one profile across the page edge, so
  // that row shows twice or not at all until the board is opened again. A key cursor would not prevent that either.
  function winsBoard(token, after) {
    const me = owner(token);
    if (!(after === undefined || after === null || (Number.isSafeInteger(after) && after >= 0))) throw new ProfileError("invalid");
    const list = Object.entries(doc.records ?? {})
      .filter(([id, r]) => r.games > 0 && has(doc.profiles, id))
      .sort(([a, x], [b, y]) => y.wins - x.wins || x.games - y.games || (a < b ? -1 : a > b ? 1 : 0));
    // Rank is one more than the number of profiles with more wins; the list is sorted, so one pass sets them all.
    const ranks = [];
    list.forEach(([, r], i) => ranks.push(i && list[i - 1][1].wins === r.wins ? ranks[i - 1] : i + 1));
    const start = after ?? 0;
    const rows = list.slice(start, start + HISTORY_PAGE).map(([id, r], i) => {
      const { games, wins, losses, winRate, streak } = recordView(r);
      return { rank: ranks[start + i], displayName: doc.profiles[id].displayName, games, wins, losses, winRate, streak, you: id === me };
    });
    return { rows, next: start + HISTORY_PAGE < list.length ? start + HISTORY_PAGE : null };
  }

  return {
    get ready() {
      return Boolean(doc);
    },
    get reason() {
      return reason;
    },
    create,
    login,
    resume,
    logout,
    profileEdit,
    profileChangePin,
    newRecoveryCode,
    recover,
    localResetPin,
    // For the next profile children (#763, #764): credential checks, private reads and serialized durable writes.
    validate,
    profile: (id) => (doc && typeof id === "string" && has(doc.profiles, id) ? structuredClone(doc.profiles[id]) : null),
    lookupLogin: (login) => (doc && typeof login === "string" ? (own(doc.logins, login) ?? null) : null),
    pinLocked: (id) => Boolean(doc && typeof id === "string" && has(doc.profiles, id) && doc.profiles[id].guard.lifetime >= LIFETIME_FAILS),
    mutate,
    claimHash: claim,
    verifier,
    recordOutcome,
    ownRecord: (token) => recordView(recordOf(owner(token))),
    ownHistory,
    winsBoard,
    // A profile's committed win total, for the win screen of a recorded game (#767); null when the profile is gone.
    committedWins: (id) => (doc && typeof id === "string" && has(doc.profiles, id) ? (recordOf(id)?.wins ?? 0) : null),
    // The rivals extra: `a`'s recorded games against `b`. Only a game one of them won and the other lost counts. `streak` is
    // the run that is still going: above zero for `a`'s wins, below zero for `b`'s.
    versus(a, b) {
      const out = { won: 0, lost: 0, streak: 0 };
      if (!doc || a === b) return out;
      for (const id of recordOf(a)?.history ?? []) {
        const row = (who) => doc.results[id].players.find((p) => p.profileId === who);
        if (!row(b) || row(a).won === row(b).won) continue;
        const side = row(a).won ? 1 : -1;
        out[side > 0 ? "won" : "lost"]++;
        out.streak = Math.sign(out.streak) === side ? out.streak + side : side;
      }
      return out;
    },
    // A recorded game's receipt, or null: the host fences a stale snapshot of any game that has one.
    receipt: (id) => (doc?.receipts && typeof id === "string" && has(doc.receipts, id) ? { fingerprint: doc.receipts[id].fingerprint } : null),
    deletionPreview,
    deleteProfile,
    // Whether id was deleted (#891). Internal only: tombstones never reach a public projection.
    tombstoned: (id) => Boolean(doc && typeof id === "string" && has(doc.tombstones, id)),
  };
}
