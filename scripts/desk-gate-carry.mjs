#!/usr/bin/env node
// Carries a clean review over to a PR's new head when only main was merged in (Jarrod, 2026-12-26, docs/DECISIONS.md).
// Run by any Claude thread, from a full clone, after such an update:  node scripts/desk-gate-carry.mjs <PR> [--dry-run]
// It posts one review comment at the new head that names the reviewed one, or says why the PR needs a new review.
// Everything must hold, and anything it can't read means a new review:
//   - the newest review is clean, complete, by a model other than the builder's, and does not wait for the owner;
//   - every commit since the reviewed head is a merge of a commit on main, and git makes the same merge by itself, so
//     nobody resolved a conflict or slipped a change in;
//   - the PR's own changes against main are the same text as at the reviewed head, line numbers aside.
// It changes nothing else: CI must be green at the new head, and `owner-ok` and `owner-merge` still count for one head only.
// Proof: scripts/desk-gate-carry-prove.mjs.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { ownerAsked, reviewFooter } from "./auto-merge-eligible.mjs";
import { deskGate } from "./desk-gate.mjs";

const REPO = "jarrodjohnson-gif/emberisle";
const SHA = /^[0-9a-f]{40}$/;
const TRUSTED = ["OWNER", "MEMBER", "COLLABORATOR"];
const NAMES = /Reviewer:\s*([^·\r\n]+?)\s*·\s*Builder:\s*([^·\r\n]+?)\s*·\s*Head:/i;

const gitIn = (cwd) => (...args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] });

// The PR's own changes at `head`: its diff from where it left main, without blob names and hunk line numbers, which move
// when main changes another part of the same file. A hunk's context lines stay in, so main editing beside it counts.
function ownChanges(git, main, head) {
  const base = git("merge-base", main, head).trim();
  return git("diff", "--binary", "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv", "-U3", base, head)
    .replace(/^index [0-9a-f]+\.\.[0-9a-f]+/gm, "index")
    .replace(/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@.*$/gm, "@@");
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
  if (ownChanges(git, main, from) !== ownChanges(git, main, to)) return "the PR's own changes are not the same as at the review";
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
  const reason = changedSince(git, main, review.head, head);
  if (reason) return { reason };
  const newest = comments.findLast((c) => String(c.body ?? "").includes("<!-- review-desk -->"));
  const [, reviewer, builder] = newest.body.match(NAMES);
  return { body: `<!-- review-desk -->
Clean.
<!-- review-desk: clean ${head} -->
Carried over by \`scripts/desk-gate-carry.mjs\` from the clean review at ${review.head}. Only main was merged in since, and the PR's own changes are identical. No model read this head again.

Reviewer: ${reviewer} · Builder: ${builder} · Head: ${head}

---
_Generated by [Claude Code](https://claude.ai/code)_
` };
}

function main() {
  const [number, ...flags] = process.argv.slice(2);
  if (!/^\d+$/.test(number ?? "") || flags.some((f) => f !== "--dry-run")) throw new Error("usage: node scripts/desk-gate-carry.mjs <PR> [--dry-run]");
  const git = gitIn(process.cwd());
  const api = (path, ...args) => JSON.parse(execFileSync("gh", ["api", `repos/${REPO}/${path}`, ...args], { encoding: "utf8", maxBuffer: 1 << 28 }));
  if (git("rev-parse", "--is-shallow-repository").trim() !== "false") throw new Error("this clone is shallow: run `git fetch --unshallow --filter=blob:none origin` first");
  const pr = api(`pulls/${number}`);
  if (pr.base.ref !== "main") throw new Error(`PR ${number} is based on ${pr.base.ref}, not main`);
  const comments = [];
  for (let page = 1; ; page++) {
    const items = api(`issues/${number}/comments?per_page=100&page=${page}`);
    comments.push(...items);
    if (items.length < 100) break;
  }
  git("fetch", "-q", "origin", `pull/${number}/head`);
  git("fetch", "-q", "origin", "main");
  const tip = git("rev-parse", "FETCH_HEAD").trim();
  const { body, reason } = carry({ pr, comments, git, main: tip });
  if (!body) {
    console.log(`PR ${number} needs a new review: ${reason}.`);
    process.exitCode = 1;
    return;
  }
  if (flags.includes("--dry-run")) console.log(`PR ${number}: the clean review can carry over to ${pr.head.sha}. Nothing posted.`);
  else console.log(`PR ${number}: carried over, ${api(`issues/${number}/comments`, "-f", `body=${body}`).html_url}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
