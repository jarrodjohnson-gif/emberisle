// #116: host.mjs serves the built client next to the socket and the avatars, so one address (and one tunnel)
// carries all three. #3084: text goes out compressed, a file the browser already has is not sent again, and sounds can be
// asked for in parts. Also checks hostUrl dials the page's own origin in a built client, and :8787 only in dev.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { brotliCompressSync, brotliDecompressSync, constants, gunzipSync, gzipSync } from "node:zlib";
import WebSocket from "ws";
import { hostUrl } from "../src/lib/net/table.ts";
import { openStatic } from "./static.mjs";

const hosts = [];
const temp = mkdtempSync(path.join(tmpdir(), "emberisle-dist-"));
process.on("exit", () => {
  for (const h of hosts) {
    if (h.exitCode === null && h.signalCode === null) h.kill("SIGKILL");
  }
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
let finishing = false;
async function done(code) {
  if (finishing) return;
  finishing = true;
  await Promise.all(hosts.map((h) => new Promise((resolve) => {
    if (h.exitCode !== null || h.signalCode !== null) return resolve();
    h.once("exit", resolve);
    if (!h.killed) h.kill();
  })));
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  process.exit(code);
}
function fail(why) {
  console.log("FAIL", why);
  void done(1);
}
function check(line, ok) {
  console.log(line.padEnd(56), ok ? "" : "<- wrong");
  if (!ok) fail(line);
}

async function start(dist, rooms = path.join(temp, "rooms")) {
  const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL(".", import.meta.url),
    // #369: a short lobby hold so a stranger's table drops within the proof, and a store small enough to fill.
    env: { ...process.env, PORT: "0", DIST: dist, ROOMS_DIR: rooms, RESULTS_DIR: `${rooms}/results`, LOBBY_HOLD_MS: "300", AVATAR_MAX: "2", AVATAR_STORE_BYTES: "1000" },
  });
  hosts.push(host);
  return new Promise((resolve) =>
    host.stdout.on("data", (d) => {
      const m = String(d).match(/listening (\d+)/);
      if (m) resolve(Number(m[1]));
    }),
  );
}

// node:http sends the path exactly as given; fetch would normalise the dot segments away.
function get(port, p, method = "GET", body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: p, method, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString(), bytes: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

// #368: a raw socket, since node:http and fetch would refuse or normalise these request targets before sending.
function raw(port, target) {
  return new Promise((resolve) => {
    const sock = net.connect(port, "127.0.0.1", () => sock.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
    let text = "";
    sock.on("data", (d) => (text += d));
    sock.on("error", () => {});
    sock.on("close", () => resolve(Number(text.match(/^HTTP\/1\.1 (\d{3})/)?.[1]) || null));
  });
}

const dist = path.join(temp, "dist");
mkdirSync(path.join(dist, "assets"), { recursive: true });
writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>Emberisle</title>");
writeFileSync(path.join(dist, "assets", "app-abc123.js"), "console.log(1)");
writeFileSync(path.join(temp, "secret.txt"), "outside dist");
const empty = path.join(temp, "empty");
mkdirSync(empty);

const port = await start(dist);
hosts[0].on("exit", (code) => { if (!finishing) fail(`host exited (${code})`); });

// These run first, so every check below also proves the same host process survived them.
for (const [target, want] of [["//", 400], ["//[", 400], ["//a b", 400], ["http://[", 400], ["/%", 404], ["http://x//", 404]]) {
  const status = await raw(port, target);
  check(`raw GET ${target} -> ${status}`, status === want);
}

let r = await get(port, "/");
check(`GET / -> ${r.status} ${r.headers["content-type"]}, ${r.headers["cache-control"]}`,
  r.status === 200 && r.headers["content-type"].startsWith("text/html") && r.headers["cache-control"] === "no-cache"
    && r.headers["x-content-type-options"] === "nosniff" && r.body.includes("Emberisle"));
r = await get(port, "/assets/app-abc123.js");
check(`GET /assets/app-abc123.js -> ${r.status} ${r.headers["content-type"]}, immutable`,
  r.status === 200 && r.headers["content-type"] === "text/javascript" && r.headers["cache-control"].includes("immutable"));
r = await get(port, "/assets/app-abc123.js", "HEAD");
check(`HEAD /assets/app-abc123.js -> ${r.status}, empty body`, r.status === 200 && r.body === "");
for (const p of ["/assets/missing.js", "/assets", "/../secret.txt", "/%2e%2e/secret.txt", "/assets/..%2f..%2fsecret.txt",
  "/%00", "/%E0%A4%A"]) {
  r = await get(port, p);
  check(`GET ${p} -> ${r.status}`, r.status === 404 && !r.body.includes("outside dist"));
}
r = await get(port, "/", "POST");
check(`POST / -> ${r.status}`, r.status === 404);

// #3084: what a browser that says which encodings it takes gets back, against the same files on disk.
const code = Buffer.from(Array.from({ length: 6000 }, (_, i) => `export const tile${i} = "é${(i * 7919) % 1000}";\n`).join(""));
const song = Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * i * 31 + i) % 256));
const page = (n) => `<!doctype html><head><title>Emberisle ${n}</title></head><!--${"isle ".repeat(400)}-->`;
const codeFile = path.join(dist, "assets", "big-abc123.js");
const songFile = path.join(dist, "audio", "song.mp3");
mkdirSync(path.join(dist, "audio"));
writeFileSync(codeFile, code);
writeFileSync(songFile, song);
writeFileSync(path.join(dist, "index.html"), page(1));
const unpack = (res) => ({ br: brotliDecompressSync, gzip: gunzipSync })[res.headers["content-encoding"]]?.(res.bytes) ?? res.bytes;
const ask = (p, headers = {}, method = "GET") => get(port, p, method, undefined, headers);

