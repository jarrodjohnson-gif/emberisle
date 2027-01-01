// The profile connection (#762, docs/design/profiles.md "Protocol and seat recovery"): a seatless socket that creates, signs in,
// resumes and signs out a profile. It never opens, joins, watches or recovers a table, and table sockets never carry these frames.
import { allow } from "./chat.mjs";
import { ProfileError, publicCard, seatView } from "./profiles.mjs";

// recoveryV1 (#1437): profileRecover and profileNewCode. Profile frames are versioned by caps, never by PROTO.
export const CAPS = ["profilesV1", "recoveryV1"];
export const PROFILE_TYPES = new Set(["profileHello", "profileCreate", "profileLogin", "profileResume", "profileLogout", "profileEdit", "profileChangePin", "profileRecord", "profileHistory", "profileWins", "profileRecover", "profileNewCode"]);

// What a refused request says. Sign-in failures share one message: a wrong PIN, an unknown login and a spent budget look alike.
const MESSAGES = {
  invalid: "Check the highlighted fields.",
  loginTaken: "Choose another login.",
  loginLimit: "You have changed your login too often. You can switch back to an old one.",
  signInFailed: "Couldn't sign in. Check your login and PIN, or try again later.",
  signedOut: "Signed out on this device. Sign in again.",
  busy: "The host is busy. Try again in a moment.",
  slowDown: "Slow down.",
  https: "Profiles need the HTTPS link. You can still play as a guest.",
  origin: "Profiles need the HTTPS link. You can still play as a guest.",
  unavailable: "Profiles unavailable on this host.",
  tableSocket: "Profiles use their own connection.",
  pinLocked: "PIN changes are locked. Contact the host for a verified local reset.",
  mustChangePin: "Change your PIN before continuing.",
  notFound: "Profile not found.",
  // A wrong code, an unknown or former login, a profile with no code, a spent budget and a locked code all read alike.
  recoverFailed: "Couldn't use that code. Check your login and code, or try again later.",
};

const AUTH_PER_MIN = 20;
// Reads with a valid credential (#3085) don't spend the 20: friends on one Wi-Fi share an address. Opening the sheet takes four.
const READS = new Set(["profileResume", "profileRecord", "profileHistory", "profileWins"]);
// More than one socket can ask for in a minute (10 at once, then 1 a second), so only a flood over several sockets meets it.
const READS_PER_PROFILE = 80;
const READS_PER_ADDRESS = 240;
const CREATE_PER_HOUR = 3;
// Recovery code tries per address (#1437), right or wrong, inside the 20 a minute. In memory only, like the others.
const RECOVER_PER_HOUR = 5;
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const IDLE_MS = 10 * 60 * 1000;
const LOOPBACK = new Set(["127.0.0.1", "::1"]);
const LOOPBACK_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

function hostnameOf(host) {
  if (typeof host !== "string" || !host) return null;
  return URL.parse(`http://${host}`)?.hostname ?? null;
}

// Whether this socket may carry a PIN or a device credential ("Authentication boundaries"). Decided once, at the upgrade.
// - Direct TLS: an encrypted socket whose page is https on this same host.
// - Cloudflare tunnel: cloudflared's loopback hop, with the edge's cf-connecting-ip and X-Forwarded-Proto: https, and an https
//   page on the host the visitor asked for. Only loopback is trusted for those headers (#581); a direct peer's copies mean nothing.
// - Explicit loopback development (PROFILES_DEV=1): page and socket both on loopback, with no forwarding headers at all.
// Anything else, including plain same-Wi-Fi ws:// and the production localhost link, stays guest-only.
export function profileGate(req, dev = false) {
  const h = req.headers;
  const origin = typeof h.origin === "string" ? URL.parse(h.origin) : null;
  const host = typeof h.host === "string" ? h.host.toLowerCase() : "";
  const peer = String(req.socket.remoteAddress ?? "").toLowerCase().replace(/^::ffff:/, "");
  const loop = LOOPBACK.has(peer);
  const cf = loop && typeof h["cf-connecting-ip"] === "string" && h["cf-connecting-ip"] !== "";
  const sameHttps = Boolean(origin) && origin.protocol === "https:" && origin.host === host;
  if (req.socket.encrypted) return sameHttps ? { credentials: true } : { credentials: false, reason: "origin" };
  if (cf && h["x-forwarded-proto"] === "https") return sameHttps ? { credentials: true } : { credentials: false, reason: "origin" };
  const forwarded = h["cf-connecting-ip"] !== undefined || h["x-forwarded-for"] !== undefined || h["x-forwarded-proto"] !== undefined;
  if (dev && loop && !forwarded && origin?.protocol === "http:" && LOOPBACK_NAMES.has(origin.hostname) && LOOPBACK_NAMES.has(hostnameOf(host))) {
    return { credentials: true };
  }
  return { credentials: false, reason: "https" };
}

