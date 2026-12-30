// A short CI run can never let a pull request merge, and it picks the browser proofs a change touches (#3048).
// 1. scripts/ci-quick.mjs says `short` only for a PR that would run every browser leg and is not a group branch.
// 2. ci.yml in a short run: no job, skipped ones included, carries a name the ruleset requires, because GitHub counts a skipped
//    job as a pass. In a full run every one of those names is there.
// 3. The checks-short job's real script fails for every bad result of the jobs it needs.
// 4. The auto-merge rules refuse a PR with a green checks-short and no `checks`, a carried-over review included.
// 5. The proofs picked: the smoke proofs always, every proof the PR changes, and the proofs that name a changed file.
// 6. The runner exits 1 when a proof fails, and names each proof it had no time for, the PR's own proofs first.
// No network, no browser. Run: npm run ci-quick-prove
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decide } from "./auto-merge-eligible.mjs";
import { browserCommands, modeFor, pick } from "./ci-quick.mjs";
import { readSources } from "./ci-legs.mjs";

const ci = readFileSync(".github/workflows/ci.yml", "utf8");
const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
const jobsOf = (text) => Object.fromEntries([...text.slice(text.indexOf("\njobs:\n")).matchAll(/^  ([\w-]+):\n([\s\S]*?)(?=^  [\w-]+:\n|$(?![\s\S]))/gm)].map((m) => [m[1], m[2]]));

const jobs = jobsOf(ci);

const pr = { event: "pull_request", headRef: "claude/x", docsOnly: "false", browser: "true", legs: "all" };
assert.equal(modeFor(pr), "short");
for (const [name, change] of [
  ["a push to main", { event: "push" }], ["a run started by hand", { event: "workflow_dispatch" }], ["a group branch", { headRef: "claude/group-12" }],
  ["a docs-only PR", { docsOnly: "true" }], ["a PR no browser leg can fail on", { browser: "false" }], ["a proof-only PR", { legs: "a1+flows-b" }],
  ["no legs", { legs: "none" }], ["missing legs", { legs: "" }], ["missing docs_only", { docsOnly: undefined }], ["no branch name", { headRef: "" }],
  ["the full-run label", { labels: "needs-owner\nfull-run" }],
]) assert.equal(modeFor({ ...pr, ...change }), "full", `${name}: a full run`);
assert.equal(modeFor({ ...pr, headRef: "x/claude/group-1" }), "short", "a branch that only contains the group name");
for (const labels of ["", "needs-owner\nfull-run-later", "not full-run"]) assert.equal(modeFor({ ...pr, labels }), "short", `labels ${JSON.stringify(labels)}: still short`);
{
  // The step in ci.yml reads the labels live, and a failed read leaves the run short.
  const step = jobs.changes.split(/(?=^      - )/m).find((s) => s.startsWith("      - id: mode\n"));
  const body = step.slice(step.indexOf("        run: |\n")).split("\n").slice(1).map((l) => l.slice(10)).join("\n");
  const bin = mkdtempSync(path.join(tmpdir(), "emberisle-ci-mode-"));
  try {
    const go = (gh) => {
      writeFileSync(path.join(bin, "gh"), `#!/bin/sh\n${gh}\n`);
      chmodSync(path.join(bin, "gh"), 0o755);
      const out = path.join(bin, "out");
      writeFileSync(out, "");
      const { status, stderr } = spawnSync("bash", ["-c", body], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_OUTPUT: out, GITHUB_REPOSITORY: "o/r", NUM: "1", EVENT_NAME: "pull_request", HEAD_REF: "claude/x", DOCS_ONLY: "false", BROWSER: "true", LEGS: "all" }, encoding: "utf8" });
      assert.equal(stderr.includes("::warning::"), gh === "exit 1", "a failed read, and only that, prints a warning");
      return [status, readFileSync(out, "utf8")];
    };
    assert.deepEqual(go("echo full-run"), [0, "mode=full\n"], "the label gives a full run");
    assert.deepEqual(go("echo lane:ui"), [0, "mode=short\n"], "another label does not");
    assert.deepEqual(go("exit 1"), [0, "mode=short\n"], "labels that can't be read leave the run short");
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}
console.log("ok   short only for a PR that would run every browser leg, is not a group and has no full-run label");