for (const [accept, want] of [["gzip", "gzip"], ["br", "br"], ["gzip, deflate, br, zstd", "br"], ["br;q=0, gzip", "gzip"], ["br;q=0.5, gzip;q=0.8", "gzip"],
  ["*", "br"], [undefined, undefined], ["identity", undefined], ["identity;q=1, *;q=0", undefined], ["gzip;q=0", undefined], ["zstd", undefined]]) {
  r = await ask("/assets/big-abc123.js", accept === undefined ? {} : { "accept-encoding": accept });
  check(`JS for ${accept ?? "no Accept-Encoding"} -> ${r.headers["content-encoding"] ?? "plain"}, ${r.bytes.length} of ${code.length} B`,
    r.status === 200 && r.headers["content-encoding"] === want && r.headers.vary === "Accept-Encoding" && unpack(r).equals(code)
      && Number(r.headers["content-length"]) === r.bytes.length && (want ? r.bytes.length < code.length / 2 : true));
}
r = await ask("/audio/song.mp3", { "accept-encoding": "gzip, br" });
check(`a sound is never packed -> ${r.headers["content-encoding"] ?? "plain"}`, r.headers["content-encoding"] === undefined && r.bytes.equals(song));

// A file the browser has: 304 and no body. Every encoding has a tag of its own.
const tags = new Set();
for (const [p, accept] of [["/", "br"], ["/", "gzip"], ["/", "identity"], ["/audio/song.mp3", "identity"], ["/assets/big-abc123.js", "br"]]) {
  const first = await ask(p, { "accept-encoding": accept });
  const etag = first.headers.etag;
  tags.add(etag);
  const again = [];
  for (const tag of [etag, `W/${etag}`, `"other", ${etag}`]) again.push(await ask(p, { "accept-encoding": accept, "if-none-match": tag }));
  const other = await ask(p, { "accept-encoding": accept, "if-none-match": '"other"' });
  check(`${p} (${accept}) again with its ETag -> ${again.map((a) => a.status)}; another ETag -> ${other.status}`,
    again.every((a) => a.status === 304 && a.bytes.length === 0 && a.headers.etag === etag && a.headers["cache-control"] === first.headers["cache-control"] && a.headers.vary === first.headers.vary)
      && other.status === 200 && other.bytes.equals(first.bytes));
}
check(`${tags.size} different ETags`, tags.size === 5);
r = await ask("/", { "accept-encoding": "br" });
check("the packed page still carries the host marker", unpack(r).toString().includes('<meta name="emberisle-host" content="1"></head>'));

