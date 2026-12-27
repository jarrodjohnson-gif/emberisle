// #2400: every boot copies the saved rooms to a ring of 3 backups in `<ROOMS_DIR>.bak/`, before load() touches them.
// The real host, killed -9 and restarted. Run from the repo root: npm run room-backup-prove
//  1. Four boots on one folder. After each, the newest backup holds a byte-identical copy of every room file present before
//     that boot (a file that does not parse and one load() deletes included) and nothing else. Older backups do not change.
//     After the 4th boot exactly the 3 newest are left.
//  2. A copy that fails half way: one line is logged, the saved table is served, and the 3 whole backups are untouched.
//  3. With no saved room, a boot leaves the ring as it is, and brings no table back from it.
//  4. A room file copied back by hand from a backup, the README's steps, is served again.
//  5. A backup target that cannot be written: one line is logged, no room file is lost, and the saved table is served.
//  6. A profile deleted while the host was down (#891) is out of every backup before the host listens. A backup file that
//     does not name it keeps its bytes.
//  7. A `partial/` folder left by a host killed while copying is gone after the next boot, with no saved room and with one
//     (#2913). The whole backups and the saved room keep their bytes.
//  8. Four boots with unchanged rooms make no new backup, so the older ones stay. A changed, an added or a removed room file
//     makes one again.
//  9. A redacted backup copied back by hand (#2997) holds `profileId: null`: the seat is served as a guest and no bad binding
//     is logged. A binding that is not a UUID, and one UUID on two seats, are still logged and dropped.
// 10. A finished game's redacted backup, copied back, still matches its recorded receipt. One whose outcome already differed
//     from the receipt when the backup was redacted is still reported (#2997).
// 11. A temp file left in a backup by a host killed while redacting it is gone after the next boot, with or without a deleted
//     profile (#3061). One of a live process stays, one that cannot be removed is logged, and neither the leftovers nor the
//     sweep makes a new backup.
// 12. With the rooms unchanged, one file in the newest backup cannot be read. The next boot makes a new whole backup, serves
//     the saved table and does not crash (#3042).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { applyAction } from "../src/lib/game/rules.ts";
import { DELETED_NAME, fingerprint } from "./profiles.mjs";

const base = mkdtempSync(path.join(tmpdir(), "emberisle-backup-"));
let host;
process.on("exit", () => { host?.kill("SIGKILL"); rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));

function folders(name) {
  const rooms = path.join(base, name, "rooms");
  mkdirSync(rooms, { recursive: true });
  return { rooms, bak: `${rooms}.bak`, results: path.join(base, name, "results"), profiles: path.join(base, name, "profiles") };
}

function seed(dir, code, over = {}) {
  let g = createGame({ humans: [{ name: "Ember" }, { name: "Tide" }, { name: "Pine" }], bots: 0, seed: 11 });
  while (g.phase !== "roll") {
    const r = applyAction(g, g.current, chooseBotAction(g, g.current));
    assert.ifError(r.error);
    g = r.state;
  }
  // The roll-off orders the players at random; sorted, seat 0 is always p0.
  g.players.sort((x, y) => x.id.localeCompare(y.id));
  const seats = g.players.map((p, i) => ({ id: `s${i}`, name: p.name, color: p.color, ready: true, pid: p.id, secret: `${code}-${p.id}`, ...over.seats?.[i] }));
  writeFileSync(path.join(dir, `${code}.json`), JSON.stringify({ code, host: "s0", next: 3, chat: [], chatSeq: 0, game: g, seats, shape: over.shape ?? 2, savedAt: over.savedAt ?? Date.now() }));
}

// Every file in a folder, as { name: bytes in hex }.
const files = (dir) => Object.fromEntries(readdirSync(dir).sort().map((n) => [n, readFileSync(path.join(dir, n)).toString("hex")]));
const ring = (d) => (existsSync(d.bak) ? readdirSync(d.bak).sort() : []);
const whole = (d) => Object.fromEntries(ring(d).map((n) => [n, files(path.join(d.bak, n))]));

