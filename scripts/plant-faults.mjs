// #3115: which faults in a file does no proof notice? Run by hand, never in CI. How to use it: docs/plant-faults.md.
// It copies the checkout, puts ONE small fault at a time into the copy of the target file, and runs the named proofs until
// one fails with the fault and passes without it. A proof that never runs the changed statement is left out, since it cannot notice. A fault that
// every other proof passes with is a survivor. The working tree is only ever read.
//
//   node scripts/plant-faults.mjs server/host.mjs --count 240 --seed 3115 --out /tmp/faults.json
//
//   --proofs <glob,glob>  the proofs to run (default: server/*prove.mjs, more than `npm test` runs)
//   --count <n>           how many faults to pick (default 200)    --seed <n>    which ones (default 1)
//   --lanes <n>           faults tried side by side (default: one per CPU core)
//   --only <id,id>        just these faults, by the id the report prints
//   --skip <name,name>    proofs to leave out                      --out <file>  the full report, as JSON
//   --list                print the picked faults and stop
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parseSync } from "vite";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    proofs: { type: "string", default: "server/*prove.mjs" },
    count: { type: "string", default: "200" },
    seed: { type: "string", default: "1" },
    lanes: { type: "string", default: String(availableParallelism()) },
    only: { type: "string" },
    skip: { type: "string", default: "" },
    out: { type: "string" },
    list: { type: "boolean", default: false },
  },
});
const TARGET = positionals[0];
if (!TARGET) {
  console.error("Name the file to plant faults in, for example: node scripts/plant-faults.mjs server/host.mjs");
  process.exit(2);
}
const source = readFileSync(path.join(ROOT, TARGET), "utf8");

// Every place a small fault can go, in file order. Each is one replaced span, so the copy always still parses.
const BOUNDARY = { "<": "<=", "<=": "<", ">": ">=", ">=": ">" };
const EQUALITY = { "===": "!==", "!==": "===", "==": "!=", "!=": "==" };
function findFaults(text) {
  const { program, errors } = parseSync(TARGET, text);
  if (errors.length) throw new Error(`${TARGET} does not parse: ${errors[0].message}`);
  const found = [];
  const steps = []; // where each statement starts: the reach copy marks these
  let step = -1;
  const lineAt = (at) => text.slice(0, at).split("\n").length;
  const add = (kind, node, to) => {
    const line = lineAt(node.start);
    const column = node.start - text.lastIndexOf("\n", node.start - 1);
    const from = text.slice(node.start, node.end);
    found.push({ id: `${line}:${column}:${kind}`, line, kind, start: node.start, end: node.end, from, to, step });
  };
  const part = (node) => `(${text.slice(node.start, node.end)})`;
  const exits = (node) => /^(Return|Throw|Continue|Break)Statement$/.test((node?.type === "BlockStatement" ? node.body.at(-1) : node)?.type ?? "");
  const isLog = (node) => node?.type === "CallExpression" && node.callee.object?.name === "console";
  const inList = (nodes, parent) => {
    const outer = step;
    for (const n of nodes) {
      step = steps.push(n.start) - 1;
      visit(n, parent);
    }
    step = outer;
  };
  const visit = (node, parent) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach((n) => visit(n, parent));
    // What the log says is not what the game does.
    if (typeof node.type !== "string" || isLog(node) || node.type === "ImportDeclaration") return;
    if (node.type === "IfStatement" && !node.alternate && exits(node.consequent)) add("skip-exit", node.consequent, "{}");
    if (node.type === "LogicalExpression" && node.operator !== "??") {
      add("only-left", node, part(node.left));
      add("only-right", node, part(node.right));
    }
    if (node.type === "BinaryExpression" && (BOUNDARY[node.operator] || EQUALITY[node.operator])) {
      add(BOUNDARY[node.operator] ? "boundary" : "equality", node, `${part(node.left)} ${BOUNDARY[node.operator] ?? EQUALITY[node.operator]} ${part(node.right)}`);
    }
    if (node.type === "UnaryExpression" && node.operator === "!") add("drop-not", node, `Boolean${part(node.argument)}`);
    if (node.type === "ConditionalExpression") add("swap-choice", node.test, `!${part(node.test)}`);
    const act = node.type === "ExpressionStatement" ? (node.expression.type === "AwaitExpression" ? node.expression.argument : node.expression) : null;
    if (act && /^(Call|Assignment|Update)Expression$/.test(act.type) && !isLog(act)) add("skip-step", node, ";");
    if (node.type === "Literal" && typeof node.value === "boolean" && parent.type !== "IfStatement") add("flip", node, String(!node.value));
    if (node.type === "Literal" && Number.isInteger(node.value) && /^(Binary|Call)Expression$/.test(parent.type)) add("off-by-one", node, String(node.value + 1));
    for (const [key, child] of Object.entries(node)) {
      if (key === "type" || !child || typeof child !== "object") continue;
      if ((node.type === "BlockStatement" && key === "body") || (node.type === "SwitchCase" && key === "consequent")) inList(child, node);
      else visit(child, node);
    }
  };
  inList(program.body, program);
  found.sort((a, b) => a.start - b.start || a.end - b.end || a.kind.localeCompare(b.kind));
  // Nested parts of one condition start at the same place, so the second and later ones are numbered.
  const uses = new Map();
  for (const f of found) {
    const n = (uses.get(f.id) ?? 0) + 1;
    uses.set(f.id, n);
    if (n > 1) f.id += `-${n}`;
  }
  return { all: found, steps };
}