// The next build, while the host runs: the page asks each time (no-cache), so it gets the new one at once, in every
// encoding. A song the build only copied keeps its tag, so it is not sent again.
const before = {};
for (const accept of ["br", "gzip", "identity"]) before[accept] = (await ask("/", { "accept-encoding": accept })).headers.etag;
const songTag = (await ask("/audio/song.mp3")).headers.etag;
rmSync(dist, { recursive: true });
r = await ask("/", { "accept-encoding": "br", "if-none-match": before.br });
check(`half way through a build GET / -> ${r.status}`, r.status === 503);
mkdirSync(path.join(dist, "assets"), { recursive: true });
mkdirSync(path.join(dist, "audio"));
writeFileSync(path.join(dist, "index.html"), page(2)); // the same length as the old page
writeFileSync(path.join(dist, "assets", "big-def456.js"), code);
writeFileSync(songFile, song);
for (const accept of ["br", "gzip", "identity"]) {
  r = await ask("/", { "accept-encoding": accept, "if-none-match": before[accept] });
  check(`after a new build GET / (${accept}) with the old ETag -> ${r.status}, ${r.headers["cache-control"]}`,
    r.status === 200 && r.headers["cache-control"] === "no-cache" && unpack(r).toString().includes("Emberisle 2"));
}
r = await ask("/assets/big-abc123.js", { "accept-encoding": "br" });
check(`the old build's script -> ${r.status}`, r.status === 404);
r = await ask("/audio/song.mp3", { "if-none-match": songTag });
check(`the same song copied by the new build -> ${r.status}`, r.status === 304);
r = await ask("/assets/../index.html");
check(`the page asked for through /assets/ -> ${r.headers["cache-control"]}`, r.headers["cache-control"] === "no-cache");

// Parts of a sound, as Safari asks for them.
const size = song.length;
for (const [range, first, last] of [["bytes=0-1", 0, 1], ["bytes=0-", 0, size - 1], ["bytes=100-199", 100, 199], ["bytes=-10", size - 10, size - 1], [`bytes=-${size * 2}`, 0, size - 1], [`bytes=${size - 1}-${size * 2}`, size - 1, size - 1]]) {
  r = await ask("/audio/song.mp3", { range });
  check(`${range} -> ${r.status} ${r.headers["content-range"]}`,
    r.status === 206 && r.headers["content-range"] === `bytes ${first}-${last}/${size}` && r.bytes.equals(song.subarray(first, last + 1)) && Number(r.headers["content-length"]) === r.bytes.length);
}
for (const range of [`bytes=${size}-`, "bytes=-0"]) {
  r = await ask("/audio/song.mp3", { range });
  check(`${range} -> ${r.status} ${r.headers["content-range"]}`, r.status === 416 && r.headers["content-range"] === `bytes */${size}` && r.bytes.length === 0);
}
for (const range of ["bytes=5-2", "bytes=0-1,4-5", "bytes=-", "lines=0-1"]) {
  r = await ask("/audio/song.mp3", { range });
  check(`${range} is not one range -> ${r.status}, all of it`, r.status === 200 && r.bytes.equals(song));
}
r = await ask("/audio/song.mp3", { range: "bytes=0-1", "if-range": songTag });
const stale = await ask("/audio/song.mp3", { range: "bytes=0-1", "if-range": '"old"' });
check(`If-Range with its ETag -> ${r.status}, with an old one -> ${stale.status}`, r.status === 206 && stale.status === 200 && stale.bytes.equals(song));
r = await ask("/assets/big-def456.js", { range: "bytes=0-1", "accept-encoding": "br" });
check(`a range of a script -> ${r.status}, all of it`, r.status === 200 && unpack(r).equals(code));

for (const [p, headers] of [["/", { "accept-encoding": "br" }], ["/", {}], ["/audio/song.mp3", {}], ["/assets/big-def456.js", { "accept-encoding": "gzip" }], ["/audio/song.mp3", { "if-none-match": songTag }]]) {
  const [g, h] = [await ask(p, headers), await ask(p, headers, "HEAD")];
  delete g.headers.date;
  delete h.headers.date;
  check(`HEAD ${p} ${JSON.stringify(headers)} -> ${h.status}, the headers of GET`, h.status === g.status && h.bytes.length === 0 && JSON.stringify(h.headers) === JSON.stringify(g.headers));
}