// The names a job reports under. GitHub's own expression for each `if` and `name` runs here as JavaScript.
const REQUIRED = ["browser-a", "browser-b (flows-a)", "browser-b (flows-b)", "browser-b (presentation)", "browser-b (presentation-2)", "server", "build", "checks"];
const ask = (expression, { event, ref = "refs/pull/1/merge", mode, suites }) => {
  const js = expression
    .replaceAll("github.event_name", JSON.stringify(event)).replaceAll("github.ref", JSON.stringify(ref))
    .replaceAll("github.event.pull_request.draft", "false").replaceAll("needs.changes.outputs.mode", JSON.stringify(mode))
    .replaceAll("needs.browser-a-suites.result", JSON.stringify(suites)).replaceAll("always()", "true");
  assert.doesNotMatch(js, /github\.|needs\./, `every part of the expression is known: ${js}`);
  return new Function(`return (${js});`)();
};
// Every check name of a run, each with whether the job ran.
function names(text, run) {
  const found = {};
  for (const [id, job] of Object.entries(jobsOf(text))) {
    const condition = job.match(/^    if: (.+)$/m)?.[1];
    const ran = condition ? !!ask(condition, run) : true;
    const name = job.match(/^    name: (.+)$/m)?.[1];
    const matrix = job.match(/^        suite: \[(.+)\]$/m)?.[1].split(", ");
    // A matrix job that is skipped reports once, without a leg.
    if (matrix) for (const leg of ran ? matrix : [""]) found[`${id === "browser-a-suites" ? "browser-a" : id} (${leg})`] = ran;
    else if (id === "server") Object.assign(found, { server: ran, "server-rules": ran });
    else found[name ? ask(name.match(/^\$\{\{ (.+) \}\}$/)[1], run) : id] = ran;
  }
  return found;
}
const BROWSERS = REQUIRED.filter((n) => n.startsWith("browser-"));
function inspect(text) {
  const short = names(text, { event: "pull_request", mode: "short", suites: "skipped" });
  assert.deepEqual(REQUIRED.filter((n) => n in short), ["server", "build"], "a short run has only the two required names that really ran");
  assert.ok(short.server && short.build && short.quick && short["checks-short"], "a short run runs build, server, quick and checks-short");
  const full = names(text, { event: "pull_request", mode: "full", suites: "success" });
  for (const name of REQUIRED) assert.equal(full[name], true, `a full run reports ${name}`);
  assert.equal(full.quick, false, "a full run has no quick job");
  assert.equal(full["checks-short"], false, "a full run has no checks-short");
  const broken = names(text, { event: "pull_request", mode: "", suites: "skipped" });
  assert.equal(broken.checks, true, "when the changes job fails, checks still runs, and fails");
  assert.ok(!("browser-a" in broken), "and browser-a is not a skipped pass");
  assert.equal(names(text, { event: "push", ref: "refs/heads/main", mode: "full", suites: "skipped" }).checks, true, "main reports checks");
  assert.equal(names(text, { event: "workflow_dispatch", ref: "refs/heads/main", mode: "full", suites: "skipped" }).checks, true, "main reports checks after a merge by the workflow");
  const byHand = names(text, { event: "workflow_dispatch", ref: "refs/heads/claude/x", mode: "full", suites: "skipped" });
  assert.deepEqual([...BROWSERS, "checks"].filter((n) => n in byHand), [], "a run started by hand on a branch has no browser suites, so it does not report checks");
}
inspect(ci);
const mutants = [
  ["a short run reports as checks", (s) => s.replace("&& 'checks-not-full' || 'checks'", "&& 'checks' || 'checks'")],
  ["a skipped browser-a keeps its name", (s) => s.replace("&& 'browser-a-not-run' || 'browser-a'", "&& 'browser-a' || 'browser-a'")],
  ["checks-short is called checks", (s) => s.replace("\n  checks-short:\n", "\n  checks-short:\n    name: ${{ 'checks' }}\n")],
  ["the suites run in no PR", (s) => s.replaceAll("mode != 'short'\n    runs-on", "mode == 'none'\n    runs-on")],
  ["a run by hand reports as checks", (s) => s.replace("(github.event_name != 'pull_request' && github.ref != 'refs/heads/main')", "false")],
  ["quick runs in a full run too", (s) => s.replace("    if: needs.changes.outputs.mode == 'short'\n", "    if: always()\n")],
];
for (const [name, change] of mutants) {
  assert.notEqual(change(ci), ci, `${name}: the change applies`);
  assert.throws(() => inspect(change(ci)), `${name} is caught`);
}
assert.doesNotMatch(jobs.quick, /continue-on-error/, "quick cannot swallow a failure");
assert.match(jobs.quick, /^      - run: node scripts\/ci-quick\.mjs run --base HEAD\^1$/m, "quick runs the picked proofs");
console.log(`ok   a short run has no required name but server and build, a full run has all ${REQUIRED.length}; ${mutants.length} planted faults caught`);

