// #3085: friends on one Wi-Fi share an address. Their reads with a valid credential don't spend the address's 20 sign-in requests
// a minute; sign-ins and requests with an invalid credential still do. Each case uses its own addresses and profiles on one real host.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";

const dir = mkdtempSync(path.join(tmpdir(), "emberisle-profile-address-"));
const sockets = new Set();
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL(".", import.meta.url),
  env: { ...process.env, PORT: "0", ROOMS_DIR: path.join(dir, "rooms"), RESULTS_DIR: path.join(dir, "rooms", "results"), PROFILES_DIR: path.join(dir, "profiles"), PROFILES_DEV: "" },
});
let stderr = "";
host.stderr.on("data", (d) => { stderr += d; });
process.on("exit", () => {
  for (const ws of sockets) ws.terminate();
  host.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));

let passed = 0;
function check(why, ok, extra) {
  assert.ok(ok, `${why}${extra === undefined ? "" : ` ${JSON.stringify(extra)}`}`);
  passed++;
  console.log("ok", why);
}

const port = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("host startup timeout")), 10000);
  host.stdout.on("data", (d) => {
    const match = String(d).match(/listening (\d+)/);
    if (match) { clearTimeout(timer); resolve(Number(match[1])); }
  });
  host.once("exit", (code) => { clearTimeout(timer); reject(new Error(`host exited ${code}: ${stderr}`)); });
});

const SITE = "isle-demo.trycloudflare.com";
async function connect(address) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { origin: `https://${SITE}`, host: SITE, "cf-connecting-ip": address, "x-forwarded-proto": "https" } });
  sockets.add(ws);
  const pending = new Map();
  ws.on("message", (raw) => {
    const reply = JSON.parse(String(raw));
    const waiter = pending.get(reply.id);
    if (waiter) { pending.delete(reply.id); clearTimeout(waiter.timer); waiter.resolve(reply); }
  });
  await once(ws, "open");
  let next = 0;
  return (type, fields = {}) => new Promise((resolve, reject) => {
    const id = ++next;
    const timer = setTimeout(() => reject(new Error(`${type} timeout`)), 20000);
    pending.set(id, { resolve, timer });
    ws.send(JSON.stringify({ type, id, ...fields }));
  });
}
// Sends `count` requests in order, on as many sockets as the ten-at-once socket limit needs, so only the shared limits can refuse.
async function flood(address, count, request) {
  const replies = [];
  let ask;
  for (let i = 0; i < count; i++) {
    if (i % 10 === 0) ask = await connect(address);
    replies.push(await ask(...request(i)));
  }
  return replies;
}
// The limits count a sliding minute, so a case that ran longer would prove nothing.
const inAMinute = (from) => check("that case fit inside a minute", Date.now() - from < 60000, Date.now() - from);
const slow = (r) => r.type === "profileError" && r.code === "slowDown";
const codes = (replies) => replies.map((r) => r.code ?? r.type);

let made = 0;
// One at a time: the host answers "busy" to a crowd of PIN hashes.
async function friends(count) {
  const credentials = [];
  while (credentials.length < count) credentials.push(await friend());
  return credentials;
}
async function friend() {
  const n = ++made;
  const ask = await connect(`198.51.100.${n}`); // an address each: three new profiles an hour per address is a separate limit
  const reply = await ask("profileCreate", { displayName: `Friend ${n}`, login: `friend-${n}`, pin: "4826", pinConfirm: "4826", color: "#2d6ee8" });
  assert.equal(reply.type, "profileSession", JSON.stringify(reply));
  return reply.credential;
}
const SHEET = ["profileResume", "profileRecord", "profileHistory", "profileWins"];
const ANSWER = { profileResume: "profileSession" };
const read = (type, credential) => [type, { credential }];
const answered = (reply, type) => reply.type === (ANSWER[type] ?? type);
const wrongPin = (i) => ["profileLogin", { login: `nobody-${i}`, pin: "1357" }];
const unknown = (i) => String(i).padStart(43, "A");

