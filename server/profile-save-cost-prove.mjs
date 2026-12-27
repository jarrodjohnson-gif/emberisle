// #3179: a change to the profile store holds the host's one thread for the change, not for the whole store.
// Run from the repo root: node --import ./server/register.mjs server/profile-save-cost-prove.mjs
//  1. After each step of a random run (edits, renames, sign-ups, sign-ins, sign-outs, wins, deletions, days passing, refused
//     changes, failed writes) the file is exactly JSON.stringify of what the store holds. A refused or failed step changes
//     neither. The end of the run is checked against a plain model of it, and after a reopen.
//  2. With 1,000 profiles and 10,000 games, an edit, a win, and a win for a player with 5,000 games copy and turn into text
//     only what they touch. An edit and a win hold the thread at least 5 times shorter than one full copy and full text,
//     timed in the same run. The long player's win, which also goes through that player's own 5,000 games, at least 3.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PLAYER_COLORS } from "../src/lib/game/types.ts";
import { openProfiles } from "./profiles.mjs";

const root = mkdtempSync(path.join(tmpdir(), "ember-save-cost-"));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
let passed = 0;
const check = (why, ok) => { assert.ok(ok, why); passed++; console.log("ok", why); };
const DAY = 24 * 60 * 60 * 1000;
const seed = Number(process.env.SEED ?? 3179);
let rng = seed;
const rand = (n) => ((rng = (Math.imul(rng, 1103515245) + 12345) >>> 0) >>> 8) % n;
const pick = (a) => a[rand(a.length)];
let now = Date.now();

function outcome(ids, at) {
  const winner = rand(ids.length);
  const players = ids.map((profileId, i) => ({ pid: `p${i}`, seat: `s${i}`, profileId, name: `Player ${i}`, color: PLAYER_COLORS[i], kind: "human", points: i === winner ? 10 : 6, won: i === winner, assisted: false }));
  return { v: 1, gameId: randomUUID(), startedAt: at, endedAt: at + 1000, policy: 1, eligible: true, victoryTarget: 10, winner: `p${winner}`, players };
}

// What the store holds, as text. The callback reads all of it and then refuses, so nothing is written.
async function held(store) {
  let text = null;
  await assert.rejects(store.mutate((d) => { text = JSON.stringify(d); throw new Error("only looking"); }), /only looking/);
  return text;
}

