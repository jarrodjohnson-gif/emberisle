#!/usr/bin/env node
// Decides whether a pull request may auto-merge (#923). Run by .github/workflows/auto-merge.yml.
// Phase 1 is docs only. Phase 2 (owner decision 2026-11-21, docs/DESK.md) also merges a code PR, unless the repo
// variable AUTO_MERGE_CODE is "off": it needs a complete clean review footer at the head from a different model than the
// builder, and it never touches a governance file unless the PR carries `owner-merge` and the clerk's marker for that head.
// Either phase needs GitHub to say the PR merges cleanly, and green `checks` and `loosen` runs at the head.
// It reads the API only. It never checks out or runs the PR's code: the workflow checks out the default branch's copy
// of this one file. Eligibility comes from the PR files API, the head SHA's check runs, the newest review and the
// clerk's markers. It reads three labels, and ignores every other label and every author name:
//   needs-owner  holds the PR until `owner-ok` counts.
//   owner-ok     counts only with the clerk's <!-- owner-ok: <head SHA> --> in a trusted comment that starts
//                `Owner answer (Desk page`, for this exact head. It lifts `needs-owner` and a review's ask for the owner.
//   owner-merge  counts only with <!-- owner-merge: <head SHA> --> in the same kind of comment, for this exact head. It
//                lifts the governance refusals in a code PR. It never lifts an unsafe path, the review, the checks or the head pin.
// One marker needs no label: <!-- owner-replaced: {...} --> in the same kind of comment (#1914, at ownerReplaced below)
// lets a red `loosen` count only when it covers every check line the base's loosen-prove reported for this head.
// Two desk markers together do the same without the owner (#3306, owner decision 2026-12-27, at deskReplaced below):
// <!-- review-replaced: {...} --> in the newest clean review by a model other than the builder's, and after it
// <!-- fable-replaced: {...} --> in a trusted comment that starts `Fable decision (replaced test lines`.
// Every rule fails closed: an excluded path wins over the allow list, and any API error or missing field means no merge.
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const MAX_CHANGED_LINES = 400;
const ALLOW = ["docs/", ".github/ISSUE_TEMPLATE/"];
// Governance docs: agents and the desk act on these, so they keep the desk's own merge.
const EXCLUDE_EXACT = ["README.md", "docs/LOOPING.md", "docs/builder-kit/builder-agent.md", "docs/builder-kit/launch.sh", "docs/DESK.md", "docs/REVIEWING.md", "docs/DECISIONS.md", "docs/LANES.md", "docs/FRAMEWORK.md", "docs/HELPERS.md", "docs/ORCHESTRATOR.md", "docs/OWNER.md", "docs/DECISIONS-archive.md"];
// Governance folders inside docs/: the flow's role files (#1861).
const EXCLUDE_DOCS_PREFIX = ["docs/flow/"];
const EXCLUDE_PREFIX = [".github/", "scripts/", "server/", "src/"];
// Matched on the file name in any folder: agents read a nested AGENTS.md or CLAUDE.md, and GitHub reads docs/CODEOWNERS.
const EXCLUDE_NAME = ["AGENTS.md", "CLAUDE.md", "GEMINI.md", ".mcp.json", "CODEOWNERS", ".gitignore"];
const EXCLUDE_SUFFIX = [".mjs", ".ts"];
// Only added and modified files qualify: no removed, renamed, copied or mode-changed ("changed") files.
const STATUSES = ["added", "modified"];
// The desk's own write-access accounts. Anyone can comment on a public PR, so other authors' markers are ignored.
const TRUSTED = ["OWNER", "MEMBER", "COLLABORATOR"];
// GitHub Actions' app id, the integration the ruleset requires for `checks`.
const ACTIONS_APP_ID = 15368;
const SHA = /^[0-9a-f]{40}$/;
const MARKER = /<!--\s*review-desk:\s*clean\s+([0-9a-f]{40})\s*-->/g;
const REVIEW = /<!--\s*review-desk(?:\s*-->|:\s*clean\b)/;
const FOOTER = /Reviewer:\s*([^·\r\n]+?)\s*·\s*Builder:\s*([^·\r\n]+?)\s*·\s*Head:\s*([0-9a-f]{40})(?=\s|$)/i;
// Phase 2: the flow's own machinery keeps the owner's merge. ci.yml is allowed, because every new proof is registered there.
const CODE_EXCLUDE_PREFIX = [".github/", ".claude/"];
const CODE_ALLOW_EXACT = [".github/workflows/ci.yml"];
const CODE_EXCLUDE_SCRIPT = /^scripts\/(?:(?:auto-merge|desk-gate|desk-board|pr-signal)[^/]*|loosen-prove\.mjs|registered-prove\.mjs|size-prove\.mjs)$/;
// Registration files: a code PR may only add lines to these, and each added line must register a proof (registersOnly).
// Anything else needs `owner-merge`.
const ADD_ONLY = ["package.json", ".github/workflows/ci.yml"];
// The shapes a registration takes, as every proof is registered today.
const PROOF = "[a-z0-9:-]*-prove[a-z0-9:-]*";
const SCRIPT_LINE = new RegExp(`^ {4}"(${PROOF})": "node(?: --import \\./server/register\\.mjs)? (?:scripts|server)/[a-z0-9-]+-prove\\.mjs(?: [\\w.,=:-]+)*",$`);
const STEP_IF = /^ {6}- if: needs\.changes\.outputs\.(?:docs_only != 'true'|browser != 'false')(?: && matrix\.(?:part|suite) == '[a-z0-9-]+')?$/;
const STEP_RUN = new RegExp(`^ {8}run: (?:timeout -k 10 [1-9]\\d{1,3} )?npm run ${PROOF}(?: -- --size \\d+x\\d+)?$`);
const STEP_ONE_LINE = new RegExp(`^ {6}- run: npm run ${PROOF}$`);
const LANE_LINE = new RegExp(`^ {12}run_named (${PROOF}) \\d+ npm run \\1 \\|\\| status=\\$\\?$`);
const COMMENT_LINE = /^ *#/;
const LANE_COMMENT = /^ {12}#/;
// Printable ASCII only, and no expression.
const PLAIN = /^(?!.*\$\{\{)[ -~]*$/;
const OPEN_ENDED = /(?:\\|&&|\|)\s*$/;
// The check runs that must be green at the head. `loosen` is advisory in CI, but a PR that loosens a proof never merges on its own.
const REQUIRED_RUNS = ["checks", "loosen"];

// Why a path can't auto-merge in a code PR, or null if it can.
export function codeRefusal(path) {
  if (typeof path !== "string" || !path) return "no path";
  if (path.startsWith("/") || path.includes("\\") || /[\u0000-\u001f]/.test(path) || path.split("/").some((s) => s === "" || s === "." || s === ".."))
    return "unsafe path";
  const lower = path.toLowerCase();
  const name = lower.slice(lower.lastIndexOf("/") + 1);
  if (EXCLUDE_EXACT.some((p) => p.toLowerCase() === lower)) return "governance file";
  if (EXCLUDE_DOCS_PREFIX.some((p) => lower.startsWith(p))) return "governance folder";
  if (EXCLUDE_NAME.some((n) => n.toLowerCase() === name)) return "governance file name";
  if (CODE_EXCLUDE_SCRIPT.test(lower)) return "merge machinery";
  if (CODE_EXCLUDE_PREFIX.some((p) => lower.startsWith(p)) && !CODE_ALLOW_EXACT.includes(path)) return "governance folder";
  return null;
}

// package.json's script names on the base branch, read now, for registersOnly(). `read` returns the contents API's answer.
// It is read only when the PR changes package.json. An error stops the check, so there is no merge.
export async function withMainScripts(files, read) {
  if (!files.some((f) => [f.filename, f.previous_filename].includes("package.json"))) return files;
  const mainScripts = Object.keys(JSON.parse(Buffer.from((await read()).content, "base64").toString("utf8")).scripts);
  return files.map((f) => ({ ...f, mainScripts }));
}

// True when every line the patch adds registers a proof: in package.json a script under a new name, in ci.yml a whole
// step, a run_named line below another one (past any comments), or a comment. A step must also end where the next one starts.
function registersOnly(f, isCi) {
  const lines = String(f.patch ?? "").split("\n").filter((l) => !/^[-\\]/.test(l));
  const names = new Set(f.mainScripts);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("+")) continue;
    let end = i;
    while (lines[end]?.startsWith("+")) end++;
    let added = lines.slice(i, end).map((l) => l.slice(1));
    if (!isCi) {
      for (const line of added) {
        const name = line.match(SCRIPT_LINE)?.[1];
        // npm runs a `pre` or `post` name with the script it is named after, so neither may match an existing one.
        if (!f.mainScripts || !name || names.has(name) || names.has(name.replace(/^(?:pre|post)/, ""))) return false;
        names.add(name);
      }
      i = end;
      continue;
    }
    const before = lines[i - 1]?.startsWith(" ") ? lines[i - 1].slice(1) : null;
    if (before === null || OPEN_ENDED.test(before)) return false;
    const after = [];
    for (let k = end; k < lines.length && !lines[k].startsWith("@@"); k++) after.push(lines[k].slice(1));
    // git may show a new step as its `run:` line and the next step's equal `- if:` line. Read it as the step it is.
    if (STEP_RUN.test(added[0]) && added.at(-1) === before) {
      after.unshift(before);
      added = [before, ...added.slice(0, -1)];
    }
    if (!added.every((l) => PLAIN.test(l))) return false;
    // Each hunk's `@@` line is in here too, so a search upward never runs past it.
    const shown = lines.slice(0, i).map((l) => l.slice(1));
    let step = false;
    for (let k = 0; k < added.length; k++) {
      if (COMMENT_LINE.test(added[k])) continue;
      if (LANE_LINE.test(added[k])) {
        const above = [...shown, ...added.slice(0, k)].findLast((l) => !LANE_COMMENT.test(l));
        if (!LANE_LINE.test(above ?? "")) return false;
        continue;
      }
      if (STEP_IF.test(added[k]) && STEP_RUN.test(added[k + 1] ?? "")) k++;
      else if (!STEP_ONE_LINE.test(added[k])) return false;
      step = true;
    }
    if (step && !/^(?: {6}- | {0,4}\S)/.test(after.find((l) => !COMMENT_LINE.test(l)) ?? "")) return false;
    i = end;
  }
  return true;
}