// What stays in memory. The module is called directly here, so that a kept answer can be told from one made again: it is
// the very same Buffer.
const call = (serve, url, headers = {}, method = "GET") => new Promise((resolve) => {
  const res = { headersSent: false, writeHead: (status, h) => Object.assign(res, { headersSent: true, status, headers: h }), end: (body) => resolve({ status: res.status, headers: res.headers, body }) };
  void serve({ method, url, headers }, res);
});
const many = path.join(temp, "many");
mkdirSync(many);
const filler = (i, length) => Buffer.from(Array.from({ length }, (_, k) => (k * k * (i + 3) + i) % 256));
for (let i = 0; i < 60; i++) writeFileSync(path.join(many, `s${i}.mp3`), filler(i, 5000));
for (let i = 0; i < 200; i++) writeFileSync(path.join(many, `t${i}.txt`), String(i));
writeFileSync(path.join(many, "big.wav"), filler(1, 40_000));
writeFileSync(path.join(many, "page.js"), code);
const LIMIT = 100_000;
const small = openStatic(many, { keepBytes: LIMIT, settleMs: 0 });
let top = 0;
let right = true;
for (let i = 0; i < 60; i++) {
  right &&= (await call(small, `/s${i}.mp3`)).body.equals(filler(i, 5000));
  top = Math.max(top, small.kept().bytes);
}
check(`60 files of 5000 B: at most ${top} B kept of ${LIMIT}`, right && top <= LIMIT && top > LIMIT / 2);
await Promise.all(Array.from({ length: 200 }, (_, i) => call(small, `/t${i}.txt`)));
check(`200 tiny files at once: ${small.kept().bytes} B, ${small.kept().answers} answers`, small.kept().bytes <= LIMIT && small.kept().answers <= 100);
const one = await call(small, "/s1.mp3");
check("a file asked for twice is read once", (await call(small, "/s1.mp3")).body === one.body);
await Promise.all(Array.from({ length: 30 }, (_, i) => call(small, `/t${i}.txt`)));
await call(small, "/s1.mp3");
for (let i = 30; i < 100; i++) await call(small, `/t${i}.txt`);
check("one in use outlasts older ones", (await call(small, "/s1.mp3")).body === one.body);
const solo = openStatic(many, { keepBytes: LIMIT, settleMs: 0 });
const big = await call(solo, "/big.wav");
const bigAgain = await call(solo, "/big.wav", { "if-none-match": big.headers.etag });
check(`a file over a quarter of the limit -> ${big.status}, only its ETag kept (${solo.kept().bytes} B), then ${bigAgain.status}`,
  big.body.equals(filler(1, 40_000)) && solo.kept().bytes <= 1024 && bigAgain.status === 304 && (await call(solo, "/big.wav")).body.equals(big.body));

const roomy = openStatic(many, { settleMs: 0 });
const together = await Promise.all(Array.from({ length: 8 }, () => call(roomy, "/page.js", { "accept-encoding": "br" })));
check("eight friends at once: a script is packed once", together.every((t) => t.headers["content-encoding"] === "br" && t.body === together[0].body));
check("and once more later: still the same one", (await call(roomy, "/page.js", { "accept-encoding": "br" })).body === together[0].body);
writeFileSync(path.join(many, "page.js"), Buffer.from(code).fill(0x20, 0, 10));
const changed = await call(roomy, "/page.js", { "accept-encoding": "br", "if-none-match": together[0].headers.etag });
check(`a kept script that changed, at the same length -> ${changed.status}`, changed.status === 200 && brotliDecompressSync(changed.body).subarray(0, 10).toString().trim() === "");
rmSync(path.join(many, "page.js"));
check("a kept script that is gone -> 404", (await call(roomy, "/page.js", { "accept-encoding": "br" })).status === 404);
const fresh = openStatic(many, { settleMs: 3_600_000 });
await call(fresh, "/s1.mp3");
check("a file written a moment ago is not kept yet", fresh.kept().answers === 0);

// A socket that sits down (hello) and can wait for one message of a type.
function seat(hello) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const inbox = [];
  const waiters = [];
  ws.on("message", (m) => {
    inbox.push(JSON.parse(m));
    for (const w of waiters.splice(0)) w();
  });
  ws.on("error", (e) => fail(e.message));
  ws.on("open", () => ws.send(JSON.stringify(hello)));
  const next = async (type, where = () => true) => {
    for (;;) {
      const i = inbox.findIndex((m) => m.type === type && where(m));
      if (i >= 0) return inbox.splice(i, 1)[0];
      await new Promise((res, rej) => {
        waiters.push(res);
        setTimeout(() => rej(new Error(`waited for ${type}`)), 5000);
      }).catch((e) => fail(e.message));
    }
  };
  return { ws, inbox, next };
}
// A picture is `size` bytes starting with the JPEG marker; `with` carries the seat's secret from its welcome.
const jpeg = (size) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(size - 3)]);
const upload = (body, secret) => get(port, "/avatars", "POST", body, secret ? { "x-seat-secret": secret } : {});

