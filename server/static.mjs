// The files the host sends: the built game, its sounds and its pictures (#3084). Text goes out compressed, and every file
// has an ETag made from the bytes sent, so a browser that already has a file is told so instead of getting it again.
import { createHash, webcrypto } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import { isHashed, previousDir } from "./keep-build.mjs";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".swf": "application/x-shockwave-flash",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp3": "audio/mpeg",
};
const TEXT = new Set([".html", ".js", ".css", ".json", ".webmanifest", ".svg"]);
const SIDE_EXT = { br: ".br", gzip: ".gz" };
const HASHED_WASM = /^[0-9a-f]{20}\.wasm$/;
// Below this, compressing saves less than one network packet.
const TEXT_MIN = 1024;
// What one kept answer costs besides its body, so that many tiny files still count toward the limit.
const ENTRY_BYTES = 1024;

// Node's async zlib works on a thread of its own, never on the one that runs the tables. Brotli 6 packs the whole build in about
// 50 ms; its top level takes 50 times as long to save another 8%.
const PACK = {
  br: (body) => promisify(brotliCompress)(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 6, [constants.BROTLI_PARAM_SIZE_HINT]: body.length } }),
  gzip: (body) => promisify(gzip)(body),
};

// The encoding to send for an Accept-Encoding header: "br", "gzip", or null for the plain bytes.
export function pickEncoding(header) {
  const q = new Map();
  for (const part of (header ?? "").toLowerCase().split(",")) {
    const [name, ...params] = part.split(";").map((s) => s.trim());
    const weight = params.find((p) => p.startsWith("q="));
    if (name) q.set(name, weight ? Number(weight.slice(2)) || 0 : 1);
  }
  const of = (name) => q.get(name) ?? q.get("*") ?? 0;
  const best = of("br") >= of("gzip") ? "br" : "gzip";
  return of(best) > 0 && of(best) >= (q.get("identity") ?? 0) ? best : null;
}

// One byte range of a body: [first, last], null to send all of it (no range, several, or not understood), or false when the
// range starts past the end.
export function pickRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/i.exec((header ?? "").replace(/\s/g, ""));
  if (!m || (!m[1] && !m[2])) return null;
  if (!m[1]) {
    const tail = Math.min(Number(m[2]), size);
    return tail > 0 && [size - tail, size - 1];
  }
  const first = Number(m[1]);
  if (m[2] && Number(m[2]) < first) return null;
  return first < size && [first, m[2] ? Math.min(Number(m[2]), size - 1) : size - 1];
}