const needs = jobs["checks-short"].match(/^    needs: \[(.+)\]$/m)[1].split(", ");
assert.deepEqual(needs, ["changes", "dependencies", "build", "server", "quick"]);
const script = jobs["checks-short"].slice(jobs["checks-short"].indexOf("      - run: |\n")).split("\n").slice(1).map((l) => l.slice(10)).join("\n");
const passes = (results) => spawnSync("bash", ["-e", "-c", script.replace(/\$\{\{ needs\.([\w-]+)\.result \}\}/g, (_, job) => results[job])]).status === 0;
const good = Object.fromEntries(needs.map((n) => [n, "success"]));
assert.ok(passes(good), "a good short run passes");
for (const job of needs.slice(1)) for (const result of ["failure", "cancelled", "skipped", ""]) assert.ok(!passes({ ...good, [job]: result }), `checks-short: ${job} ${result} does not pass`);
console.log("ok   checks-short passes only when every job it needs passed");

const SHA = "a".repeat(40);
const review = (extra) => `<!-- review-desk -->\nClean.\n<!-- review-desk: clean ${SHA} -->\n${extra}\nReviewer: Opus 5.5 · Builder: Sonnet 5.5 · Head: ${SHA}`;
const run = (name) => ({ name, app: { id: 15368 }, head_sha: SHA, status: "completed", conclusion: "success" });
const merge = (body, ...runs) => decide({
  pr: { head: { sha: SHA }, base: { ref: "main" }, state: "open", draft: false, merged: false, mergeable: true, changed_files: 1, labels: [] },
  headAfter: SHA, files: [{ filename: "src/store.ts", status: "modified", additions: 1, deletions: 1, patch: "@@ -1 +1 @@\n-a\n+b" }],
  checkRuns: runs.map(run), comments: [{ author_association: "OWNER", body }], defaultBranch: "main", code: true,
});
for (const [name, extra] of [["a clean review", ""], ["a carried-over review", `Carried over by \`scripts/desk-gate-carry.mjs\` from the clean review at ${"b".repeat(40)}.`]]) {
  assert.equal(merge(review(extra), "checks", "loosen").merge, true, `${name} merges on a full run`);
  const refused = merge(review(extra), "checks-short", "server", "build", "loosen");
  assert.equal(refused.merge, false, `${name} does not merge on a short run`);
  assert.match(refused.reason, /no `checks` run/);
}
console.log("ok   auto-merge refuses a short run, also with a carried-over review");

