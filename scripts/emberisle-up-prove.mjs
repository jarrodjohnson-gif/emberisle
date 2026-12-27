// #3182: scripts/emberisle-up.sh says SUCCESS only when the host it started itself is serving. The real script runs in a
// sandbox: its own home, a small git repo with its own origin, and a free port in place of 8787. npm, pkill, cloudflared, dig
// and the public link are stand-ins; git, curl to this machine, the processes and the port are real. The stand-in pkill
// matches real command lines but only touches processes of its own sandbox, so no other host on this machine is stopped.
//  1. A stray host started by `npm run host` on old code: it is stopped, and the new version answers. A second host on a port
//     of its own plays on, here and in 3.
//  2. The same, with the new commit already saved as running (what the old script left behind).
//  3. Another program holds the port and stays: one FAIL line, nothing saved, and the program is left alone.
//  4. A normal start; a second run leaves that host alone; an update replaces it.
//  5. A new host that dies at its start: one FAIL line, nothing saved.
// Run: npm run emberisle-up-prove
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../", import.meta.url));
const read = (file) => readFileSync(path.join(repo, file), "utf8");
const SCRIPT = read("scripts/emberisle-up.sh");
const CURL = execFileSync("sh", ["-c", "command -v curl"], { encoding: "utf8" }).trim();
const root = mkdtempSync(path.join(tmpdir(), "emberisle-up-"));
const running = new Set();
const sandboxes = [];
function killAll() {
  for (const box of sandboxes) for (const pid of box.pids()) try { process.kill(pid, "SIGKILL"); } catch {}
  for (const p of running) p.kill("SIGKILL");
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
process.on("exit", killAll);
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));

// The sandbox starts hosts with the real command line and the real "listening" line, so the script's patterns must fit them.
assert.equal(JSON.parse(read("server/package.json")).scripts.host, "node --import ./register.mjs host.mjs");
assert.ok(read("scripts/night.mjs").includes('["--import", "./register.mjs", "host.mjs"]'), "night starts the host the same way");
assert.ok(read("server/host.mjs").includes("console.log(`host listening ${server.address().port}`)"), "the host says when it holds the port");

const KEEP_PID = 'import { writeFileSync } from "node:fs"; writeFileSync(`${process.env.SANDBOX}/pids/${process.pid}`, "");\n';
const HOST = `${KEEP_PID}
import http from "node:http";
import { readFileSync } from "node:fs";
const version = readFileSync(new URL("../VERSION", import.meta.url), "utf8");
if (version === "broken") throw new Error("this version cannot start");
http.createServer((req, res) => res.end(version + " " + process.pid)).listen(Number(process.env.PORT), () => console.log("host listening " + process.env.PORT));
process.on("SIGTERM", () => process.exit(143));
`;
const NIGHT = `${KEEP_PID}
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], { cwd: fileURLToPath(new URL("../server/", import.meta.url)), stdio: "inherit" });
host.on("exit", (code) => process.exit(code ?? 1));
process.on("SIGTERM", () => host.kill("SIGTERM"));
`;
const STUBS = {
  npm: `#!/bin/sh
[ "$1 $2" = "run night" ] && exec "${process.execPath}" scripts/night.mjs
mkdir -p node_modules server/node_modules
`,
  curl: `#!/bin/sh
case "$*" in *http://127.0.0.1:*) exec "${CURL}" "$@" ;; esac
printf 200
`,
  dig: "#!/bin/sh\n",
  cloudflared: `#!/bin/sh
: > "$SANDBOX/pids/$$"
echo "https://sand-box.trycloudflare.com Registered tunnel connection"
while :; do sleep 1; done
`,
  pkill: `#!/bin/sh
for f in "$SANDBOX"/pids/*; do
  pid="\${f##*/}"
  ps -p "$pid" -o command= 2>/dev/null | grep -Eq "$2" && kill "$pid"
done
`,
};

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