const a = seat({ type: "create", name: "Ember" });
const welcome = await a.next("welcome");
check(`WS on the same port -> welcome ${welcome.code}`, /^[A-Z2-9]{4}$/.test(welcome.code) && typeof welcome.secret === "string");

// #369: only a seated player uploads, with the secret from their welcome; the picture is then that seat's own.
r = await upload(jpeg(600));
const noSecret = r.status;
r = await upload(jpeg(600), "not-a-secret");
check(`POST /avatars with no secret, then a wrong one -> ${noSecret}, ${r.status}`, noSecret === 403 && r.status === 403);
r = await upload(jpeg(600), welcome.secret);
check(`POST /avatars with the seat's secret -> ${r.status}`, r.status === 200);
const aPic = JSON.parse(r.body);
const seen = await a.next("seats", (m) => m.seats[0].url === aPic.url);
check(`seats then shows ${aPic.url} on the uploader`, seen.seats[0].avatarId === aPic.avatarId);
r = await get(port, aPic.url);
check(`GET ${aPic.url} -> ${r.status} ${r.headers["content-type"]}, nosniff`,
  r.status === 200 && r.headers["content-type"] === "image/jpeg" && r.headers["x-content-type-options"] === "nosniff");
r = await upload(Buffer.alloc(100), welcome.secret);
check(`POST /avatars with bytes that are not a JPEG -> ${r.status}`, r.status === 400);

// The store holds AVATAR_MAX pictures and AVATAR_STORE_BYTES in all; one picture per seat, a new one replaces the old.
const b = seat({ type: "hello", code: welcome.code, name: "Tide" });
const bWelcome = await b.next("welcome");
r = await upload(jpeg(600), bWelcome.secret);
check(`second seat's 600 B over a 1000 B store -> ${r.status}`, r.status === 503);
r = await upload(jpeg(300), bWelcome.secret);
check(`second seat's 300 B -> ${r.status}`, r.status === 200);
const bPic = JSON.parse(r.body);
const c = seat({ type: "hello", code: welcome.code, name: "Moss" });
const cWelcome = await c.next("welcome");
r = await upload(jpeg(50), cWelcome.secret);
check(`third seat's 50 B over AVATAR_MAX=2 -> ${r.status}`, r.status === 503);
r = await upload(jpeg(100), welcome.secret);
const replaced = JSON.parse(r.body);
const old = await get(port, aPic.url);
check(`uploader replaces its picture -> ${r.status}; old url -> ${old.status}`, r.status === 200 && old.status === 404 && replaced.url !== aPic.url);

// A stranger peeks the table (and learns no picture, G10), hellos with a seat's avatarId, and drops: the picture stays
// with its seat (#369).
const stranger = seat({ type: "peek", code: welcome.code });
const peeked = await stranger.next("seats");
check(`stranger peeks -> sees ${JSON.stringify(Object.keys(peeked.seats[0]))}, no picture`, !("avatarId" in peeked.seats[0]) && !("url" in peeked.seats[0]) && peeked.seats.length === 3);
stranger.ws.send(JSON.stringify({ type: "hello", name: "Grab", avatarId: replaced.avatarId }));
const grab = await stranger.next("welcome");
const grabSeats = await stranger.next("seats");
check(`stranger hellos with that avatarId -> seat shows ${grabSeats.seats[0].avatarId}`, grabSeats.seats[0].avatarId === null);
// The host saves rooms/<code>.json just after it sends welcome, and drops the file when the room drops. Both waits
// are bounded polls on that file (the room is another process), never a fixed sleep.
const until = async (cond) => {
  const deadline = Date.now() + 5000;
  while (!cond() && Date.now() < deadline) await new Promise((res) => setTimeout(res, 25));
  return cond();
};
const grabFile = path.join(temp, "rooms", `${grab.code}.json`);
await until(() => existsSync(grabFile));
stranger.ws.close();
check(`stranger's table ${grab.code} dropped after the lobby hold`, await until(() => !existsSync(grabFile)));
r = await get(port, replaced.url);
check(`GET ${replaced.url} after that -> ${r.status}`, r.status === 200);