// The target with a mark before every statement: each writes its number to `file` the first time it runs, so even a host
// that is killed leaves its marks. A proof that never runs a fault's statement cannot notice the fault.
function withMarks(text, steps, file) {
  let out = text;
  for (const [n, at] of [...steps.entries()].sort((a, b) => b[1] - a[1])) out = `${out.slice(0, at)}__reached(${n});${out.slice(at)}`;
  return `${out}
function __reached(n) {
  const seen = (globalThis.__reachedSteps ??= new Set());
  if (seen.has(n)) return;
  seen.add(n);
  process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(file)}, n + "\\n");
}
`;
}

// mulberry32: the same seed picks the same faults on every machine.
function pick(all, count, seed) {
  let s = seed >>> 0;
  const random = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const pool = [...all];
  const out = [];
  while (pool.length && out.length < count) out.push(...pool.splice(Math.floor(random() * pool.length), 1));
  return out.sort((a, b) => all.indexOf(a) - all.indexOf(b));
}

const { all, steps } = findFaults(source);
const only = opt.only?.split(",");
const faults = only ? all.filter((f) => only.includes(f.id)) : pick(all, Number(opt.count), Number(opt.seed));
if (only && faults.length !== only.length) throw new Error(`not in ${TARGET}: ${only.filter((id) => !faults.some((f) => f.id === id)).join(", ")}`);
const words = (s) => {
  const one = s.replace(/\s+/g, " ");
  return one.length > 90 ? `${one.slice(0, 87)}...` : one;
};
const show = (f) => `${f.id}  ${words(f.from)}  =>  ${words(f.to)}`;
const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
console.log(`${TARGET} at ${commit}: ${all.length} places for a fault, ${faults.length} picked${only ? "" : ` with seed ${opt.seed}`}`);
if (opt.list) {
  for (const f of faults) console.log(show(f));
  process.exit(0);
}

const skipped = opt.skip.split(",").filter(Boolean);
const proofs = [...new Set(opt.proofs.split(",").flatMap((g) => globSync(g, { cwd: ROOT })))].sort().filter((p) => !skipped.includes(path.basename(p))).map((file) => ({ file, ms: 0, runs: 0, caught: 0, reached: null }));
if (!proofs.length) throw new Error(`no proof matches ${opt.proofs}`);

// One copy of the checkout per lane, uncommitted files included. Pictures in docs/ are left out: they are most of its size.
const TMP = mkdtempSync(path.join(tmpdir(), "plant-faults-"));
const running = new Set();
const killTree = (pid) => {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    /* already gone */
  }
};
process.on("exit", () => {
  for (const pid of running) killTree(pid);
  rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 }).split("\0").filter((f) => f && !/^docs\/.*\.(png|jpe?g|webp|gif|mp4|webm)$/i.test(f));
const lanes = Array.from({ length: Math.max(1, Number(opt.lanes)) }, (_, i) => path.join(TMP, `lane${i}`));
for (const lane of lanes) {
  for (const f of files) cpSync(path.join(ROOT, f), path.join(lane, f), { force: true });
  for (const d of ["node_modules", "server/node_modules"]) symlinkSync(path.join(ROOT, d), path.join(lane, d));
}