// Resolves once the host listens, so everything the boot does to the rooms and the backups is over.
async function boot(d) {
  const h = { log: "", port: 0 };
  host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, PORT: "0", ROOMS_DIR: d.rooms, RESULTS_DIR: d.results, PROFILES_DIR: d.profiles, TURN_MS: "600000", GRACE_MS: "600000", HOLD_MS: "600000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  host.stderr.on("data", (x) => { h.log += x; });
  h.port = await new Promise((resolve, reject) => {
    const late = setTimeout(() => reject(new Error(`the host did not listen in 20 s: ${h.log}`)), 20_000);
    host.stdout.on("data", (x) => { h.log += x; const m = h.log.match(/host listening (\d+)/); if (m) { clearTimeout(late); resolve(Number(m[1])); } });
    host.once("exit", (c) => { clearTimeout(late); reject(new Error(`host exited ${c}: ${h.log}`)); });
  });
  return h;
}

async function kill9() {
  const h = host;
  h.removeAllListeners("exit");
  const gone = new Promise((r) => h.once("exit", r));
  h.kill("SIGKILL");
  await gone;
}

// Rejoins a saved seat by its secret, so an answer means the table was restored.
async function served(h, code) {
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`);
  const state = await new Promise((resolve, reject) => {
    const late = setTimeout(() => reject(new Error(`table ${code} was not served`)), 5000);
    ws.on("error", reject);
    ws.on("open", () => ws.send(JSON.stringify({ type: "hello", code, secret: `${code}-p0` })));
    ws.on("message", (raw) => { const m = JSON.parse(String(raw)); if (m.type === "state") { clearTimeout(late); resolve(m); } });
  });
  assert.equal(state.game.phase, "roll", `${code}: the saved game is back`);
  ws.terminate();
}
const failures = (h) => h.log.split("\n").filter((l) => /backup/.test(l));
const lines = (h, what) => h.log.split("\n").filter((l) => l.includes(what));

// Rejoins seat p0 and returns the table's seat list, whatever the phase.
async function seatsAt(h, code) {
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`);
  const seats = await new Promise((resolve, reject) => {
    const late = setTimeout(() => reject(new Error(`table ${code} sent no seats`)), 5000);
    let list;
    let state;
    ws.on("error", reject);
    ws.on("open", () => ws.send(JSON.stringify({ type: "hello", code, secret: `${code}-p0` })));
    ws.on("message", (raw) => {
      const m = JSON.parse(String(raw));
      if (m.type === "seats") list = m.seats;
      if (m.type === "state") state = m;
      if (list && state) { clearTimeout(late); resolve(list); }
    });
  });
  ws.terminate();
  return seats;
}

// A finished game recorded for a profile that has since been deleted: the room as it was saved, and a store holding the
// receipt of `outcome` and the tombstone. `edit` changes the saved outcome after the receipt is taken.
function finished(name, edit = () => {}) {
  const d = folders(name);
  const id = randomUUID();
  seed(d.rooms, "BKHH", { seats: [{ profileId: id, name: "Doomed Dana" }] });
  const file = path.join(d.rooms, "BKHH.json");
  const room = JSON.parse(readFileSync(file, "utf8"));
  room.game.phase = "over";
  room.game.winner = "p0";
  const gameId = randomUUID();
  const at = Date.now();
  const rows = room.seats.map((s) => ({ pid: s.pid, seat: s.id, profileId: s.profileId ?? null, name: s.name, color: s.color, kind: "human" }));
  room.roster = { v: 1, gameId, startedAt: at - 60_000, policy: 1, eligible: true, players: rows };
  const outcome = { v: 1, gameId, startedAt: at - 60_000, endedAt: at, policy: 1, eligible: true, victoryTarget: 10, winner: "p0", players: rows.map((r, i) => ({ ...r, points: i ? 4 : 10, won: !i, assisted: false })) };
  const hash = fingerprint(outcome);
  const stored = outcome.players.map((p) => (p.profileId ? { ...p, profileId: null, name: DELETED_NAME } : p));
  mkdirSync(d.profiles, { recursive: true });
  writeFileSync(path.join(d.profiles, "profiles.json"), JSON.stringify({ schemaVersion: 1, profiles: {}, logins: {}, reservedLogins: {}, tombstones: { [id]: at }, devices: {}, unknownLogins: {}, receipts: { [gameId]: { fingerprint: hash, at } }, results: { [gameId]: { ...outcome, players: stored } }, records: {} }));
  room.outcome = structuredClone(outcome);
  edit(room.outcome);
  writeFileSync(file, JSON.stringify(room));
  return { d, file, id, hash };
}