// Every reason a changed file can't auto-merge in a code PR, as { path, why }, or an empty list. Both paths of a rename
// count. ci.yml and package.json pass only when the patch removes no line and each line it adds registers a proof.
export function fileRefusals(f) {
  const out = [];
  const paths = [f?.filename, f?.previous_filename].filter((p) => p !== undefined);
  for (const path of paths) {
    const why = codeRefusal(path);
    if (why) out.push({ path, why });
  }
  const addsOnly = f?.status === "modified" && f.deletions === 0 && typeof f.patch === "string" && !/^-/m.test(f.patch);
  if (paths.some((p) => ADD_ONLY.includes(p)) && !addsOnly) out.push({ path: f.filename, why: "removed or changed lines in a registration file" });
  else if (paths.some((p) => ADD_ONLY.includes(p)) && !registersOnly(f, paths.includes(ADD_ONLY[1]))) out.push({ path: f.filename, why: "an added line that does not register a proof" });
  return out;
}

// A review that asks for the owner's look or listen. The same wording scripts/desk-board.mjs reads.
const OWNER_ASK = /(?:Jarrod|owner)[^\n.]{0,100}(?:must see|sign.off|approval|accept)|(?:waiting|pending|needs?)[^\n.]{0,60}(?:Jarrod|owner)|(?:visual|pictures?|audio)[^\n.]{0,80}(?:first|pending|approval|sign.off)/i;
const DECLINES = /\b(?:no|not)\b[^\n.]{0,40}\b(?:needed|required|necessary)\b|\balready\b/i;
// True when the newest review from a trusted account asks for the owner. The reviewer may add `needs-owner` a moment
// after it posts, so the merge must not win that race.
export function ownerAsked(comments) {
  const newest = [...(comments ?? [])].reverse().find((c) => TRUSTED.includes(c.author_association) && String(c.body ?? "").includes("<!-- review-desk -->"));
  if (!newest) return false;
  // Hidden comments and `code spans` are not an ask, and neither is a line that declines one: "no approval needed",
  // "sign-off is on the issue already". Any other "no" or "not" on a line leaves the ask standing.
  const lines = String(newest.body).replace(/<!--[\s\S]*?-->/g, "").replace(/`[^`\n]*`/g, "").split(/\r?\n/);
  return lines.some((line) => !DECLINES.test(line) && OWNER_ASK.test(line));
}

// "Claude Opus 5.5", "opus-5.5" and "Opus  5.5" are one model.
export const model = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "").replace(/^claude/, "");

// The footer of the newest review comment from a trusted account, or null. Only the newest review counts: if its
// footer is missing or malformed, an older clean review never stands in for it.
export function reviewFooter(comments) {
  for (const c of [...(comments ?? [])].reverse()) {
    const body = String(c.body ?? "");
    if (!TRUSTED.includes(c.author_association) || !body.includes("<!-- review-desk -->")) continue;
    const m = body.match(FOOTER);
    if (!m) return null;
    const head = m[3].toLowerCase();
    return { reviewer: model(m[1]), builder: model(m[2]), head,
      clean: [...body.matchAll(MARKER)].some((k) => k[1] === head) };
  }
  return null;
}

// The reasons from codeRefusal() that the owner's `owner-merge` may lift. Never "no path" or "unsafe path".
const LIFTABLE = /^(?:governance (?:file|file name|folder)|an added line that does not register a proof|merge machinery|removed or changed lines in a registration file)$/;
const OWNER_MERGE = /<!-- owner-merge: ([0-9a-f]{40}) -->/gi;
const OWNER_OK = /<!-- owner-ok: ([0-9a-f]{40}) -->/gi;
// Only the clerk's comment carrying his answer holds a marker. A review or a note that quotes one is not his yes.
const OWNER_ANSWER = "Owner answer (Desk page";
// The head the owner said yes to: the last marker in the newest trusted `Owner answer` comment that carries one, or
// null. So the label alone, or a yes to an older head, never counts.
function ownerHead(comments, marker) {
  for (const c of (comments ?? []).toReversed()) {
    if (!TRUSTED.includes(c.author_association)) continue;
    const found = String(c.body ?? "").startsWith(OWNER_ANSWER) ? [...String(c.body ?? "").matchAll(marker)] : [];
    if (found.length) return found[found.length - 1][1].toLowerCase();
  }
  return null;
}
export const ownerMergeHead = (comments) => ownerHead(comments, OWNER_MERGE);
export const ownerOkHead = (comments) => ownerHead(comments, OWNER_OK);

// #1914: the owner's yes to check lines replaced under the 2026-10-25 rule, one proof file per marker, each on its own line:
//   <!-- owner-replaced: {"head":"<head SHA>","file":"scripts/x-prove.mjs","lines":["<old line>", ...]} -->
// Each line is exactly what loosen-prove prints after "removed or edited check line: ". Only the newest trusted
// `Owner answer` comment that carries one counts, and only its markers for this exact head.
const OWNER_REPLACED = /^<!-- owner-replaced: (.*) -->\r?$/gm;
export function ownerReplaced(comments, sha) {
  for (const c of (comments ?? []).toReversed()) {
    const body = String(c.body ?? "");
    if (!TRUSTED.includes(c.author_association) || !body.startsWith(OWNER_ANSWER)) continue;
    const found = [...body.matchAll(OWNER_REPLACED)];
    if (!found.length) continue;
    return found.flatMap(([, json]) => {
      let m;
      try { m = JSON.parse(json); } catch { return []; }
      const ok = typeof m?.head === "string" && m.head.toLowerCase() === sha && typeof m.file === "string"
        && Array.isArray(m.lines) && m.lines.every((l) => typeof l === "string");
      return ok ? [{ file: m.file, lines: m.lines }] : [];
    });
  }
  return [];
}

// #3306, owner decision 2026-12-27 (docs/DECISIONS.md): two desk OKs stand in for the owner's yes to replaced check lines.
// Both use the owner-replaced shape, {"head","file","lines"}, one proof file per marker, each on its own line:
//   <!-- review-replaced: {...} --> in the newest review. That review must be clean at this head, with a complete
//     footer whose reviewer differs from its builder: the reviewer planted faults and found each new line as strict.
//   <!-- fable-replaced: {...} --> in the newest trusted comment that starts `Fable decision (replaced test lines`. Its
//     first line must be exactly `Fable decision (replaced test lines): yes`, so a newer no, or a no that quotes the
//     markers, never counts. It must come after that review, so Fable read it. It is Fable's decision, never the owner's.
// A marker inside a code fence is a quote, not a record: fenced lines are dropped before either comment is read.
// Returns the two marker lists, [review, fable], or null when either OK is missing. Each list must cover every line.
const REVIEW_REPLACED = /^<!-- review-replaced: (.*) -->\r?$/gm;
const FABLE_REPLACED = /^<!-- fable-replaced: (.*) -->\r?$/gm;
const FABLE_DECISION = "Fable decision (replaced test lines";
const FABLE_YES = "Fable decision (replaced test lines): yes";
// The comment without its fenced code blocks. A fence that never closes drops everything after it.
function unfenced(body) {
  let fence = false;
  return body.split("\n").filter((l) => {
    const edge = /^\s*(?:```|~~~)/.test(l);
    if (edge) fence = !fence;
    return !fence && !edge;
  }).join("\n");
}
function deskMarkers(body, pattern, sha) {
  return [...unfenced(body).matchAll(pattern)].flatMap(([, json]) => {
    let m;
    try { m = JSON.parse(json); } catch { return []; }
    const ok = typeof m?.head === "string" && m.head.toLowerCase() === sha && typeof m.file === "string"
      && Array.isArray(m.lines) && m.lines.every((l) => typeof l === "string");
    return ok ? [{ file: m.file, lines: m.lines }] : [];
  });
}
export function deskReplaced(comments, sha) {
  const list = comments ?? [];
  const trusted = (c) => TRUSTED.includes(c.author_association);
  // The newest review of any shape. An older clean review never stands in for a newer one without a footer.
  const at = list.findLastIndex((c) => trusted(c) && REVIEW.test(String(c.body ?? "")));
  const footer = reviewFooter(list);
  const body = String(list[at]?.body ?? "");
  if (at < 0 || !footer || !body.includes("<!-- review-desk -->") || !FOOTER.test(body)) return null;
  if (footer.head !== sha || !footer.clean || !footer.reviewer || !footer.builder || footer.reviewer === footer.builder) return null;
  const review = deskMarkers(body, REVIEW_REPLACED, sha);
  // Only the newest decision is read, with or without a marker, and only when it is a later comment than the review.
  const said = list.findLastIndex((c) => trusted(c) && String(c.body ?? "").startsWith(FABLE_DECISION));
  if (said <= at) return null;
  if (String(list[said].body).split("\n")[0].replace(/\r$/, "") !== FABLE_YES) return null;
  const fable = deskMarkers(String(list[said].body), FABLE_REPLACED, sha);
  return review.length && fable.length ? [review, fable] : null;
}