// Runs one proof in a lane's copy, with folders of its own. Resolves true when it passes.
let runs = 0;
function run(lane, proof, limit) {
  const box = path.join(TMP, `run${runs++}`);
  mkdirSync(box);
  const cwd = path.join(lane, proof.file.startsWith("server/") ? "server" : "");
  const began = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", path.join(lane, "server/register.mjs"), path.join(lane, proof.file)], {
      cwd,
      detached: true, // its own process group, so its hosts end with it
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, TMPDIR: box, ROOMS_DIR: path.join(box, "rooms"), PROFILES_DIR: path.join(box, "profiles"), RESULTS_DIR: path.join(box, "results") },
    });
    running.add(child.pid);
    let said = "";
    const hear = (x) => (said = (said + x).slice(-4000));
    child.stdout.on("data", hear);
    child.stderr.on("data", hear);
    const timer = setTimeout(() => killTree(child.pid), limit);
    child.on("exit", (code) => {
      clearTimeout(timer);
      killTree(child.pid);
      running.delete(child.pid);
      rmSync(box, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      resolve({ ok: code === 0, ms: Date.now() - began, said });
    });
  });
}
// Each lane takes the next item until none is left.
async function share(items, work) {
  const queue = [...items];
  await Promise.all(lanes.map(async (lane) => {
    while (queue.length) await work(lane, queue.shift());
  }));
}

console.log(`checking that ${proofs.length} proofs pass without a fault, in ${lanes.length} lanes`);
const broken = [];
await share(proofs, async (lane, proof) => {
  const file = path.join(lane, TARGET);
  const marks = path.join(lane, "reached.txt");
  // A proof that reads the target as text can notice a fault without running it.
  const reads = new RegExp(`read(File|Text)[^;]*${path.basename(TARGET).replaceAll(".", "\\.")}`).test(readFileSync(path.join(ROOT, proof.file), "utf8"));
  let got = { ok: false };
  if (!reads) {
    rmSync(marks, { force: true });
    writeFileSync(file, withMarks(source, steps, marks));
    got = await run(lane, proof, 300_000);
    writeFileSync(file, source);
    if (got.ok) proof.reached = new Set(existsSync(marks) ? readFileSync(marks, "utf8").split("\n").filter(Boolean).map(Number) : []);
  }
  // Without marks (it reads the file, or the marks upset it) the proof is run against every fault.
  for (let i = 0; i < 2 && !got.ok; i++) got = await run(lane, proof, 300_000);
  proof.ms = got.ms;
  if (!got.ok) broken.push(`${proof.file}\n${got.said}`);
});
if (broken.length) {
  console.error(`These fail with no fault planted, so they can show nothing. Fix them or --skip them:\n${broken.join("\n")}`);
  process.exit(1);
}

// Likely and quick proofs go first. The order changes how long a fault takes, never what is found: a survivor passes them all.
const worth = (p) => (p.caught + 0.5) / (p.runs + 5) / (p.ms + 200);
let done = 0;
await share(faults, async (lane, fault) => {
  const file = path.join(lane, TARGET);
  const plant = () => writeFileSync(file, source.slice(0, fault.start) + fault.to + source.slice(fault.end));
  const left = new Set(proofs.filter((p) => !p.reached || p.reached.has(fault.step)));
  fault.ranBy = left.size;
  while (left.size && !fault.caughtBy) {
    const proof = [...left].sort((a, b) => worth(b) - worth(a))[0];
    left.delete(proof);
    const limit = proof.ms * 3 + 15_000;
    proof.runs++;
    // It must fail with the fault, pass without it and fail with it again, so a proof that fails at random, or because the
    // machine is busy, is not taken for one that noticed.
    plant();
    if ((await run(lane, proof, limit)).ok) continue;
    writeFileSync(file, source);
    if (!(await run(lane, proof, limit)).ok) {
      proof.shaky = (proof.shaky ?? 0) + 1;
      continue;
    }
    plant();
    const again = await run(lane, proof, limit);
    if (again.ok) continue;
    proof.caught++;
    fault.caughtBy = proof.file;
    fault.said = again.said.slice(-1500); // for --out: what the proof printed when it failed
  }
  writeFileSync(file, source);
  console.log(`${++done}/${faults.length} ${fault.caughtBy ? `caught by ${path.basename(fault.caughtBy)}` : `SURVIVED (${fault.ranBy} proofs run it)`}  ${show(fault)}`);
});

for (const p of proofs.filter((q) => q.shaky)) console.log(`${p.file} also failed ${p.shaky} time(s) with no fault in place, and those runs do not count. Run its faults again with fewer lanes.`);
const survivors = faults.filter((f) => !f.caughtBy);
console.log(`\n${survivors.length} of ${faults.length} faults survived all ${proofs.length} proofs:`);
for (const f of survivors) console.log(`${show(f)}  [${f.ranBy ? `${f.ranBy} proofs run it` : "no proof runs it"}]`);
if (opt.out) writeFileSync(opt.out, `${JSON.stringify({ target: TARGET, commit, seed: only ? null : Number(opt.seed), proofs: proofs.map((p) => ({ file: p.file, ms: p.ms, marked: Boolean(p.reached), shaky: p.shaky ?? 0 })), faults }, null, 2)}\n`);
process.exit(0);