{
  const dir = path.join(root, "run");
  const file = path.join(dir, "profiles.json");
  let breakDelete = false;
  const store = openProfiles(dir, { colors: PLAYER_COLORS, clock: () => now, fault: (at) => { if (breakDelete && at === "delete-before") throw new Error("planted fault"); } });
  // The model: what each player last did, kept apart from the store.
  const people = [];
  const live = () => people.filter((p) => !p.gone);
  const signUp = async () => {
    const n = people.length;
    // Some logins are whole numbers: an object lists those first, whenever they were added.
    const login = n % 3 === 1 ? String(900 - n) : `player-${n}`;
    const s = await store.create({ displayName: `Åsa ${n}`, login, pin: "1234", pinConfirm: "1234", color: PLAYER_COLORS[0], catchphrase: n % 2 ? "“Ahoy” 🌊" : "" }, { recovery: n % 4 === 0 });
    people.push({ id: s.profile.profileId, login, catchphrase: n % 2 ? "“Ahoy” 🌊" : "", tokens: [s.token], out: [], games: [] });
  };
  for (let i = 0; i < 4; i++) await signUp();
  const steps = {
    signUp,
    async edit() {
      const p = pick(live());
      const catchphrase = `line ${rand(1e6)} é`;
      await store.profileEdit(p.tokens.at(-1), { catchphrase });
      p.catchphrase = catchphrase;
    },
    async rename() {
      const p = pick(live());
      if (p.renamed) return;
      const login = `${5000 + people.indexOf(p)}`;
      await store.profileEdit(p.tokens.at(-1), { login, pin: "1234" });
      Object.assign(p, { login, renamed: true });
    },
    async signIn() {
      const p = pick(live());
      p.tokens.push((await store.login(p.login, "1234")).token);
    },
    wrongPin: () => assert.rejects(store.login(pick(live()).login, "9999"), { code: "signInFailed" }),
    unknownLogin: () => assert.rejects(store.login(String(100 + rand(50)), "9999"), { code: "signInFailed" }),
    async signOut() {
      const p = pick(live());
      if (p.tokens.length < 2) return;
      const t = p.tokens.shift();
      p.out.push(t);
      await store.logout(t);
    },
    async win() {
      const a = pick(live());
      const b = pick(live().filter((p) => p !== a));
      const o = outcome([a.id, b.id], now - rand(DAY));
      assert.equal(await store.recordOutcome(o), "committed");
      for (const [i, p] of [a, b].entries()) p.games.push({ id: o.gameId, at: o.endedAt, won: o.players[i].won });
      assert.equal(await store.recordOutcome(o), "duplicate");
    },
    async remove() {
      if (live().length < 5) return;
      const p = pick(live());
      await store.deleteProfile(p.id);
      p.gone = true;
    },
    async days() { now += 2 * DAY; },
  };
  const refusals = {
    async "a refused change"() {
      const p = pick(live());
      await assert.rejects(store.mutate((d) => {
        d.profiles[p.id].guard.times.push(1);
        d.profiles[p.id].displayName = "wrong";
        for (const r of Object.values(d.records ?? {})) r.history.length = 0;
        for (const r of Object.values(d.results ?? {})) r.players[0].name = "wrong";
        delete d.logins[p.login];
        d.unknownRecovery = {};
        d.extra = {};
        throw new Error("refused");
      }), /refused/);
    },
    async "a deletion that fails halfway"() {
      breakDelete = true;
      await assert.rejects(store.deleteProfile(pick(live()).id), /planted fault/);
      breakDelete = false;
    },
    async "a failed write"() {
      const { open } = fs;
      let hit = 0;
      fs.open = async (...a) => {
        const h = await open.apply(fs, a);
        if (a[1] === "wx") h.sync = async () => { hit++; throw Object.assign(new Error("planted EIO"), { code: "EIO" }); };
        return h;
      };
      const log = console.error;
      console.error = () => {};
      const p = pick(live());
      const q = pick(live().filter((x) => x !== p));
      try {
        await assert.rejects(store.profileEdit(p.tokens.at(-1), { catchphrase: "never saved" }), { code: "unavailable" });
        await assert.rejects(store.recordOutcome(outcome([p.id, q.id], now)), { code: "unavailable" });
        await assert.rejects(store.deleteProfile(p.id), { code: "unavailable" });
      } finally {
        fs.open = open;
        console.error = log;
      }
      assert.equal(hit, 3, "each write was reached and failed");
      assert.ok(store.ready, "the store stays usable");
    },
  };
  const bag = ["edit", "edit", "edit", "win", "win", "win", "win", "signOut", "signOut", "signIn", "signUp", "rename", "wrongPin", "unknownLogin", "remove", "days"];
  const done = {};
  const step = async (name) => {
    const no = refusals[name];
    const before = no && (await held(store));
    await (no ?? steps[name])();
    done[name] = (done[name] ?? 0) + 1;
    const [disk, memory] = [readFileSync(file, "utf8"), await held(store)];
    if (no) assert.equal(memory, before, `seed ${seed}: ${name} left the store in memory as it was`);
    assert.equal(disk, memory, `seed ${seed}: after ${name}, the file is JSON.stringify of the store`);
  };
  for (const name of Object.keys(steps)) await step(name);
  for (let i = 0; i < 130; i++) await step(i % 8 === 7 ? pick(Object.keys(refusals)) : pick(bag));
  for (const name of Object.keys(refusals)) await step(name);
  check(`after each step the file is JSON.stringify of the store, and refused or failed steps change nothing: ${JSON.stringify(done)}`, true);

  // The same facts from the live store and from the file opened by a second store.
  const copy = path.join(root, "copy");
  mkdirSync(copy);
  writeFileSync(path.join(copy, "profiles.json"), readFileSync(file));
  const again = openProfiles(copy, { colors: PLAYER_COLORS, clock: () => now });
  assert.ok(again.ready, "the file opens again");
  for (const s of [store, again]) {
    for (const p of people) {
      if (p.gone) {
        assert.ok(s.profile(p.id) === null && s.tombstoned(p.id) && s.lookupLogin(p.login) === null && [...p.tokens, ...p.out].every((t) => s.validate(t) === null));
        assert.ok(!Object.keys(JSON.parse(readFileSync(file, "utf8")).records).includes(p.id));
        continue;
      }
      const games = p.games.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
      const lost = games.findLastIndex((g) => !g.won);
      const got = s.profile(p.id);
      assert.equal(got.catchphrase, p.catchphrase);
      assert.equal(s.lookupLogin(p.login), p.id);
      assert.equal(s.resume(p.tokens.at(-1)).profile.profileId, p.id);
      assert.ok(p.out.every((t) => s.validate(t) === null), "a signed-out device stays out");
      const r = s.ownRecord(p.tokens.at(-1));
      assert.deepEqual([r.games, r.wins, r.streak], [games.length, games.filter((g) => g.won).length, games.length - 1 - lost]);
    }
  }
  check("the live store and the reopened file both match a plain model of the run", true);
}