// A seat that is let go takes its picture with it, which frees the slot. Every seats message between Tide sitting
// and Tide's let-go lists Tide, so with the older ones cleared, the first without Tide is the let-go.
a.inbox.length = 0;
b.ws.close();
await a.next("seats", (m) => !m.seats.some((s) => s.name === "Tide"));
r = await get(port, bPic.url);
check(`seat let go: GET ${bPic.url} -> ${r.status}`, r.status === 404);
// An upload still in flight when its seat is let go must not be stored on a seat nothing will ever free.
const d = seat({ type: "create", name: "Fern" });
const dWelcome = await d.next("welcome");
const slow = http.request({ host: "127.0.0.1", port, path: "/avatars", method: "POST", headers: { "x-seat-secret": dWelcome.secret, "content-length": "10" } });
const slowDone = new Promise((resolve) => slow.on("response", (res) => res.resume().on("end", () => resolve(res.statusCode))));
slow.on("error", () => {});
slow.write(jpeg(3));
const dFile = path.join(temp, "rooms", `${dWelcome.code}.json`);
await until(() => existsSync(dFile));
d.ws.close();
check(`table ${dWelcome.code} dropped with an upload half sent`, await until(() => !existsSync(dFile)));
slow.end(Buffer.alloc(7));
const late = await slowDone;
check(`the rest of that upload arrives -> ${late}`, late === 410);

r = await upload(jpeg(50), cWelcome.secret);
check(`third seat's 50 B into the freed slot -> ${r.status}`, r.status === 200);

// A watcher's welcome carries no secret, so a watcher cannot upload (spectators, #347).
const e = seat({ type: "hello", code: welcome.code, name: "Reed" });
await e.next("welcome");
for (const s of [a, c, e]) s.ws.send(JSON.stringify({ type: "ready", value: true }));
await a.next("seats", (m) => m.seats.length === 3 && m.seats.every((s) => s.ready));
a.ws.send(JSON.stringify({ type: "start" }));
await a.next("state");
const watcher = seat({ type: "hello", code: welcome.code, watch: true });
const watching = await watcher.next("welcome");
r = await upload(jpeg(50), watching.secret);
check(`watcher welcome has no secret; its upload -> ${r.status}`, watching.spectator === true && watching.secret === undefined && r.status === 403);
// Uploads draw from the seat's action bucket: a burst past ACT_CAP is told to slow down.
let burst = 0;
for (; burst < 40; burst++) {
  r = await upload(jpeg(50), cWelcome.secret);
  if (r.status !== 200) break;
}
check(`upload burst: ${burst} accepted, then ${r.status}`, burst >= 1 && burst <= 20 && r.status === 429);

for (const s of [a, c, e, watcher]) s.ws.close();

const bare = await start(empty, path.join(temp, "rooms-bare")); // #3112: two hosts can no longer share one rooms folder
r = await get(bare, "/");
check(`host with DIST=<empty dir>: GET / -> ${r.status}`, r.status === 503 && r.body.includes("npm run build"));

const loc = (href) => {
  const u = new URL(href);
  return { protocol: u.protocol, hostname: u.hostname, host: u.host, search: u.search };
};
for (const [href, dev, want] of [
  ["https://abc.trycloudflare.com/", false, "wss://abc.trycloudflare.com"],
  ["http://192.168.1.20:8787/", false, "ws://192.168.1.20:8787"],
  ["http://localhost:8080/", true, "ws://localhost:8787"],
  ["http://localhost:8080/?host=ws://x:1", false, "ws://x:1"],
]) {
  const got = hostUrl(loc(href), dev);
  check(`hostUrl ${href}${dev ? " (dev)" : ""} -> ${got}`, got === want);
}
check(`hostUrl default dev under node -> ${hostUrl(loc("http://h:9/"))}`, hostUrl(loc("http://h:9/")) === "ws://h:9");

