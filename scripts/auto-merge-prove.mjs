#!/usr/bin/env node
// Fixture proof for scripts/auto-merge-eligible.mjs (#923), the workflow that runs it, and ci.yml's docs_only list. No network.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as real from "./auto-merge-eligible.mjs";

const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);
const ACTIONS = { id: 15368, slug: "github-actions" };

const file = (filename, status = "modified", lines = 10) => ({ filename, status, additions: lines, deletions: 0 });
// A registration file whose patch only registers a proof, as the PR files API returns it.
const STEP = (name, leg = "matrix.part == 'main'") => [`      - if: needs.changes.outputs.docs_only != 'true' && ${leg}`, `        run: npm run ${name}-prove`];
const SCRIPT = (name) => `    "${name}-prove": "node scripts/${name}-prove.mjs",`;
// One hunk: `added` lines between a line before and a line after.
const hunk = (before, added, after) => ["@@ -140,4 +140,5 @@", ...before.map((l) => ` ${l}`), ...added.map((l) => `+${l}`), ...after.map((l) => ` ${l}`)].join("\n");
const reg = (filename) => ({ ...file(filename, "modified", 1), patch: filename.endsWith("ci.yml")
  ? hunk(STEP("a"), STEP("b"), STEP("c"))
  : hunk([SCRIPT("a")], [SCRIPT("b")], [SCRIPT("c")]), mainScripts: ["a-prove", "c-prove", "preseat-prove"] });
const checkRun = (name, over = {}) => ({ name, app: ACTIONS, head_sha: SHA, status: "completed", conclusion: "success", ...over });
// The clerk's comment carrying his answer, with one marker or several.
const answer = (kind, ...shas) => `Owner answer (Desk page, 2026-11-22T10:00:00Z): A: merge it\n${shas.map((h) => `<!-- ${kind}: ${h} -->`).join("\n")}`;
// A clean, eligible docs PR; each case changes one thing.
function pr(over = {}) {
  const files = over.files ?? [file("docs/research/waves.md"), file("docs/design/new-mock.png", "added", 0)];
  return {
    pr: { number: 1, state: "open", merged: false, draft: false, mergeable: true, base: { ref: "main" }, head: { sha: SHA }, changed_files: files.length, ...over.pr },
    headAfter: over.headAfter ?? SHA,
    files,
    checkRuns: over.checkRuns ?? [checkRun("checks"), checkRun("loosen")],
    comments: over.comments ?? [{ author_association: "OWNER", body: `Review clean.\n<!-- review-desk: clean ${SHA} -->` }],
    defaultBranch: "main",
  };
}

const EXCLUDED = [
  // Governance files, even inside docs/.
  "AGENTS.md", "CLAUDE.md", "README.md", "docs/DESK.md", "docs/REVIEWING.md", "docs/DECISIONS.md", "docs/LANES.md", "docs/FRAMEWORK.md",
  "docs/design/AGENTS.md", "docs/CLAUDE.md", "docs/framework.md", "Docs/DESK.md", "docs/HELPERS.md", "docs/ORCHESTRATOR.md", "docs/LOOPING.md", "docs/builder-kit/builder-agent.md", "docs/builder-kit/launch.sh", "docs/GEMINI.md", "docs/.mcp.json",
  "docs/OWNER.md", "docs/DECISIONS-archive.md", "docs/flow/builder.md", "docs/flow/dispatcher.md", "docs/Flow/clerk.md", "docs/flow/new/deep.md",
  // Hard excludes. .github/** beats the .github/ISSUE_TEMPLATE/** allow entry: the exclude list wins.
  ".github/workflows/ci.yml", ".github/workflows/auto-merge.yml", ".github/ISSUE_TEMPLATE/bug.md", ".github/flaky.json",
  "package.json", "package-lock.json", "server/package.json", "server/package-lock.json", "docs/package.json",
  "scripts/auto-merge-eligible.mjs", "server/index.ts", "src/main.tsx", "CODEOWNERS", "docs/CODEOWNERS", ".gitignore", "docs/.gitignore",
  "docs/tool.mjs", "docs/types.ts",
  // Not under docs/ at all.
  "index.html", "vite.config.ts", "LICENSE", "public/audio/x.ogg", "docs", "notes.md",
  // Unsafe paths.
  "docs/../src/main.tsx", "docs//x.md", "docs/./x.md", "/docs/x.md", "docs\\x.md", "docs/x\n.md",
];

const CASES = [
  ["docs and a new image", pr(), true],
  ["an issue template alone: .github/** wins", pr({ files: [file(".github/ISSUE_TEMPLATE/idea.md")] }), false],
  ...EXCLUDED.map((p) => [`excluded alongside a doc: ${JSON.stringify(p)}`, pr({ files: [file("docs/research/waves.md"), file(p)] }), false]),
  ["a removed doc", pr({ files: [file("docs/old.md", "removed")] }), false],
  ["a renamed doc", pr({ files: [{ ...file("docs/new.md", "renamed"), previous_filename: "docs/old.md" }] }), false],
  ["a doc renamed in from src/", pr({ files: [{ ...file("docs/x.ts.md", "renamed"), previous_filename: "src/x.ts" }] }), false],
  ["a copied doc", pr({ files: [file("docs/copy.md", "copied")] }), false],
  ["a mode change", pr({ files: [file("docs/run.md", "changed")] }), false],
  ["399 changed lines", pr({ files: [file("docs/a.md", "modified", 200), { ...file("docs/b.md"), additions: 100, deletions: 99 }] }), true],
  ["400 changed lines", pr({ files: [file("docs/a.md", "modified", 200), { ...file("docs/b.md"), additions: 100, deletions: 100 }] }), false],
  ["a file with no line counts", pr({ files: [{ filename: "docs/a.md", status: "modified" }] }), false],
  ["the files API listed fewer files than the PR has", pr({ pr: { changed_files: 3 } }), false],
  ["no changed files", pr({ files: [], pr: { changed_files: 0 } }), false],
  ["marker for another SHA (spoofed or stale)", pr({ comments: [{ author_association: "OWNER", body: `<!-- review-desk: clean ${OTHER} -->` }] }), false],
  ["marker with the head SHA from an outsider", pr({ comments: [{ author_association: "NONE", body: `<!-- review-desk: clean ${SHA} -->` }] }), false],
  ["marker with the head SHA from a past contributor", pr({ comments: [{ author_association: "CONTRIBUTOR", body: `<!-- review-desk: clean ${SHA} -->` }] }), false],
  ["marker with a short SHA", pr({ comments: [{ author_association: "OWNER", body: `<!-- review-desk: clean ${SHA.slice(0, 7)} -->` }] }), false],
  ["no marker", pr({ comments: [{ author_association: "OWNER", body: "Looks fine." }] }), false],
  ["a stale marker and a fresh one", pr({ comments: [
    { author_association: "OWNER", body: `<!-- review-desk: clean ${OTHER} -->` },
    { author_association: "COLLABORATOR", body: `<!-- review-desk: clean ${SHA} -->` },
  ] }), true],
  ["head moved during the check", pr({ headAfter: OTHER }), false],
  ["no head SHA", pr({ pr: { head: {} }, headAfter: undefined }), false],
  ["checks failed", pr({ checkRuns: [{ name: "checks", app: ACTIONS, head_sha: SHA, status: "completed", conclusion: "failure" }] }), false],
  ["checks still running", pr({ checkRuns: [{ name: "checks", app: ACTIONS, head_sha: SHA, status: "in_progress", conclusion: null }] }), false],
  ["no checks run", pr({ checkRuns: [] }), false],
  ["a skipped checks run beside a green one", pr({ checkRuns: [checkRun("checks", { conclusion: "skipped" }), checkRun("checks"), checkRun("loosen")] }), true],
  ["only a skipped checks run", pr({ checkRuns: [checkRun("checks", { conclusion: "skipped" }), checkRun("loosen")] }), false],
  ["a skipped checks run beside a red one", pr({ checkRuns: [checkRun("checks", { conclusion: "skipped" }), checkRun("checks", { conclusion: "failure" }), checkRun("loosen")] }), false],
  ["a skipped loosen run beside a green one", pr({ checkRuns: [checkRun("checks"), checkRun("loosen", { conclusion: "skipped" }), checkRun("loosen")] }), true],
  ["checks green from another app only", pr({ checkRuns: [{ name: "checks", app: { id: 1, slug: "fake" }, head_sha: SHA, status: "completed", conclusion: "success" }] }), false],
  ["checks green on another SHA", pr({ checkRuns: [{ name: "checks", app: ACTIONS, head_sha: OTHER, status: "completed", conclusion: "success" }] }), false],
  ["one checks run green, one red", pr({ checkRuns: [
    { name: "checks", app: ACTIONS, head_sha: SHA, status: "completed", conclusion: "success" },
    { name: "checks", app: ACTIONS, head_sha: SHA, status: "completed", conclusion: "failure" },
  ] }), false],
  ["a draft", pr({ pr: { draft: true } }), false],
  ["a closed PR", pr({ pr: { state: "closed" } }), false],
  ["a merged PR", pr({ pr: { merged: true } }), false],
  ["base is not the default branch", pr({ pr: { base: { ref: "release" } } }), false],
  // #1860 item 1: GitHub must say the PR merges cleanly. null means it has not worked it out yet.
  ["a conflicted PR", pr({ pr: { mergeable: false } }), false],
  ["mergeable not known yet", pr({ pr: { mergeable: null } }), false],
  ["no mergeable field", pr({ pr: { mergeable: undefined } }), false],
  // #1860 item 2: a docs PR reads only the newest review.
  ["docs: a clean marker, then a newer review with findings", pr({ comments: [
    { author_association: "OWNER", body: `<!-- review-desk -->\nClean.\n<!-- review-desk: clean ${SHA} -->` },
    { author_association: "OWNER", body: "<!-- review-desk -->\nBlocking: docs/research/waves.md:3 says the wrong size." },
  ] }), false],
  ["docs: findings, then a newer clean review", pr({ comments: [
    { author_association: "OWNER", body: "<!-- review-desk -->\nBlocking: docs/research/waves.md:3 says the wrong size." },
    { author_association: "OWNER", body: `<!-- review-desk -->\nClean.\n<!-- review-desk: clean ${SHA} -->` },
  ] }), true],
  ["docs: an outsider's findings after a clean review change nothing", pr({ comments: [
    { author_association: "OWNER", body: `<!-- review-desk -->\nClean.\n<!-- review-desk: clean ${SHA} -->` },
    { author_association: "NONE", body: "<!-- review-desk -->\nBlocking: everything." },
  ] }), true],
  ["docs: a later comment that is not a review changes nothing", pr({ comments: [
    { author_association: "OWNER", body: `<!-- review-desk -->\nClean.\n<!-- review-desk: clean ${SHA} -->` },
    { author_association: "OWNER", body: "Thanks, looks good." },
  ] }), true],
  // #1860 item 3: `loosen` must be green at the head too.
  ["no loosen run", pr({ checkRuns: [checkRun("checks")] }), false],
  ["loosen red", pr({ checkRuns: [checkRun("checks"), checkRun("loosen", { conclusion: "failure" })] }), false],
  ["loosen still running", pr({ checkRuns: [checkRun("checks"), checkRun("loosen", { status: "in_progress", conclusion: null })] }), false],
  ["loosen green on another SHA", pr({ checkRuns: [checkRun("checks"), checkRun("loosen", { head_sha: OTHER })] }), false],
  ["loosen green from another app", pr({ checkRuns: [checkRun("checks"), checkRun("loosen", { app: { id: 1, slug: "fake" } })] }), false],
  ["loosen green, but no checks run", pr({ checkRuns: [checkRun("loosen")] }), false],
  // The same faults in `checks`, with everything else green, so nothing but the `checks` run can stop the merge.
  ["checks red beside a green loosen", pr({ checkRuns: [checkRun("checks", { conclusion: "failure" }), checkRun("loosen")] }), false],
  ["checks still running beside a green loosen", pr({ checkRuns: [checkRun("checks", { status: "in_progress", conclusion: null }), checkRun("loosen")] }), false],
  ["checks green on another SHA beside a green loosen", pr({ checkRuns: [checkRun("checks", { head_sha: OTHER }), checkRun("loosen")] }), false],
  ["checks green from another app beside a green loosen", pr({ checkRuns: [checkRun("checks", { app: { id: 1, slug: "fake" } }), checkRun("loosen")] }), false],
  ["one checks run green, one red, beside a green loosen", pr({ checkRuns: [checkRun("checks"), checkRun("checks", { conclusion: "failure" }), checkRun("loosen")] }), false],
];

// Phase 2 (AUTO_MERGE_CODE on): a reviewed code PR. Each case changes one thing.
const footer = (reviewer = "Opus 5.5", builder = "Sonnet 5.5", sha = SHA, clean = true) =>
  `<!-- review-desk -->\n${clean ? `Clean.\n<!-- review-desk: clean ${sha} -->` : "Blocking: src/main.tsx:3"}\nReviewer: ${reviewer} · Builder: ${builder} · Head: ${sha}`;