// A store of made-up profiles and games in the host's own format. Player 0 is in the first `long` games.
function bigStore(P, R, long) {
  const doc = { schemaVersion: 1, profiles: {}, logins: {}, reservedLogins: {}, tombstones: {}, devices: {}, unknownLogins: {}, receipts: {}, results: {}, records: {} };
  const verifier = () => ({ alg: "scrypt", N: 131072, r: 8, p: 1, salt: randomBytes(16).toString("base64"), hash: randomBytes(32).toString("base64") });
  const guard = () => ({ times: [], pending: {}, lifetime: 0 });
  const ids = [];
  const tokens = [];
  for (let i = 0; i < P; i++) {
    const id = randomUUID();
    ids.push(id);
    doc.profiles[id] = { id, displayName: `Player ${i}`, login: `player${i}`, color: PLAYER_COLORS[0], backupColor: PLAYER_COLORS[1], catchphrase: "The sea gives and the sea takes away.", winSongId: null, mediaKey: null, createdAt: now, updatedAt: now, pin: verifier(), guard: guard(), recovery: { ...verifier(), at: now }, recoveryGuard: guard() };
    doc.logins[`player${i}`] = id;
    const token = randomBytes(32).toString("base64url");
    tokens.push(token);
    doc.devices[createHash("sha256").update(token).digest("hex")] = { profileId: id, createdAt: now, expiresAt: now + 90 * DAY };
  }
  for (let i = 0; i < R; i++) {
    const at = now - (R - i) * 60_000;
    const o = outcome([0, 1, 2, 3].map((k) => (k === 0 && i < long ? ids[0] : ids[1 + ((i * 4 + k) % (P - 1))])), at);
    doc.receipts[o.gameId] = { fingerprint: createHash("sha256").update(o.gameId).digest("hex"), at: o.endedAt };
    doc.results[o.gameId] = { gameId: o.gameId, startedAt: o.startedAt, endedAt: o.endedAt, victoryTarget: 10, players: o.players.map(({ pid, seat, ...r }) => r) };
    for (const p of o.players) {
      const r = (doc.records[p.profileId] ??= { games: 0, wins: 0, losses: 0, streak: 0, lastPlayed: null, history: [] });
      r.history.push(o.gameId);
      r.games++;
      p.won ? (r.wins++, r.streak++) : (r.losses++, (r.streak = 0));
      r.lastPlayed = o.endedAt;
    }
  }
  return { doc, ids, tokens };
}

// The longest time one turn of the event loop took while fn ran.
async function longestBlock(fn) {
  let last = performance.now();
  let worst = 0;
  let on = true;
  const tick = () => {
    const t = performance.now();
    worst = Math.max(worst, t - last);
    last = t;
    if (on) setImmediate(tick);
  };
  setImmediate(tick);
  await fn();
  await new Promise((r) => setImmediate(r));
  on = false;
  return worst;
}

// Characters of store objects that fn copied or turned into text.
async function work(fn) {
  const { structuredClone: clone } = globalThis;
  const { stringify } = JSON;
  let chars = 0;
  const isObject = (v) => v !== null && typeof v === "object";
  globalThis.structuredClone = (v, ...a) => { chars += isObject(v) ? stringify(v).length : 0; return clone(v, ...a); };
  JSON.stringify = (v, ...a) => { const t = stringify(v, ...a); chars += isObject(v) ? t.length : 0; return t; };
  try { await fn(); } finally {
    globalThis.structuredClone = clone;
    JSON.stringify = stringify;
  }
  return chars;
}

{
  const dir = path.join(root, "big");
  mkdirSync(dir);
  const file = path.join(dir, "profiles.json");
  const { doc, ids, tokens } = bigStore(1000, 10_000, 5000);
  const text = JSON.stringify(doc);
  writeFileSync(file, text);
  const store = openProfiles(dir, { colors: PLAYER_COLORS, clock: () => now });
  assert.ok(store.ready, `the made-up store opens: ${store.reason}`);
  let n = 0;
  const four = () => [0, 1, 2, 3].map((k) => ids[1 + ((n * 4 + k) % 999)]);
  const changes = {
    edit: () => store.profileEdit(tokens[1 + (n++ % 999)], { catchphrase: `new ${n}` }),
    win: () => (n++, store.recordOutcome(outcome(four(), now - 60_000 + n))),
    "win with 5,000 games": () => (n++, store.recordOutcome(outcome([ids[0], ...four().slice(1)], now - 60_000 + n))),
  };
  const first = await longestBlock(changes.edit);
  for (const [name, change] of Object.entries(changes)) {
    const chars = await work(change);
    check(`${name}: ${chars} characters copied or turned into text, of ${text.length} in the store`, chars > 0 && chars < text.length / 10);
  }
  const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
  const full = [];
  const took = Object.fromEntries(Object.keys(changes).map((k) => [k, []]));
  // Taken in turn, so a slow spell of the machine falls on all of them.
  for (let i = 0; i < 9; i++) {
    const t = performance.now();
    JSON.stringify(structuredClone(doc));
    full.push(performance.now() - t);
    for (const [name, change] of Object.entries(changes)) took[name].push(await longestBlock(change));
  }
  const ms = (a) => `${med(a).toFixed(1)} ms (${a.map((x) => x.toFixed(1)).join(", ")})`;
  console.log(`full copy and full text: ${ms(full)}; the first save after opening held the thread ${first.toFixed(1)} ms`);
  for (const [name, a] of Object.entries(took)) {
    const times = name.includes("5,000") ? 3 : 5;
    check(`${name}: longest block ${ms(a)}, ${(med(full) / med(a)).toFixed(1)} times shorter (at least ${times})`, med(a) * times <= med(full));
  }
  check("the big file is JSON.stringify of the store too", readFileSync(file, "utf8") === (await held(store)));
}
console.log(`profile-save-cost-prove: ${passed} checks passed`);
process.exit(0);