// #3158: Ruffle's 14 MB .wasm files ship pre-packed (.br and .gz) and stream without filling memory or stalling the loop.
{
  const wasmName = "172de42e6619eac8f371.wasm";
  const wasmUrl = `/minigames/ruffle/${wasmName}`;
  const wasmDir = path.join(dist, "minigames", "ruffle");
  mkdirSync(wasmDir, { recursive: true });
  const wasmSrc = path.resolve(new URL("../node_modules/@ruffle-rs/ruffle/" + wasmName, import.meta.url).pathname);
  const wasmPlain = readFileSync(wasmSrc);
  const wasmBr = brotliCompressSync(wasmPlain, { params: { [constants.BROTLI_PARAM_QUALITY]: 6, [constants.BROTLI_PARAM_SIZE_HINT]: wasmPlain.length } });
  const wasmGz = gzipSync(wasmPlain, { level: 9 });
  writeFileSync(path.join(wasmDir, wasmName), wasmPlain);
  writeFileSync(path.join(wasmDir, `${wasmName}.br`), wasmBr);
  writeFileSync(path.join(wasmDir, `${wasmName}.gz`), wasmGz);

  const brRes = await ask(wasmUrl, { "accept-encoding": "br, gzip" });
  check(`wasm br -> ${brRes.headers["content-encoding"]}, ${brRes.bytes.length} of ${wasmPlain.length} B`,
    brRes.status === 200
      && brRes.headers["content-encoding"] === "br"
      && brRes.headers["content-type"] === "application/wasm"
      && brRes.headers.vary === "Accept-Encoding"
      && brRes.headers["cache-control"] === "public, max-age=31536000, immutable"
      && brRes.bytes.length <= 5_100_000
      && brotliDecompressSync(brRes.bytes).equals(wasmPlain));

  const gzRes = await ask(wasmUrl, { "accept-encoding": "gzip" });
  check(`wasm gzip -> ${gzRes.headers["content-encoding"]}, ${gzRes.bytes.length} of ${wasmPlain.length} B`,
    gzRes.status === 200
      && gzRes.headers["content-encoding"] === "gzip"
      && gzRes.bytes.length <= 5_100_000
      && gunzipSync(gzRes.bytes).equals(wasmPlain));

  const plainRes = await ask(wasmUrl, { "accept-encoding": "identity" });
  check(`wasm identity -> ${plainRes.headers["content-encoding"] ?? "plain"}, ${plainRes.bytes.length} B`,
    plainRes.status === 200 && plainRes.headers["content-encoding"] === undefined && plainRes.bytes.equals(wasmPlain));

  const sameRes = await ask(wasmUrl, { "accept-encoding": "br", "if-none-match": brRes.headers.etag });
  check(`wasm br with matching ETag -> ${sameRes.status}`, sameRes.status === 304 && sameRes.bytes.length === 0);

  const partPlain = await ask(wasmUrl, { range: "bytes=0-15" });
  check(`wasm plain range bytes=0-15 -> ${partPlain.status} ${partPlain.headers["content-range"]}`,
    partPlain.status === 206 && partPlain.headers["content-range"] === `bytes 0-15/${wasmPlain.length}` && partPlain.bytes.equals(wasmPlain.subarray(0, 16)));
  const partBr = await ask(wasmUrl, { "accept-encoding": "br", range: "bytes=100-199" });
  check(`wasm br range bytes=100-199 -> ${partBr.status} ${partBr.headers["content-range"]}`,
    partBr.status === 206 && partBr.headers["content-encoding"] === "br" && partBr.headers["content-range"] === `bytes 100-199/${wasmBr.length}` && partBr.bytes.equals(wasmBr.subarray(100, 200)));
  const pastEnd = await ask(wasmUrl, { range: `bytes=${wasmPlain.length}-` });
  check(`wasm range past end -> ${pastEnd.status}`, pastEnd.status === 416 && pastEnd.bytes.length === 0);

  rmSync(path.join(wasmDir, `${wasmName}.br`));
  const fallbackRes = await ask(wasmUrl, { "accept-encoding": "br" });
  check(`wasm missing .br sidecar -> ${fallbackRes.headers["content-encoding"] ?? "plain"}`,
    fallbackRes.status === 200 && fallbackRes.headers["content-encoding"] === undefined && fallbackRes.bytes.equals(wasmPlain));
  writeFileSync(path.join(wasmDir, `${wasmName}.br`), wasmBr);

  // 8 concurrent plain 14 MB requests via streaming openStatic server in its own process with --expose-gc, so client
  // buffers and GC timing cannot flake the measurement. Calling gc() before and after (with a short pause for finalizers)
  // measures retained server memory: a cached 14.3 MB body keeps >= 14.3 MB alive, while streaming settles near 0 MB.
  const staticUrl = new URL("./static.mjs", import.meta.url).href;
  const serverScript = [
    `import http from "node:http";`,
    `import { monitorEventLoopDelay } from "node:perf_hooks";`,
    `import { openStatic } from ${JSON.stringify(staticUrl)};`,
    `const server = http.createServer(openStatic(process.argv[1], { settleMs: 0 }));`,
    `await new Promise((r) => server.listen(0, "127.0.0.1", r));`,
    `global.gc();`,
    `const before = process.memoryUsage();`,
    `const baseUsed = before.heapUsed + before.external;`,
    `const loop = monitorEventLoopDelay({ resolution: 10 });`,
    `console.log(JSON.stringify({ port: server.address().port }));`,
    `process.stdin.setEncoding("utf8");`,
    `let buf = "";`,
    `process.stdin.on("data", async (chunk) => {`,
    `  buf += chunk;`,
    `  if (buf.includes("start\\n")) {`,
    `    buf = buf.replace("start\\n", "");`,
    `    loop.enable();`,
    `    console.log(JSON.stringify({ ready: true }));`,
    `  }`,
    `  if (buf.includes("stop\\n")) {`,
    `    buf = buf.replace("stop\\n", "");`,
    `    loop.disable();`,
    `    global.gc();`,
    `    await new Promise((r) => setTimeout(r, 100));`,
    `    global.gc();`,
    `    const after = process.memoryUsage();`,
    `    const retained = (after.heapUsed + after.external) - baseUsed;`,
    `    console.log(JSON.stringify({ retained, dAb: after.arrayBuffers - before.arrayBuffers, maxStallMs: loop.max / 1e6 }));`,
    `    server.close(() => process.exit(0));`,
    `  }`,
    `});`,
  ].join("\n");
  const child = spawn(process.execPath, ["--expose-gc", "--input-type=module", "-e", serverScript, dist], { stdio: ["pipe", "pipe", "pipe"] });
  const killChild = () => child.kill("SIGKILL");
  process.on("exit", killChild);
  let childErr = "";
  child.stderr.on("data", (c) => { childErr += c.toString(); });
  const lines = [];
  let lineWait = null;
  let lineBuf = "";
  child.stdout.on("data", (c) => {
    lineBuf += c.toString();
    let nl;
    while ((nl = lineBuf.indexOf("\n")) >= 0) {
      const line = lineBuf.slice(0, nl).trim();
      lineBuf = lineBuf.slice(nl + 1);
      if (!line) continue;
      if (lineWait) { const fn = lineWait; lineWait = null; fn(JSON.parse(line)); }
      else lines.push(JSON.parse(line));
    }
  });
  const nextLine = () => lines.length ? Promise.resolve(lines.shift()) : new Promise((resolve, reject) => {
    lineWait = resolve;
    child.once("exit", (code) => { if (lineWait) reject(new Error(`wasm server exited ${code}: ${childErr}`)); });
  });
  const { port: sPort } = await nextLine();
  child.stdin.write("start\n");
  await nextLine();
  const drain = (headers) => new Promise((resolve, reject) => {
    let total = 0;
    const req = http.request({ host: "127.0.0.1", port: sPort, path: wasmUrl, headers }, (res) => {
      res.on("data", (c) => { total += c.length; });
      res.on("end", () => resolve({ status: res.statusCode, total }));
    });
    req.on("error", reject);
    req.end();
  });
  const eight = await Promise.all(Array.from({ length: 8 }, () => drain({})));
  child.stdin.write("stop\n");
  const stats = await nextLine();
  await new Promise((resolve) => child.once("exit", resolve));
  process.off("exit", killChild);
  const { retained, maxStallMs } = stats;
  check(`wasm 8 concurrent plain: all 200, retained ${(retained / 1e6).toFixed(2)} MB (dAb ${(stats.dAb / 1e6).toFixed(2)} MB, < ${(wasmPlain.length / 1e6).toFixed(2)} MB), stall ${maxStallMs.toFixed(1)} ms (< 100 ms)`,
    eight.every((x) => x.status === 200 && x.total === wasmPlain.length) && retained < wasmPlain.length && maxStallMs < 100);
}

console.log("serve prove ok");
await done(0);