function codePr(over = {}) {
  const base = pr({ files: [file("src/main.tsx", "modified", 900), file("scripts/new-prove.mjs", "added"), reg("package.json"), reg(".github/workflows/ci.yml"), file("src/old.ts", "removed")],
    comments: [{ author_association: "OWNER", body: footer() }], ...over });
  return { ...base, code: over.code ?? true, loosenLog: over.loosenLog };
}
// A reviewed rule-file PR with the owner's yes for this head: the label and the clerk's marker comment.
const ownerPr = (over = {}) => codePr({ files: [file("docs/DESK.md")], comments: [{ author_association: "OWNER", body: footer() }, { author_association: "OWNER", body: answer("owner-merge", SHA) }], ...over, pr: { labels: [{ name: "owner-merge" }], ...over.pr } });
// A ci.yml or package.json change that is not only added lines. Each needs `owner-merge`.
const REG_CHANGES = [
  ["ci.yml with a removed line", { ...reg(".github/workflows/ci.yml"), deletions: 1, patch: "@@ -410,3 +410,2 @@\n       - run: npm run a-prove\n-      - run: npm run b-prove\n       - run: npm run c-prove" }],
  ["ci.yml with a changed line", { ...reg(".github/workflows/ci.yml"), additions: 1, deletions: 1, patch: "@@ -410,1 +410,1 @@\n-      - run: npm run b-prove\n+      - run: npm run b-prove || true" }],
  ["package.json with a changed script", { ...reg("package.json"), additions: 1, deletions: 1, patch: "@@ -143,1 +143,1 @@\n-    \"auto-merge-prove\": \"node scripts/auto-merge-prove.mjs\",\n+    \"auto-merge-prove\": \"true\"," }],
  ["ci.yml whose patch removes a line under a zero deletion count", { ...reg(".github/workflows/ci.yml"), patch: "@@ -410,2 +410,2 @@\n-      - run: npm run b-prove\n+      - run: npm run c-prove" }],
  ["ci.yml with no patch from the API", { ...reg(".github/workflows/ci.yml"), patch: undefined }],
  ["ci.yml with a deletion count and no removed line in the patch", { ...reg(".github/workflows/ci.yml"), deletions: 1 }],
  ["package.json renamed away", { ...reg("tools/package.json"), status: "renamed", previous_filename: "package.json" }],
];
const CI = ".github/workflows/ci.yml";
const ciAdds = (added, before = STEP("a"), after = STEP("c")) => ({ ...reg(CI), patch: hunk(before, added, after) });
const pkgAdds = (added, over = {}) => ({ ...reg("package.json"), patch: hunk([SCRIPT("a")], added, [SCRIPT("c")]), ...over });
const LANE = (name, tail = "|| status=$?") => `            run_named ${name}-prove 60 npm run ${name}-prove ${tail}`;
// Added lines that register a proof, in every shape used on main.
const REGISTERS = [
  ["a step for one browser leg", ciAdds([STEP("b")[0].replace(/docs_only.*/, "browser != 'false' && matrix.suite == 'flows-b'"), STEP("b")[1]])],
  ["a step with no matrix", ciAdds(["      - if: needs.changes.outputs.docs_only != 'true'", STEP("b")[1]])],
  ["a step for one size", ciAdds([STEP("b")[0], `${STEP("b")[1]} -- --size 390x844`])],
  ["a step with a time limit", ciAdds([STEP("b")[0], "        run: timeout -k 10 90 npm run b-prove"])],
  ["a one-line step", ciAdds(["      - run: npm run b-prove"])],
  ["two steps and a comment", ciAdds(["      # #1: why.", ...STEP("b"), ...STEP("d")])],
  ["a step before a comment", ciAdds(STEP("b"), STEP("a"), ["      # next", ...STEP("c")])],
  ["the last step of a job", ciAdds(STEP("b"), STEP("a"), ["  checks:", "    needs: [build]"])],
  ["a step that git shows from its run line on", ciAdds([STEP("b")[1], STEP("c")[0]], [STEP("a")[1], STEP("c")[0]], [STEP("c")[1]])],
  ["a side-lane proof", ciAdds([LANE("b")], [LANE("a")], [LANE("c")])],
  ["a side-lane proof under a comment", ciAdds(["            # why", LANE("b")], [LANE("a")], [LANE("c")])],
  ["a side-lane proof under a comment main has", ciAdds([LANE("b")], [LANE("a"), "            # why"], [LANE("c")])],
  ["a comment in a side lane", ciAdds(["            # why"], [LANE("a")], [LANE("c")])],
  ["a script with an import and arguments", pkgAdds(['    "b-prove-small": "node --import ./server/register.mjs server/b-prove.mjs --sizes=390x844,844x390",'])],
  ["two new scripts", pkgAdds([SCRIPT("b"), SCRIPT("d")])],
];
// Added lines that do not. Each needs `owner-merge`. The first two are the fixtures this proof used before.
const NOT_REGISTERS = [
  ["ci.yml with a line of no known shape", { ...reg(CI), patch: "@@ -140,2 +140,3 @@\n   \"a\": \"x\",\n+  \"b\": \"y\",\n   \"c\": \"z\"" }],
  ["package.json with a line of no known shape", { ...reg("package.json"), patch: "@@ -140,2 +140,3 @@\n   \"a\": \"x\",\n+  \"b\": \"y\",\n   \"c\": \"z\"" }],
  ...["        continue-on-error: true", "        timeout-minutes: 1", "        env:", "    if: false", "      - uses: actions/checkout@v4", ""].map((l) => [`ci.yml with ${JSON.stringify(l)} added`, ciAdds([l])]),
  ["ci.yml with a setting added after a new step", ciAdds([...STEP("b"), "        continue-on-error: true"])],
  ["ci.yml with a step's `if:` alone", ciAdds([STEP("b")[0]])],
  ["ci.yml with a step's `run:` alone", ciAdds([STEP("b")[1]], [STEP("a")[0]], STEP("c"))],
  ["ci.yml with an unknown condition", ciAdds(["      - if: false", STEP("b")[1]])],
  ["ci.yml with a step that runs more than the proof", ciAdds([STEP("b")[0], `${STEP("b")[1]} || true`])],
  ["ci.yml with a step that passes another option", ciAdds([STEP("b")[0], `${STEP("b")[1]} -- --none`])],
  ["ci.yml with a one-line step that runs more than the proof", ciAdds(["      - run: npm run b-prove; true"])],
  ["ci.yml with a step that runs no proof", ciAdds(["      - run: npm run build"])],
  ["ci.yml with a step inside another step", ciAdds(STEP("b"), STEP("a"), ["        env:", "          A: 1"])],
  ["ci.yml with a step inside another step, before a comment", ciAdds(STEP("b"), STEP("a"), ["      # note", "        env:"])],
  ["ci.yml with a step and nothing shown after it", ciAdds(STEP("b"), STEP("a"), [])],
  ["ci.yml with a run line and an `if:` line that differ from the step's", ciAdds([STEP("b")[1], STEP("d", "matrix.part == 'rules'")[0]], [STEP("c")[0]], [STEP("c")[1]])],
  ...[10, 14].map((n) => [`ci.yml with a side-lane line at ${n} spaces`, ciAdds([LANE("b").replace(/^ +/, " ".repeat(n))], [LANE("a")], [LANE("c")])]),
  ["ci.yml with a side-lane line below a step's run line", ciAdds([LANE("b")])],
  ["ci.yml with a side-lane line below a step it adds", ciAdds([...STEP("b"), LANE("b")])],
  ["ci.yml with a side-lane line and its comment below another command", ciAdds(["            # why", LANE("b")], ["            npm run a-prove"], ["            npm run c-prove"])],
  ["ci.yml with a side-lane line below a comment main has, below another command", ciAdds([LANE("b")], ["            npm run a-prove", "            # why"], ["            npm run c-prove"])],
  ["ci.yml with a side-lane line below only comments", ciAdds([LANE("b")], ["            # why", "            # more"], [LANE("c")])],
  ["ci.yml with a side-lane line whose lane is in another hunk", { ...reg(CI), patch: [hunk([LANE("a")], ["            # why"], [LANE("c")]), hunk(["            # why"], [LANE("b")], ["            npm run c-prove"])].join("\n") }],
  ["ci.yml with a side-lane line below a comment at another indent", ciAdds(["        # why", LANE("b")], [LANE("a")], [LANE("c")])],
  ["ci.yml with an expression in a comment", ciAdds(["      # ${{ github.sha }}"])],
  ...["\r", "\v", "\f", "\u0085", "\u2028", "\u2029", "\ufeff", "\u00a0"].map((c) => [`ci.yml with ${escape(c)} in a comment`, ciAdds([`      # a${c}        timeout-minutes: 1`])]),
  ...["timeout 90", "timeout -k 10 0", "timeout -k 10 90 true ||", "timeout -k 10 90 env X=1", "nice"].map((run) => [`ci.yml with a step that runs its proof under \`${run}\``, ciAdds([STEP("b")[0], `        run: ${run} npm run b-prove`])]),
  ["ci.yml with a side-lane line under two names", ciAdds([LANE("b").replace("npm run b", "npm run d")], [LANE("a")], [LANE("c")])],
  ["ci.yml with a side-lane line that drops its status", ciAdds([LANE("b", "|| true")], [LANE("a")], [LANE("c")])],
  ...["\\", "&&", "||", "|"].map((end) => [`ci.yml with a line added after one that ends in ${end}`, ciAdds(["            # why"], [`            npm run a-prove ${end}`], [LANE("c")])]),
  ["ci.yml with a line and nothing shown before it", ciAdds(["# why"], [])],
  ["ci.yml with a registration and then another line, in two hunks", { ...reg(CI), patch: `${reg(CI).patch}\n${ciAdds(["        env:"]).patch}` }],
  ["package.json with a name main already has", pkgAdds([SCRIPT("c")])],
  ["package.json with a name main already has that starts with `pre`", pkgAdds([SCRIPT("preseat")])],
  ["package.json with one name twice", pkgAdds([SCRIPT("b"), SCRIPT("b")])],
  ["package.json with a `pre` name for a script main has", pkgAdds([SCRIPT("prea")])],
  ["package.json with a `post` name for a script main has", pkgAdds([SCRIPT("posta")])],
  ["package.json with a script that is not a proof", pkgAdds(['    "b": "node scripts/b-prove.mjs",'])],
  ["package.json with a script that runs no proof file", pkgAdds(['    "b-prove": "true",'])],
  ["package.json with a script that runs more than the proof", pkgAdds(['    "b-prove": "node scripts/b-prove.mjs || true",'])],
  ["package.json with a good script and another line", pkgAdds([SCRIPT("b"), '    "x": "y",'])],
  ["package.json with main's names not read", pkgAdds([SCRIPT("b")], { mainScripts: undefined })],
];
const REMOVES_WITH_CONTEXT = { ...reg(CI), patch: reg(CI).patch.replace("\n+", "\n-        run: npm run old-prove\n+") };
const CODE_EXCLUDED = ["AGENTS.md", "docs/DESK.md", "docs/DECISIONS.md", "docs/OWNER.md", "docs/DECISIONS-archive.md", "docs/flow/builder.md", "docs/FLOW/merging.md", "src/CLAUDE.md", ".github/workflows/auto-merge.yml", ".github/workflows/CI.yml/x", ".github/workflows/CI.yml", ".github/workflows/Ci.yml", ".github/workflows/ci.yml2", ".github/flaky.json", "GEMINI.md", ".mcp.json", "docs/HELPERS.md",
  ".claude/settings.json", "scripts/auto-merge-eligible.mjs", "scripts/desk-gate.mjs", "scripts/desk-board-prove.mjs", "scripts/pr-signal.mjs", "src/../AGENTS.md",
  // #1860 item 4: the proof guards and the size ceilings.
  "scripts/loosen-prove.mjs", "scripts/registered-prove.mjs", "scripts/size-prove.mjs", "scripts/Size-Prove.mjs"];

// #1914: a red `loosen` the owner approved. The job log as the Actions API returns it, and his owner-replaced markers.
const P = "scripts/table-menu-prove.mjs";
const Q = "scripts/size-delta-prove.mjs";
const L1 = 'assert.deepEqual(rows.map((t) => t.trim()), ["How to play", "Sound100%›"], `${v.tag}: menu rows`);';
const L2 = 'assert.equal(await playing(), false, "the menu row switches it off");';
const L3 = 'check("+300 B on index passes", ["--sizes", fx("pass.json")], 0, "ok   index growth: +300 B, allowance 420 B");';
const LOOSEN_ID = 140901142033;
const BASE_RUN = `Running the base's loosen-prove from ${"c".repeat(40)}.`;
const PR_RUN = "Testing the PR's guard copy in the same advisory job.";
const TAIL = [
  "To retire a proof whose feature is gone, the owner first lists it in docs/retired-proofs.json on main; a later PR then deletes it.",
  "##[error]Process completed with exit code 1.",
];
// reports: [file, line] pairs that the base's loosen-prove printed. The run step's script, echoed in grey, comes first.
function loosenLog(reports, { proofs = new Set(reports.map(([f]) => f)).size, head = [BASE_RUN], before = [], tail = TAIL, after = [], id = LOOSEN_ID, eol = "\n" } = {}) {
  const text = [
    "##[group]Run set -euo pipefail",
    `\u001b[36;1m  echo "Running the base's loosen-prove from $BASE_SHA."\u001b[0m`,
    `\u001b[36;1mecho "${PR_RUN}"\u001b[0m`,
    "##[endgroup]",
    ...head,
    "ok   self-test: an unchanged proof passes",
    ...before,
    ...reports.map(([f, l]) => `FAIL ${f}: removed or edited check line: ${l}`),
    `${proofs} proof(s) loosened, or owner-only file(s) changed, against ${"c".repeat(12)}. Restore the checks, or keep them and add new ones (AGENTS.md rule 7).`,
    ...tail,
    ...after,
    "Cleaning up orphan processes",
  ].map((l) => `2026-11-28T07:09:58.7008954Z ${l}`).join(eol);
  return { id, text };
}
const replacedMarker = (file, lines, head = SHA) => `<!-- owner-replaced: ${JSON.stringify({ head, file, lines })} -->`;
const replacedAnswer = (...markers) => `Owner answer (Desk page, 2026-11-28T08:00:00Z): A: replace them\n${markers.join("\n")}`;
const redLoosen = (over = {}) => checkRun("loosen", { id: LOOSEN_ID, conclusion: "failure", ...over });
// A reviewed code PR whose base loosen-prove reported two replaced lines in one proof, both named by the owner for this head.
const replacedPr = (over = {}) => codePr({ files: [file("src/main.tsx"), file(P)], checkRuns: [checkRun("checks"), redLoosen()],
  comments: [{ author_association: "OWNER", body: footer() }, { author_association: "OWNER", body: replacedAnswer(replacedMarker(P, [L1, L2])) }],
  loosenLog: loosenLog([[P, L1], [P, L2]]), ...over });
