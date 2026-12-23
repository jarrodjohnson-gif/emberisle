// A proof-only pull request runs only the browser legs its proofs are in, and nothing else is ever skipped.
// 1. scripts/ci-legs.mjs on the real ci.yml, package.json and sources: every kind of change that must run all legs does.
// 2. For every browser proof, a change to it selects every leg that runs it.
// 3. scripts/ci-leg-step.sh runs a step, and passes its exit code on, unless the leg is not in a well-formed list.
// 4. ci.yml routes both browser jobs, and only them, through that shell.
// 5. ci.yml gives every server step to one of the server job's two parts (#2891).
// No network. Run: npm run ci-legs-prove
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { legProofs, legsFor, readSources } from "./ci-legs.mjs";

const ci = readFileSync(".github/workflows/ci.yml", "utf8");
const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
const sources = readSources();
const run = (changes, more = {}) => legsFor({ changes, ci, scripts, sources, ...more });
const legs = legProofs(ci, scripts);

// Every leg in the two matrices is known, so none can be skipped by being missed.
const matrix = [...ci.matchAll(/^        suite: \[(.+)\]$/gm)].flatMap((m) => m[1].split(", ")).concat([...ci.matchAll(/^          - suite: ([\w-]+)$/gm)].map((m) => m[1]));
assert.deepEqual([...legs.keys()].sort(), [...matrix].sort(), "every matrix leg has proofs");

const [oneProof] = [...legs.get("a1")].filter((f) => f.endsWith("-prove.mjs") && run([["M", f]]) === "a1");
assert.ok(oneProof, "some proof runs in leg a1 only");
for (const [name, rows] of [
  ["no changed files", []],
  ["src/", [["M", "src/main.tsx"]]],
  ["server/", [["M", "server/host.mjs"]]],
  ["public/", [["A", "public/x.png"]]],
  ["ci.yml", [["M", ".github/workflows/ci.yml"]]],
  ["package.json", [["M", "package.json"]]],
  ["package-lock.json", [["M", "package-lock.json"]]],
  ["README.md", [["M", "README.md"]]],
  ["a shared proof helper", [["M", "scripts/proof-browser.mjs"]]],
  ["a proof fixture", [["M", "scripts/fixtures/x.json"]]],
  ["this selector", [["M", "scripts/ci-legs.mjs"]]],
  ["the step shell", [["M", "scripts/ci-leg-step.sh"]]],
  ["a deleted proof", [["D", oneProof]]],
  ["a changed file type", [["T", oneProof]]],
  ["a server proof", [["M", "server/lobby-prove.mjs"]]],
  ["an unlisted top-level file", [["M", "vite.config.ts"]]],
]) {
  assert.equal(run(rows), "all", `${name}: runs every leg`);
  if (rows.length) assert.equal(run([["M", oneProof], ...rows]), "all", `${name}, with a proof: runs every leg`);
  console.log(`ok   ${name}: every leg runs`);
}
assert.equal(run([["M", oneProof], ["M", "docs/LANES.md"]]), "a1", "docs beside a proof add no leg");

let checked = 0;
for (const file of new Set([...legs.values()].flatMap((s) => [...s]))) {
  if (!/^scripts\/[\w-]+-prove\.mjs$/.test(file)) continue;
  const got = run([["M", file]]);
  for (const [leg, files] of legs) if (files.has(file)) assert.ok(got === "all" || got.split("+").includes(leg), `${file}: ${leg} runs (${got})`);
  checked++;
}
assert.ok(checked > 100, `checked ${checked} proofs`);
console.log(`ok   ${checked} browser proofs: a change to one runs every leg it is in`);

// A proof that imports, runs or reads another carries its own legs, through any number of files.
const [other] = [...legs.get("flows-b")].filter((f) => run([["M", f]]) === "flows-b");
for (const text of [`import "./${path.basename(oneProof)}";`, `spawnSync("npm", ["run", "${path.basename(oneProof, ".mjs")}"]);`, `exec("npm run ${path.basename(oneProof, ".mjs")}");`])
  assert.deepEqual(run([["M", oneProof]], { sources: { ...sources, "scripts/zz-link.mjs": text, [other]: `${sources[other]}\nimport "./zz-link.mjs";` } }).split("+").sort(), ["a1", "flows-b"], `a proof that reaches the changed one also runs: ${text}`);