const sources = readSources();
const picked = (...changed) => pick({ changed, ci, scripts, sources });
const smoke = picked("docs/x.md");
assert.ok(smoke.length >= 4, "the smoke proofs always run");
const commands = browserCommands(ci, scripts);
let checked = 0;
for (const file of new Set([...commands.values()].flatMap((s) => [...s]))) {
  const got = picked(file);
  for (const [command, files] of commands) if (files.has(file)) assert.ok(got.includes(command), `${file}: ${command} runs`);
  checked++;
}
assert.ok(checked > 100, `checked ${checked} proof files`);
const [named] = [...commands].filter(([, files]) => [...files].some((f) => /lib\/game\/ai(?![\w-])/.test(sources[f] ?? ""))).map(([c]) => c);
assert.ok(named && picked("src/lib/game/ai.ts").includes(named), "a proof that names a changed src/ file runs");
console.log(`ok   ${smoke.length} smoke proofs always run; a change to any of ${checked} proof files runs it; so does a change to a file it names`);

const dir = mkdtempSync(path.join(tmpdir(), "emberisle-ci-quick-"));
try {
  for (const p of ["scripts", ".github/workflows"]) mkdirSync(path.join(dir, p), { recursive: true });
  for (const f of ["scripts/ci-quick.mjs", "scripts/ci-legs.mjs", ".github/workflows/ci.yml", "package.json"]) cpSync(f, path.join(dir, f));
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "npm"), '#!/bin/sh\necho "$2" >> ran\n[ "$2" != "$FAIL" ]\n');
  chmodSync(path.join(bin, "npm"), 0o755);
  const git = (...args) => assert.equal(spawnSync("git", ["-c", "user.name=x", "-c", "user.email=x@x", ...args], { cwd: dir }).status, 0, args[0]);
  git("init", "-q"); git("add", "-A"); git("commit", "-qm", "base"); git("commit", "-qm", "head", "--allow-empty");
  const go = (FAIL) => {
    rmSync(path.join(dir, "ran"), { force: true });
    const r = spawnSync(process.execPath, ["scripts/ci-quick.mjs", "run", "--base", "HEAD^1"], { cwd: dir, encoding: "utf8", env: { ...process.env, FAIL, PATH: `${bin}:${process.env.PATH}` } });
    return { status: r.status, ran: readFileSync(path.join(dir, "ran"), "utf8").trim().split("\n") };
  };
  assert.deepEqual(go(""), { status: 0, ran: smoke }, "every picked proof runs and the run passes");
  assert.deepEqual(go(smoke[0]), { status: 1, ran: smoke }, "one failed proof fails the run, and the others still run");
  // Out of time at once: nothing runs, and the proof this change touches is called out by name.
  const file = path.join(dir, "scripts/ci-quick.mjs");
  const text = readFileSync(file, "utf8");
  assert.ok(text.includes("12 * 60_000"));
  writeFileSync(file, text.replace("12 * 60_000", "-1"));
  writeFileSync(path.join(dir, "scripts/tokens-prove.mjs"), "// changed");
  git("add", "-A"); git("commit", "-qm", "change a proof");
  const summary = path.join(dir, "summary");
  const late = spawnSync(process.execPath, ["scripts/ci-quick.mjs", "run", "--base", "HEAD^1"], { cwd: dir, encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: summary } });
  assert.match(late.stdout, /^::warning title=Short run::This PR changes tokens-prove, and the short run had no time for it\. Run it by hand\.$/m);
  assert.match(late.stdout, new RegExp(`^::warning title=Short run::Not run, out of time\\. The full run has them: ${smoke[0]}, `, "m"));
  assert.match(readFileSync(summary, "utf8"), /^Short run: 0 of \d+ browser proofs ran\.\n- This PR changes tokens-prove/);
  console.log("ok   the runner runs every picked proof, fails when one does, and names the ones it had no time for");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log("ci-quick-prove: all passed");
