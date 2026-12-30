// #3192: a proof's host never opens the real host's profiles or results. A host whose tables are in the system's temp folder keeps
// all its data there; any other host uses the folders it always did. Real hosts, run from a copy of server/ and src/ in a temp
// folder, so a host that gets it wrong opens the copy's folders and never this checkout's.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../", import.meta.url));
const root = mkdtempSync(path.join(tmpdir(), "emberisle-data-folders-"));
const children = new Set();
process.on("exit", () => {
  for (const c of children) c.kill("SIGKILL");
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));
const watchdog = setTimeout(() => { console.error("data-folders-prove FAILED: overall 50 s limit"); process.exit(1); }, 50_000);

// The copied game, without any data a host on this checkout has written. Its node_modules is this checkout's own.
const SERVER = path.join(root, "game", "server");
const DATA = ["rooms", "rooms.bak", "profiles", "results", "node_modules"].map((n) => path.join(REPO, "server", n));
cpSync(path.join(REPO, "server"), SERVER, { recursive: true, filter: (from) => !DATA.includes(from) });
cpSync(path.join(REPO, "src"), path.join(root, "game", "src"), { recursive: true });
symlinkSync(path.join(REPO, "server", "node_modules"), path.join(SERVER, "node_modules"), "junction");

// What these hosts take for the system's temp folder, so a folder of ours can also be outside it.
const TEMP = path.join(root, "temp");
mkdirSync(TEMP);
const own = Object.fromEntries(["rooms", "profiles", "results"].map((n) => [n, path.join(SERVER, n)]));
const opened = (dir) => existsSync(path.join(dir, "writer.lock"));

// One host with only these folders set, whatever this proof's own caller set.
async function host(why, folders, temp = TEMP) {
  const { ROOMS_DIR, PROFILES_DIR, RESULTS_DIR, ...env } = process.env;
  const child = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: SERVER, env: { ...env, TMPDIR: temp, TEMP: temp, TMP: temp, PORT: "0", ...folders }, stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  let said = "";
  const exited = new Promise((done) => child.once("close", () => { children.delete(child); done(); }));
  await new Promise((resolve) => {
    for (const out of [child.stdout, child.stderr]) out.on("data", (d) => { said += d; if (/host listening \d+/.test(said)) resolve(); });
    exited.then(resolve);
  });
  assert.match(said, /host listening \d+/, `${why}: the host starts: ${said}`);
  assert.doesNotMatch(said, /unavailable/, `${why}: its profile store opens: ${said}`);
  return { stop: () => { child.kill("SIGTERM"); return exited; } };
}
const untouched = (why) => {
  for (const [name, dir] of Object.entries(own)) assert.ok(!existsSync(dir), `${why}: opened the real host's ${name} folder`);
};

// 1. Two proof hosts at once, each with only its tables' folder set, as most proofs start theirs.
const a = path.join(TEMP, "a"), b = path.join(TEMP, "deeper", "b");
const both = [await host("a proof's host", { ROOMS_DIR: a }), await host("a second proof's host", { ROOMS_DIR: b })];
untouched("a proof's host");
for (const dir of [a, b]) {
  assert.ok(opened(path.join(dir, "profiles")), `a proof's host keeps its profiles in ${dir}`);
  assert.ok(existsSync(path.join(dir, "results")), `a proof's host keeps its results in ${dir}`);
}
await Promise.all(both.map((h) => h.stop()));
console.log("two proof hosts at once: each has its own profiles and results, the real folders are untouched");

// 2. The folders a proof names itself still win.
const named = { ROOMS_DIR: path.join(TEMP, "c"), PROFILES_DIR: path.join(TEMP, "c-profiles"), RESULTS_DIR: path.join(TEMP, "c-results") };
await (await host("named folders", named)).stop();
untouched("named folders");
assert.ok(existsSync(named.PROFILES_DIR) && existsSync(named.RESULTS_DIR), "named folders are used");
assert.ok(!existsSync(path.join(named.ROOMS_DIR, "profiles")) && !existsSync(path.join(named.ROOMS_DIR, "results")), "named folders: nothing beside the tables");
console.log("named folders: used as given");

// 3. The real host is as it was: with its tables moved, also to a folder whose name only starts like the temp one, and by default.
for (const ROOMS_DIR of [path.join(root, "moved"), `${TEMP}-not`]) {
  const h = await host("tables moved", { ROOMS_DIR });
  assert.ok(opened(own.profiles) && existsSync(own.results), `tables in ${ROOMS_DIR}: the profiles and results stay in server/`);
  assert.ok(!existsSync(path.join(ROOMS_DIR, "profiles")) && !existsSync(path.join(ROOMS_DIR, "results")), `tables in ${ROOMS_DIR}: nothing beside them`);
  await h.stop();
  for (const dir of Object.values(own)) rmSync(dir, { recursive: true, force: true });
}
// The second time the whole checkout is in the temp folder, so its own rooms folder is too.
for (const [why, temp] of [["no folder set", TEMP], ["no folder set, in a checkout inside the temp folder", root]]) {
  const h = await host(why, {}, temp);
  assert.ok(opened(own.profiles) && existsSync(own.results), `${why}: server/profiles and server/results`);
  assert.ok(!existsSync(path.join(own.rooms, "profiles")) && !existsSync(path.join(own.rooms, "results")), `${why}: nothing beside the tables`);
  await h.stop();
  for (const dir of Object.values(own)) rmSync(dir, { recursive: true, force: true });
}
console.log("the real host: server/profiles and server/results, by default and with its tables moved");

// 4. The rule covers a proof only if its tables are in the temp folder, so every script that starts a host puts them there.
// night.mjs is the real host's launcher.
let starters = 0;
for (const folder of ["scripts", "server"]) {
  for (const name of readdirSync(path.join(REPO, folder))) {
    if (!name.endsWith(".mjs") || name === "night.mjs") continue;
    const text = readFileSync(path.join(REPO, folder, name), "utf8").replace(/^\s*\/\/.*$/gm, "");
    if (!/\b(spawn|fork)\(/.test(text) || !/["'](?:[^"']*\/)?(host|night)\.mjs["']/.test(text)) continue;
    starters++;
    const own = /\bROOMS_DIR\b/.test(text) && /\btmpdir\(\)/.test(text);
    const named = /\bROOMS_DIR\b/.test(text) && /\bPROFILES_DIR\b/.test(text) && /\bRESULTS_DIR\b/.test(text);
    assert.ok(own || named, `${folder}/${name} starts a host without ROOMS_DIR in the temp folder or its own PROFILES_DIR and RESULTS_DIR: it would use the real host's folders`);
  }
}
assert.ok(starters > 100, `only ${starters} scripts that start a host were found`);
console.log(`${starters} scripts start a host, each with its tables in the temp folder`);
clearTimeout(watchdog);
console.log("data-folders-prove: OK");
process.exit(0);