assert.equal(run([["M", oneProof]], { sources: { ...sources, "src/zz.ts": `// ${oneProof}` } }), "all", "a proof named in src/ runs every leg");
assert.throws(() => legProofs(ci.replace(/ && matrix\.suite == 'a1'/, ""), scripts), /names no leg/, "a proof step in no single leg stops the selection");
console.log("ok   dependent proofs run too; a step the selector cannot place gives every leg");

const dir = mkdtempSync(path.join(tmpdir(), "emberisle-ci-legs-"));
try {
  const step = path.join(dir, "step.sh");
  writeFileSync(step, "echo RAN\nexit 7\n");
  const shell = (list, leg) => spawnSync("bash", ["scripts/ci-leg-step.sh", list, leg, step], { encoding: "utf8" });
  for (const [list, leg, runs] of [
    ["legs=all", "a1", true],
    ["legs=", "a1", true],
    ["legs=a1", "a1", true],
    ["legs=a2+a1", "a1", true],
    ["legs=a1+", "a2", true],
    ["legs=a1 a2", "a3", true],
    ["legs=none", "a1", false],
    ["legs=a2+flows-b", "a1", false],
    ["legs=presentation-2", "presentation", false],
    ["legs=presentation", "presentation-2", false],
  ]) {
    const r = shell(list, leg);
    assert.equal(r.status, runs ? 7 : 0, `${list} in ${leg}: exit code`);
    assert.equal(r.stdout.includes("RAN"), runs, `${list} in ${leg}: ${runs ? "runs" : "is skipped"}`);
    if (!runs) assert.match(r.stdout, /^Not run: /, `${list} in ${leg}: the log says so`);
  }
  writeFileSync(step, "false\necho PAST\n");
  assert.notEqual(shell("legs=all", "a1").status, 0, "a failing command still fails the step");
  // A selector that cannot work prints `all`, never nothing.
  for (const args of [[], ["--base", ""], ["--base", "no-such-commit"]]) {
    const r = spawnSync(process.execPath, ["scripts/ci-legs.mjs", ...args], { encoding: "utf8" });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "legs=all\n", `ci-legs ${args.join(" ")}: every leg`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log("ok   the step shell fails open, keeps exit codes and matches whole leg names");

const SHELL = "    defaults:\n      run:\n        shell: bash scripts/ci-leg-step.sh legs=${{ needs.changes.outputs.legs }} ${{ matrix.suite }} {0}\n";
const jobs = Object.fromEntries([...ci.matchAll(/^  ([\w-]+):\n([\s\S]*?)(?=^  [\w-]+:\n|$(?![\s\S]))/gm)].map((m) => [m[1], m[2]]));
for (const [name, job] of Object.entries(jobs)) assert.equal(job.includes("ci-leg-step.sh"), ["browser-a-suites", "browser-b"].includes(name), `${name}: only the browser legs can skip`);
for (const name of ["browser-a-suites", "browser-b"]) assert.ok(jobs[name].includes(SHELL), `${name}: uses the step shell`);
assert.match(jobs.changes, /^      legs: \$\{\{ steps\.legs\.outputs\.legs \}\}$/m, "changes exposes legs");

// #2891: the server job has two parts. A step that names neither would run in both.
assert.match(jobs.server, /^    name: \$\{\{ matrix\.part == 'main' && 'server' \|\| 'server-rules' \}\}$/m, "server: the main part keeps the required check name");
assert.match(jobs.server, /^        part: \[main, rules\]$/m, "server: two parts");
const parts = { main: [], rules: [] };
for (const step of jobs.server.split(/(?=^      - )/m).slice(1)) {
  if (/uses: actions\/(checkout|setup-node)@|id: dependencies|run: npm ci( --prefix server)?$|name: Desk gate proof/m.test(step)) continue;
  const part = step.match(/^      - if: needs\.changes\.outputs\.docs_only != 'true' && matrix\.part == '(main|rules)'$/m)?.[1];
  assert.ok(part, `server: a step names no part: ${step.trim()}`);
  parts[part].push(step);
}
assert.ok(parts.main.length && parts.rules.length, "server: both parts have steps");
assert.match(parts.rules[0], /run: timeout -k 10 300 npm run dice-prove$/m, "server: dice-prove runs first in its part, alone (#1862)");
console.log("ok   every server step runs in one part");
console.log("ci-legs-prove ok");
