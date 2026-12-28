// #3088: the host goes on serving the build before the current one, so a page opened before an update keeps working. Small
// real Vite builds with the plugin the game's own build uses, read back through static.mjs: files of the last two builds
// are served and older ones are gone, index.html is always the newest, a build that stops half way or fails on its source
// never replaces the kept one, and only hashed names, inside a size limit, are kept.
// Run: npm run keep-build-prove
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "vite";
import { isHashed, keepBuild, keepPreviousBuild, noteBuild } from "./keep-build.mjs";
import { openStatic } from "./static.mjs";

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "emberisle-keep-build-")));
process.on("exit", () => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
const dist = path.join(root, "dist");
const kept = path.join(root, "dist-previous", "assets");
let bad = 0;
function check(line, ok) {
  console.log(`${ok ? "ok  " : "FAIL"} ${line}`);
  if (!ok) bad += 1;
}

// One version of a page with a lazy script and a style of its own. `stop` ends the build after Vite has emptied dist/ and
// one file is written; `broken` is a mistake in the source, which fails before that.
async function version(n, { stop = false, broken = false } = {}) {
  writeFileSync(path.join(root, "index.html"), `<!doctype html><title>build ${n}</title><script type="module" src="/main.js"></script>`);
  writeFileSync(path.join(root, "main.js"), broken ? "const = ;" : `import("./sheet.js").then((m) => m.open(${n}));`);
  writeFileSync(path.join(root, "sheet.js"), `import "./sheet.css";\nexport const open = (x) => console.log("sheet of build ${n}", x);`);
  writeFileSync(path.join(root, "sheet.css"), `.sheet { order: ${n}; }`);
  const halt = {
    name: "stop-half-way",
    generateBundle() {
      mkdirSync(path.join(dist, "assets"), { recursive: true });
      writeFileSync(path.join(dist, "assets", "half-abcd1234.js"), "half");
      throw new Error("stopped half way");
    },
  };
  let failed = false;
  await build({ root, configFile: false, logLevel: "silent", plugins: [...(stop ? [halt] : []), keepPreviousBuild()] }).catch(() => (failed = true));
  if (failed !== (stop || broken)) throw new Error(`build ${n}: failed is ${failed}`);
  return failed ? [] : readdirSync(path.join(dist, "assets"));
}

const serve = openStatic(dist);
const server = http.createServer((req, res) => void serve(req, res));
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const get = (p, headers = {}) =>
  new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port: server.address().port, path: p, headers }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on("error", reject);
  });
const statuses = async (names) => (await Promise.all(names.map((n) => get(`/assets/${n}`)))).map((r) => r.status).join();
const all = (names, status) => names.map(() => status).join();
const newest = async (n) => (await get("/")).body.includes(`<title>build ${n}</title>`);

const one = await version(1);
check(`build 1 wrote ${one.length} hashed files: ${one.join(", ")}`, one.length === 3 && one.every(isHashed));
check("after build 1 all its files are served, and / is build 1", (await statuses(one)) === all(one, 200) && (await newest(1)));

const two = await version(2);
check("build 2 shares no file with build 1", !two.some((n) => one.includes(n)));
const sheet = one.find((n) => n.startsWith("sheet") && n.endsWith(".js"));
check(`after build 2 the files of build 1 (${await statuses(one)}) and build 2 (${await statuses(two)}) are served`, (await statuses([...one, ...two])) === all([...one, ...two], 200));
check("/ is build 2", await newest(2));
let r = await get(`/assets/${sheet}`);
check(`the kept script is build 1's own: ${r.headers["content-type"]}, ${r.headers["cache-control"]}`,
  r.body.includes("sheet of build 1") && r.headers["content-type"] === "text/javascript" && r.headers["cache-control"].includes("immutable"));
r = await get(`/assets/${sheet}`, { "if-none-match": r.headers.etag });
check(`the kept script again with its ETag -> ${r.status}`, r.status === 304);
// lazy.ts asks for a script that failed once under a new query.
check("the kept script with ?retry=1 -> 200", (await get(`/assets/${sheet}?retry=1`)).status === 200);

const three = await version(3);
check(`after build 3 build 1 is gone (${await statuses(one)}), builds 2 (${await statuses(two)}) and 3 (${await statuses(three)}) are served`,
  (await statuses(one)) === all(one, 404) && (await statuses([...two, ...three])) === all([...two, ...three], 200) && (await newest(3)));

await version(4, { broken: true });
check(`a build with a mistake in its source changes nothing: 2 (${await statuses(two)}) and 3 (${await statuses(three)})`,
  (await statuses([...two, ...three])) === all([...two, ...three], 200) && (await newest(3)));

await version(5, { stop: true });
check("the stopped build really left dist/ half written", readdirSync(path.join(dist, "assets")).join() === "half-abcd1234.js");
check(`after a build that stopped half way, the files of build 3 are served (${await statuses(three)})`, (await statuses(three)) === all(three, 200));
await version(6, { stop: true });
const seven = await version(7);
check(`after a second stop and a good build, builds 3 (${await statuses(three)}) and 7 (${await statuses(seven)}) are served, / is build 7`,
  (await statuses([...three, ...seven])) === all([...three, ...seven], 200) && (await newest(7)));
check("nothing of a stopped build was kept", !readdirSync(kept).includes("half-abcd1234.js"));

// A finished build with one file cut short is not a finished build.
const cut = path.join(dist, "assets", seven[0]);
const whole = readFileSync(cut);
writeFileSync(cut, whole.subarray(0, whole.length - 1));
check(`a build with a file cut short: ${keepBuild(dist)}`, readdirSync(kept).sort().join() === [...three].sort().join());
writeFileSync(cut, whole);

// Only hashed names are kept, and only what the list names is asked for in the kept folder.
writeFileSync(path.join(dist, "assets", "plain.js"), "plain");
noteBuild(dist);
console.log(`     ${keepBuild(dist)}`);
check("a name without a hash is not kept", readdirSync(kept).sort().join() === [...seven].sort().join());
writeFileSync(path.join(kept, "stray.js"), "stray");
writeFileSync(path.join(root, "dist-previous", "secret-abcd1234.js"), "outside");
check("the kept folder answers only hashed names inside it",
  (await get("/assets/stray.js")).status === 404 && (await get("/assets/..%2Fsecret-abcd1234.js")).status === 404 && (await get("/assets/x%2F..%2F..%2Fsecret-abcd1234.js")).status === 404);
check(`over the size limit: ${keepBuild(dist, { maxBytes: 100 })}, and the older set goes too`, readdirSync(kept).length === 0);

// A proof's build into a folder outside the project leaves nothing beside it.
const outside = realpathSync(mkdtempSync(path.join(tmpdir(), "emberisle-keep-out-")));
await build({ root, configFile: false, logLevel: "silent", plugins: [keepPreviousBuild()], build: { outDir: path.join(outside, "out"), emptyOutDir: true } });
check("a build outside the project folder keeps nothing", readdirSync(outside).join() === "out");
rmSync(outside, { recursive: true, force: true });

server.close();
console.log(bad ? `keep-build-prove: ${bad} FAILED` : "keep-build-prove: ok");
process.exit(bad ? 1 : 0);