try {
  // 1. The ring over four boots.
  const d = folders("ring");
  seed(d.rooms, "BKAA");
  for (let n = 1; n <= 4; n++) {
    writeFileSync(path.join(d.rooms, "TORN.json"), `{"code":"TORN","boot":${n}`);
    seed(d.rooms, "GONE", { savedAt: 1 });
    writeFileSync(path.join(d.rooms, "KEPT.json.unsupported"), "not a room file");
    // Planted once, so every run covers it. The other boots may find one the kill -9 below left.
    if (n === 3) writeFileSync(path.join(d.rooms, "BKAA.json.tmp"), "cut off");
    const before = files(d.rooms);
    delete before["KEPT.json.unsupported"];
    // A kill -9 while the host writes the table leaves this temp file. It is not a room, so the backup must not hold it (#3137).
    delete before["BKAA.json.tmp"];
    const older = whole(d);
    const h = await boot(d);
    assert.equal(existsSync(path.join(d.rooms, "GONE.json")), false, "load() deleted the expired room, so the copy came first");
    assert.equal(existsSync(path.join(d.rooms, "BKAA.json.tmp")), false, `boot ${n}: a cut-off save is gone from the rooms`);
    assert.deepEqual(files(path.join(d.bak, String(n))), before, `boot ${n}: the newest backup is the rooms as they were, byte for byte`);
    const want = [1, 2, 3, 4].filter((k) => k <= n && k > n - 3).map(String);
    assert.deepEqual(ring(d), want, `boot ${n}: backups ${want}`);
    for (const k of want.slice(0, -1)) assert.deepEqual(files(path.join(d.bak, k)), older[k], `boot ${n}: backup ${k} did not change`);
    assert.deepEqual(failures(h), [], "no failure logged");
    await served(h, "BKAA");
    await kill9();
  }
  console.log(`ring: 4 boots, each newest backup byte-identical to the rooms before it, backups left: ${ring(d).join(" ")}`);

  // 2. A failure half way. The link sorts after BKAA, so one file is already copied when the copy of ZZZZ fails.
  const kept = whole(d);
  symlinkSync(path.join(base, "nowhere"), path.join(d.rooms, "ZZZZ.json"));
  let h = await boot(d);
  assert.deepEqual(whole(d), kept, "the 3 whole backups are untouched and no partial copy is left");
  assert.equal(failures(h).length, 1, `one line logged: ${h.log}`);
  await served(h, "BKAA");
  await kill9();
  rmSync(path.join(d.rooms, "ZZZZ.json"));
  console.log(`half way: "${failures(h)[0]}", backups still ${ring(d).join(" ")}, table served`);

  // 3. Nothing to copy, and nothing restored.
  for (const name of readdirSync(d.rooms)) rmSync(path.join(d.rooms, name));
  h = await boot(d);
  assert.deepEqual(whole(d), kept, "an empty room folder pushes out no backup");
  assert.deepEqual(files(d.rooms), {}, "the host restored nothing by itself");
  assert.deepEqual(failures(h), []);
  await kill9();
  console.log("empty: a boot with no saved room left the ring alone and restored nothing");

  // 4. By hand.
  copyFileSync(path.join(d.bak, "4", "BKAA.json"), path.join(d.rooms, "BKAA.json"));
  h = await boot(d);
  await served(h, "BKAA");
  await kill9();
  console.log("restore: BKAA.json copied back from backup 4 is served");

  // 5. A plain file where the backup folder goes. Unlike a file mode, it stops root too.
  const u = folders("unwritable");
  seed(u.rooms, "BKBB");
  writeFileSync(u.bak, "in the way");
  h = await boot(u);
  assert.equal(failures(h).length, 1, `one line logged: ${h.log}`);
  await served(h, "BKBB");
  await kill9();
  assert.equal(JSON.parse(readFileSync(path.join(u.rooms, "BKBB.json"), "utf8")).code, "BKBB", "the room file is still there");
  assert.equal(readFileSync(u.bak, "utf8"), "in the way");
  console.log(`unwritable: "${failures(h)[0]}", table served`);

  // 6. A deleted profile.
  const p = folders("deleted");
  const id = randomUUID();
  seed(p.rooms, "BKCC", { seats: [{ profileId: id, name: "Doomed Dana" }] });
  seed(p.rooms, "BKDD");
  h = await boot(p);
  await kill9();
  const named = whole(p)["1"];
  assert(readFileSync(path.join(p.bak, "1", "BKCC.json"), "utf8").includes(id), "the first backup names the profile");
  mkdirSync(p.profiles, { recursive: true });
  const now = Date.now();
  writeFileSync(path.join(p.profiles, "profiles.json"), JSON.stringify({ schemaVersion: 1, profiles: {}, logins: {}, reservedLogins: {}, tombstones: { [id]: now }, devices: {}, unknownLogins: {} }));
  // The room as it stood before the deletion, so the new backup starts out naming the profile too.
  copyFileSync(path.join(p.bak, "1", "BKCC.json"), path.join(p.rooms, "BKCC.json"));
  h = await boot(p);
  assert.deepEqual(ring(p), ["1", "2"]);
  for (const n of ring(p)) {
    const text = readFileSync(path.join(p.bak, n, "BKCC.json"), "utf8");
    assert(!text.includes(id) && !text.includes("Doomed Dana"), `backup ${n} no longer names the deleted profile`);
    assert.equal(JSON.parse(text).seats[0].secret, "BKCC-p0", `backup ${n} can still be restored`);
    assert.deepEqual(readdirSync(path.join(p.bak, n)).sort(), ["BKCC.json", "BKDD.json"], "no temp file is left");
  }
  assert.equal(files(path.join(p.bak, "1"))["BKDD.json"], named["BKDD.json"], "a room that does not name it keeps its bytes");
  await served(h, "BKCC");
  await kill9();
  console.log("deleted profile: out of both backups before the host listened, the other room's copy unchanged");

  // 7. A copy cut off by a kill. First with no saved room, where nothing is copied.
  const l = folders("leftover");
  seed(l.rooms, "BKEE");
  h = await boot(l);
  await kill9();
  const first = whole(l);
  const cutOff = () => {
    mkdirSync(path.join(l.bak, "partial"));
    writeFileSync(path.join(l.bak, "partial", "BKEE.json"), `{"name":"Doomed Dana","profileId":"${id}"`);
  };
  rmSync(path.join(l.rooms, "BKEE.json"));
  cutOff();
  h = await boot(l);
  assert.deepEqual(whole(l), first, "no saved room: partial/ is gone and the whole backup is untouched");
  assert.deepEqual(failures(h), []);
  await kill9();
  // No room folder at all.
  rmSync(l.rooms, { recursive: true });
  cutOff();
  h = await boot(l);
  assert.deepEqual(whole(l), first, "no room folder: partial/ is gone and the whole backup is untouched");
  assert.deepEqual(failures(h), []);
  await kill9();
  // The saved room is the one in the newest backup, so nothing is copied over partial/ either.
  mkdirSync(l.rooms, { recursive: true });
  copyFileSync(path.join(l.bak, "1", "BKEE.json"), path.join(l.rooms, "BKEE.json"));
  cutOff();
  h = await boot(l);
  assert.deepEqual(whole(l), first, "a saved room: partial/ is gone and the whole backup is untouched");
  await served(h, "BKEE");
  await kill9();
  console.log("leftover: a planted partial/ is gone after a boot with no room, no room folder and an unchanged room, backup 1 untouched");

  // 8. Unchanged rooms, in the current shape: load() rewrites a shape 2 file once. Backups 1 to 3 differ from each other, so a lost one shows.
  const c = folders("crashloop");
  for (let n = 1; n <= 3; n++) {
    seed(c.rooms, "BKFF", { shape: 3, savedAt: Date.now() - n });
    await boot(c);
    await kill9();
  }
  const three = whole(c);
  assert.deepEqual(Object.keys(three), ["1", "2", "3"]);
  assert.equal(new Set(Object.values(three).map((b) => b["BKFF.json"])).size, 3, "the three backups differ");
  for (let n = 1; n <= 4; n++) {
    h = await boot(c);
    assert.deepEqual(whole(c), three, `restart ${n} with unchanged rooms keeps all three backups`);
    assert.deepEqual(failures(h), []);
    await kill9();
  }
  const changes = {
    changed: () => seed(c.rooms, "BKFF", { shape: 3, savedAt: Date.now() - 4 }),
    added: () => seed(c.rooms, "BKGG", { shape: 3 }),
    removed: () => rmSync(path.join(c.rooms, "BKGG.json")),
  };
  let newest = 3;
  for (const [what, change] of Object.entries(changes)) {
    change();
    const now = files(c.rooms);
    h = await boot(c);
    newest++;
    assert.deepEqual(ring(c), [newest - 2, newest - 1, newest].map(String), `a room file ${what}: a new backup`);
    assert.deepEqual(files(path.join(c.bak, String(newest))), now, `a room file ${what}: the new backup is the rooms as they are`);
    await kill9();
  }
  console.log("crash loop: 4 boots with unchanged rooms kept backups 1 2 3; a changed, an added and a removed room file each made a new one");

  // 9. Step 6's first backup, redacted there, copied back by hand.
  const back = path.join(p.rooms, "BKCC.json");
  copyFileSync(path.join(p.bak, "1", "BKCC.json"), back);
  assert.strictEqual(JSON.parse(readFileSync(back, "utf8")).seats[0].profileId, null, "the restored file holds profileId null");
  h = await boot(p);
  let seats = await seatsAt(h, "BKCC");
  assert.deepEqual(lines(h, "bad profile binding"), [], "a null binding is not a bad one");
  assert(!("profile" in seats[0]), "the seat is a guest");
  await kill9();
  // Controls: these are still refused.
  const bad = folders("badbinding");
  const twice = randomUUID();
  seed(bad.rooms, "BKII", { seats: [{ profileId: "not-a-uuid" }] });
  seed(bad.rooms, "BKJJ", { seats: [{ profileId: twice }, { profileId: twice }] });
  h = await boot(bad);
  seats = await seatsAt(h, "BKII");
  assert(!("profile" in seats[0]), "a binding that is not a UUID is dropped");
  seats = await seatsAt(h, "BKJJ");
  assert.equal(seats[0].profile.profileId, twice, "the first seat keeps the binding");
  assert(!("profile" in seats[1]), "the second seat loses the duplicate");
  assert.deepEqual(lines(h, "bad profile binding").sort(), ["BKII", "BKJJ"].map((c) => `bad profile binding in room file: ${c}.json`), "one line each");
  await kill9();
  console.log("redacted restore: a null binding is served as a guest with no log line; a non-UUID and a duplicate are still logged and dropped");

  // 10. A finished game. The first boot backs the room up and then redacts that backup.
  const differs = "differs from its recorded receipt";
  for (const [name, edit, want] of [["finished", undefined, 0], ["different", (o) => { o.players[1].points = 5; }, 1]]) {
    const f = finished(name, edit);
    h = await boot(f.d);
    await kill9();
    copyFileSync(path.join(f.d.bak, "1", "BKHH.json"), f.file);
    const restored = readFileSync(f.file, "utf8");
    const room = JSON.parse(restored);
    assert(!restored.includes(f.id), `${name}: the backup is redacted`);
    assert.strictEqual(room.seats[0].profileId, null, `${name}: the restored file holds profileId null`);
    assert.strictEqual(room.outcome.players[0].profileId, null, `${name}: so does its outcome`);
    h = await boot(f.d);
    seats = await seatsAt(h, "BKHH");
    assert(!("profile" in seats[0]), `${name}: the seat is a guest`);
    assert.equal(lines(h, differs).length, want, `${name}: receipt mismatch lines: ${h.log}`);
    assert.deepEqual(lines(h, "bad profile binding"), []);
    if (!want) assert.equal(room.outcome.fingerprint, f.hash, "the backup carries the recorded fingerprint");
    else assert.notEqual(room.outcome.fingerprint, f.hash, "a different outcome gets its own fingerprint");
    await kill9();
  }
  console.log("finished restore: the redacted backup matches its receipt; a different outcome is still reported");

  // 11. Leftover temp files, named as writeDurable() names them.
  const t = folders("tempfile");
  const goneId = randomUUID();
  const doomed = { seats: [{ profileId: goneId, name: "Doomed Dana" }] };
  seed(t.rooms, "BKLL", { shape: 3 });
  for (const n of ["1", "2"]) mkdirSync(path.join(t.bak, n), { recursive: true });
  seed(path.join(t.bak, "1"), "BKLL", { shape: 3, ...doomed });
  copyFileSync(path.join(t.rooms, "BKLL.json"), path.join(t.bak, "2", "BKLL.json"));
  const old = readFileSync(path.join(t.bak, "1", "BKLL.json"));
  const same = files(path.join(t.bak, "2"))["BKLL.json"];
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  const leave = (n, pid) => {
    const file = path.join(t.bak, n, `.BKLL.json.${pid}.abcdefabcdef.tmp`);
    writeFileSync(file, old);
    return file;
  };
  // No profile is deleted yet.
  let orphans = [leave("1", dead), leave("2", dead)];
  h = await boot(t);
  for (const file of orphans) assert.equal(existsSync(file), false, `no deleted profile: ${path.relative(t.bak, file)} is gone`);
  assert.deepEqual(ring(t), ["1", "2"], "a leftover in the newest backup makes no new backup");
  assert.deepEqual(readFileSync(path.join(t.bak, "1", "BKLL.json")), old, "the sweep leaves the backup itself alone");
  await kill9();
  const unchanged = readFileSync(path.join(t.rooms, "BKLL.json"));
  // The profile is deleted. This proof's own process stands in for a live writer.
  mkdirSync(t.profiles, { recursive: true });
  writeFileSync(path.join(t.profiles, "profiles.json"), JSON.stringify({ schemaVersion: 1, profiles: {}, logins: {}, reservedLogins: {}, tombstones: { [goneId]: Date.now() }, devices: {}, unknownLogins: {} }));
  orphans = [leave("1", dead), leave("2", dead)];
  const live = leave("2", process.pid);
  const stuck = path.join(t.bak, "1", `.BKLL.json.${dead}.000000000000.tmp`);
  mkdirSync(stuck); // a folder, so removing it as a file fails, for root too
  h = await boot(t);
  for (const file of orphans) assert.equal(existsSync(file), false, `deleted profile: ${path.relative(t.bak, file)} is gone`);
  const text = readFileSync(path.join(t.bak, "1", "BKLL.json"), "utf8");
  assert(!text.includes(goneId) && !text.includes("Doomed Dana"), "the backup itself is clean");
  assert.deepEqual(readFileSync(live), old, "a live process's temp file stays as it is");
  assert.equal(lines(h, `cannot remove orphan ${path.basename(stuck)}`).length, 1, `one line logged: ${h.log}`);
  await served(h, "BKLL");
  await kill9();
  // The rejoin above changes the table, and the host may have saved it before the kill: put the unchanged room back.
  writeFileSync(path.join(t.rooms, "BKLL.json"), unchanged);
  rmSync(stuck, { recursive: true });
  // The boot after the sweep, with the live process's file still there.
  h = await boot(t);
  assert.deepEqual(ring(t), ["1", "2"], "unchanged rooms make no new backup after the sweep");
  assert.equal(files(path.join(t.bak, "2"))["BKLL.json"], same, "the newest backup keeps its bytes");
  await kill9();
  console.log("leftover temp files: gone from both backups, a live process's kept, a stuck one logged, no new backup made");

  // 12. A folder where the backup's copy of the room goes. Reading it fails for root too, unlike a file mode.
  const x = folders("unreadable");
  seed(x.rooms, "BKMM", { shape: 3 });
  h = await boot(x);
  await kill9();
  const saved = files(x.rooms);
  const copy = path.join(x.bak, "1", "BKMM.json");
  rmSync(copy);
  mkdirSync(copy);
  h = await boot(x);
  assert.deepEqual(ring(x), ["1", "2"], `an unreadable newest backup: a new one is made: ${h.log}`);
  assert.deepEqual(files(path.join(x.bak, "2")), saved, "the new backup is the rooms as they are, byte for byte");
  await served(h, "BKMM");
  await kill9();
  console.log("unreadable backup: a new whole backup was made and the table served");

  console.log("room-backup prove ok");
  process.exit(0);
} catch (e) {
  console.log("FAIL", e.message);
  process.exit(1);
}
