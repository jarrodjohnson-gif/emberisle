// Which browser legs in ci.yml can a pull request change the result of? The changes job runs this and prints
// `legs=all` or `legs=<leg>+<leg>` (or `legs=none`) for scripts/ci-leg-step.sh.
// The answer is `all` unless every changed file is a doc, a file no browser leg reads, or an added or edited
// scripts/*-prove.mjs. Only the legs that run a changed proof, or a proof that names it, can then differ from main.
// Anything unexpected (a deleted proof, a shared helper, ci.yml, package.json, src/, server/, an error) gives `all`.
// The server and build jobs always run in full.
// Run: node scripts/ci-legs.mjs --base <commit>
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const PROOF = /^scripts\/[\w-]+-prove\.mjs$/;
const FULL_RUN = new Set(["README.md", "AGENTS.md", "CLAUDE.md", ".github/workflows/ci.yml"]);
// The same non-runtime files as the `browser` output in the changes job.
const QUIET = [/^docs\//, /^\.github\/ISSUE_TEMPLATE\//, /^\.github\/workflows\//, /^\.github\/flaky\.json$/, /^\.claude\//, /^LICENSE$/, /^[^/]+\.md$/];
const BROWSER_JOBS = ["browser-a-suites", "browser-b"];

// The proofs each leg runs: Map of leg -> Set of scripts/ files. Throws on a proof step it cannot place.
export function legProofs(ci, scripts) {
  const legs = new Map();
  for (const name of BROWSER_JOBS) {
    const job = ci.match(new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [\\w-]+:\\n|$(?![\\s\\S]))`, "m"))?.[1];
    if (!job) throw new Error(`ci.yml has no ${name} job`);
    for (const step of job.split(/(?=^      - )/m).slice(1)) {
      const command = step.match(/^        run: npm run ([\w:-]+)/m)?.[1];
      if (!command) continue;
      const leg = step.match(/^      - if: .*matrix\.suite == '([\w-]+)'$/m)?.[1];
      if (!leg) throw new Error(`the ${command} step names no leg`);
      if (!legs.has(leg)) legs.set(leg, new Set());
      const seen = new Set();
      const follow = (script) => {
        if (seen.has(script)) return;
        seen.add(script);
        const text = scripts[script];
        if (text === undefined) throw new Error(`package.json has no ${script}`);
        for (const [file] of text.matchAll(/scripts\/[\w./-]+/g)) legs.get(leg).add(file);
        for (const m of text.matchAll(/npm run ([\w:-]+)/g)) follow(m[1]);
      };
      follow(command);
    }
  }
  if (!legs.size) throw new Error("no legs found");
  return legs;
}

// changes: [status, path] rows. sources: { path: text } for every script and every src/ and server/ file.
export function legsFor({ changes, ci, scripts, sources }) {
  if (!changes.length) return "all";
  const proofs = [];
  for (const [status, file] of changes) {
    if (FULL_RUN.has(file)) return "all";
    if (QUIET.some((re) => re.test(file))) continue;
    if (!PROOF.test(file) || !["A", "M"].includes(status)) return "all";
    proofs.push(file);
  }
  // A file that names a changed proof may import, run or read it, so its legs count too, and so on up the chain.
  const affected = new Set(proofs);
  for (const file of affected) {
    const base = file.slice("scripts/".length);
    const name = base.replace(/\.mjs$/, "");
    const inScripts = new RegExp(`(?<![\\w-])${base.replace(".", "\\.")}|["'\`]${name}["'\`]|npm run ${name}(?![\\w-])`);
    for (const [other, text] of Object.entries(sources)) {
      if (other.startsWith("scripts/")) {
        if (inScripts.test(text)) affected.add(other);
      } else if (text.includes(file)) return "all";
    }
  }
  const legs = [...legProofs(ci, scripts)].filter(([, files]) => [...files].some((f) => affected.has(f))).map(([leg]) => leg);
  return legs.length ? legs.join("+") : "none";
}

const git = (...args) => {
  const r = spawnSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
  return r.stdout;
};

export function readSources() {
  const files = git("ls-files", "-z", "scripts", "src", "server").split("\0").filter((f) => /\.(?:[cm]?[jt]sx?|json|html|sh)$/.test(f));
  return Object.fromEntries(files.map((f) => [f, readFileSync(f, "utf8")]));
}

function main() {
  const base = process.argv[process.argv.indexOf("--base") + 1];
  if (!process.argv.includes("--base") || !base) throw new Error("no --base commit");
  const rows = git("diff", "--no-renames", "--name-status", "-z", base, "HEAD").split("\0").filter(Boolean);
  const changes = [];
  for (let i = 0; i < rows.length; i += 2) changes.push([rows[i], rows[i + 1]]);
  return legsFor({
    changes,
    ci: readFileSync(".github/workflows/ci.yml", "utf8"),
    scripts: JSON.parse(readFileSync("package.json", "utf8")).scripts,
    sources: readSources(),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let legs = "all";
  try {
    legs = main();
  } catch (error) {
    console.error(`ci-legs: running every leg: ${error.message}`);
  }
  console.log(`legs=${legs}`);
}