// What the base's copy of loosen-prove reported in one `loosen` job log, as [{ file, line }], or null. It is null unless
// that copy failed by itself, every reason is an edited check line in a proof, and its count of proofs matches. The job
// runs the PR's own copy only after the base's passed, so a log that holds that step's line is refused. A log with two
// run lines or two summaries is refused too: only one block is ever read, so a second one could hide the real report.
const LOG_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?/;
const BASE_RUN = /^Running the base's loosen-prove from [0-9a-f]{40}\.$/;
const PR_RUN = "Testing the PR's guard copy in the same advisory job.";
const EDITED = /^FAIL ((?:scripts|server)\/[A-Za-z0-9._-]+-prove\.mjs): removed or edited check line: (.+)$/;
const LOOSE_SUM = /^([1-9][0-9]*) proof\(s\) loosened, or owner-only file\(s\) changed, against [0-9a-f]{12}\. /;
export function loosenedLines(log) {
  if (typeof log !== "string") return null;
  const lines = log.split("\n").map((l) => l.replace(/\r$/, "").replace(LOG_STAMP, ""));
  if (lines.includes(PR_RUN) || lines.filter((l) => BASE_RUN.test(l)).length !== 1 || lines.filter((l) => LOOSE_SUM.test(l)).length !== 1) return null;
  const start = lines.findIndex((l) => BASE_RUN.test(l));
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].startsWith("ok   self-test: ")) continue;
    const m = lines[i].match(EDITED);
    if (m) {
      out.push({ file: m[1], line: m[2] });
      continue;
    }
    const sum = lines[i].match(LOOSE_SUM);
    if (!sum || !out.length || Number(sum[1]) !== new Set(out.map((r) => r.file)).size) return null;
    if (!lines[i + 1]?.startsWith("To retire a proof") || lines[i + 2] !== "##[error]Process completed with exit code 1.") return null;
    return out;
  }
  return null;
}

