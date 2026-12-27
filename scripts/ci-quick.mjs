// The short CI run a pull request gets, instead of every browser leg (#3048).
//   node scripts/ci-quick.mjs mode              prints `mode=full` or `mode=short` for the changes job
//   node scripts/ci-quick.mjs run --base <sha>  runs the short run's browser proofs, one at a time (the quick job)
// A short run ends in `checks-short`, never in `checks`, which the ruleset requires, so GitHub refuses to merge on it alone.
// Every PR reaches main through a full run: its own, if it needs few legs, or its group's (docs/flow/merging.md).
// Proof: scripts/ci-quick-prove.mjs.
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { readSources } from "./ci-legs.mjs";

// A group of reviewed PRs, or one PR on its own, is tested in full on a branch with this name.
const GROUP = /^claude\/group-/;
// A PR that must land on its own carries this label, and gets the full run on its own branch (docs/flow/merging.md).
const FULL = "full-run";
// Play a practice game, trade, reload into it, and open the built game as a phone app does. About two minutes together.
const SMOKE = ["client-prove", "practice-trade-prove", "restore-prove", "install-prove"];
// No proof starts after this long. The quick job's own limit is longer than this plus the slowest proof.
const BUDGET_MS = 12 * 60_000;

// Short only for a PR that would run every browser leg. Anything unexpected is full.
export function modeFor({ event, headRef, docsOnly, browser, legs, labels = "" }) {
  if (labels.split("\n").includes(FULL)) return "full";
  return event === "pull_request" && docsOnly === "false" && browser === "true" && legs === "all" && !!headRef && !GROUP.test(headRef) ? "short" : "full";
}

// Every `npm run` command in the browser legs, with the scripts/ files it runs.
export function browserCommands(ci, scripts) {
  const found = new Map();
  for (const name of ["browser-a-suites", "browser-b"]) {
    const job = ci.match(new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [\\w-]+:\\n|$(?![\\s\\S]))`, "m"))?.[1];
    if (!job) throw new Error(`ci.yml has no ${name} job`);
    for (const [, command] of job.matchAll(/^        run: npm run (.+)$/gm)) {
      const files = new Set();
      const follow = (script, seen = new Set()) => {
        if (seen.has(script)) return;
        seen.add(script);
        const text = scripts[script];
        if (text === undefined) throw new Error(`package.json has no ${script}`);
        for (const [file] of text.matchAll(/scripts\/[\w./-]+/g)) files.add(file);
        for (const m of text.matchAll(/npm run ([\w:-]+)/g)) follow(m[1], seen);
      };
      follow(command.split(" ")[0]);
      found.set(command, files);
    }
  }
  return found;
}

// The commands to run, most telling first: the smoke proofs, the proofs the PR changes, then the proofs that name a file it changes.
export function pick({ changed, ci, scripts, sources }) {
  const commands = browserCommands(ci, scripts);
  const named = changed.filter((f) => /^(?:src|server|public)\//.test(f)).map((f) => f.replace(/^(?:src|public)\//, "").replace(/\.\w+$/, ""));
  const touches = (test) => [...commands].filter(([, files]) => [...files].some(test)).map(([command]) => command);
  const smoke = SMOKE.filter((command) => commands.has(command));
  if (smoke.length !== SMOKE.length) throw new Error("a smoke proof is in no browser leg");
  return [...new Set([
    ...smoke,
    ...touches((file) => changed.includes(file)),
    ...touches((file) => named.some((name) => new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(sources[file] ?? ""))),
  ])];
}

function run(base) {
  const diff = spawnSync("git", ["diff", "--no-renames", "--name-only", "-z", base, "HEAD"], { encoding: "utf8" });
  if (diff.status !== 0) throw new Error(`git diff: ${diff.stderr}`);
  const changed = diff.stdout.split("\0").filter(Boolean);
  const ci = readFileSync(".github/workflows/ci.yml", "utf8");
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
  const all = browserCommands(ci, scripts);
  const commands = pick({ changed, ci, scripts, sources: readSources() });
  console.log(`${commands.length} browser proofs in this short run:\n  ${commands.join("\n  ")}`);
  const started = Date.now(), failed = [], late = [];
  for (const command of commands) {
    if (Date.now() - started > BUDGET_MS) { late.push(command); continue; }
    console.log(`::group::npm run ${command}`);
    const at = Date.now();
    const { status } = spawnSync("bash", ["-c", `npm run ${command}`], { stdio: "inherit" });
    console.log("::endgroup::");
    console.log(`${status === 0 ? "ok  " : "FAIL"} ${command} (${Math.round((Date.now() - at) / 1000)} s)`);
    if (status !== 0) failed.push(command);
  }
  // The builder and the reviewer read this on the PR's checks page, so name a proof the PR itself changes first.
  const own = late.filter((command) => [...all.get(command)].some((file) => changed.includes(file)));
  const lines = [
    ...own.map((command) => `This PR changes ${command}, and the short run had no time for it. Run it by hand.`),
    ...(late.length ? [`Not run, out of time. The full run has them: ${late.join(", ")}`] : []),
  ];
  for (const line of lines) console.log(`::warning title=Short run::${line}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Short run: ${commands.length - late.length} of ${commands.length} browser proofs ran.\n${lines.map((l) => `- ${l}\n`).join("")}`);
  if (failed.length) {
    console.log(`::error::failed: ${failed.join(", ")}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { EVENT_NAME, HEAD_REF, DOCS_ONLY, BROWSER, LEGS, LABELS } = process.env;
  if (process.argv[2] === "mode") console.log(`mode=${modeFor({ event: EVENT_NAME, headRef: HEAD_REF, docsOnly: DOCS_ONLY, browser: BROWSER, legs: LEGS, labels: LABELS })}`);
  else if (process.argv[2] === "run" && process.argv[3] === "--base" && process.argv[4]) run(process.argv[4]);
  else throw new Error("usage: ci-quick.mjs mode | run --base <sha>");
}