// Sliding-window counts per normalized address (ipKey). Loopback without a tunnel header has no key, so no address bucket.
function windowed(limit, span) {
  const map = new Map();
  // `spend` false asks whether there is room without using any.
  return (key, now, spend = true, held = 0) => {
    if (!key) return true;
    if (map.size > 4096) for (const [k, ts] of map) if (!ts.some((t) => now - t < span)) map.delete(k);
    const ts = (map.get(key) ?? []).filter((t) => now - t < span);
    if (ts.length + held >= limit) return (map.set(key, ts), false);
    if (!spend) return true;
    ts.push(now);
    map.set(key, ts);
    return true;
  };
}

const reqId = (id) => (typeof id === "string" && id.length <= 64) || Number.isSafeInteger(id) ? id : null;

// Every reply is built here, field by field, from the store's owner view. Nothing is spread from a stored record.
function session(id, out, withCredential) {
  const p = out.profile;
  const msg = {
    type: "profileSession",
    id,
    profile: {
      profileId: p.profileId,
      displayName: p.displayName,
      login: p.login,
      color: p.color,
      backupColor: p.backupColor,
      catchphrase: p.catchphrase,
      winSongId: p.winSongId,
    },
    expiresAt: out.expiresAt,
  };
  // pinMustChange is omitted when false to keep the stable profile projection for existing clients.
  if (p.pinMustChange) msg.profile.pinMustChange = true;
  if (withCredential) msg.credential = out.token;
  // #1437: beside `profile`, not in it. The code itself rides only on the reply that made it.
  msg.recoverySetAt = out.recoverySetAt ?? null;
  if (typeof out.recoveryCode === "string") msg.recoveryCode = out.recoveryCode;
  return msg;
}