// The reported lines no marker covers. Each marker line covers one report of that exact line in that exact file.
export function uncoveredLines(reported, markers) {
  const left = new Map();
  for (const { file, lines } of markers) for (const l of lines) left.set(`${file}\n${l}`, (left.get(`${file}\n${l}`) ?? 0) + 1);
  return reported.filter(({ file, line }) => {
    const n = left.get(`${file}\n${line}`) ?? 0;
    if (n) left.set(`${file}\n${line}`, n - 1);
    return !n;
  });
}

// Why a path can't auto-merge, or null if it can. Excludes are checked first, case-insensitively.
export function pathRefusal(path) {
  if (typeof path !== "string" || !path) return "no path";
  if (path.startsWith("/") || path.includes("\\") || /[\u0000-\u001f]/.test(path) || path.split("/").some((s) => s === "" || s === "." || s === ".."))
    return "unsafe path";
  const lower = path.toLowerCase();
  const name = lower.slice(lower.lastIndexOf("/") + 1);
  if (EXCLUDE_EXACT.some((p) => lower === p.toLowerCase())) return "excluded governance file";
  if (EXCLUDE_DOCS_PREFIX.some((p) => lower.startsWith(p))) return "excluded governance folder";
  if (EXCLUDE_PREFIX.some((p) => lower.startsWith(p.toLowerCase()))) return "excluded folder";
  if (EXCLUDE_NAME.some((n) => name === n.toLowerCase())) return "excluded file name";
  if (/^package.*\.json$/.test(name)) return "excluded package file";
  if (EXCLUDE_SUFFIX.some((s) => lower.endsWith(s))) return "excluded code file";
  if (!ALLOW.some((p) => path.startsWith(p))) return "outside docs/";
  return null;
}