const withAnswer = (body, author = "OWNER") => [{ author_association: "OWNER", body: footer() }, { author_association: author, body }];
// #3306, owner decision 2026-12-27: a reviewer's markers in its clean review, then Fable's in its own decision comment.
const deskMarker = (kind, file, lines, head = SHA) => `<!-- ${kind}-replaced: ${JSON.stringify({ head, file, lines })} -->`;
const deskReview = (markers = [deskMarker("review", P, [L1, L2])], ...foot) => footer(...foot).replace("\nReviewer:", `\n${markers.join("\n")}\nReviewer:`);
const fableSays = (...markers) => `Fable decision (replaced test lines): yes\nEach new line is at least as strict.\n${markers.join("\n")}`;
const fenced = (text) => `\`\`\`\n${text}\n\`\`\``;
const fableYes = fableSays(deskMarker("fable", P, [L1, L2]));
const said = (body, author = "OWNER") => ({ author_association: author, body });
// The same replaced-test PR with no owner answer: the two desk OKs name both lines for this head.
const deskPr = (over = {}) => replacedPr({ comments: [said(deskReview()), said(fableYes)], ...over });
CASES.push(
  ["code: a reviewed code PR", codePr(), true],
  ["code: the same PR with the switch off", codePr({ code: false }), false],
  ["code: a docs PR over the docs size limit", codePr({ files: [file("docs/big.md", "modified", 900)] }), true],
  ["code: a small docs PR still merges on the marker alone", { ...pr(), code: true }, true],
  ...CODE_EXCLUDED.map((p) => [`code: excluded alongside code: ${JSON.stringify(p)}`, codePr({ files: [file("src/main.tsx"), file(p)] }), false]),
  ...CODE_EXCLUDED.filter((p) => !p.includes("..")).map((p) => [`code: owner-merge lifts the governance refusal: ${JSON.stringify(p)}`, ownerPr({ files: [file("src/main.tsx"), file(p)] }), true]),
  ["code: owner-merge never lifts an unsafe path", ownerPr({ files: [file("src/main.tsx"), file("src/../AGENTS.md")] }), false],
  ["code: owner-merge label with no marker comment", ownerPr({ comments: [{ author_association: "OWNER", body: footer() }] }), false],
  ["code: owner-merge marker for another head", ownerPr({ comments: [{ author_association: "OWNER", body: footer() }, { author_association: "OWNER", body: answer("owner-merge", OTHER) }] }), false],
  ["code: an older yes for this head, then a newer yes for another head", ownerPr({ comments: [{ author_association: "OWNER", body: answer("owner-merge", SHA) }, { author_association: "OWNER", body: footer() }, { author_association: "OWNER", body: answer("owner-merge", OTHER) }] }), false],
  ["code: owner-merge marker from an outsider", ownerPr({ comments: [{ author_association: "OWNER", body: footer() }, { author_association: "NONE", body: answer("owner-merge", SHA) }] }), false],
  ["code: owner-merge marker without the label", ownerPr({ pr: { labels: [] } }), false],
  ["code: owner-merge on a rule PR with no review", ownerPr({ comments: [{ author_association: "OWNER", body: answer("owner-merge", SHA) }] }), false],
  ["code: owner-merge on a rule PR reviewed at another head", ownerPr({ comments: [{ author_association: "OWNER", body: footer("Opus 5.5", "Sonnet 5.5", OTHER) }, { author_association: "OWNER", body: answer("owner-merge", SHA) }] }), false],
  ["code: owner-merge with the code switch off", ownerPr({ code: false }), false],
  ["code: owner-ok does not lift the governance refusal", ownerPr({ pr: { labels: [{ name: "owner-ok" }] }, comments: [{ author_association: "OWNER", body: footer() }, { author_association: "OWNER", body: answer("owner-ok", SHA) }] }), false],
  // #1860 item 5: the marker counts only in the clerk's `Owner answer (Desk page` comment.
  ["code: a review that quotes the owner-merge marker for the head, with the label on", ownerPr({ comments: [{ author_association: "OWNER", body: footer().replace("Clean.", `Clean.\nThe clerk writes \`<!-- owner-merge: ${SHA} -->\` when he says yes.`) }] }), false],
  ["code: a bare owner-merge marker for the head, with the label on", ownerPr({ comments: [{ author_association: "OWNER", body: footer() }, { author_association: "OWNER", body: `<!-- owner-merge: ${SHA} -->` }] }), false],
  ["code: the marker in a comment that only mentions an owner answer", ownerPr({ comments: [{ author_association: "OWNER", body: footer() }, { author_association: "OWNER", body: `Owner answer pending.\n<!-- owner-merge: ${SHA} -->` }] }), false],
  ["code: the marker in a comment that starts later with the owner answer", ownerPr({ comments: [{ author_association: "OWNER", body: footer() }, { author_association: "OWNER", body: `Note. ${answer("owner-merge", SHA)}` }] }), false],
  ["code: two markers in one comment, the last for the head", ownerPr({ comments: [{ author_association: "OWNER", body: footer() }, { author_association: "OWNER", body: answer("owner-merge", OTHER, SHA) }] }), true],
  ["code: two markers in one comment, the last for another head", ownerPr({ comments: [{ author_association: "OWNER", body: footer() }, { author_association: "OWNER", body: answer("owner-merge", SHA, OTHER) }] }), false],
  ["code: an upper-case owner-merge marker for the head", ownerPr({ comments: [{ author_association: "OWNER", body: footer() }, { author_association: "OWNER", body: answer("owner-merge", SHA.toUpperCase()) }] }), true],
  ["code: a newer owner answer without a marker leaves the older yes standing", ownerPr({ comments: [{ author_association: "OWNER", body: footer() }, { author_association: "OWNER", body: answer("owner-merge", SHA) }, { author_association: "OWNER", body: "Owner answer (Desk page, 2026-11-22T11:00:00Z): D: something else" }] }), true],
  // #1860 item 4: ci.yml and package.json take added lines only, unless the owner says yes.
  ...REG_CHANGES.map(([label, f]) => [`code: ${label}`, codePr({ files: [file("src/main.tsx"), f] }), false]),
  ...REG_CHANGES.filter(([label]) => !label.includes("renamed")).map(([label, f]) => [`code: owner-merge lifts ${label}`, ownerPr({ files: [file("src/main.tsx"), f] }), true]),
  ["code: ci.yml and package.json with added lines only", codePr({ files: [file("src/main.tsx"), reg(".github/workflows/ci.yml"), reg("package.json")] }), true],
  ...REGISTERS.map(([label, f]) => [`code: registers a proof: ${label}`, codePr({ files: [file("src/main.tsx"), f] }), true]),
  ...NOT_REGISTERS.map(([label, f]) => [`code: ${label}`, codePr({ files: [file("src/main.tsx"), f] }), false]),
  ...NOT_REGISTERS.map(([label, f]) => [`code: owner-merge lifts ${label}`, ownerPr({ files: [file("src/main.tsx"), f] }), true]),
  ["code: ci.yml that registers a proof and removes a line, under a zero deletion count", codePr({ files: [file("src/main.tsx"), REMOVES_WITH_CONTEXT] }), false],
  ["code: a package.json in another folder may change lines", codePr({ files: [file("src/main.tsx"), { ...reg("server/package.json"), deletions: 1, patch: "@@ -1,1 +1,1 @@\n-a\n+b" }] }), true],
  ["code: a governance file renamed away", codePr({ files: [{ ...file("src/notes.ts", "renamed"), previous_filename: "AGENTS.md" }] }), false],
  ["code: marker only, no footer", codePr({ comments: [{ author_association: "OWNER", body: `<!-- review-desk: clean ${SHA} -->` }] }), false],
  ["code: reviewer is the builder's model", codePr({ comments: [{ author_association: "OWNER", body: footer("sonnet 5.5", "Sonnet 5.5") }] }), false],
  ["code: footer for another head", codePr({ comments: [{ author_association: "OWNER", body: footer("Opus 5.5", "Sonnet 5.5", OTHER) }] }), false],
  ["code: a bare marker for the head, and a full review of another head", codePr({ comments: [{ author_association: "OWNER", body: `<!-- review-desk: clean ${SHA} -->` }, { author_association: "OWNER", body: footer("Opus 5.5", "Sonnet 5.5", OTHER) }] }), false],
  ["code: a full review of another head, then a bare marker for the head", codePr({ comments: [{ author_association: "OWNER", body: footer("Opus 5.5", "Sonnet 5.5", OTHER) }, { author_association: "OWNER", body: `<!-- review-desk: clean ${SHA} -->` }] }), false],
  ["code: a review with findings at the head, then a bare marker for the head", codePr({ comments: [{ author_association: "OWNER", body: footer("Opus 5.5", "Sonnet 5.5", SHA, false) }, { author_association: "OWNER", body: `<!-- review-desk: clean ${SHA} -->` }] }), false],
  ["code: a complete clean review, then a newer clean one with a broken footer", codePr({ comments: [{ author_association: "OWNER", body: footer() }, { author_association: "OWNER", body: `<!-- review-desk -->\nClean.\n<!-- review-desk: clean ${SHA} -->\nReviewer: Opus 5.5 Builder: Sonnet 5.5 Head: ${SHA}` }] }), false],
  ["code: a bare marker from the owner, and a full review from an outsider", codePr({ comments: [{ author_association: "OWNER", body: `<!-- review-desk: clean ${SHA} -->` }, { author_association: "NONE", body: footer() }] }), false],
  ["code: reviewer is the builder's model, spelled another way", codePr({ comments: [{ author_association: "OWNER", body: footer("Claude Opus 5.5", "opus-5.5") }] }), false],
  ["code: a newer review with a broken footer after a clean one", codePr({ comments: [{ author_association: "OWNER", body: footer() }, { author_association: "OWNER", body: `<!-- review-desk -->\nBlocking: src/main.tsx:3\nReviewer: Opus 5.5 Builder: Sonnet 5.5 Head: ${SHA}` }] }), false],
  ["code: reviewer name is empty once normalised", codePr({ comments: [{ author_association: "OWNER", body: footer("Claude", "Sonnet 5.5") }] }), false],
  ["code: builder name is only punctuation", codePr({ comments: [{ author_association: "OWNER", body: footer("Opus 5.5", "?") }] }), false],
  ["code: a clean review that asks for the owner's look, before the label lands", codePr({ comments: [{ author_association: "OWNER", body: footer().replace("Clean.", "Clean.\nJarrod must see the pictures first.") }] }), false],
  ["code: the same review, with owner-ok", codePr({ pr: { labels: [{ name: "owner-ok" }] }, comments: [{ author_association: "OWNER", body: footer().replace("Clean.", "Clean.\nJarrod must see the pictures first.") }, { author_association: "OWNER", body: answer("owner-ok", SHA) }] }), true],
  // #1860 item 6: `owner-ok` counts only with the clerk's marker for this head.
  ["code: the same review, with owner-ok and no marker", codePr({ pr: { labels: [{ name: "owner-ok" }] }, comments: [{ author_association: "OWNER", body: footer().replace("Clean.", "Clean.\nJarrod must see the pictures first.") }] }), false],
  ["code: the same review, with owner-ok for an older head", codePr({ pr: { labels: [{ name: "owner-ok" }] }, comments: [{ author_association: "OWNER", body: answer("owner-ok", OTHER) }, { author_association: "OWNER", body: footer().replace("Clean.", "Clean.\nJarrod must see the pictures first.") }] }), false],
  ["code: owner-ok with an owner-merge marker only", codePr({ pr: { labels: [{ name: "owner-ok" }, { name: "needs-owner" }] }, comments: [{ author_association: "OWNER", body: footer() }, { author_association: "OWNER", body: answer("owner-merge", SHA) }] }), false],
  ["docs: a clean marker in a review that waits for the owner", pr({ comments: [{ author_association: "OWNER", body: `<!-- review-desk -->\nVisual sign-off pending.\n<!-- review-desk: clean ${SHA} -->` }] }), false],
  ["code: an outsider's comment asking for the owner changes nothing", codePr({ comments: [{ author_association: "OWNER", body: footer() }, { author_association: "NONE", body: "<!-- review-desk -->\nJarrod must see this first." }] }), true],
  ["code: an older review asked for the owner, the newest review does not", codePr({ comments: [{ author_association: "OWNER", body: footer().replace("Clean.", "Clean.\nJarrod must see the pictures first.") }, { author_association: "OWNER", body: footer() }] }), true],
  ["code: a bare marker after a review that asked for the owner", codePr({ comments: [{ author_association: "OWNER", body: footer().replace("Clean.", "Clean.\nJarrod must see the pictures first.") }, { author_association: "OWNER", body: `<!-- review-desk: clean ${SHA} -->` }] }), false],
  ["code: a review that says no owner approval is needed", codePr({ comments: [{ author_association: "OWNER", body: footer().replace("Clean.", "Clean.\nNo owner approval needed.\nJarrod's sign-off is on the issue already.") }] }), true],
  ["code: a review that names the label in a code span", codePr({ comments: [{ author_association: "OWNER", body: footer().replace("Clean.", "Clean.\nChecked: `needs-owner` is absent, as it should be.") }] }), true],
  ["code: an ask hidden in an HTML comment", codePr({ comments: [{ author_association: "OWNER", body: footer().replace("Clean.", "Clean.\n<!-- waiting on Jarrod -->") }] }), true],
  ...["Not merged yet: waiting on Jarrod.", "Waiting on Jarrod for the look, not the code.", "Needs Jarrod's sign-off on the new sound, which is not in the issue.", "Visual approval pending from Jarrod (no code findings)."]
    .map((line) => [`code: an ask on a line with a no or not: ${line}`, codePr({ comments: [{ author_association: "OWNER", body: footer().replace("Clean.", `Clean.\n${line}`) }] }), false]),
  ["code: a review that is waiting on Jarrod", codePr({ comments: [{ author_association: "OWNER", body: footer().replace("Clean.", "Clean.\nThis is waiting on Jarrod for the sound.") }] }), false],
  ["code: a newer review with findings", codePr({ comments: [{ author_association: "OWNER", body: footer() }, { author_association: "OWNER", body: footer("Opus 5.5", "Sonnet 5.5", SHA, false) }] }), false],
  ["code: footer from an outsider", codePr({ comments: [{ author_association: "NONE", body: footer() }] }), false],
  ["code: checks failed", codePr({ checkRuns: [{ name: "checks", app: ACTIONS, head_sha: SHA, status: "completed", conclusion: "failure" }] }), false],
  ["code: needs-owner", codePr({ pr: { labels: [{ name: "needs-owner" }] } }), false],
  ["code: needs-owner and owner-ok", codePr({ pr: { labels: [{ name: "needs-owner" }, { name: "owner-ok" }] }, comments: [{ author_association: "OWNER", body: footer() }, { author_association: "OWNER", body: answer("owner-ok", SHA) }] }), true],
  ["code: needs-owner and owner-ok, marker from an outsider", codePr({ pr: { labels: [{ name: "needs-owner" }, { name: "owner-ok" }] }, comments: [{ author_association: "OWNER", body: footer() }, { author_association: "NONE", body: answer("owner-ok", SHA) }] }), false],
  ["code: needs-owner and owner-ok, marker quoted in a review", codePr({ pr: { labels: [{ name: "needs-owner" }, { name: "owner-ok" }] }, comments: [{ author_association: "OWNER", body: footer().replace("Clean.", `Clean.\n<!-- owner-ok: ${SHA} -->`) }] }), false],
  ["code: a conflicted PR", codePr({ pr: { mergeable: false } }), false],
  ["code: loosen red", codePr({ checkRuns: [checkRun("checks"), checkRun("loosen", { conclusion: "failure" })] }), false],
  ["code: owner-merge does not lift a red loosen", ownerPr({ checkRuns: [checkRun("checks"), checkRun("loosen", { conclusion: "failure" })] }), false],
  ["code: a clean review, then a newer review with findings", codePr({ comments: [{ author_association: "OWNER", body: footer() }, { author_association: "OWNER", body: footer("Opus 5.5", "Sonnet 5.5", SHA, false) }] }), false],
  ["docs: needs-owner", pr({ pr: { labels: [{ name: "needs-owner" }] } }), false],
  ["docs: needs-owner and owner-ok for this head", pr({ pr: { labels: [{ name: "needs-owner" }, { name: "owner-ok" }] }, comments: [{ author_association: "OWNER", body: `<!-- review-desk: clean ${SHA} -->` }, { author_association: "OWNER", body: answer("owner-ok", SHA) }] }), true],
  ["docs: needs-owner and owner-ok with no marker", pr({ pr: { labels: [{ name: "needs-owner" }, { name: "owner-ok" }] } }), false],
  // #1914: owner-replaced. These pass: every line the base's loosen-prove reported is named for this head.
  ["replaced: every reported line covered", replacedPr(), true],
  ["replaced: two proofs, one marker each", replacedPr({ comments: withAnswer(replacedAnswer(replacedMarker(P, [L1]), replacedMarker(Q, [L3]))), loosenLog: loosenLog([[P, L1], [Q, L3]]) }), true],
  ["replaced: a comment with CRLF line ends and a CRLF log", replacedPr({ comments: withAnswer(replacedAnswer(replacedMarker(P, [L1, L2])).replaceAll("\n", "\r\n")), loosenLog: loosenLog([[P, L1], [P, L2]], { eol: "\r\n" }) }), true],
  ["replaced: a line reported twice and named twice", replacedPr({ comments: withAnswer(replacedAnswer(replacedMarker(P, [L1, L1]))), loosenLog: loosenLog([[P, L1], [P, L1]]) }), true],
  ["replaced: an upper-case head in the marker", replacedPr({ comments: withAnswer(replacedAnswer(replacedMarker(P, [L1, L2], SHA.toUpperCase()))) }), true],
  ["replaced: a named line loosen did not report", replacedPr({ comments: withAnswer(replacedAnswer(replacedMarker(P, [L1, L2, L3]))) }), true],
  ["replaced: owner-merge on size-prove with its ceiling line named", ownerPr({ files: [file("scripts/size-prove.mjs")], checkRuns: [checkRun("checks"), redLoosen()],
    comments: [{ author_association: "OWNER", body: footer() }, { author_association: "OWNER", body: `${answer("owner-merge", SHA)}\n${replacedMarker("scripts/size-prove.mjs", [L3])}` }],
    loosenLog: loosenLog([["scripts/size-prove.mjs", L3]]) }), true],
  // These fail: everything else stays as strict as before.
  ["replaced: one reported line not named", replacedPr({ comments: withAnswer(replacedAnswer(replacedMarker(P, [L1]))) }), false],
  ["replaced: a line reported twice and named once", replacedPr({ comments: withAnswer(replacedAnswer(replacedMarker(P, [L1]))), loosenLog: loosenLog([[P, L1], [P, L1]]) }), false],
  ["replaced: the marker is for another head", replacedPr({ comments: withAnswer(replacedAnswer(replacedMarker(P, [L1, L2], OTHER))) }), false],
  ["replaced: the marker from an outsider", replacedPr({ comments: withAnswer(replacedAnswer(replacedMarker(P, [L1, L2])), "NONE") }), false],
  ["replaced: the marker from a past contributor", replacedPr({ comments: withAnswer(replacedAnswer(replacedMarker(P, [L1, L2])), "CONTRIBUTOR") }), false],
  ["replaced: the marker names another proof", replacedPr({ comments: withAnswer(replacedAnswer(replacedMarker(Q, [L1, L2]))) }), false],
  ["replaced: one of two proofs named", replacedPr({ comments: withAnswer(replacedAnswer(replacedMarker(P, [L1]))), loosenLog: loosenLog([[P, L1], [Q, L3]]) }), false],
  ["replaced: the marker in a review that quotes it", replacedPr({ comments: [{ author_association: "OWNER", body: footer().replace("Clean.", `Clean.\n${replacedMarker(P, [L1, L2])}`) }] }), false],
  ["replaced: the marker in a comment that only mentions an owner answer", replacedPr({ comments: withAnswer(`Owner answer pending.\n${replacedMarker(P, [L1, L2])}`) }), false],
  ["replaced: the marker inside a line of text", replacedPr({ comments: withAnswer(replacedAnswer(`See ${replacedMarker(P, [L1, L2])}`)) }), false],
  ["replaced: the marker is not JSON", replacedPr({ comments: withAnswer(replacedAnswer(replacedMarker(P, [L1, L2]).replace('{"head"', '{head'))) }), false],
  ["replaced: a newer owner answer names another head", replacedPr({ comments: [...withAnswer(replacedAnswer(replacedMarker(P, [L1, L2]))), { author_association: "OWNER", body: replacedAnswer(replacedMarker(P, [L1, L2], OTHER)) }] }), false],
  ["replaced: no log read", replacedPr({ loosenLog: undefined }), false],
  ["replaced: the log of another job", replacedPr({ loosenLog: loosenLog([[P, L1], [P, L2]], { id: LOOSEN_ID + 1 }) }), false],
  ["replaced: a run and a log with no id", replacedPr({ checkRuns: [checkRun("checks"), checkRun("loosen", { conclusion: "failure" })], loosenLog: { text: loosenLog([[P, L1], [P, L2]]).text } }), false],
  ["replaced: the PR's own loosen-prove copy ran", replacedPr({ loosenLog: loosenLog([[P, L1], [P, L2]], { after: [PR_RUN] }) }), false],
  ["replaced: the base's run line twice", replacedPr({ loosenLog: loosenLog([[P, L1], [P, L2]], { head: [BASE_RUN, BASE_RUN] }) }), false],
  ["replaced: no base run line (the base had no loosen-prove)", replacedPr({ loosenLog: loosenLog([[P, L1], [P, L2]], { head: [] }) }), false],
  ["replaced: a log that is only the report lines, with no base run line", replacedPr({ loosenLog: { id: LOOSEN_ID, text: loosenLog([[P, L1], [P, L2]]).text.split("\n").filter((l) => /self-test|FAIL|proof\(s\)|To retire|##\[error\]/.test(l)).join("\n") } }), false],
  ["replaced: a check count reason as well", replacedPr({ loosenLog: loosenLog([[P, L1], [P, L2]], { before: [`FAIL ${P}: check count fell from 9 to 8`] }) }), false],
  ["replaced: a deleted proof as well", replacedPr({ loosenLog: loosenLog([[P, L1], [P, L2]], { before: [`FAIL ${Q}: deleted, and docs/retired-proofs.json on the base does not list it`] }) }), false],
  ["replaced: the proof count disagrees with the lines", replacedPr({ loosenLog: loosenLog([[P, L1], [P, L2]], { proofs: 2 }) }), false],
  ["replaced: no exit line after the summary", replacedPr({ loosenLog: loosenLog([[P, L1], [P, L2]], { tail: [TAIL[0]] }) }), false],
  ["replaced: no retire hint after the summary", replacedPr({ loosenLog: loosenLog([[P, L1], [P, L2]], { tail: ["note: something else", TAIL[1]] }) }), false],
  ["replaced: loosen still running", replacedPr({ checkRuns: [checkRun("checks"), redLoosen({ status: "in_progress", conclusion: null })] }), false],
  ["replaced: loosen cancelled", replacedPr({ checkRuns: [checkRun("checks"), redLoosen({ conclusion: "cancelled" })] }), false],
  ["replaced: a red loosen beside a green one", replacedPr({ checkRuns: [checkRun("checks"), redLoosen(), checkRun("loosen")] }), false],
  ["replaced: the red loosen is for another head", replacedPr({ checkRuns: [checkRun("checks"), redLoosen({ head_sha: OTHER })] }), false],
  ["replaced: never lifts a red checks", replacedPr({ checkRuns: [checkRun("checks", { id: LOOSEN_ID, conclusion: "failure" }), checkRun("loosen")] }), false],
  ["replaced: never lifts the review", replacedPr({ comments: [{ author_association: "OWNER", body: replacedAnswer(replacedMarker(P, [L1, L2])) }] }), false],
  // The PR's own ci.yml runs on `pull_request` and could print a fake report, so a PR that touches .github/ never qualifies.
  ["replaced: the PR adds lines to ci.yml", replacedPr({ files: [file("src/main.tsx"), file(P), reg(".github/workflows/ci.yml")] }), false],
  ["replaced: owner-merge on a PR that renames a file out of .github/", ownerPr({ files: [file(P), { ...file("docs/notes.md", "renamed"), previous_filename: ".github/workflows/x.yml" }], checkRuns: [checkRun("checks"), redLoosen()],
    comments: [{ author_association: "OWNER", body: footer() }, { author_association: "OWNER", body: `${answer("owner-merge", SHA)}\n${replacedMarker(P, [L1, L2])}` }],
    loosenLog: loosenLog([[P, L1], [P, L2]]) }), false],
  ["replaced: owner-merge on a PR that touches .github/", ownerPr({ files: [file(P), file(".github/workflows/auto-merge.yml")], checkRuns: [checkRun("checks"), redLoosen()],
    comments: [{ author_association: "OWNER", body: footer() }, { author_association: "OWNER", body: `${answer("owner-merge", SHA)}\n${replacedMarker(P, [L1, L2])}` }],
    loosenLog: loosenLog([[P, L1], [P, L2]]) }), false],
  // A forged block printed ahead of the real one: two run lines and two summaries.
  ["replaced: a fake report block ahead of the real one", replacedPr({ loosenLog: { id: LOOSEN_ID, text: [loosenLog([[P, L1], [P, L2]]).text, loosenLog([[Q, L3]]).text].join("\n") } }), false],
  ["replaced: a second summary after the real one", replacedPr({ loosenLog: loosenLog([[P, L1], [P, L2]], { after: [`1 proof(s) loosened, or owner-only file(s) changed, against ${"c".repeat(12)}. Restore the checks.`] }) }), false],
  ["replaced: a second run line after the real block", replacedPr({ loosenLog: loosenLog([[P, L1], [P, L2]], { after: [BASE_RUN] }) }), false],
  ["replaced: never lifts a governance file", replacedPr({ files: [file("src/main.tsx"), file(P), file("scripts/size-prove.mjs")] }), false],
  // #3306, owner decision 2026-12-27: two desk OKs instead of the owner's. These pass.
  ["desk: a reviewer and Fable both name every reported line", deskPr(), true],
  ["desk: two proofs, one marker each from both", deskPr({ comments: [said(deskReview([deskMarker("review", P, [L1]), deskMarker("review", Q, [L3])])), said(fableSays(deskMarker("fable", P, [L1]), deskMarker("fable", Q, [L3])))], loosenLog: loosenLog([[P, L1], [Q, L3]]) }), true],
  ["desk: CRLF comments and a CRLF log", deskPr({ comments: [said(deskReview().replaceAll("\n", "\r\n")), said(fableYes.replaceAll("\n", "\r\n"))], loosenLog: loosenLog([[P, L1], [P, L2]], { eol: "\r\n" }) }), true],
  ["desk: an owner answer for an older head beside both desk OKs", deskPr({ comments: [said(replacedAnswer(replacedMarker(P, [L1, L2], OTHER))), said(deskReview()), said(fableYes)] }), true],
  ["desk: an owner answer that names one line beside both desk OKs", deskPr({ comments: [said(replacedAnswer(replacedMarker(P, [L1]))), said(deskReview()), said(fableYes)] }), true],
  ["desk: a quoted marker in a fence beside the real ones", deskPr({ comments: [said(deskReview([fenced(deskMarker("review", Q, [L3])), deskMarker("review", P, [L1, L2])])), said(`${fableYes}\n${fenced(deskMarker("fable", Q, [L3]))}`)] }), true],
  ["desk: an older Fable decision for another head, then one for this head", deskPr({ comments: [said(deskReview()), said(fableSays(deskMarker("fable", P, [L1, L2], OTHER))), said(fableYes)] }), true],
  // These refuse: an OK is missing, weaker, stale, misplaced or from the wrong account.
  ["desk: the reviewer's markers with no Fable decision", deskPr({ comments: [said(deskReview())] }), false],
  ["desk: a Fable decision with no markers in the review", deskPr({ comments: [said(footer()), said(fableYes)] }), false],
  ["desk: neither marker, only a clean review (an unrecorded replacement)", deskPr({ comments: [said(footer())] }), false],
  ["desk: the reviewer leaves one line out", deskPr({ comments: [said(deskReview([deskMarker("review", P, [L1])])), said(fableYes)] }), false],
  ["desk: Fable leaves one line out", deskPr({ comments: [said(deskReview()), said(fableSays(deskMarker("fable", P, [L1])))] }), false],
  ["desk: each names a different half", deskPr({ comments: [said(deskReview([deskMarker("review", P, [L1])])), said(fableSays(deskMarker("fable", P, [L2])))] }), false],
  ["desk: a line reported twice, named once by Fable", deskPr({ comments: [said(deskReview([deskMarker("review", P, [L1, L1])])), said(fableSays(deskMarker("fable", P, [L1])))], loosenLog: loosenLog([[P, L1], [P, L1]]) }), false],
  ["desk: the reviewer's markers are for another head", deskPr({ comments: [said(deskReview([deskMarker("review", P, [L1, L2], OTHER)])), said(fableYes)] }), false],
  ["desk: Fable's markers are for another head", deskPr({ comments: [said(deskReview()), said(fableSays(deskMarker("fable", P, [L1, L2], OTHER)))] }), false],
  ["desk: a Fable no that quotes the markers in a code fence", deskPr({ comments: [said(deskReview()), said(`Fable decision (replaced test lines): NO\nThe proposed record was:\n${fenced(deskMarker("fable", P, [L1, L2]))}`)] }), false],
  ["desk: a Fable no that carries the markers", deskPr({ comments: [said(deskReview()), said(fableYes.replace("): yes\n", "): no\n"))] }), false],
  ["desk: a Fable yes, then a newer no with no marker", deskPr({ comments: [said(deskReview()), said(fableYes), said("Fable decision (replaced test lines): NO\nThe second line is weaker at 568x320.")] }), false],
  ["desk: a Fable yes with more words on its first line", deskPr({ comments: [said(deskReview()), said(fableYes.replace("): yes\n", "): yes, but not the second line\n"))] }), false],
  ["desk: a Fable yes whose markers are all in a code fence", deskPr({ comments: [said(deskReview()), said(fableSays(fenced(deskMarker("fable", P, [L1, L2]))))] }), false],
  ["desk: a Fable yes whose markers follow a fence that never closes", deskPr({ comments: [said(deskReview()), said(fableSays("~~~", deskMarker("fable", P, [L1, L2])))] }), false],
  ["desk: a clean review that quotes the markers in a code fence", deskPr({ comments: [said(deskReview([fenced(deskMarker("review", P, [L1, L2]))])), said(fableYes)] }), false],
  ["desk: a newer Fable decision names another head", deskPr({ comments: [said(deskReview()), said(fableYes), said(fableSays(deskMarker("fable", P, [L1, L2], OTHER)))] }), false],
  ["desk: Fable names another proof", deskPr({ comments: [said(deskReview()), said(fableSays(deskMarker("fable", Q, [L1, L2])))] }), false],
  ["desk: the Fable decision from an outsider", deskPr({ comments: [said(deskReview()), said(fableYes, "NONE")] }), false],
  ["desk: the Fable decision from a past contributor", deskPr({ comments: [said(deskReview()), said(fableYes, "CONTRIBUTOR")] }), false],
  ["desk: the review from an outsider", deskPr({ comments: [said(footer()), said(deskReview(), "NONE"), said(fableYes)] }), false],
  ["desk: the Fable decision came before the review", deskPr({ comments: [said(fableYes), said(deskReview())] }), false],
  ["desk: a newer review with findings after both OKs", deskPr({ comments: [said(deskReview()), said(fableYes), said(footer("Opus 5.5", "Sonnet 5.5", SHA, false))] }), false],
  ["desk: a newer clean review without the markers", deskPr({ comments: [said(deskReview()), said(fableYes), said(footer())] }), false],
  ["desk: a newer bare clean marker after the review", deskPr({ comments: [said(deskReview()), said(`<!-- review-desk: clean ${SHA} -->`), said(fableYes)] }), false],
  ["desk: the reviewer is the builder's model", deskPr({ comments: [said(deskReview(undefined, "Claude Sonnet 5.5", "sonnet-5.5")), said(fableYes)] }), false],
  ["desk: the review is not clean", deskPr({ comments: [said(deskReview(undefined, "Opus 5.5", "Sonnet 5.5", SHA, false)), said(fableYes)] }), false],
  ["desk: the review is for another head", deskPr({ comments: [said(deskReview(undefined, "Opus 5.5", "Sonnet 5.5", OTHER)), said(fableYes)] }), false],
  ["desk: Fable's markers inside the review comment", deskPr({ comments: [said(deskReview([deskMarker("review", P, [L1, L2]), deskMarker("fable", P, [L1, L2])]))] }), false],
  ["desk: one comment that is both the decision and the review", deskPr({ comments: [said(`${fableYes}\n${deskReview()}`)] }), false],
  ["desk: the reviewer's markers inside the Fable decision", deskPr({ comments: [said(footer()), said(fableSays(deskMarker("review", P, [L1, L2]), deskMarker("fable", P, [L1, L2])))] }), false],
  ["desk: Fable's markers in a comment that only mentions a decision", deskPr({ comments: [said(deskReview()), said(`Waiting for a Fable decision (replaced test lines).\n${deskMarker("fable", P, [L1, L2])}`)] }), false],
  ["desk: Fable's markers in an owner answer", deskPr({ comments: [said(deskReview()), said(replacedAnswer(deskMarker("fable", P, [L1, L2])))] }), false],
  ["desk: Fable's marker inside a line of text", deskPr({ comments: [said(deskReview()), said(fableSays(`See ${deskMarker("fable", P, [L1, L2])}`))] }), false],
  ["desk: the reviewer's marker inside a line of text", deskPr({ comments: [said(deskReview([`See ${deskMarker("review", P, [L1, L2])}`])), said(fableYes)] }), false],
  ["desk: Fable's marker is not JSON", deskPr({ comments: [said(deskReview()), said(fableYes.replace('{"head"', "{head"))] }), false],
  ["desk: a lower check count as well", deskPr({ loosenLog: loosenLog([[P, L1], [P, L2]], { before: [`FAIL ${P}: check count fell from 9 to 8`] }) }), false],
  ["desk: a deleted proof as well", deskPr({ loosenLog: loosenLog([[P, L1], [P, L2]], { before: [`FAIL ${Q}: deleted, and docs/retired-proofs.json on the base does not list it`] }) }), false],
  ["desk: no log read", deskPr({ loosenLog: undefined }), false],
  ["desk: the PR's own loosen-prove copy ran", deskPr({ loosenLog: loosenLog([[P, L1], [P, L2]], { after: [PR_RUN] }) }), false],
  ["desk: the PR adds lines to ci.yml", deskPr({ files: [file("src/main.tsx"), file(P), reg(".github/workflows/ci.yml")] }), false],
  ["desk: never lifts a red checks", deskPr({ checkRuns: [checkRun("checks", { id: LOOSEN_ID, conclusion: "failure" }), checkRun("loosen")] }), false],
  ["desk: never lifts a governance file", deskPr({ files: [file("src/main.tsx"), file(P), file("scripts/size-prove.mjs")] }), false],
  ["desk: never lifts needs-owner", deskPr({ pr: { labels: [{ name: "needs-owner" }] } }), false],
  ["desk: loosen still running", deskPr({ checkRuns: [checkRun("checks"), redLoosen({ status: "in_progress", conclusion: null })] }), false],
);

function run(mod) {
  return CASES.map(([label, input, want]) => ({ label, want, got: mod.decide(input) }));
}

for (const { label, want, got } of run(real)) {
  assert.equal(got.merge, want, `${label}: ${got.reason}`);
  console.log(`ok   ${label}: ${got.merge ? "merge" : "no merge"}, ${got.reason}`);
}
assert.equal(real.MAX_CHANGED_LINES, 400);
// deskReplaced() checks the review by itself too, so it holds even where decide() reads no footer (a docs-only PR).
assert.equal(real.deskReplaced([said(deskReview()), said(fableYes)], SHA)?.length, 2, "both desk OKs are read");
for (const [label, foot] of [
  ["the builder's own model", ["Claude Sonnet 5.5", "sonnet-5.5"]],
  ["findings", ["Opus 5.5", "Sonnet 5.5", SHA, false]],
  ["another head", ["Opus 5.5", "Sonnet 5.5", OTHER]],
  ["no builder named", ["Opus 5.5", " "]],
]) assert.equal(real.deskReplaced([said(deskReview(undefined, ...foot)), said(fableYes)], SHA), null, `deskReplaced refuses a review with ${label}`);
assert.equal(real.deskReplaced([said(`Review clean.\n<!-- review-desk: clean ${SHA} -->\n${deskMarker("review", P, [L1, L2])}`), said(fableYes)], SHA), null, "deskReplaced refuses a review with no footer");
console.log("ok   deskReplaced refuses a same-model, unclean, stale or footerless review by itself");
for (const p of EXCLUDED) assert.ok(real.pathRefusal(p), `${JSON.stringify(p)} is refused`);
for (const p of ["docs/x.md", "docs/design/chat-c/README.md", "docs/design/a.html", "docs/research/b.json"]) assert.equal(real.pathRefusal(p), null, p);

// Mutation check: break one rule at a time in a copy of the script. The cases above must catch every break.
const source = readFileSync(new URL("./auto-merge-eligible.mjs", import.meta.url), "utf8");
const MUTANTS = [
  ["a skipped run blocks the PR", ' && r.conclusion !== "skipped");', ");"],
  ["a skipped run alone counts as green", 'r.app?.id === ACTIONS_APP_ID && r.conclusion !== "skipped");\n    if (!runs.length)', 'r.app?.id === ACTIONS_APP_ID && r.conclusion !== "skipped");\n    if (false)'],
  ["owner-merge ignored", "if (why && !(ownerMerge && LIFTABLE.test(why))) return no(", "if (why) return no("],
  ["owner-merge lifts unsafe paths too", "!(ownerMerge && LIFTABLE.test(why))", "!ownerMerge"],
  ["owner-merge marker head not compared", "ownerMergeHead(comments) === sha", "ownerMergeHead(comments) !== null"],
  ["owner-merge marker not needed", 'labels.includes("owner-merge") && ownerMergeHead(comments) === sha', 'labels.includes("owner-merge")'],
  ["owner-merge label not needed", 'labels.includes("owner-merge") && ownerMergeHead(comments) === sha', "ownerMergeHead(comments) === sha"],
  ["owner-merge marker from anyone", "if (!TRUSTED.includes(c.author_association)) continue;\n    const found", "const found"],
  ["an older yes stands in for the newest", "(comments ?? []).toReversed()", "(comments ?? [])"],
  ["owner-ok lifts the governance refusal", 'labels.includes("owner-merge")', 'labels.includes("owner-ok")'],
  ["excludes ignored", "if (refusal) return no(", "if (false) return no("],
  ["allow list not enforced",'if (!ALLOW.some((p) => path.startsWith(p))) return "outside docs/";', 'if (ALLOW.some((p) => path.startsWith(p))) return null;'],
  ["governance names matched case-sensitively", "lower === p.toLowerCase()", "path === p"],
  ["names matched only at the root", "name === n.toLowerCase()", "lower === n.toLowerCase()"],
  ["renames and deletes allowed", 'const STATUSES = ["added", "modified"];', 'const STATUSES = ["added", "modified", "removed", "renamed"];'],
  ["size limit off by one", "if (lines >= MAX_CHANGED_LINES)", "if (lines > MAX_CHANGED_LINES)"],
  ["marker SHA not compared", "m[1] === sha", "SHA.test(m[1])"],
  ["marker author not checked", ".filter((c) => TRUSTED.includes(c.author_association))", ""],
  ["head re-read ignored", "if (headAfter !== sha)", "if (false)"],
  ["checks run SHA not compared", "r.head_sha !== sha || ", ""],
  ["checks app not checked", " && r.app?.id === ACTIONS_APP_ID", ""],
  // One required run at a time, so each name has a case of its own.
  ...["checks", "loosen"].flatMap((only) => [
    [`${only}: any app counts`, "r.app?.id === ACTIONS_APP_ID", `(name === "${only}" || r.app?.id === ACTIONS_APP_ID)`],
    [`${only}: SHA not compared`, "runs.some((r) => r.head_sha !== sha || ", `runs.some((r) => (name !== "${only}" && r.head_sha !== sha) || `],
    [`${only}: a run still going counts as green`, "if (runs.some((r) => ", `if (runs.filter((r) => name !== "${only}" || r.status === "completed").some((r) => `],
    [`${only}: a red run counts as green`, 'r.conclusion !== "success")) {', `(r.conclusion !== "success" && !(name === "${only}" && r.conclusion === "failure")))) {`],
  ]),
  ["truncated files list allowed", "if (files.length !== pr.changed_files)", "if (false)"],
  ["code switch ignored", "const asCode = code === true && !docsOnly;", "const asCode = !docsOnly;"],
  ["code excludes ignored", "if (why && !(ownerMerge && LIFTABLE.test(why))) return no(", "if (false) return no("],
  ["ci.yml exception widened", "!CODE_ALLOW_EXACT.includes(path)", "!CODE_ALLOW_EXACT.includes(lower)"],
  ["footer not required", 'if (!footer) return no("no complete review footer");', "if (!footer) return { merge: true, sha };"],
  ["footer head not compared", "if (footer.head !== sha)", "if (false)"],
  ["findings merge", "if (!footer.clean)", "if (false)"],
  ["model names compared raw", "return { reviewer: model(m[1]), builder: model(m[2]), head,", "return { reviewer: m[1].trim().toLowerCase(), builder: m[2].trim().toLowerCase(), head,"],
  ["an older review stands in for a broken newer one", "if (!m) return null;", "if (!m) continue;"],
  ["empty model names allowed", "if (!footer.reviewer || !footer.builder)", "if (false)"],
  ["a review asking for the owner ignored", "if (ownerAsked(comments) && !labels.includes(\"owner-ok\"))", "if (false)"],
  ["owner-ok not needed after a review asks", "ownerAsked(comments) && !labels.includes(\"owner-ok\")", "ownerAsked(comments) && false"],
  ["an outsider can hold a PR", "find((c) => TRUSTED.includes(c.author_association) && ", "find((c) => "],
  ["any review that ever asked holds the PR", "].reverse().find((c) => TRUSTED.includes(c.author_association) && String(c.body ?? \"\").includes(\"<!-- review-desk -->\"));", "].reverse().filter((c) => TRUSTED.includes(c.author_association) && String(c.body ?? \"\").includes(\"<!-- review-desk -->\")).find((c) => OWNER_ASK.test(c.body));"],
  ["a bare marker counts as the newest review", "String(c.body ?? \"\").includes(\"<!-- review-desk -->\"));\n  if (!newest) return false;", "/<!--\\s*review-desk/.test(String(c.body ?? \"\")));\n  if (!newest) return false;"],
  ["hidden comments read as an ask", 'String(newest.body).replace(/<!--[\\s\\S]*?-->/g, "").replace(', 'String(newest.body).replace('],
  ["lines that decline an ask still hold", "!DECLINES.test(line) && ", ""],
  ["any no or not on a line drops the ask", "const DECLINES = /\\b(?:no|not)\\b[^\\n.]{0,40}\\b(?:needed|required|necessary)\\b|\\balready\\b/i;", "const DECLINES = /\\b(?:no|not|none|without|already)\\b/i;"],
  ["the waiting-on wording dropped", "|(?:waiting|pending|needs?)[^\\n.]{0,60}(?:Jarrod|owner)", ""],
  ["same-model review allowed", "if (footer.reviewer === footer.builder)", "if (false)"],
  ["footer author not checked", "!TRUSTED.includes(c.author_association) || ", ""],
  ["needs-owner ignored", 'labels.includes("needs-owner") && !labels.includes("owner-ok")', "false"],
  ["owner-ok not needed", ' && !labels.includes("owner-ok")', " && false"],
  // #1860, one or more for each item.
  ["1: a conflicted PR merges", "if (pr.mergeable !== true)", "if (pr.mergeable === false)"],
  ["2: an older docs review stands in for the newest", ".findLast((c) => REVIEW.test(", ".find((c) => REVIEW.test("],
  ["2: a findings review is not read as a review", "const REVIEW = /<!--\\s*review-desk(?:\\s*-->|:\\s*clean\\b)/;", "const REVIEW = /<!--\\s*review-desk:\\s*clean\\b/;"],
  ["2: any clean marker for the head counts, as before", "const marked = [...String(latest?.body ?? \"\").matchAll(MARKER)]", "const marked = (comments ?? []).filter((c) => TRUSTED.includes(c.author_association)).flatMap((c) => [...String(c.body ?? \"\").matchAll(MARKER)])"],
  ["3: loosen not required", 'const REQUIRED_RUNS = ["checks", "loosen"];', 'const REQUIRED_RUNS = ["checks"];'],
  ["4: the proof guards and size ceilings merge without the owner", "|loosen-prove\\.mjs|registered-prove\\.mjs|size-prove\\.mjs)$/;", ")$/;"],
  ["4: size-prove merges without the owner", "|size-prove\\.mjs)$/;", ")$/;"],
  ["4: removed lines in ci.yml pass", ' && !/^-/m.test(f.patch)', ""],
  ["4: a missing patch passes", 'typeof f.patch === "string" && ', ""],
  ["4: a deletion count passes", "f.deletions === 0 && ", ""],
  ["4: a renamed registration file passes", 'f?.status === "modified" && ', ""],
  ["4: registration files not checked", "if (paths.some((p) => ADD_ONLY.includes(p)) && !addsOnly)", "if (false)"],
  ["4: owner-merge cannot lift a registration change", "|merge machinery|removed or changed lines in a registration file)$/;", "|merge machinery)$/;"],
  // Added lines must register a proof.
  ["adds: not checked", "&& !registersOnly(f, paths.includes(ADD_ONLY[1])))", "&& false)"],
  ["adds: owner-merge cannot lift it", "|an added line that does not register a proof|", "|"],
  ["adds: main's names not compared", "names.has(name) || ", ""],
  ["adds: main's names not needed", "!f.mainScripts || ", ""],
  ["adds: a name added twice", "        names.add(name);\n", ""],
  ["adds: pre and post names not compared", ' || names.has(name.replace(/^(?:pre|post)/, ""))', ""],
  ["adds: any script line", "if (!f.mainScripts || !name || ", "if (!name) continue;\n        if (!f.mainScripts || "],
  ["adds: the line before not needed", "before === null || ", ""],
  ["adds: an open-ended line before", " || OPEN_ENDED.test(before)) return false;", ") return false;"],
  ["adds: a shifted step not compared", "STEP_RUN.test(added[0]) && added.at(-1) === before", "STEP_RUN.test(added[0])"],
  ["adds: a shifted step not read", "STEP_RUN.test(added[0]) && added.at(-1) === before", "false"],
  ["adds: an `if:` with no run line", 'STEP_IF.test(added[k]) && STEP_RUN.test(added[k + 1] ?? "")', "STEP_IF.test(added[k])"],
  ["adds: any condition", "STEP_IF.test(added[k]) && ", ""],
  ["adds: any other ci.yml line", "else if (!STEP_ONE_LINE.test(added[k])) return false;", ""],
  ["adds: the line after a step not read", "if (step && !", "if (false && !"],
  ["adds: anything before a step's npm run", "(?:timeout -k 10 [1-9]\\\\d{1,3} )?npm", ".*npm"],
  ["adds: a side-lane line at any indent", "^ {12}run_named", "^ +run_named"],
  ["adds: a side-lane line below anything", 'if (!LANE_LINE.test(above ?? "")) return false;', ""],
  ["adds: a side-lane line below any comment", "findLast((l) => !LANE_COMMENT.test(l))", "findLast((l) => !COMMENT_LINE.test(l))"],
  ["adds: a side-lane line below its own comment", 'if (!LANE_LINE.test(above ?? "")) return false;', 'if (!LANE_LINE.test(above ?? "") && !LANE_COMMENT.test(k ? added[k - 1] : before)) return false;'],
  ["adds: expressions allowed", "(?!.*\\$\\{\\{)", ""],
  ["adds: any character allowed", "[ -~]*$/;", "[^]*$/;"],
  ["adds: a comment ends a step", ".find((l) => !COMMENT_LINE.test(l))", "[0]"],
  ["adds: only the first hunk read", "    i = end;\n  }\n  return true;", "    return true;\n  }\n  return true;"],
  ["5: a marker counts in any trusted comment", 'String(c.body ?? "").startsWith(OWNER_ANSWER) ? ', "true ? "],
  ["5: the first of two markers counts", "return found[found.length - 1][1].toLowerCase();", "return found[0][1].toLowerCase();"],
  ["5: upper-case hex not read", "const OWNER_MERGE = /<!-- owner-merge: ([0-9a-f]{40}) -->/gi;", "const OWNER_MERGE = /<!-- owner-merge: ([0-9a-f]{40}) -->/g;"],
  ["6: owner-ok not pinned to a head", '.filter((n) => n !== "owner-ok" || okPinned)', ""],
  ["6: owner-ok pinned to any head", "const okPinned = ownerOkHead(comments) === sha;", "const okPinned = ownerOkHead(comments) !== null;"],
  // #1914, owner-replaced.
  ["replaced: marker head not compared", 'm.head.toLowerCase() === sha && ', ""],
  ["replaced: marker from anyone", '!TRUSTED.includes(c.author_association) || !body.startsWith(OWNER_ANSWER)', "!body.startsWith(OWNER_ANSWER)"],
  ["replaced: marker in any trusted comment", '!TRUSTED.includes(c.author_association) || !body.startsWith(OWNER_ANSWER)', "!TRUSTED.includes(c.author_association)"],
  ["replaced: marker anywhere in a line", "const OWNER_REPLACED = /^<!-- owner-replaced: (.*) -->\\r?$/gm;", "const OWNER_REPLACED = /<!-- owner-replaced: (.*) -->/g;"],
  ["replaced: an older answer stands in for the newest", "for (const c of (comments ?? []).toReversed()) {\n    const body", "for (const c of (comments ?? [])) {\n    const body"],
  ["replaced: any marker file covers", "markers.length ? uncoveredLines(reported, markers)", "markers.length ? uncoveredLines(reported.map((r) => ({ ...r, file: markers[0].file })), markers)"],
  ["replaced: one uncovered line allowed", "if (!uncovered || uncovered.length)", "if (!uncovered)"],
  ["replaced: a line named once covers two reports", "    if (n) left.set(`${file}\\n${line}`, n - 1);\n", ""],
  ["replaced: the PR's own copy's log accepted", "lines.includes(PR_RUN) || ", ""],
  ["replaced: a PR's own ci.yml may write the log", 'const red = !ownCi && name === "loosen"', 'const red = name === "loosen"'],
  ["replaced: renames out of .github/ not seen", "[f.filename, f.previous_filename].some((p) => String(p", "[f.filename].some((p) => String(p"],
  ["replaced: two run lines accepted", "lines.filter((l) => BASE_RUN.test(l)).length !== 1 || ", ""],
  ["replaced: two summaries accepted", " || lines.filter((l) => LOOSE_SUM.test(l)).length !== 1", ""],
  ["replaced: other reasons skipped", "const sum = lines[i].match(LOOSE_SUM);\n    if (!sum || ", "const sum = lines[i].match(LOOSE_SUM);\n    if (!sum) continue;\n    if ("],
  ["replaced: proof count not compared", " || Number(sum[1]) !== new Set(out.map((r) => r.file)).size", ""],
  ["replaced: retire hint not checked", '!lines[i + 1]?.startsWith("To retire a proof") || ', ""],
  ["replaced: exit line not checked", ' || lines[i + 2] !== "##[error]Process completed with exit code 1."', ""],
  ["replaced: log job id not compared", "&& loosenLog.id === r.id ?", "?"],
  ["replaced: a run with no id accepted", "Number.isInteger(r.id) && ", ""],
  ["replaced: lifts any red run", 'const red = !ownCi && name === "loosen" && ', "const red = !ownCi && "],
  ["replaced: any loosen state counts", 'r.status === "completed" && r.conclusion === "failure"', "true"],
  ["replaced: one of several runs counts", "runs.length === 1 && ", ""],
  ["replaced: run head not compared", "runs.length === 1 && r.head_sha === sha && ", "runs.length === 1 && "],
  // #3306, owner decision 2026-12-27, the two desk OKs.
  ["desk: the review's markers alone are enough", "return review.length && fable.length ? [review, fable] : null;", "return review.length ? [review, review] : null;"],
  ["desk: Fable's markers alone are enough", "return review.length && fable.length ? [review, fable] : null;", "return fable.length ? [fable, fable] : null;"],
  ["desk: only the first list has to cover", "desks.map((m) => uncoveredLines(reported, m)).find((u) => u.length)", "desks.slice(0, 1).map((m) => uncoveredLines(reported, m)).find((u) => u.length)"],
  ["desk: only the second list has to cover", "desks.map((m) => uncoveredLines(reported, m)).find((u) => u.length)", "desks.slice(1).map((m) => uncoveredLines(reported, m)).find((u) => u.length)"],
  ["desk: a partial owner answer outweighs both desk OKs", "desks.map((m) => uncoveredLines(reported, m)).find((u) => u.length) : uncovered;", "desks.map((m) => uncoveredLines(reported, m)).find((u) => u.length) ?? uncovered : uncovered;"],
  ["desk: any Fable decision counts as a yes", '!== FABLE_YES) return null;', '=== "") return null;'],
  ["desk: a first line that only starts with yes", '.split("\\n")[0].replace(/\\r$/, "") !== FABLE_YES)', '.startsWith(FABLE_YES) === false)'],
  ["desk: an older yes outlives a newer decision with no marker", "const said = list.findLastIndex((c) => trusted(c) && String(c.body ?? \"\").startsWith(FABLE_DECISION));", "const said = list.findLastIndex((c) => trusted(c) && String(c.body ?? \"\").startsWith(FABLE_DECISION) && String(c.body).match(FABLE_REPLACED));"],
  ["desk: markers in a code fence count", "return [...unfenced(body).matchAll(pattern)]", "return [...body.matchAll(pattern)]"],
  ["desk: a fence that never closes ends at once", "if (edge) fence = !fence;\n    return !fence && !edge;", "return !edge;"],
  ["desk: an uncovered line allowed", "if (!desks || missed?.length)", "if (!desks)"],
  ["desk: desk marker head not compared", 'm.head.toLowerCase() === sha && typeof m.file === "string"\n      && Array', 'typeof m.file === "string"\n      && Array'],
  ["desk: a Fable decision from anyone", "trusted(c) && String(c.body ?? \"\").startsWith(FABLE_DECISION)", "String(c.body ?? \"\").startsWith(FABLE_DECISION)"],
  ["desk: an older Fable decision stands in for the newest", "const said = list.findLastIndex((c) => trusted(c) && String(c.body ?? \"\").startsWith(FABLE_DECISION));", "const said = list.findIndex((c, i) => i > at && trusted(c) && String(c.body ?? \"\").startsWith(FABLE_DECISION));"],
  ["desk: the decision may come before the review", "if (said <= at) return null;", "if (said < 0) return null;"],
  ["desk: one comment may be both", "if (said <= at) return null;", "if (said < at) return null;"],
  ["desk: Fable's marker anywhere in a line", "const FABLE_REPLACED = /^<!-- fable-replaced: (.*) -->\\r?$/gm;", "const FABLE_REPLACED = /<!-- fable-replaced: (.*) -->/g;"],
  ["desk: the review's marker anywhere in a line", "const REVIEW_REPLACED = /^<!-- review-replaced: (.*) -->\\r?$/gm;", "const REVIEW_REPLACED = /<!-- review-replaced: (.*) -->/g;"],
  ["desk: an older review's markers stand in", "const at = list.findLastIndex((c) => trusted(c) && REVIEW.test(String(c.body ?? \"\")));", "const at = list.findLastIndex((c) => trusted(c) && String(c.body ?? \"\").match(REVIEW_REPLACED));"],
  ["desk: a review from anyone", "const at = list.findLastIndex((c) => trusted(c) && REVIEW.test(", "const at = list.findLastIndex((c) => REVIEW.test("],
  ["desk: lifts a PR that changes .github/", 'const red = !ownCi && name === "loosen"', 'const red = name === "loosen"'],
  ["6: owner-ok read from the owner-merge marker", "export const ownerOkHead = (comments) => ownerHead(comments, OWNER_OK);", "export const ownerOkHead = (comments) => ownerHead(comments, OWNER_MERGE);"],
];
// withMainScripts reads main's package.json only for a PR that changes it, and an error or a bad answer stops the check.
const answerOf = (value) => async () => ({ content: Buffer.from(value).toString("base64").replace(/(.{60})/g, "$1\n") });
const unread = async () => { throw new Error("502"); };
assert.deepEqual((await real.withMainScripts([reg("package.json")], answerOf('{"scripts":{"b-prove":"node scripts/b-prove.mjs"}}')))[0].mainScripts, ["b-prove"]);
assert.deepEqual(await real.withMainScripts([reg(CI)], unread), [reg(CI)], "main is not read when package.json is unchanged");
await assert.rejects(real.withMainScripts([reg("package.json")], unread), /502/, "a failed read stops the check");
await assert.rejects(real.withMainScripts([reg("package.json")], answerOf("{}")), "a package.json with no scripts stops the check");
assert.ok(source.includes("await withMainScripts(await all(`/pulls/${number}/files`), () => get(`/contents/package.json?ref=${encodeURIComponent(pr.base.ref)}`))"), "main's names come from the PR's base branch");
console.log("ok   main's script names: read from the base branch only when needed, and an error stops the check");

const dir = mkdtempSync(join(tmpdir(), "auto-merge-mutants-"));
try {
  for (const [name, from, to] of MUTANTS) {
    assert.ok(source.includes(from), `mutant "${name}" applies to the script`);
    const path = join(dir, `${name.replace(/\W+/g, "-")}.mjs`);
    writeFileSync(path, source.replace(from, to));
    const caught = run(await import(pathToFileURL(path).href)).filter(({ want, got }) => got.merge !== want);
    assert.ok(caught.length, `mutant "${name}" survived every case`);
    console.log(`ok   mutant caught: ${name} (${caught.length} cases, e.g. ${caught[0].label})`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// The workflow never runs PR code, sits behind the kill switch, and pins the merge to the checked SHA.
const workflow = readFileSync(new URL("../.github/workflows/auto-merge.yml", import.meta.url), "utf8");
assert.match(workflow, /^ {2}pull_request_target:$/m);
assert.match(workflow, /workflows: \[CI\]/);
assert.match(workflow, /vars\.AUTO_MERGE == 'on' &&/, "kill switch gates the job");
assert.equal((workflow.match(/uses: actions\/checkout/g) || []).length, 1, "one checkout");
assert.match(workflow, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
assert.match(workflow, /persist-credentials: false/);
assert.match(workflow, /sparse-checkout: \|\n\s+scripts\/auto-merge-eligible\.mjs\n\s+sparse-checkout-cone-mode: false/);
assert.equal(/head_(branch|repository|ref)|pull_request\.head|refs\/pull|merge_commit_sha/.test(workflow), false, "no PR head ref anywhere");
assert.equal(/\$\{\{[^}]*(comment\.body|pull_request\.title|pull_request\.body|head\.label)[^}]*\}\}/.test(workflow.replace(/contains\(github\.event\.comment\.body, '[^']*'\)/g, "")), false, "no PR text in an expression");
assert.match(workflow, /gh pr merge "\$NUM" --repo "\$REPO" --squash --match-head-commit "\$SHA"/);
assert.match(workflow, /if: steps\.decide\.outputs\.merge == 'true'/);
assert.match(workflow, /contains\(github\.event\.comment\.body, '<!-- owner-replaced:'\)/, "the owner's owner-replaced comment re-checks the PR (#1914)");
assert.match(workflow, /contains\(github\.event\.comment\.body, '<!-- fable-replaced:'\)/, "Fable's decision comment, the later of the two desk OKs, re-checks the PR");
assert.match(workflow, /if out=\$\(gh pr merge "\$NUM" --repo "\$REPO" --squash --match-head-commit "\$SHA" 2>&1\); then\n.*labels\[\]=auto-merged'\n[\s\S]*?\n\s+exit 0\n\s+fi\n[\s\S]*?grep -qE 'refusing to allow a GitHub App to create or update workflow\|without \.workflows\. permission'[\s\S]*?labels\[\]=merge-by-chat'/, "a merge refused for the workflow-permission reason is handed to the dispatcher, never retried another way");
assert.equal((workflow.match(/secrets\./g) || []).length, 1, "the only secret is the optional merge token");
assert.equal((workflow.match(/gh pr merge/g) || []).length, 1, "one merge command, pinned to the checked SHA");
assert.ok(workflow.includes("AUTO_MERGE_CODE: ${{ vars.AUTO_MERGE_CODE != 'off' && 'on' || 'off' }}"), "the code phase has its own off switch");
for (const p of CODE_EXCLUDED) assert.ok(real.codeRefusal(p), `${JSON.stringify(p)} is refused in a code PR`);
for (const p of ["src/main.tsx", "package.json", ".github/workflows/ci.yml", "scripts/size-delta-prove.mjs", "docs/x.md"]) assert.equal(real.codeRefusal(p), null, p);
const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
assert.match(ci, /^name: CI$/m, "auto-merge listens for the workflow named CI");
assert.match(ci, /^ {2}checks:$/m, "the required job is still called checks");
assert.match(ci, /^on:\n(?: .*\n)*? {2}workflow_dispatch:\n/m, "auto-merge can start CI on main after a workflow-token merge");

// #1860 items 8 to 12 and the reset job: rules on the workflow's text. Each mutant breaks one, and the rules must catch it.
function workflowRules(text) {
  const reset = text.match(/^ {2}reset:\n[\s\S]*?(?=^ {2}merge:\n)/m)?.[0] ?? "";
  const merge = text.match(/^ {2}merge:\n[\s\S]*$/m)?.[0] ?? "";
  assert.ok(reset && merge, "the reset and merge jobs");
  assert.match(text, /^ {4}types: \[synchronize, /m, "a push to the PR starts the workflow");
  assert.match(reset, /^ {4}if: github\.event_name == 'pull_request_target' && github\.event\.action == 'synchronize'$/m, "reset runs on every push");
  // 8: nothing can cancel reset, and merge runs only after a reset that finished or was not needed.
  assert.equal(/^concurrency:/m.test(text), false, "no workflow-level concurrency group");
  assert.equal(/concurrency:/.test(reset), false, "reset has no concurrency group");
  assert.match(merge, /^ {4}concurrency:\n {6}group: auto-merge-/m, "merge has its own concurrency group");
  assert.match(merge, /^ {4}needs: reset$/m);
  assert.ok(merge.includes("!cancelled() && (needs.reset.result == 'success' || needs.reset.result == 'skipped') && vars.AUTO_MERGE == 'on'"), "merge waits for a finished or skipped reset");
  // 9: reset drops all four head-bound labels, with its own narrow token.
  assert.match(reset, /for label in owner-merge merge-by-chat owner-ok signal:green; do/);
  assert.match(text, /^permissions: \{\}$/m, "no permissions at the workflow level");
  assert.match(reset, /^ {4}permissions:\n {6}issues: write\n {6}pull-requests: write\n {4}steps:/m, "reset may only change labels (pull-requests: write lets it read and remove PR labels)");
  assert.match(merge, /^ {4}permissions:\n {6}contents: write\n {6}pull-requests: write\n {6}issues: write\n {6}checks: read\n(?: {6}#.*\n)* {6}actions: write\n {4}runs-on:/m);
  // 10: merge-by-chat only for the workflow-permission refusal, at the head that was checked, with a marker.
  const at = (needle) => merge.indexOf(needle);
  const steps = ["grep -qE 'refusing to allow a GitHub App to create or update workflow|without .workflows. permission'", 'head=$(GH_TOKEN="$LABEL_TOKEN" gh api "repos/$REPO/pulls/$NUM" --jq .head.sha)', 'if [ "$head" != "$SHA" ]; then', "<!-- merge-by-chat: %s -->", "labels[]=merge-by-chat'"];
  for (const needle of steps) assert.ok(at(needle) > 0, `merge step has ${needle}`);
  for (let i = 1; i < steps.length; i++) assert.ok(at(steps[i - 1]) < at(steps[i]), `${steps[i - 1]} comes before ${steps[i]}`);
  assert.equal(merge.split("labels[]=merge-by-chat'").length, 2, "one place adds merge-by-chat");
  assert.match(merge, /if ! grep -qE [^\n]*<<<"\$out"; then\n[^\n]*\n\s+exit 0\n/, "any other refusal stops before the hand-over");
  assert.match(merge, /if \[ "\$head" != "\$SHA" \]; then\n[^\n]*\n\s+exit 0\n/, "a moved head stops before the hand-over");
  // The branch-policy wording is handed over only for a PR whose own file list has a workflow file. The block runs
  // before the refusal check, in this order, and the words it leaves in $out are ones that check accepts.
  const policy = merge.match(/\n +if grep -q 'base branch policy prohibits the merge' <<<"\$out"; then\n +files=\$\(GH_TOKEN="\$LABEL_TOKEN" gh api --paginate "repos\/\$REPO\/pulls\/\$NUM\/files" --jq '\.\[\]\.filename'\)\n +if grep -q '\^\\\.github\/workflows\/' <<<"\$files"; then\n +out='([^'\n]*)'\n +fi\n +fi\n +if ! grep -qE '([^'\n]*)' <<<"\$out"; then\n/);
  assert.ok(policy, "the branch-policy block sits right before the refusal check: wording, then the PR's files, then a workflow file");
  assert.match(policy[1], new RegExp(policy[2]), "the words the block leaves pass the refusal check");
  assert.match(merge, /printf '%s\\n' "\$out" \| sed 's\/::\/: :\/g'/, "GitHub's words never start a workflow command");
  // 11: any CI conclusion re-checks the PR.
  assert.equal(/workflow_run\.conclusion/.test(text), false, "no filter on the CI conclusion");
  assert.match(merge, /\(github\.event_name == 'workflow_run' &&\n\s+github\.event\.workflow_run\.event == 'pull_request' && github\.event\.workflow_run\.path == '\.github\/workflows\/ci\.yml'\)/);
  // 12: a workflow-token merge starts CI on the default branch.
  assert.match(merge, /if \[ "\$GH_TOKEN" = "\$LABEL_TOKEN" \]; then\n\s+GH_TOKEN="\$LABEL_TOKEN" gh workflow run ci\.yml --repo "\$REPO" --ref "\$DEFAULT_BRANCH"\n/);
  assert.match(merge, /DEFAULT_BRANCH: \$\{\{ github\.event\.repository\.default_branch \}\}/);
}
workflowRules(workflow);
const WORKFLOW_MUTANTS = [
  ["reset no longer runs on a push", "types: [synchronize, ready_for_review", "types: [ready_for_review"],
  ["reset job's condition dropped", "    if: github.event_name == 'pull_request_target' && github.event.action == 'synchronize'\n", ""],
  ["8: workflow-level concurrency again", "permissions: {}\n", "permissions: {}\nconcurrency:\n  group: auto-merge\n"],
  ["8: merge has no concurrency group", "    concurrency:\n      group: auto-merge-", "    x-concurrency:\n      group: auto-merge-"],
  ["8: merge runs after a timed-out reset", "(needs.reset.result == 'success' || needs.reset.result == 'skipped')", "needs.reset.result != 'failure'"],
  ["9: reset leaves owner-ok on", " owner-ok signal:green; do", " signal:green; do"],
  ["9: reset leaves signal:green on", " owner-ok signal:green; do", " owner-ok; do"],
  ["9: reset gets the workflow's wide token", "    permissions:\n      issues: write\n      pull-requests: write\n    steps:", "    steps:"],
  ["9: the workflow grants write to every job", "permissions: {}\n", "permissions:\n  contents: write\n"],
  ["10: every refusal is handed over", "if ! grep -qE", "if false && grep -qE"],
  ["10: a branch-policy refusal is handed over with no workflow file", `            if grep -q '^\\.github/workflows/' <<<"$files"; then\n`, "            if true; then\n"],
  ["10: the branch-policy wording is never handed over", "if grep -q 'base branch policy prohibits the merge'", "if false && grep -q 'base branch policy prohibits the merge'"],
  ["10: the branch-policy block does nothing", "              out='without `workflows` permission: GitHub worded it as a branch-policy refusal'\n", "              :\n"],
  ["10: the block's words fail the refusal check", "out='without `workflows` permission: GitHub", "out='no workflows right: GitHub"],
  ["10: the file list is read after it is used", `            files=$(GH_TOKEN="$LABEL_TOKEN" gh api --paginate "repos/$REPO/pulls/$NUM/files" --jq '.[].filename')\n            if grep -q '^\\.github/workflows/' <<<"$files"; then\n`, `            if grep -q '^\\.github/workflows/' <<<"$files"; then\n            files=$(GH_TOKEN="$LABEL_TOKEN" gh api --paginate "repos/$REPO/pulls/$NUM/files" --jq '.[].filename')\n`],
  ["10: a moved head is handed over", 'if [ "$head" != "$SHA" ]; then', 'if false; then'],
  ["10: no marker comment", "<!-- merge-by-chat: %s -->", "merge by chat"],
  ["10: GitHub's words printed raw", "printf '%s\\n' \"$out\" | sed 's/::/: :/g'", "printf '%s\\n' \"$out\""],
  ["11: only a green CI re-checks", "(github.event_name == 'workflow_run' &&\n", "(github.event_name == 'workflow_run' && github.event.workflow_run.conclusion == 'success' &&\n"],
  ["12: no CI run on main after the merge", '              GH_TOKEN="$LABEL_TOKEN" gh workflow run ci.yml --repo "$REPO" --ref "$DEFAULT_BRANCH"\n', ""],
];
for (const [name, from, to] of WORKFLOW_MUTANTS) {
  assert.ok(workflow.includes(from), `workflow mutant "${name}" applies`);
  assert.throws(() => workflowRules(workflow.replace(from, to)), `workflow mutant "${name}" caught`);
  console.log(`ok   workflow mutant caught: ${name}`);
}

// #3048: the merge job takes a runner only for an event that can turn a no into a yes. GitHub's own condition runs here as JavaScript.
const mergeRuns = (text, event) => {
  const condition = text.match(/^ {2}merge:\n[\s\S]*?^ {4}if: >-\n((?: {6}.*\n)+)/m)[1]
    .replace(/!cancelled\(\)/, "true").replace(/needs\.reset\.result/g, "'success'").replace(/vars\.AUTO_MERGE/, "'on'").replace(/github\.event_name/g, "event_name")
    .replace(/github\.event\.([\w.]+)/g, (_, path) => `event?.${path.replaceAll(".", "?.")}`);
  assert.doesNotMatch(condition, /github\.|needs\.|vars\./, "every part of the merge condition is known");
  return !!new Function("event_name", "event", "contains", `return (${condition.replace(/\s+/g, " ")});`)(event.name, event, (text, part) => String(text ?? "").toLowerCase().includes(part.toLowerCase()));
};
const prEvent = (action, label) => ({ name: "pull_request_target", action, label: label && { name: label } });
const prSaid = (body) => ({ name: "issue_comment", action: "created", issue: { pull_request: {} }, comment: { body } });
const ciDone = (conclusion) => ({ name: "workflow_run", workflow_run: { event: "pull_request", path: ".github/workflows/ci.yml", conclusion } });
const EVENTS = [
  ["marked ready", prEvent("ready_for_review"), true], ["owner-ok added", prEvent("labeled", "owner-ok"), true], ["owner-merge added", prEvent("labeled", "owner-merge"), true],
  ["needs-owner removed", prEvent("unlabeled", "needs-owner"), true], ["a run by hand", { name: "workflow_dispatch" }, true],
  ["CI green, a re-run of its failed jobs included", ciDone("success"), true], ["CI red", ciDone("failure"), true], ["CI cancelled", ciDone("cancelled"), true],
  ["a clean review", prSaid("<!-- review-desk: clean " + SHA + " -->"), true], ["an owner-replaced marker", prSaid("<!-- owner-replaced: {} -->"), true],
  ["a fable-replaced marker", prSaid("Fable decision (replaced test lines): yes\n<!-- fable-replaced: {} -->"), true],
  ["a comment edited into a clean review", { ...prSaid("<!-- review-desk: clean " + SHA + " -->"), action: "edited", changes: { body: { from: "Reading." } } }, true],
  ["a comment edited into an owner-replaced marker", { ...prSaid("<!-- owner-replaced: {} -->"), action: "edited", changes: { body: { from: "x" } } }, true],
  ["retargeted to main", { ...prEvent("edited"), changes: { base: { ref: { from: "claude/parent" } } } }, true],
  ["a new title or body", { ...prEvent("edited"), changes: { title: { from: "x" } } }, false],
  ["a push, whose head has no checks yet", prEvent("synchronize"), false], ["another label added", prEvent("labeled", "signal:green"), false],
  ["needs-owner added", prEvent("labeled", "needs-owner"), false], ["owner-ok removed", prEvent("unlabeled", "owner-ok"), false], ["another comment", prSaid("Looks good."), false],
];
for (const [name, event, runs] of EVENTS) assert.equal(mergeRuns(workflow, event), runs, `${name}: the merge job ${runs ? "runs" : "takes no runner"}`);
assert.match(workflow, /^ {4}types: \[synchronize, ready_for_review, labeled, unlabeled, edited\]$/m, "every one of these PR events starts the workflow");
assert.match(workflow, /^ {2}issue_comment:\n {4}types: \[created, edited\]$/m, "so does a comment, new or edited");
assert.match(ci, /^ {2}loosen:\n/m, "loosen is a job of CI, so CI ending covers it");
for (const [name, from] of [["a fable-replaced marker", " ||\n            contains(github.event.comment.body, '<!-- fable-replaced:')"], ["a retarget", "(github.event.action == 'edited' && github.event.changes.base) ||"], ["owner-merge", " || github.event.label.name == 'owner-merge'"], ["needs-owner coming off", " ||\n          (github.event.action == 'unlabeled' && github.event.label.name == 'needs-owner')"], ["ready for review", "github.event.action == 'ready_for_review' ||"]]) {
  assert.ok(workflow.includes(from), `${name}: the event mutant applies`);
  const broken = workflow.replace(from, "");
  assert.ok(EVENTS.some(([, event, runs]) => mergeRuns(broken, event) !== runs), `${name}: dropping it is caught`);
}
console.log(`ok   the merge job runs for the ${EVENTS.filter((e) => e[2]).length} events that can change its answer and for none of the other ${EVENTS.filter((e) => !e[2]).length}`);
// The desk gate starts for a PR event, or a comment that holds a review now or held one before its edit. Read here, not in desk-gate-prove,
// which ci-install-prove runs with nothing but its own two files.
const gateWorkflow = readFileSync(new URL("../.github/workflows/desk-gate.yml", import.meta.url), "utf8");
const gateRuns = (text, event) => {
  const condition = text.match(/^ {4}if: >-\n((?: {6}.*\n)+)/m)[1]
    .replace(/github\.event_name/g, "event_name").replace(/github\.event\.([\w.]+)/g, (_, path) => `event?.${path.replaceAll(".", "?.")}`);
  assert.doesNotMatch(condition, /github\./, "every part of the gate condition is known");
  return !!new Function("event_name", "event", "contains", `return (${condition.replace(/\s+/g, " ")});`)(event.name, event, (text, part) => String(text ?? "").toLowerCase().includes(part.toLowerCase()));
};
const REVIEW = "<!-- review-desk -->\n<!-- review-desk: clean " + SHA + " -->", edited = (body, from) => ({ ...prSaid(body), action: "edited", changes: { body: { from } } });
const GATE_EVENTS = [
  ["a push", prEvent("synchronize"), true], ["a review, posted or deleted", prSaid(REVIEW), true], ["a review edited into something else", edited("Withdrawn.", REVIEW), true],
  ["a comment edited into a review", edited(REVIEW, "Reading."), true], ["another comment", prSaid("Looks good."), false], ["another comment, edited", edited("Looks good.", "Looks god."), false],
  ["a review on an issue", { ...prSaid(REVIEW), issue: {} }, false],
];
for (const [name, event, runs] of GATE_EVENTS) assert.equal(gateRuns(gateWorkflow, event), runs, `${name}: the gate ${runs ? "runs" : "takes no runner"}`);
for (const [name, from] of [["a new review", "contains(github.event.comment.body, 'review-desk') || "], ["a withdrawn review", " || contains(github.event.changes.body.from, 'review-desk')"], ["a push", "github.event_name != 'issue_comment' || "]]) {
  assert.ok(gateWorkflow.includes(from), `${name}: the gate mutant applies`);
  assert.ok(GATE_EVENTS.some(([, event, runs]) => gateRuns(gateWorkflow.replace(from, ""), event) !== runs), `${name}: dropping it is caught`);
}
// GitHub keeps one waiting run in a concurrency group. On the workflow, a chatter run that the condition skips would still cancel a waiting review's.
for (const [file, text] of [["auto-merge.yml", workflow], ["desk-gate.yml", gateWorkflow]]) {
  assert.doesNotMatch(text, /^concurrency:/m, `${file}: a skipped run takes no place in the concurrency group`);
  assert.match(text, /^ {4}concurrency:\n {6}group: \S.*\n {6}cancel-in-progress: false$/m, `${file}: the job itself still runs one at a time for each PR`);
}
console.log(`ok   desk-gate starts for the ${GATE_EVENTS.filter((e) => e[2]).length} events it can act on and for none of the other ${GATE_EVENTS.filter((e) => !e[2]).length}`);

// #3048: GitHub says null while it works out whether a PR merges cleanly. The script asks again, and stops at an answer or after a minute.
for (const [name, answers, reads, end] of [
  ["an answer at once", [true], 1, true], ["an answer on the third look", [null, null, true], 3, true], ["a conflict found late", [null, false], 2, false],
  ["no answer at all", [null], 12, null], ["an answer on the last look", [...Array(11).fill(null), true], 12, true],
]) {
  let read = 0, waits = 0;
  const pr = await real.answered(async () => ({ state: "open", mergeable: answers[Math.min(read++, answers.length - 1)] }), async () => { waits++; });
  assert.deepEqual([pr.mergeable, read, waits], [end, reads, reads - 1], name);
}
let closedReads = 0;
await real.answered(async () => { closedReads++; return { state: "closed", mergeable: null }; }, async () => {});
assert.equal(closedReads, 1, "a closed PR never gets an answer, so it is read once");
assert.match(readFileSync(new URL("./auto-merge-eligible.mjs", import.meta.url), "utf8"), /const pr = await answered\(\(\) => get\(`\/pulls\/\$\{number\}`\)\);/, "main() waits for the answer");
console.log("ok   the check waits for GitHub to say whether the PR merges cleanly, a minute at most");

// #1914: loosenedLines() reads the `loosen` job's log, so the words it matches must still be what loosen-prove and the job print.
const loosenSrc = readFileSync(new URL("./loosen-prove.mjs", import.meta.url), "utf8");
for (const words of [
  "reasons.push(`removed or edited check line: ${l}`);",
  "console.log(`FAIL ${from === to ? from : `${from} -> ${to}`}: ${r}`);",
  "console.log(`${failed} proof(s) loosened, or owner-only file(s) changed, against ${base.slice(0, 12)}. Restore the checks,",
  "  console.log(`To retire a proof whose feature is gone,",
  "  process.exit(1);\n}\nconsole.log(`loosen-prove: ",
  "console.log(`ok   self-test: ${label}`);",
]) assert.ok(loosenSrc.includes(words), `loosen-prove still prints: ${words}`);
const loosenJob = ci.match(/^ {2}loosen:\n[\s\S]*?(?=^ {2}\S)/m)?.[0] ?? "";
assert.match(loosenJob, /set -euo pipefail\n[\s\S]*echo "Running the base's loosen-prove from \$BASE_SHA\."\n\s+git show "\$BASE_SHA:scripts\/loosen-prove\.mjs" > "\$RUNNER_TEMP\/loosen-prove\.mjs"\n\s+node "\$RUNNER_TEMP\/loosen-prove\.mjs" --base "\$BASE_SHA"\n[\s\S]*fi\n[^\n]*\n\s+echo "Testing the PR's guard copy in the same advisory job\."\n\s+node scripts\/loosen-prove\.mjs/,
  "the loosen job runs the base's copy first, under set -e, and names the PR's copy before it runs");
console.log("ok   #1914: the loosen job and loosen-prove still print the words loosenedLines() reads");

// ci.yml's docs_only: run its own case statement. Agent instructions are not docs, so CI runs in full for them.
const caseBlock = ci.match(/^( *)case "\$file" in\n[\s\S]*?^\1esac$/m);
assert.ok(caseBlock, "ci.yml has the docs_only case statement");
const docsOnly = (f) =>
  execFileSync("bash", ["-c", `file="$1"; DOCS_ONLY=true; for _ in 1; do\n${caseBlock[0]}\ndone; echo "$DOCS_ONLY"`, "_", f], { encoding: "utf8" }).trim() === "true";
for (const f of ["AGENTS.md", "CLAUDE.md", "README.md", "src/main.tsx", "package.json"]) assert.equal(docsOnly(f), false, `${f} runs full CI`);
for (const f of ["docs/x.md", "LICENSE", ".github/ISSUE_TEMPLATE/bug.md", "notes.md"]) assert.equal(docsOnly(f), true, `${f} is docs-only in CI`);
console.log("ok   ci.yml docs_only: AGENTS.md, CLAUDE.md and README.md run full CI");

console.log(`auto-merge-prove: ok (${CASES.length} cases, ${MUTANTS.length} mutants caught, ${WORKFLOW_MUTANTS.length} workflow mutants caught)`);
