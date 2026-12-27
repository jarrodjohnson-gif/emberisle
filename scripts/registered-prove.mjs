// #924: every *-prove.mjs in scripts/ or server/ is named by a package.json script and run by ci.yml (AGENTS.md rule 6).
// ci.yml reaches a proof through `npm run <script>`, `npm test` (which runs server/package.json's test) or `node <file>`.
// Only step `run:` text counts (inline or a `run: |` block), with comments stripped. A step with `if: false` or
// `continue-on-error`, a step of a job with either, or a command line ending in `|| true`, does not count. Neither does a
// command that is only named, as in `echo npm run x-prove`: it must start its line or follow `&&`, `||` or `;`.
// Also proves the check itself on inline fixtures and on the real files with an invented proof added.
// #1377: also fails any scripts/*-prove.mjs that imports playwright instead of ./proof-browser.mjs.
// Run: npm run registered-prove
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

const PROOF = /[\w./-]*-prove\.mjs/g;
const uncomment = (l) => (/^\s*#/.test(l) ? "" : l.replace(/\s+#.*$/, ""));

// The commands in a line that npm or node really starts. Quoted text is no command. Variables and ci.yml's wrappers may stand before one.
const WRAPPER = /^(?:[A-Z_]+=\S* )*(?:(?:run_named \S+|timeout(?: -k \d+)?) \d+ )?(?=(?:npm|node)\s)/;
const commands = (line) => line.replace(/"[^"]*"|'[^']*'/g, '""').split(/&&|\|\||;/).map((c) => c.trim()).filter((c) => WRAPPER.test(c));

// Why a step or a job with these two values does not count, or "".
const mutedBy = (cond, onError, where) => {
  const bare = (cond ?? "").replace(/^\$\{\{\s*|\s*\}\}$/g, "").trim();
  if (/^(false|(.*&&\s*)?false(\s*&&.*)?)$/.test(bare)) return `its ${where} has \`if: false\``;
  return /^(?:false)?$/.test((onError ?? "").trim()) ? "" : `its ${where} has \`continue-on-error: ${onError.trim()}\``;
};

// The value of a key of the job that line `i` is in, or undefined. Jobs start at two spaces and their keys at four.
function jobKey(lines, i, k) {
  const isJob = (l) => /^ {2}[^\s#]/.test(l);
  const from = lines.slice(0, i).findLastIndex(isJob);
  const to = lines.findIndex((l, n) => n > i && (isJob(l) || /^[^\s#]/.test(l)));
  return lines.slice(Math.max(from, 0), to < 0 ? undefined : to).map(uncomment).map((l) => l.match(new RegExp(`^ {4}${k}:\\s*(.*)$`))?.[1]).find((v) => v !== undefined);
}

// Splits ci.yml into list items (steps), each with its run lines and why it does not count, if it does not.
function steps(ci) {
  const out = [];
  const lines = ci.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const head = lines[i].match(/^(\s*)- /);
    if (!head) continue;
    const indent = head[1].length;
    let end = i + 1;
    while (end < lines.length) {
      const l = lines[end];
      const m = l.match(/^(\s*)\S/);
      if (m && !/^\s*#/.test(l) && (m[1].length < indent || (m[1].length === indent && /^\s*- /.test(l)))) break;
      end++;
    }
    const body = lines.slice(i, end);
    body[0] = body[0].replace("- ", "  ");
    const key = (k) => body.map(uncomment).map((l) => l.match(new RegExp(`^\\s*${k}:\\s*(.*)$`))?.[1]).find((v) => v !== undefined);
    const run = [];
    body.forEach((l, j) => {
      const m = l.match(/^(\s*)run:\s*(.*)$/);
      if (!m) return;
      if (!/^[|>][-+]?$/.test(m[2].trim())) return void run.push(uncomment(m[2]));
      for (const b of body.slice(j + 1)) {
        if (b.trim() && b.match(/^\s*/)[0].length <= m[1].length) break;
        run.push(uncomment(b));
      }
    });
    const muted = mutedBy(key("if"), key("continue-on-error"), "step") || mutedBy(jobKey(lines, i, "if"), jobKey(lines, i, "continue-on-error"), "job");
    out.push({ run, muted });
  }
  return out;
}

// Returns { notInPackage, notInCi }; notInCi entries are { proof, why }.
export function unregistered({ proofs, rootScripts, serverScripts, ci }) {
  const named = new Set();
  const fromScript = (cmd, dir) => commands(cmd).flatMap((c) => c.match(PROOF) ?? []).map((f) => dir + f.replace(/^\.\//, ""));
  for (const cmd of Object.values(rootScripts)) for (const f of fromScript(cmd, "")) named.add(f);
  for (const cmd of Object.values(serverScripts)) for (const f of fromScript(cmd, "server/")) named.add(f);

  const reach = (line) => {
    const got = new Set();
    const seen = new Set();
    const follow = (scripts, name, dir) => {
      const cmd = scripts[name];
      if (cmd === undefined || seen.has(dir + name)) return;
      seen.add(dir + name);
      for (const f of fromScript(cmd, dir)) got.add(f);
      for (const m of commands(cmd).join("\n").matchAll(/npm (?:--prefix (\S+) )?(?:run (\S+)|(test))/g)) {
        const [s, d] = m[1] === "server" ? [serverScripts, "server/"] : [scripts, dir];
        follow(s, m[2] ?? m[3], d);
      }
    };
    const run = commands(line).join("\n");
    for (const m of run.matchAll(/npm (?:run (\S+)|(test))/g)) follow(rootScripts, m[1] ?? m[2], "");
    for (const m of run.matchAll(/\bnode\s+(?:--import\s+\S+\s+)?(\S+-prove\.mjs)/g)) got.add(m[1].replace(/^\.\//, ""));
    return got;
  };
  const ran = new Set();
  const muted = new Map();
  for (const step of steps(ci)) {
    for (const line of step.run) {
      const why = step.muted || (/\|\|\s*true\s*$/.test(line) ? "its command ends in `|| true`" : "");
      for (const f of reach(line)) if (why) muted.set(f, why);
      else ran.add(f);
    }
  }
  return {
    notInPackage: proofs.filter((p) => !named.has(p)),
    notInCi: proofs.filter((p) => !ran.has(p)).map((proof) => ({ proof, why: muted.get(proof) ?? "no step's run: text reaches it" })),
  };
}

// #1377: a browser proof must take chromium from ./proof-browser.mjs, which skips the startup loading screen (#1281).
// A proof that imports Playwright directly never leaves that screen and times out. Returns the files that do.
const PLAYWRIGHT_EXEMPT = new Set(["loading-screen-prove.mjs", "registered-prove.mjs"]); // the real loading screen; this file holds the fixtures
const RAW_PLAYWRIGHT = /\bfrom\s*["']playwright[\w-]*["']|\bimport\s*\(?\s*["']playwright[\w-]*["']|\brequire\s*\(\s*["']playwright[\w-]*["']/;
export function rawPlaywright(files) {
  return Object.keys(files).filter((f) => !PLAYWRIGHT_EXEMPT.has(f.split("/").pop()) && RAW_PLAYWRIGHT.test(files[f]));
}

const rawCases = [
  ["a static import from playwright", `import { chromium } from "playwright";`, true],
  ["a single-quoted import", `import { chromium } from 'playwright';`, true],
  ["a side-effect import", `import "playwright";`, true],
  ["a dynamic import", `const { chromium } = await import("playwright");`, true],
  ["a require", `const { chromium } = require("playwright");`, true],
  ["playwright-core", `import { chromium } from "playwright-core";`, true],
  ["the import from ./proof-browser.mjs", `import { chromium } from "./proof-browser.mjs";`, false],
  ["a comment that only names playwright", `// chromium comes from playwright\nimport { chromium } from "./proof-browser.mjs";`, false],
];
for (const [label, src, bad] of rawCases) {
  assert.deepEqual(rawPlaywright({ "scripts/x-prove.mjs": src }), bad ? ["scripts/x-prove.mjs"] : [], `raw playwright: ${label}`);
  console.log(`ok   self-test: raw playwright: ${label}`);
}
assert.deepEqual(rawPlaywright({ "scripts/loading-screen-prove.mjs": rawCases[0][1] }), [], "loading-screen-prove is exempt");
console.log("ok   self-test: raw playwright: loading-screen-prove is exempt");

// Self-test on inline fixtures: each case lists the proofs that must be reported, with the reason.
const fixture = {
  proofs: ["scripts/a-prove.mjs", "scripts/b-prove.mjs", "server/c-prove.mjs"],
  rootScripts: { "a-prove": "node scripts/a-prove.mjs", "b-prove": "node scripts/b-prove.mjs", test: "npm --prefix server test" },
  serverScripts: { test: "node --import ./register.mjs c-prove.mjs" },
};
const ciOk = `jobs:
  server:
    steps:
      - uses: actions/checkout@v4
      - if: needs.changes.outputs.docs_only != 'true'
        run: npm run a-prove
      - run: |
          set -euo pipefail
          npm test
      - run: npm run b-prove # kept
`;
const cases = [
  ["the fixture as written passes", ciOk, []],
  ["a removed step fails", ciOk.replace(/^.*run: npm run a-prove\n/m, "").replace(/^.*docs_only.*\n/m, ""), [["scripts/a-prove.mjs", "no step"]]],
  ["a command only in a # comment line fails", ciOk.replace("run: npm run b-prove # kept", "run: echo skip\n      # npm run b-prove"), [["scripts/b-prove.mjs", "no step"]]],
  ["a command only in a trailing # comment fails", ciOk.replace("run: npm run b-prove # kept", "run: echo skip # npm run b-prove"), [["scripts/b-prove.mjs", "no step"]]],
  ["a command outside any run: fails", ciOk.replace("run: npm run b-prove # kept", "name: npm run b-prove"), [["scripts/b-prove.mjs", "no step"]]],
  ["`if: false` fails", ciOk.replace("if: needs.changes.outputs.docs_only != 'true'", "if: false"), [["scripts/a-prove.mjs", "if: false"]]],
  ["`if: ${{ x && false }}` fails", ciOk.replace("if: needs.changes.outputs.docs_only != 'true'", "if: ${{ needs.changes.outputs.docs_only != 'true' && false }}"), [["scripts/a-prove.mjs", "if: false"]]],
  ["`continue-on-error: true` fails", ciOk.replace("      - run: npm run b-prove", "      - continue-on-error: true\n        run: npm run b-prove"), [["scripts/b-prove.mjs", "continue-on-error"]]],
  ["`|| true` in a run: | block fails, through npm test", ciOk.replace("          npm test", "          npm test || true"), [["server/c-prove.mjs", "|| true"]]],
  ["a job's `continue-on-error: true` fails", ciOk.replace("    steps:", "    continue-on-error: true\n    steps:"), [["scripts/a-prove.mjs", "its job has `continue-on-error"], ["scripts/b-prove.mjs", "its job has"], ["server/c-prove.mjs", "its job has"]]],
  ["a job's `continue-on-error` after its steps fails", `${ciOk}    continue-on-error: \${{ true }}\n`, [["scripts/a-prove.mjs", "its job has"], ["scripts/b-prove.mjs", "its job has"], ["server/c-prove.mjs", "its job has"]]],
  ["a job's `if: false` fails", ciOk.replace("    steps:", "    if: false\n    steps:"), [["scripts/a-prove.mjs", "its job has `if: false`"], ["scripts/b-prove.mjs", "its job has"], ["server/c-prove.mjs", "its job has"]]],
  ["another job's `continue-on-error: true` passes", `${ciOk}  other:\n    continue-on-error: true\n    steps:\n      - run: echo hi\n`, []],
  ["a job's `continue-on-error: false` passes", ciOk.replace("    steps:", "    continue-on-error: false # kept\n    steps:"), []],
  ["a step's `continue-on-error: ${{ true }}` fails", ciOk.replace("      - run: npm run b-prove", "      - continue-on-error: ${{ true }}\n        run: npm run b-prove"), [["scripts/b-prove.mjs", "continue-on-error"]]],
  ["an echoed command fails", ciOk.replace("run: npm run b-prove # kept", "run: echo npm run b-prove"), [["scripts/b-prove.mjs", "no step"]]],
  ["an echoed command in quotes fails", ciOk.replace("run: npm run b-prove # kept", "run: echo \"later && npm run b-prove && more\""), [["scripts/b-prove.mjs", "no step"]]],
  ["an echoed npm test fails", ciOk.replace("          npm test", "          echo npm test"), [["server/c-prove.mjs", "no step"]]],
  ["an echoed node command fails", ciOk.replace("run: npm run b-prove # kept", "run: echo node scripts/b-prove.mjs"), [["scripts/b-prove.mjs", "no step"]]],
  ["the wrappers ci.yml uses pass", ciOk.replace("run: npm run a-prove", "run: timeout -k 10 90 npm run a-prove").replace("run: npm run b-prove # kept", "run: |\n          run_named b-prove 60 npm run b-prove || status=$?"), []],
  ["a command after a variable passes", ciOk.replace("run: npm run b-prove # kept", "run: CACHE=~/x npm run b-prove"), []],
  ["a variable before an echoed command fails", ciOk.replace("run: npm run b-prove # kept", "run: CACHE=~/x echo npm run b-prove"), [["scripts/b-prove.mjs", "no step"]]],
  ["a command after another one passes", ciOk.replace("run: npm run b-prove # kept", "run: cd . && node scripts/b-prove.mjs"), []],
  ["a dropped server test chain fails", ciOk.replace("          npm test\n", "          echo none\n"), [["server/c-prove.mjs", "no step"]]],
];
for (const [label, ci, want] of cases) {
  const got = unregistered({ ...fixture, ci }).notInCi;
  assert.deepEqual(got.map((g) => g.proof), want.map((w) => w[0]), label);
  want.forEach(([, why], k) => assert.ok(got[k].why.includes(why), `${label}: reason "${got[k].why}" names ${why}`));
  console.log(`ok   self-test: ${label}`);
}

const echoed = { ...fixture, rootScripts: { ...fixture.rootScripts, "a-prove": "echo node scripts/a-prove.mjs", test: "echo npm --prefix server test" }, ci: ciOk };
assert.deepEqual(unregistered(echoed).notInPackage, ["scripts/a-prove.mjs"], "a script that only echoes its proof does not name it");
assert.deepEqual(unregistered(echoed).notInCi.map((g) => g.proof), ["scripts/a-prove.mjs", "server/c-prove.mjs"], "a script that only echoes its command reaches no proof");
console.log("ok   self-test: a package.json script that only echoes a command fails");

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const list = (dir) => readdirSync(new URL(`../${dir}/`, import.meta.url)).filter((f) => f.endsWith("-prove.mjs")).map((f) => `${dir}/${f}`);
const repo = {
  proofs: [...list("scripts"), ...list("server")].sort(),
  rootScripts: JSON.parse(read("package.json")).scripts,
  serverScripts: JSON.parse(read("server/package.json")).scripts,
  ci: read(".github/workflows/ci.yml"),
};
const { notInPackage, notInCi } = unregistered(repo);

const invented = `scripts/zz-${randomBytes(6).toString("hex")}-prove.mjs`;
const withNew = unregistered({ ...repo, proofs: [...repo.proofs, invented] });
assert.deepEqual(withNew.notInPackage.filter((p) => !notInPackage.includes(p)), [invented], "a new proof no package.json names fails");
assert.deepEqual(withNew.notInCi.map((g) => g.proof).filter((p) => !notInCi.some((g) => g.proof === p)), [invented], "a new proof ci.yml never runs fails");
console.log("ok   self-test: a new proof added to the real repo fails in both places");

const sources = Object.fromEntries(list("scripts").map((f) => [f, read(f)]));
const raw = rawPlaywright(sources);
const mutant = "scripts/zz-mutant-prove.mjs";
assert.deepEqual(rawPlaywright({ ...sources, [mutant]: `import { chromium } from "playwright";` }).filter((f) => !raw.includes(f)), [mutant], "a new proof importing playwright fails");
console.log("ok   self-test: a new proof importing playwright fails in the real repo");

for (const f of raw) console.log(`FAIL ${f}: imports playwright directly; import { chromium } from "./proof-browser.mjs" instead (#1377)`);
for (const p of notInPackage) console.log(`FAIL ${p}: no script in package.json or server/package.json runs it`);
for (const { proof, why } of notInCi) console.log(`FAIL ${proof}: .github/workflows/ci.yml does not run it (${why})`);
if (raw.length) process.exitCode = 1;
if (notInPackage.length || notInCi.length) {
  console.log("Register each proof in package.json and .github/workflows/ci.yml, next to its neighbours (AGENTS.md rule 6).");
  process.exit(1);
}
if (!raw.length) console.log(`registered-prove: all ${repo.proofs.length} proofs are in package.json and ci.yml`);
