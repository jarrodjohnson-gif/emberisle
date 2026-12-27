#!/usr/bin/env node
// Carries a clean review over to a PR's new head when only main was merged in (Jarrod, 2026-12-26, docs/DECISIONS.md).
// Run by any Claude thread, from a full clone, after such an update:  node scripts/desk-gate-carry.mjs <PR> [--dry-run]
// It posts one review comment at the new head that names the reviewed one, or says why the PR needs a new review.
// Everything must hold, and anything it can't read means a new review:
//   - the newest review is clean, complete, unedited, by a model other than the builder's, and does not wait for the owner;
//   - no trusted comment after it speaks of a review or a finding, whatever its shape;
//   - a PR that had a look check has one at the new head that says `small and fine`, because main can change how the PR looks;
//   - every commit since the reviewed head is a merge of a commit on main, and git makes the same merge by itself, so
//     nobody resolved a conflict or slipped a change in;
//   - the PR changes the same files, from and to exactly the same contents, as at the reviewed head. So main changed none of
//     them: git can merge such a change cleanly and still move the PR's lines into another function.
// It changes nothing else: CI must be green at the new head, and `owner-ok` and `owner-merge` still count for one head only.
// Proof: scripts/desk-gate-carry-prove.mjs.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { ownerAsked, reviewFooter } from "./auto-merge-eligible.mjs";
import { deskGate } from "./desk-gate.mjs";

const REPO = "jarrodjohnson-gif/emberisle";
const SHA = /^[0-9a-f]{40}$/;
const TRUSTED = ["OWNER", "MEMBER", "COLLABORATOR"];
// The footer as auto-merge-eligible.mjs reads it, for the names as they were written.
const FOOTER = /Reviewer:\s*([^·\r\n]+?)\s*·\s*Builder:\s*([^·\r\n]+?)\s*·\s*Head:\s*([0-9a-f]{40})(?=\s|$)/i;
const CARRIED = /desk-gate-carry\.mjs` from the clean review at ([0-9a-f]{40})\./;

const gitIn = (cwd) => (...args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] });

// Whether a look check says `small and fine` and nothing else. The verdict is on its first line or on a `Verdict:` line, so an
// older verdict quoted in the text is not read. Any other verdict, any other wording, or no verdict at all is a no.
export function looksFine(body) {
  const lines = body.replace(/[*`]/g, "").trim().split("\n").map((l) => l.trim());
  const fine = (l) => /^(Look check|Verdict): small and fine(\.|,? at (head )?[0-9a-f]{40}\b.*)?$/i.test(l);
  const verdicts = lines.filter((l, i) => i > 0 && /^\W*Verdict\b/i.test(l));
  // A first line may name only the head, with the verdict below it.
  if (!fine(lines[0]) && (!/^Look check: .*[0-9a-f]{40}/i.test(lines[0]) || /\b(big|small|fine|change|fail)/i.test(lines[0]) || !verdicts.length)) return false;
  return verdicts.every(fine);
}

// The PR's own changes at `head`: each file it changes since it left main, with the mode and blob before and after.
function ownChanges(git, main, head) {
  const base = git("merge-base", main, head).trim();
  return git("diff", "--raw", "-z", "--no-renames", "--no-abbrev", base, head);
}

// Null when only main was merged in between `from` and `to` and the PR's changes are the same, else the reason they aren't.
export function changedSince(git, main, from, to) {
  if (from === to) return "the review is already at this head";
  try {
    git("merge-base", "--is-ancestor", from, to);
  } catch {
    return "the branch was rebased or rewritten since the review";
  }
  const commits = git("rev-list", "--first-parent", `${from}..${to}`).split("\n").filter(Boolean);
  for (const commit of commits) {
    const [tree, ...parents] = git("show", "-s", "--format=%T %P", commit).trim().split(" ");
    if (parents.length !== 2) return `${commit} is not a merge of main`;
    try {
      git("merge-base", "--is-ancestor", parents[1], main);
    } catch {
      return `${commit} merges something that is not on main`;
    }
    let clean;
    try {
      clean = git("merge-tree", "--write-tree", parents[0], parents[1]).split("\n")[0];
    } catch (error) {
      // 1 is a conflict. Anything else is git failing, which is no answer.
      if (error.status !== 1) throw error;
      return `${commit} had a conflict, so someone resolved it by hand`;
    }
    if (clean !== tree) return `${commit} holds changes that git's own merge does not make`;
  }
  if (git("rev-parse", `${commits.at(-1)}^1`).trim() !== from) return "the reviewed head is not on the branch's own line";
  if (ownChanges(git, main, from) !== ownChanges(git, main, to)) return "main changed a file the PR changes, or the PR's own changes are not the same as at the review";
  return null;
}