export function profileHandler(store, send) {
  const authOk = windowed(AUTH_PER_MIN, MINUTE);
  const profileReadOk = windowed(READS_PER_PROFILE, MINUTE);
  const addressReadOk = windowed(READS_PER_ADDRESS, MINUTE);
  const createOk = windowed(CREATE_PER_HOUR, HOUR);
  const creating = new Map();
  const recoverOk = windowed(RECOVER_PER_HOUR, HOUR);
  const refuse = (ws, id, code) => send(ws, { type: "profileError", id, code, message: MESSAGES[code] ?? MESSAGES.unavailable });

  // Which limits a request spends (docs/design/profiles.md "Authentication boundaries"). The address's 20 come first for every
  // request: once they are spent, no credential is looked at. No address (loopback development) means no limit here.
  function withinLimits(ws, msg, now) {
    if (!ws.ipKey) return true;
    if (!authOk(ws.ipKey, now, false)) return false;
    const reader = READS.has(msg.type) ? store.validate(msg.credential) : null;
    if (!reader) return authOk(ws.ipKey, now);
    // The profile's own limit first, so reads it refuses take nothing from the others at this address.
    return profileReadOk(reader, now) && addressReadOk(ws.ipKey, now);
  }

  async function run(ws, msg, id) {
    const now = Date.now();
    if (msg.type === "profileHello") {
      const available = store.ready && ws.profileGate.credentials;
      return send(ws, { type: "profileHello", id, caps: CAPS, available, reason: available ? null : store.ready ? ws.profileGate.reason : "unavailable" });
    }
    // Refused before the credential is looked at: the host never acts on a PIN or token that came the wrong way.
    if (!ws.profileGate.credentials) return refuse(ws, id, ws.profileGate.reason);
    if (!store.ready) return refuse(ws, id, "unavailable");
    if (!withinLimits(ws, msg, now)) return refuse(ws, id, "slowDown");
    if (msg.type === "profileCreate") {
      const key = ws.ipKey;
      const held = creating.get(key) ?? 0;
      if (!createOk(key, now, false, held)) return refuse(ws, id, "slowDown");
      // Keep a slot while the store works. Only a successful creation spends it.
      if (key) creating.set(key, held + 1);
      try {
        const out = await store.create({
          displayName: msg.displayName,
          login: msg.login,
          pin: msg.pin,
          pinConfirm: msg.pinConfirm,
          color: msg.color,
          backupColor: msg.backupColor,
          catchphrase: msg.catchphrase,
        }, { recovery: true });
        createOk(key, Date.now());
        return send(ws, session(id, out, true));
      } finally {
        if (key) {
          const left = creating.get(key) - 1;
          if (left) creating.set(key, left);
          else creating.delete(key);
        }
      }
    }
    if (msg.type === "profileRecover") {
      if (!recoverOk(ws.ipKey, now)) return refuse(ws, id, "slowDown");
      return send(ws, session(id, await store.recover(msg.login, msg.code, msg.newPin, msg.newPinConfirm), true));
    }
    if (msg.type === "profileNewCode") {
      const out = await store.newRecoveryCode(msg.credential, msg.pin);
      return send(ws, { type: "profileRecoveryCode", id, code: out.code, setAt: out.setAt });
    }
    if (msg.type === "profileLogin") return send(ws, session(id, await store.login(msg.login, msg.pin), true));
    if (msg.type === "profileResume") return send(ws, session(id, store.resume(msg.credential), false));
    if (msg.type === "profileLogout") {
      await store.logout(msg.credential);
      return send(ws, { type: "profileLoggedOut", id });
    }
    if (msg.type === "profileEdit") {
      const out = await store.profileEdit(msg.credential, {
        winSongId: msg.winSongId,
        displayName: msg.displayName,
        login: msg.login,
        pin: msg.pin,
        color: msg.color,
        backupColor: msg.backupColor,
        catchphrase: msg.catchphrase,
      });
      return send(ws, session(id, out, false));
    }
    if (msg.type === "profileChangePin") {
      const out = await store.profileChangePin(msg.credential, msg.currentPin, msg.newPin, msg.newPinConfirm);
      return send(ws, session(id, out, true));
    }
    // Owner-only results (#890): the credential names the profile; any profile id in the request is ignored.
    if (msg.type === "profileRecord") {
      const r = store.ownRecord(msg.credential);
      return send(ws, { type: "profileRecord", id, record: { games: r.games, wins: r.wins, losses: r.losses, winRate: r.winRate, streak: r.streak, lastPlayed: r.lastPlayed } });
    }
    if (msg.type === "profileHistory") {
      const page = store.ownHistory(msg.credential, msg.before);
      return send(ws, { type: "profileHistory", id, rows: page.rows, next: page.next });
    }
    // The group Wins board (#767): any signed-in profile may read it; it carries aggregates only.
    if (msg.type === "profileWins") {
      const page = store.winsBoard(msg.credential, msg.after);
      return send(ws, { type: "profileWins", id, rows: page.rows, next: page.next });
    }
  }

  // The host routes every PROFILE_TYPES frame here, after parsing and before any table branch.
  return function handleProfile(ws, msg) {
    const id = reqId(msg.id);
    if (ws.room || ws.watch) return refuse(ws, id, "tableSocket");
    // From the first profile frame this socket is a profile connection only; host.mjs refuses its table frames.
    if (!ws.profileSocket) {
      ws.profileSocket = true;
      ws.once?.("close", () => clearTimeout(ws.profileIdle));
    }
    ws.profileBucket ??= { tokens: 10, at: Date.now() };
    clearTimeout(ws.profileIdle);
    ws.profileIdle = setTimeout(() => ws.close(1000, "idle"), IDLE_MS);
    ws.profileIdle.unref?.();
    if (!allow(ws.profileBucket, Date.now(), 10, 1)) return refuse(ws, id, "slowDown");
    run(ws, msg, id).catch((e) => {
      if (!(e instanceof ProfileError)) console.error("profile request failed:", e);
      refuse(ws, id, e instanceof ProfileError ? e.code : "unavailable");
    });
  };
}