async function sandbox(name) {
  const dir = path.join(root, name);
  const port = await freePort();
  const home = path.join(dir, "home");
  const origin = path.join(dir, "origin");
  const checkout = path.join(dir, "checkout");
  for (const d of ["home", "bin", "pids", "origin/scripts", "origin/server"]) mkdirSync(path.join(dir, d), { recursive: true });
  for (const [cmd, text] of Object.entries(STUBS)) {
    writeFileSync(path.join(dir, "bin", cmd), text);
    chmodSync(path.join(dir, "bin", cmd), 0o755);
  }
  const { CODESPACE_NAME, EMBERISLE_UP_REEXEC, ...rest } = process.env;
  const env = { ...rest, HOME: home, SANDBOX: dir, EMBERISLE_DIR: checkout, PORT: String(port), PATH: `${path.join(dir, "bin")}:${process.env.PATH}`, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=proof", "-c", "user.email=proof@example.invalid", ...args], { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  assert.equal(SCRIPT.split("\nPORT=8787\n").length, 2, "the script names its port once");
  const files = { "scripts/emberisle-up.sh": SCRIPT.replace("\nPORT=8787\n", `\nPORT=${port}\n`), "scripts/night.mjs": NIGHT, "server/host.mjs": HOST, "server/register.mjs": "", "package-lock.json": "{}", "server/package-lock.json": "{}" };
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(origin, file), text);
  git(origin, "init", "-q", "-b", "main");
  const release = (version) => {
    writeFileSync(path.join(origin, "VERSION"), version);
    git(origin, "add", "-A");
    git(origin, "commit", "-q", "-m", version);
    return git(origin, "rev-parse", "HEAD");
  };
  release("old");
  git(dir, "clone", "-q", origin, checkout);
  const box = {
    port, release,
    state: path.join(home, ".emberisle-up"),
    pids: () => readdirSync(path.join(dir, "pids")).map(Number),
    saved: () => (existsSync(path.join(box.state, "host-sha")) ? readFileSync(path.join(box.state, "host-sha"), "utf8") : null),
    // "<version> <pid>" of whatever serves the port now.
    serving: async () => (await (await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(3000) })).text()).split(" "),
    spawn(cwd, args, on = port) {
      const p = spawn(process.execPath, args, { cwd: path.join(checkout, cwd), env: { ...env, PORT: String(on) }, stdio: ["ignore", "pipe", "inherit"] });
      running.add(p);
      p.once("exit", () => running.delete(p));
      return new Promise((resolve, reject) => {
        p.stdout.on("data", (d) => String(d).includes("listening") && resolve(p));
        p.once("exit", (code) => reject(new Error(`${name}: ${args.at(-1)} exited ${code}`)));
      });
    },
    // The one line the script prints, read when it exits: the host it leaves running keeps going.
    up: () => new Promise((resolve, reject) => {
      const p = spawn("bash", ["scripts/emberisle-up.sh"], { cwd: checkout, env, stdio: ["ignore", "pipe", "inherit"] });
      let out = "";
      p.stdout.on("data", (d) => (out += d));
      const limit = setTimeout(() => { p.kill("SIGKILL"); reject(new Error(`${name}: no answer in 60 s: ${out}`)); }, 60_000);
      p.once("exit", (code) => { clearTimeout(limit); setImmediate(() => resolve({ code, out: out.trim() })); });
    }),
  };
  sandboxes.push(box);
  return box;
}
const HOST_ARGS = ["--import", "./register.mjs", "host.mjs"];
const SUCCESS = { code: 0, out: "SUCCESS https://sand-box.trycloudflare.com" };

async function strayHost(name, poisoned) {
  const box = await sandbox(name);
  await box.spawn("server", HOST_ARGS);
  const second = await box.spawn("server", HOST_ARGS, await freePort());
  const sha = box.release("new");
  if (poisoned) {
    mkdirSync(box.state, { recursive: true });
    writeFileSync(path.join(box.state, "host-sha"), sha);
  }
  assert.equal((await box.serving())[0], "old");
  assert.deepEqual(await box.up(), SUCCESS, name);
  assert.equal((await box.serving())[0], "new", `${name}: SUCCESS, so the new version must be the one serving`);
  assert.ok(second.exitCode === null && second.signalCode === null, `${name}: the host on another port still runs`);
  assert.equal(box.saved(), sha);
}

async function portTaken() {
  const box = await sandbox("port-taken");
  box.release("new");
  const other = await box.spawn(".", ["-e", 'require("node:http").createServer((q, s) => s.end("other 0")).listen(process.env.PORT, () => console.log("listening"))']);
  const second = await box.spawn("server", HOST_ARGS, await freePort());
  const { code, out } = await box.up();
  assert.equal(code, 1);
  assert.match(out, new RegExp(`^FAIL [^\\n]*port ${box.port}[^\\n]*$`), "one FAIL line that names the port");
  assert.equal(box.saved(), null, "the new commit is not saved as running");
  assert.ok(other.exitCode === null && other.signalCode === null, "the other program still runs");
  assert.ok(second.exitCode === null && second.signalCode === null, "the host on another port still runs");
}

async function normal() {
  const box = await sandbox("normal");
  assert.deepEqual(await box.up(), SUCCESS);
  const [version, pid] = await box.serving();
  assert.equal(version, "old");
  assert.deepEqual(await box.up(), SUCCESS);
  assert.deepEqual(await box.serving(), ["old", pid], "a second run leaves the host and its tables alone");
  const sha = box.release("new");
  assert.deepEqual(await box.up(), SUCCESS);
  assert.equal((await box.serving())[0], "new");
  assert.equal(box.saved(), sha);
}

async function newHostDies() {
  const box = await sandbox("dies");
  box.release("broken");
  const { code, out } = await box.up();
  assert.equal(code, 1);
  assert.match(out, /^FAIL host did not come up on \d+ [^\n]*$/);
  assert.equal(box.saved(), null);
}

const scenarios = { "stray old host": () => strayHost("stray", false), "stray old host, wrong saved commit": () => strayHost("poisoned", true), "port held by another program": portTaken, "start, second run, update": normal, "new host that cannot start": newHostDies };
const results = await Promise.allSettled(Object.values(scenarios).map((run) => run()));
results.forEach((r, i) => console.log(r.status === "fulfilled" ? `ok   ${Object.keys(scenarios)[i]}` : `FAIL ${Object.keys(scenarios)[i]}: ${r.reason.message}`));
if (results.some((r) => r.status === "rejected")) process.exit(1);
console.log("emberisle-up-prove ok");
process.exit(0);