// pr: the PR from the API. headAfter: its head SHA read again after everything else, so a push mid-check is caught.
// files: every page of the PR files API. checkRuns: the head SHA's check runs named `checks`. comments: its issue comments.
// code: false when the repo variable AUTO_MERGE_CODE is "off"; the workflow passes "on" otherwise.
// loosenLog: { id, text }, the log of the head's red `loosen` job, read only when an owner-replaced marker, or a
// review-replaced and fable-replaced pair, is for this head.
export function decide({ pr, headAfter, files, checkRuns, comments, defaultBranch, code = false, loosenLog = null }) {
  const no = (reason) => ({ merge: false, reason });
  const sha = pr?.head?.sha;
  if (!SHA.test(sha ?? "")) return no("no head SHA");
  if (headAfter !== sha) return no(`head moved from ${sha} to ${headAfter} during the check`);
  if (pr.state !== "open" || pr.merged || pr.draft) return no("PR is not open and ready");
  if (pr.mergeable !== true) return no("GitHub does not say the PR merges cleanly");
  if (!defaultBranch || pr.base?.ref !== defaultBranch) return no(`base is not ${defaultBranch}`);
  if (!Array.isArray(files) || !files.length) return no("no changed files");
  if (files.length !== pr.changed_files) return no(`files API listed ${files.length} of ${pr.changed_files} files`);

  // `owner-ok` counts only with the clerk's marker for this exact head. Otherwise it is read as absent.
  const okPinned = ownerOkHead(comments) === sha;
  const labels = (pr.labels ?? []).map((l) => l?.name).filter((n) => n !== "owner-ok" || okPinned);
  if (labels.includes("needs-owner") && !labels.includes("owner-ok")) return no("`needs-owner` without `owner-ok`: waits for the owner");
  if (ownerAsked(comments) && !labels.includes("owner-ok")) return no("the newest review asks for the owner, and `owner-ok` is not on the PR");

  const docsOnly = files.every((f) => STATUSES.includes(f.status) && !pathRefusal(f.filename))
    && files.reduce((n, f) => n + f.additions + f.deletions, 0) < MAX_CHANGED_LINES;
  const asCode = code === true && !docsOnly;
  const ownerMerge = labels.includes("owner-merge") && ownerMergeHead(comments) === sha;
  if (asCode) {
    for (const f of files) {
      for (const { path, why } of fileRefusals(f)) {
        // `owner-merge` is the owner's tap on the Desk page, carried by the clerk for this exact head. It lifts only the
        // governance reasons: an unsafe path still refuses, and the review, the checks and the head pin still apply.
        if (why && !(ownerMerge && LIFTABLE.test(why))) return no(`${JSON.stringify(path)}: ${why}`);
      }
    }
    const footer = reviewFooter(comments);
    if (!footer) return no("no complete review footer");
    if (footer.head !== sha) return no(`the newest review is for ${footer.head}, not ${sha}`);
    if (!footer.clean) return no("the newest review is not clean");
    if (!footer.reviewer || !footer.builder) return no("the review footer does not name both models");
    if (footer.reviewer === footer.builder) return no("reviewer and builder are the same model");
  }

  let lines = 0;
  for (const f of asCode ? [] : files) {
    if (!STATUSES.includes(f.status)) return no(`${JSON.stringify(f.filename)} is ${f.status}`);
    const refusal = pathRefusal(f.filename);
    if (refusal) return no(`${JSON.stringify(f.filename)}: ${refusal}`);
    if (!Number.isInteger(f.additions) || !Number.isInteger(f.deletions)) return no(`${JSON.stringify(f.filename)} has no line counts`);
    lines += f.additions + f.deletions;
  }
  if (lines >= MAX_CHANGED_LINES) return no(`${lines} changed lines, the limit is under ${MAX_CHANGED_LINES}`);

  let replaced = 0;
  let byDesk = false;
  for (const name of REQUIRED_RUNS) {
    // A skipped run checked nothing, so it neither passes nor fails the PR: CI skips `checks` on some events (a draft's
    // first run), and that run stays beside the real one at the same head. Every other run must be green.
    const runs = (checkRuns ?? []).filter((r) => r.name === name && r.app?.id === ACTIONS_APP_ID && r.conclusion !== "skipped");
    if (!runs.length) return no(`no \`${name}\` run on the head SHA`);
    if (runs.some((r) => r.head_sha !== sha || r.status !== "completed" || r.conclusion !== "success")) {
      // #1914: a red `loosen` counts as met only for check lines the owner named for this head, read from that run's log.
      const [r] = runs;
      // A PR that changes .github/ runs its own ci.yml, which can print a fake report into the job log, so it never qualifies.
      const ownCi = files.some((f) => [f.filename, f.previous_filename].some((p) => String(p ?? "").toLowerCase().startsWith(".github/")));
      const red = !ownCi && name === "loosen" && runs.length === 1 && r.head_sha === sha && r.status === "completed" && r.conclusion === "failure";
      const reported = red && loosenLog && Number.isInteger(r.id) && loosenLog.id === r.id ? loosenedLines(loosenLog.text) : null;
      const markers = reported ? ownerReplaced(comments, sha) : [];
      const uncovered = markers.length ? uncoveredLines(reported, markers) : null;
      if (!uncovered || uncovered.length) {
        // No yes from the owner for every line: the reviewer's markers and Fable's must each cover every reported line.
        const desks = reported ? deskReplaced(comments, sha) : null;
        const missed = desks ? desks.map((m) => uncoveredLines(reported, m)).find((u) => u.length) : uncovered;
        if (!desks || missed?.length)
          return no(`\`${name}\` is not green on the head SHA${missed?.length ? `, and no owner-replaced marker, or no review-replaced and fable-replaced pair, covers ${missed[0].file}: ${missed[0].line}` : ""}`);
        byDesk = true;
      }
      replaced = reported.length;
    }
  }

  // Only the newest review counts, so a later review with findings is never outweighed by an older clean marker. A
  // review is a trusted comment with the review header or a clean marker; a docs PR needs no footer.
  const latest = (comments ?? [])
    .filter((c) => TRUSTED.includes(c.author_association))
    .findLast((c) => REVIEW.test(String(c.body ?? "")));
  const marked = [...String(latest?.body ?? "").matchAll(MARKER)].some((m) => m[1] === sha);
  if (!marked) return no(`the newest review has no clean marker for ${sha}`);

  const loose = replaced ? `, \`loosen\` red only for ${replaced} ${byDesk ? "replaced line(s) a reviewer and Fable approved" : "owner-replaced line(s)"}` : "";
  if (asCode) return { merge: true, reason: `${files.length} files, checks green${loose}, different-model review clean at ${sha}`, sha };
  return { merge: true, reason: `${files.length} docs files, ${lines} lines, checks green${loose}, desk clean at ${sha}`, sha };
}