// --- Seats and table cards (#764, docs/design/profiles.md "Protocol and seat recovery") -------------------------------------
// The table side of a profile: an optional `credential` on the initial host/join, the public projection of a bound seat, and
// `tableProfileCard` for a participant visible at the asking socket's own table. Rejoin never comes through here.
const SEAT_MESSAGES = {
  https: MESSAGES.https,
  origin: MESSAGES.origin,
  unavailable: MESSAGES.unavailable,
  slowDown: MESSAGES.slowDown,
  signedOut: "Signed out on this device. Sign in again, or join as a guest.",
  mustChangePin: MESSAGES.mustChangePin,
  profileSeated: "That profile already has a seat at this table. Join as a guest, or leave the other seat.",
  watcher: "Watchers join as guests.",
  notAtTable: "Profile cards are for players at your table.",
  notFound: "No profile card for that player.",
};

// The profile a host/join may bind: null for a guest (no credential), { profileId } once the host has verified it, or a
// refusal { code, message }, which leaves the player where they were. `taken(id)` says whether that profile already holds
// a seat at the table, held or live. The transport is checked before the credential is looked at.
export function seatCredential(store, ws, msg, taken) {
  if (msg.credential === undefined || msg.credential === null) return null;
  const refuse = (code) => ({ code, message: SEAT_MESSAGES[code] ?? SEAT_MESSAGES.unavailable });
  if (!ws.profileGate?.credentials) return refuse(ws.profileGate?.reason ?? "https");
  if (!store.ready) return refuse("unavailable");
  const profileId = store.validate(msg.credential);
  if (!profileId) return refuse("signedOut");
  if (store.profile(profileId)?.pinMustChange) return refuse("mustChangePin");
  if (taken(profileId)) return refuse("profileSeated");
  return { profileId };
}

export function watchRefusal() {
  return { code: "watcher", message: SEAT_MESSAGES.watcher };
}

// The public `profile` field of one bound seat, built from the allowlist; the bare id when the store cannot read it.
export function seatProfile(store, profileId) {
  const p = store.profile(profileId);
  return p ? seatView(p) : { profileId };
}

// tableProfileCard {id, profileId}: `visible` is the profile ids of the asking socket's current table (its seats and the
// frozen roster of its game), or null when the socket is at no table; `allowed` is false when its request limit is spent.
// Any room or code in the request is ignored. `rival` is the asking seat's own profile at a table with the rivals extra on.
export function tableCard(store, send, ws, msg, visible, allowed, rival = null) {
  const id = reqId(msg.id);
  const refuse = (code) => send(ws, { type: "profileError", id, code, message: SEAT_MESSAGES[code] });
  if (!allowed) return refuse("slowDown");
  if (!visible) return refuse("notAtTable");
  if (typeof msg.profileId !== "string" || !visible.has(msg.profileId)) return refuse("notFound");
  const p = store.profile(msg.profileId);
  if (!p) return refuse("notFound");
  send(ws, { type: "tableProfileCard", id, card: { ...publicCard(p), ...(rival && rival !== p.id ? { versus: store.versus(rival, p.id) } : {}) } });
}