// A proxy may mark an ETag weak (W/), and the bytes are still the ones we named.
const hasTag = (header, etag) => header !== undefined && header.split(",").some((t) => t.trim() === "*" || t.trim().replace(/^W\//, "") === etag);

const printOf = (s) => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":");

// Answers GET and HEAD from `dir`, and a hashed file it no longer has from the build before it (#3088). At most `keepBytes` of answers stay in memory, the least recently used go first, and one
// file may take a quarter of that: a bigger one is read each time, and only its ETag is kept.
export function openStatic(dir, { keepBytes = 32 * 1024 * 1024, settleMs = 2000 } = {}) {
  const index = path.join(dir, "index.html");
  const assets = path.join(dir, "assets") + path.sep;
  const minigamesRuffle = path.join(dir, "minigames", "ruffle") + path.sep;
  const earlier = path.join(previousDir(dir), "assets") + path.sep;
  const kept = new Map(); // encoding + file -> { print, etag, encoding, size, body, path? }, least recently used first
  const loading = new Map(); // the same key + print -> a promise, so that friends arriving together share one read
  let bytes = 0;
  let packing = Promise.resolve();

  const cost = (a) => ENTRY_BYTES + (a.body?.length ?? 0);
  function drop(key) {
    const a = kept.get(key);
    if (!a) return;
    kept.delete(key);
    bytes -= cost(a);
  }
  function keep(key, a) {
    drop(key);
    const entry = a.size > keepBytes / 4 ? { ...a, body: null } : a;
    kept.set(key, entry);
    bytes += cost(entry);
    while (bytes > keepBytes) drop(kept.keys().next().value);
  }

  // One file at a time, so the room saves, which share these threads, never wait behind a whole build.
  function pack(body, encoding) {
    const job = packing.then(() => PACK[encoding](body));
    packing = job.catch(() => {});
    return job;
  }

  // Reads one file as it is sent. Null when it changed while it was read.
  async function read(file, key, print, changedMs, wanted) {
    const at = Date.now();
    let body = await readFile(file);
    if (printOf(await stat(file, { bigint: true })) !== print) return null;
    // Automatic discovery is native-host-only; static copies of the build carry no marker.
    if (file === index) body = Buffer.from(body.toString().replace("</head>", '<meta name="emberisle-host" content="1"></head>'));
    const hash = Buffer.from(await webcrypto.subtle.digest("SHA-256", body)).toString("base64url");
    const encoding = body.length >= TEXT_MIN && body.length <= keepBytes / 4 ? wanted : null;
    if (encoding) body = await pack(body, encoding);
    const answer = { print, etag: `"${hash}${encoding ? `-${encoding}` : ""}"`, encoding, size: body.length, body };
    // A file changed twice within one tick of the disk's clock looks the same both times, so a fresh one is not kept yet.
    if (Math.abs(at - changedMs) >= settleMs) keep(key, answer);
    return answer;
  }

  // Hashes a file via streaming so a large .wasm (or its pre-packed sidecar) never lands whole in memory (#3158).
  async function hashStream(file, key, print, changedMs, encoding, size) {
    const at = Date.now();
    const h = createHash("sha256");
    await new Promise((resolve, reject) => {
      const s = createReadStream(file);
      s.on("data", (chunk) => h.update(chunk));
      s.on("error", reject);
      s.on("end", resolve);
    });
    if (printOf(await stat(file, { bigint: true })) !== print) return null;
    const answer = { print, etag: `"${h.digest("base64url")}${encoding ? `-${encoding}` : ""}"`, encoding, size, body: null, path: file };
    if (Math.abs(at - changedMs) >= settleMs) keep(key, answer);
    return answer;
  }

  async function loadStream(file, encoding) {
    const key = `stream\0${encoding}\0${file}`;
    for (let tries = 0; tries < 5; tries++) {
      const s = await stat(file, { bigint: true });
      if (!s.isFile()) throw new Error("not a file");
      const print = printOf(s);
      const hit = kept.get(key);
      if (hit?.print === print) {
        kept.delete(key);
        kept.set(key, hit);
        return hit;
      }
      const job = `${key}\0${print}`;
      if (!loading.has(job)) loading.set(job, hashStream(file, key, print, Number(s.ctimeMs), encoding, Number(s.size)).finally(() => loading.delete(job)));
      const answer = await loading.get(job);
      if (answer) return answer;
    }
    throw new Error("the file keeps changing");
  }

  // Asks the disk every time whether the file is still the one kept, so a new build is never answered with the old one.
  // `enough` says whether an answer whose body was not kept will do.
  async function load(file, encoding, enough) {
    const key = `${encoding}\0${file}`;
    for (let tries = 0; tries < 5; tries++) {
      const s = await stat(file, { bigint: true });
      if (!s.isFile()) throw new Error("not a file");
      const print = printOf(s);
      const hit = kept.get(key);
      if (hit?.print === print && (hit.body || enough(hit))) {
        kept.delete(key);
        kept.set(key, hit);
        return hit;
      }
      const job = `${key}\0${print}`;
      if (!loading.has(job)) loading.set(job, read(file, key, print, Number(s.ctimeMs), encoding).finally(() => loading.delete(job)));
      const answer = await loading.get(job);
      if (answer) return answer;
    }
    throw new Error("the file keeps changing");
  }

  function pipeFile(res, file, opts) {
    const stream = createReadStream(file, opts);
    stream.on("error", () => {
      if (!res.headersSent) res.writeHead(500);
      res.destroy();
    });
    res.on("close", () => stream.destroy());
    stream.pipe(res);
  }

  async function answer(req, res) {
    const raw = req.url.split("?")[0];
    let file;
    try {
      const rel = decodeURIComponent(raw);
      if (rel.includes("\0")) throw new Error("nul");
      file = path.resolve(dir, "." + (rel === "/" ? "/index.html" : rel));
    } catch {
      file = null;
    }
    if (!file || !file.startsWith(dir + path.sep)) {
      res.writeHead(404);
      res.end();
      return;
    }
    const ext = path.extname(file).toLowerCase();
    const text = TEXT.has(ext);
    const wasm = ext === ".wasm";
    const head = req.method === "HEAD";
    const known = (a) => hasTag(req.headers["if-none-match"], a.etag);
    const wanted = text || wasm ? pickEncoding(req.headers["accept-encoding"]) : null;
    const find = (at) => (wasm
      ? (wanted ? loadStream(`${at}${SIDE_EXT[wanted]}`, wanted).catch(() => loadStream(at, null)) : loadStream(at, null))
      : load(at, wanted, (hit) => head || known(hit)));
    let a;
    try {
      a = await find(file).catch((e) => {
        // Only a plain hashed name: the same name is the same bytes in either build.
        const name = file.startsWith(assets) ? file.slice(assets.length) : "";
        if (!isHashed(name)) throw e;
        return find(earlier + name);
      });
    } catch {
      if (raw === "/") {
        res.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
        res.end("Run npm run build first.");
      } else {
        res.writeHead(404);
        res.end();
      }
      return;
    }
    const immutable = file.startsWith(assets) || (file.startsWith(minigamesRuffle) && HASHED_WASM.test(file.slice(minigamesRuffle.length)));
    const headers = {
      // A build puts a hash of the content in every name under assets/ (and Ruffle does for its .wasm files). Any other name
      // can hold new bytes tomorrow, so the browser asks each time, and gets a 304 while it is unchanged.
      "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
      etag: a.etag,
      ...(text || wasm ? { vary: "Accept-Encoding" } : {}),
      "x-content-type-options": "nosniff",
    };
    if (known(a)) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    headers["content-type"] = TYPES[ext] ?? "application/octet-stream";
    if (a.encoding) headers["content-encoding"] = a.encoding;
    if (!text) headers["accept-ranges"] = "bytes";
    // Ranges are for sounds (Safari) and streamed .wasm files. With If-Range, only a part of the very same bytes will do.
    const same = req.headers["if-range"] === undefined || req.headers["if-range"] === a.etag;
    const range = !head && !text && same ? pickRange(req.headers.range, a.size) : null;
    if (range === false) {
      res.writeHead(416, { "content-range": `bytes */${a.size}`, "x-content-type-options": "nosniff" });
      res.end();
      return;
    }
    if (range) {
      res.writeHead(206, { ...headers, "content-range": `bytes ${range[0]}-${range[1]}/${a.size}`, "content-length": range[1] - range[0] + 1 });
      if (a.path) pipeFile(res, a.path, { start: range[0], end: range[1] });
      else res.end(a.body.subarray(range[0], range[1] + 1));
      return;
    }
    res.writeHead(200, { ...headers, "content-length": a.size });
    if (head) res.end();
    else if (a.path) pipeFile(res, a.path);
    else res.end(a.body);
  }

  // Never rejects: no single request may crash the host and drop every table.
  async function serveStatic(req, res) {
    try {
      await answer(req, res);
    } catch (e) {
      console.error("file request failed:", e);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  }
  // For the proof: how much is kept, and how many answers.
  serveStatic.kept = () => ({ bytes, answers: kept.size });
  return serveStatic;
}