// { body } to post at the PR's head, or { reason } for a new review.
export function carry({ pr, comments: all, git, main }) {
  // Anyone can comment on a public PR. Only the accounts desk-gate trusts are read at all.
  const comments = all.filter((c) => TRUSTED.includes(c.author_association));
  const head = pr?.head?.sha;
  if (!SHA.test(head ?? "")) return { reason: "no head SHA" };
  if (pr.state !== "open" || pr.draft) return { reason: "the PR is not open and ready" };
  const review = reviewFooter(comments);
  if (!review) return { reason: "the newest review has no complete footer" };
  if (!review.clean) return { reason: "the newest review is not clean" };
  // desk-gate has its own rules for a clean review. Both must pass it at the head it was written for.
  const gate = deskGate({ draft: false, head: { sha: review.head } }, comments);
  if (gate.state !== "success") return { reason: gate.description };
  if (review.reviewer === review.builder) return { reason: "the reviewer and the builder are the same model" };
  if (ownerAsked(comments)) return { reason: "the review waits for the owner" };
  const at = comments.findLastIndex((c) => String(c.body ?? "").includes("<!-- review-desk -->"));
  const { body, created_at, updated_at } = comments[at];
  if (created_at !== updated_at) return { reason: "the review was edited after it was posted" };
  if (comments.slice(at + 1).some((c) => /review-desk|blocking|finding/i.test(c.body ?? ""))) return { reason: "a later comment speaks of a review or a finding" };
  const look = comments.findLast((c) => /^\W*Look check:/i.test(c.body ?? ""));
  if (look && !look.body.includes(head)) return { reason: "the look check is for another head, so get a new one first" };
  if (look && !looksFine(look.body)) return { reason: "the look check does not plainly say `small and fine`" };
  const reason = changedSince(git, main, review.head, head);
  if (reason) return { reason };
  const [, reviewer, builder] = body.match(FOOTER);
  // A review can be carried more than once. Name the head a model really read.
  const read = body.match(CARRIED)?.[1] ?? review.head;
  return { body: `<!-- review-desk -->
Clean.
<!-- review-desk: clean ${head} -->
Carried over by \`scripts/desk-gate-carry.mjs\` from the clean review at ${read}. Only main was merged in since, main changed none of the PR's files, and the PR's own changes are identical. No model read this head again.

Reviewer: ${reviewer} · Builder: ${builder} · Head: ${head}

---
_Generated by [Claude Code](https://claude.ai/code)_
` };
}

// Reads the PR after the fetches, decides, and reads it all again right before posting, so a review or a push that lands
// meanwhile stops it. Returns the line to print, and whether the review carries over.
export function run({ number, dryRun, git, api }) {
  if (git("rev-parse", "--is-shallow-repository").trim() !== "false") return { ok: false, line: "This clone is shallow. Run `git fetch --unshallow --filter=blob:none origin` first." };
  git("fetch", "-q", "origin", `pull/${number}/head`);
  git("fetch", "-q", "origin", "main");
  const main = git("rev-parse", "FETCH_HEAD").trim();
  const read = () => {
    const pr = api(`pulls/${number}`);
    const comments = [];
    for (let page = 1; ; page++) {
      const items = api(`issues/${number}/comments?per_page=100&page=${page}`);
      comments.push(...items);
      if (items.length < 100) return { pr, comments };
    }
  };
  const seen = ({ pr, comments }) => JSON.stringify([pr.head.sha, pr.state, pr.draft, pr.base.ref, comments.map((c) => [c.id, c.updated_at, c.body])]);
  const no = (reason) => ({ ok: false, line: `PR ${number} needs a new review: ${reason}.` });
  const first = read();
  if (first.pr.base.ref !== "main") return no(`it is based on ${first.pr.base.ref}, not main`);
  const { body, reason } = carry({ ...first, git, main });
  if (!body) return no(reason);
  if (dryRun) return { ok: true, line: `PR ${number}: the clean review can carry over to ${first.pr.head.sha}. Nothing posted.` };
  if (seen(read()) !== seen(first)) return { ok: false, line: `PR ${number} changed while this ran. Nothing posted: run it again.` };
  return { ok: true, line: `PR ${number}: carried over, ${api(`issues/${number}/comments`, "-f", `body=${body}`).html_url}` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [number, ...flags] = process.argv.slice(2);
  if (!/^\d+$/.test(number ?? "") || flags.some((f) => f !== "--dry-run")) throw new Error("usage: node scripts/desk-gate-carry.mjs <PR> [--dry-run]");
  const api = (path, ...args) => JSON.parse(execFileSync("gh", ["api", `repos/${REPO}/${path}`, ...args], { encoding: "utf8", maxBuffer: 1 << 28 }));
  const { ok, line } = run({ number, dryRun: flags.includes("--dry-run"), git: gitIn(process.cwd()), api });
  console.log(line);
  process.exitCode = ok ? 0 : 1;
}
