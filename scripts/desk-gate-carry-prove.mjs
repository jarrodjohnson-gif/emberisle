// scripts/desk-gate-carry.mjs carries a clean review over only when main alone was merged in and the PR is unchanged.
// Real git in a temporary repository, one branch per case. What it posts must pass desk-gate and auto-merge's reader.
// Run: npm run desk-gate-carry-prove
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { reviewFooter } from "./auto-merge-eligible.mjs";
import { carry } from "./desk-gate-carry.mjs";
import { deskGate } from "./desk-gate.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "emberisle-carry-"));
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const git = (...args) => execFileSync("git", args, { cwd: dir, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const lines = (n, edit = {}) => Array.from({ length: n }, (_, i) => edit[i] ?? `line ${i}`).join("\n") + "\n";
const put = (file, text) => writeFileSync(path.join(dir, file), text);
const commit = (message) => { git("add", "-A"); git("commit", "-q", "-m", message); return git("rev-parse", "HEAD").trim(); };

const review = (head, { reviewer = "Claude Sonnet 5.6", builder = "Claude Opus 5.6", text = "Clean.", clean = true } = {}) => ({
  author_association: "OWNER",
  body: `<!-- review-desk -->\n${text}\n${clean ? `<!-- review-desk: clean ${head} -->\n` : ""}Reviewer: ${reviewer} · Builder: ${builder} · Head: ${head}`,
});

try {
  git("init", "-q", "-b", "main");
  put("a.txt", lines(60)); put("b.txt", lines(20));
  const start = commit("start");
  git("checkout", "-q", "-b", "pr");
  put("a.txt", lines(60, { 40: "the PR" }));
  const reviewed = commit("the PR's change");
  // Main changes another file, and adds lines at the top of the PR's file, so the PR's hunk only moves down.
  git("checkout", "-q", "main");
  put("b.txt", lines(20, { 3: "main" })); put("a.txt", "new first line\n" + lines(60));
  const far = commit("main moves on");
  git("checkout", "-q", "-b", "main-near", start);
  put("a.txt", lines(60, { 42: "main, beside the PR's line" }));
  const near = commit("main edits beside the PR's line");
  git("checkout", "-q", "-b", "main-conflict", start);
  put("a.txt", lines(60, { 40: "main, the same line" }));
  const same = commit("main edits the PR's own line");

  const open = (sha) => ({ state: "open", draft: false, head: { sha } });
  const branch = (name, build) => { git("checkout", "-q", "-b", name, reviewed); build(); return git("rev-parse", "HEAD").trim(); };
  const updated = branch("updated", () => git("merge", "-q", "--no-edit", far));
  const refused = (what, args, reason) => {
    const got = carry({ pr: open(updated), comments: [review(reviewed)], git, main: far, ...args });
    assert.equal(got.body, undefined, `${what}: not carried over`);
    assert.match(got.reason, reason, what);
    console.log(`ok refused: ${what}`);
  };

  const { body, reason } = carry({ pr: open(updated), comments: [review(reviewed)], git, main: far });
  assert.equal(reason, undefined, "main merged in, the PR unchanged");
  const posted = [review(reviewed), { author_association: "OWNER", body }];
  assert.equal(deskGate(open(updated), posted).state, "success", "desk-gate takes the carried review");
  assert.deepEqual(reviewFooter(posted), { reviewer: "sonnet56", builder: "opus56", head: updated, clean: true }, "auto-merge reads the same models at the new head");
  assert.ok(body.includes(reviewed), "it names the head that was read");
  console.log("ok carried over: main merged in, the PR's lines only moved down");

  const noise = carry({ pr: open(updated), comments: [review(reviewed), { ...review(reviewed, { reviewer: "Someone" }), author_association: "NONE" }], git, main: far });
  assert.ok(noise.body.includes("Reviewer: Claude Sonnet 5.6 ·"), "a stranger's later copy changes nothing");
  const other = branch("extra-commit", () => { git("merge", "-q", "--no-edit", far); put("c.txt", "more\n"); commit("one more change"); });
  refused("a commit after the merge", { pr: open(other) }, /not a merge of main/);
  const evil = branch("changed-merge", () => { git("merge", "-q", "--no-edit", "--no-commit", far); put("b.txt", "slipped in\n"); commit("Merge branch 'main'"); });
  refused("a change slipped into the merge commit", { pr: open(evil) }, /git's own merge does not make/);
  const solved = branch("conflict", () => { try { git("merge", "-q", "--no-edit", same); } catch { put("a.txt", lines(60, { 40: "the PR" })); commit("Merge branch 'main'"); } });
  refused("a conflict resolved by hand", { pr: open(solved), main: same }, /resolved it by hand/);
  const beside = branch("beside", () => git("merge", "-q", "--no-edit", near));
  refused("main edited the lines beside the PR's change", { pr: open(beside), main: near }, /not the same/);
  const foreign = branch("foreign", () => { git("checkout", "-q", "-b", "side", start); put("d.txt", "side\n"); const side = commit("not on main"); git("checkout", "-q", "foreign"); git("merge", "-q", "--no-edit", side); });
  refused("a merge of a branch that is not main", { pr: open(foreign) }, /not on main/);
  git("checkout", "-q", "-b", "rebased", far); git("cherry-pick", reviewed);
  refused("a rebase", { pr: open(git("rev-parse", "HEAD").trim()) }, /rebased or rewritten/);
  refused("the same head", { pr: open(reviewed) }, /already at this head/);

  refused("a review with findings", { comments: [review(reviewed, { clean: false, text: "1 blocking finding." })] }, /not clean/);
  refused("a newer review with findings", { comments: [review(reviewed), review(reviewed, { clean: false, text: "1 blocking finding." })] }, /not clean/);
  refused("the builder's own model", { comments: [review(reviewed, { reviewer: "Opus 5.6" })] }, /same model/);
  refused("a review that waits for the owner", { comments: [review(reviewed, { text: "Clean.\nWaiting on Jarrod for the look." })] }, /waits for the owner/);
  refused("a stranger's review", { comments: [{ ...review(reviewed), author_association: "NONE" }] }, /no complete footer/);
  refused("no review", { comments: [] }, /no complete footer/);
  refused("a draft", { pr: { ...open(updated), draft: true } }, /not open and ready/);
  console.log("desk-gate-carry-prove: PASS");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