// GitHub works out `mergeable` only when somebody asks, and says null until it has. Few events look at a PR again (#3048), so ask
// until it answers, for a minute at most. No answer is still a no in decide().
export async function answered(read, wait = () => new Promise((done) => setTimeout(done, 5000))) {
  let pr = await read();
  for (let asked = 1; asked < 12 && pr.state === "open" && pr.mergeable === null; asked++) {
    await wait();
    pr = await read();
  }
  return pr;
}

async function main() {
  const { GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_OUTPUT, PR_NUMBER, RUN_HEAD_SHA, DEFAULT_BRANCH, AUTO_MERGE_CODE } = process.env;
  if (!GITHUB_TOKEN || !GITHUB_REPOSITORY || !GITHUB_OUTPUT || !DEFAULT_BRANCH) throw new Error("needs GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_OUTPUT, DEFAULT_BRANCH");
  // Nothing printed below can act as a workflow command, whatever the PR named its files.
  console.log(`::stop-commands::${randomUUID()}`);
  const api = `https://api.github.com/repos/${GITHUB_REPOSITORY}`;
  const headers = { authorization: `Bearer ${GITHUB_TOKEN}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
  const get = async (path) => {
    const res = await fetch(`${api}${path}`, { headers });
    if (!res.ok) throw new Error(`GET ${path}: ${res.status} ${await res.text()}`);
    return res.json();
  };
  const all = async (path) => {
    const out = [];
    for (let page = 1; ; page++) {
      const data = await get(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      out.push(...data);
      if (data.length < 100) return out;
    }
  };

  // CI's workflow_run names no PR for a fork, so find the open PR whose head is the run's commit.
  let number = PR_NUMBER;
  if (!number && SHA.test(RUN_HEAD_SHA ?? "")) {
    const open = (await all("/pulls?state=open")).filter((p) => p.head.sha === RUN_HEAD_SHA);
    if (open.length !== 1) return console.log(`${open.length} open PRs have head ${RUN_HEAD_SHA}: no merge`);
    number = String(open[0].number);
  }
  if (!/^[1-9][0-9]*$/.test(number ?? "")) return console.log("no PR to check: no merge");

  const pr = await answered(() => get(`/pulls/${number}`));
  const files = await withMainScripts(await all(`/pulls/${number}/files`), () => get(`/contents/package.json?ref=${encodeURIComponent(pr.base.ref)}`));
  const sha = SHA.test(pr.head?.sha ?? "") ? pr.head.sha : null;
  const checkRuns = [];
  for (const name of sha ? REQUIRED_RUNS : []) checkRuns.push(...(await get(`/commits/${sha}/check-runs?check_name=${name}&filter=latest&per_page=100`)).check_runs);
  const comments = await all(`/issues/${number}/comments`);
  // The red `loosen` job's own log, only when an owner-replaced marker, or the two desk markers, name this head. A check
  // run's id is its job's id.
  const red = checkRuns.filter((r) => r.name === "loosen" && r.app?.id === ACTIONS_APP_ID && r.conclusion === "failure");
  let loosenLog = null;
  if (sha && red.length === 1 && Number.isInteger(red[0].id) && (ownerReplaced(comments, sha).length || deskReplaced(comments, sha))) {
    const res = await fetch(`${api}/actions/jobs/${red[0].id}/logs`, { headers });
    if (!res.ok) throw new Error(`GET the loosen job log ${red[0].id}: ${res.status}`);
    loosenLog = { id: red[0].id, text: await res.text() };
  }
  const headAfter = (await get(`/pulls/${number}`)).head?.sha;

  const decision = decide({ pr, headAfter, files, checkRuns, comments, defaultBranch: DEFAULT_BRANCH, code: AUTO_MERGE_CODE === "on", loosenLog });
  console.log(`PR #${number}: ${decision.merge ? "merge" : "no merge"}, ${decision.reason}`);
  if (decision.merge) appendFileSync(GITHUB_OUTPUT, `merge=true\nnumber=${number}\nsha=${decision.sha}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