try {
  {
    const ask = await connect("203.0.113.3");
    const profile = (n) => ({ displayName: `New friend ${n}`, login: `new-friend-${n}`, pin: "4826", pinConfirm: "4826", color: "#2d6ee8" });
    const refused = await ask("profileCreate", { ...profile(1), pinConfirm: "" });
    const first = await ask("profileCreate", profile(1));
    const second = await ask("profileCreate", profile(2));
    const other = await connect("203.0.113.3");
    const last = await Promise.all([ask("profileCreate", profile(3)), other("profileCreate", profile(4))]);
    const actual = [...codes([refused, first, second]), ...codes(last).sort()];
    check("only committed profiles spend the hourly allowance, with room held for a creation in progress",
      actual.join(",") === "invalid,profileSession,profileSession,profileSession,slowDown", actual);
  }
  {
    const home = "203.0.113.1";
    const from = Date.now();
    const six = await friends(6);
    const sheets = await Promise.all(six.map(async (credential) => {
      const ask = await connect(home);
      const replies = [];
      for (const type of [...SHEET, ...SHEET]) replies.push([type, await ask(...read(type, credential))]);
      return replies;
    }));
    const refused = sheets.flat().filter(([type, reply]) => !answered(reply, type));
    check("six friends at one address each open the whole sheet twice, none refused", sheets.flat().length === 48 && refused.length === 0, refused.map(([type, r]) => `${type}: ${r.code}`));
    inAMinute(from);
  }
  {
    const home = "203.0.113.2";
    const from = Date.now();
    const credential = await friend();
    const reader = await connect(home);
    const signIns = [];
    for (let i = 0; i < 20; i++) {
      if (i % 5 === 0) check(`a read between sign-ins is answered (${i} so far)`, answered(await reader(...read("profileRecord", credential)), "profileRecord"));
      signIns.push(...await flood(home, 1, () => wrongPin(i)));
    }
    check("twenty sign-ins a minute reach the PIN check, mixed with reads", signIns.every((r) => r.code === "signInFailed"), codes(signIns));
    const [extra] = await flood(home, 1, () => wrongPin(20));
    check("the 21st sign-in is refused", slow(extra), extra);
    check("with the twenty spent, a valid read and an invalid one get the same refusal",
      slow(await reader(...read("profileRecord", credential))) && slow(await reader(...read("profileRecord", unknown(0)))));
    inAMinute(from);
  }
  for (const type of SHEET) {
    const home = `203.0.113.${10 + SHEET.indexOf(type)}`;
    const from = Date.now();
    const replies = await flood(home, 25, (i) => read(type, unknown(i)));
    check(`${type} with invalid credentials is cut after twenty`, replies.slice(0, 20).every((r) => r.code === "signedOut") && replies.slice(20).every(slow), codes(replies));
    inAMinute(from);
  }
  {
    const from = Date.now();
    const replies = await flood("203.0.113.20", 21, (i) => (i % 2 ? wrongPin(i) : read(SHEET[(i / 2) % 4], unknown(i))));
    check("invalid credentials and sign-ins share the twenty", !replies.slice(0, 20).some(slow) && slow(replies[20]), codes(replies));
    inAMinute(from);
  }
  {
    const greedy = await friend();
    const greedyLogin = `friend-${made}`;
    const other = await friend();
    const home = "203.0.113.3";
    const from = Date.now();
    const replies = await flood(home, 300, (i) => read(SHEET[i % 4], greedy));
    check("one profile's reads are cut after eighty a minute", !replies.slice(0, 80).some(slow) && replies.slice(80).every(slow), codes(replies));
    const ask = await connect(home);
    const others = [];
    for (const type of SHEET) others.push(answered(await ask(...read(type, other)), type));
    check("another profile at that address still opens its sheet", others.every(Boolean), others);
    const [away] = await flood("203.0.113.4", 1, () => read("profileRecord", greedy));
    check("the profile's limit follows it to another address", slow(away), away);
    const [signIn] = await flood(home, 1, () => ["profileLogin", { login: greedyLogin, pin: "4826" }]);
    check("reads past the limit leave sign-in open", signIn.type === "profileSession", signIn);
    const [again] = await flood(home, 1, () => read("profileRecord", signIn.credential));
    check("a new credential for that profile meets the same limit", slow(again), again);
    inAMinute(from);
  }
  {
    const home = "203.0.113.5";
    const from = Date.now();
    const crowd = await friends(4);
    const replies = [];
    for (const credential of crowd.slice(0, 3)) replies.push(...await flood(home, 80, (i) => read(SHEET[i % 4], credential)));
    check("an address gets 240 valid reads a minute", replies.length === 240 && !replies.some(slow), codes(replies));
    const [extra] = await flood(home, 1, () => read("profileRecord", crowd[3]));
    check("the 241st valid read is refused", slow(extra), extra);
    inAMinute(from);
  }
  check("the host reports no request errors", stderr === "", stderr);
  console.log(`profile-shared-address-prove: ${passed} checks passed`);
} finally {
  for (const ws of sockets) ws.terminate();
  if (host.exitCode === null && host.signalCode === null) {
    const exited = once(host, "exit");
    host.kill("SIGTERM");
    await exited;
  }
}
