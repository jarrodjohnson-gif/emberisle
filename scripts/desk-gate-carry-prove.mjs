// scripts/desk-gate-carry.mjs carries a clean review over only when main alone was merged in and the PR is unchanged.
// Real git in a temporary repository, one branch per case. What it posts must pass desk-gate and auto-merge's reader.
// Run: npm run desk-gate-carry-prove
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { reviewFooter } from "./auto-merge-eligible.mjs";
import { carry, run } from "./desk-gate-carry.mjs";
import { deskGate } from "./desk-gate.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "emberisle-carry-"));
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const git = (...args) => execFileSync("git", args, { cwd: dir, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const lines = (n, edit = {}) => Array.from({ length: n }, (_, i) => edit[i] ?? `line ${i}`).join("\n") + "\n";
const put = (file, text) => writeFileSync(path.join(dir, file), text);
const commit = (message) => { git("add", "-A"); git("commit", "-q", "-m", message); return git("rev-parse", "HEAD").trim(); };

const review = (head, { reviewer = "Claude Sonnet 5.6", builder = "Claude Opus 5.6", text = "Clean.", clean = true } = {}) => ({
  author_association: "OWNER", created_at: "t1", updated_at: "t1",
  body: `<!-- review-desk -->\n${text}\n${clean ? `<!-- review-desk: clean ${head} -->\n` : ""}Reviewer: ${reviewer} · Builder: ${builder} · Head: ${head}`,
});

try {
  git("init", "-q", "-b", "main");
  put("a.txt", lines(60)); put("b.txt", lines(20));
  const start = commit("start");
  git("checkout", "-q", "-b", "pr");
  put("a.txt", lines(60, { 40: "the PR" }));
  const reviewed = commit("the PR's change");
  // Main changes another file.
  git("checkout", "-q", "main");
  put("b.txt", lines(20, { 3: "main" }));
  const far = commit("main moves on");
  git("checkout", "-q", "-b", "main-near", start);
  put("a.txt", "new first line\n" + lines(60));
  const near = commit("main edits the top of the PR's file");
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
  const mine = { author_association: "OWNER", created_at: "t2", updated_at: "t2", body };
  const posted = [review(reviewed), mine];
  assert.equal(deskGate(open(updated), posted).state, "success", "desk-gate takes the carried review");
  assert.deepEqual(reviewFooter(posted), { reviewer: "sonnet56", builder: "opus56", head: updated, clean: true }, "auto-merge reads the same models at the new head");
  assert.ok(body.includes(reviewed), "it names the head that was read");
  console.log("ok carried over: main merged in, none of the PR's files changed");

  const noise = carry({ pr: open(updated), comments: [review(reviewed), { ...review(reviewed, { reviewer: "Someone" }), author_association: "NONE" }], git, main: far });
  assert.ok(noise.body.includes("Reviewer: Claude Sonnet 5.6 ·"), "a stranger's later copy changes nothing");
  const other = branch("extra-commit", () => { git("merge", "-q", "--no-edit", far); put("c.txt", "more\n"); commit("one more change"); });
  refused("a commit after the merge", { pr: open(other) }, /not a merge of main/);
  const evil = branch("changed-merge", () => { git("merge", "-q", "--no-edit", "--no-commit", far); put("b.txt", "slipped in\n"); commit("Merge branch 'main'"); });
  refused("a change slipped into the merge commit", { pr: open(evil) }, /git's own merge does not make/);
  const solved = branch("conflict", () => { try { git("merge", "-q", "--no-edit", same); } catch { put("a.txt", lines(60, { 40: "the PR" })); commit("Merge branch 'main'"); } });
  refused("a conflict resolved by hand", { pr: open(solved), main: same }, /resolved it by hand/);
  const beside = branch("beside", () => git("merge", "-q", "--no-edit", near));
  refused("main edited another part of the PR's file", { pr: open(beside), main: near }, /main changed a file/);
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

  const note = (body, author_association = "OWNER") => ({ author_association, created_at: "t2", updated_at: "t2", body });
  refused("a later review whose header has no spaces", { comments: [review(reviewed), note("<!--review-desk-->\n1 problem.")] }, /later comment/);
  refused("a later comment with a finding", { comments: [review(reviewed), note("One blocking bug here.")] }, /later comment/);
  refused("a review edited after posting", { comments: [{ ...review(reviewed), updated_at: "t9" }] }, /edited/);
  refused("a look check at the old head", { comments: [note(`Look check: small and fine at ${reviewed}`), review(reviewed)] }, /look check/);
  const looked = carry({ pr: open(updated), comments: [review(reviewed), note(`Look check: small and fine at ${updated}`), note("a blocking finding", "NONE")], git, main: far });
  assert.ok(looked.body, "a look check at the new head, and a stranger's comment, change nothing");
  // The verdict counts too, in each way look checks really write it.
  const verdict = (text) => carry({ pr: open(updated), comments: [review(reviewed), note(text)], git, main: far });
  for (const text of [
    `Look check: \`small and fine\`\nHead: ${updated}\nRound 1 said "small, change needed".`,
    `Look check: small and fine.\nHead: ${updated}`,
    `Look check: small and fine, at head ${updated} (Fable 5.2).`,
    `Look check: head \`${updated}\` (issue #1)\n\n**Verdict: small and fine**`,
    `Look check: head ${updated}\nVerdict: \`small and fine\``,
  ]) assert.ok(verdict(text).body, `carried: ${text}`);
  for (const text of [
    `Look check: \`small, change needed\`\nHead: ${updated}`,
    `Look check: **big**\nHead: ${updated}`,
    `Look check: head ${updated}\n**Verdict: small, change needed**`,
    `Look check: head ${updated}\nVerdict: \`big\``,
    `Look check: small and fine\nHead: ${updated}\nVerdict: big`,
    `Look check: big\nHead: ${updated}\nVerdict: small and fine`,
    `Look check: big at ${updated}\nVerdict: small and fine`,
    `Look check: small and fine once the gap is closed\nHead: ${updated}`,
    `Look check: head ${updated}\nThe last look check said \`small and fine\`.`,
    `Look check: head ${updated}\n> Verdict: small and fine`,
    `Look check: head ${updated}`,
  ]) {
    const { body, reason } = verdict(text);
    assert.equal(body, undefined, `refused: ${text}`);
    assert.match(reason, /does not plainly say/);
  }
  const quoted = carry({ pr: open(updated), comments: [review(reviewed, { text: "Clean.\nShape: Reviewer: <model> · Builder: <model> · Head: <sha>" })], git, main: far });
  assert.ok(quoted.body.includes("Reviewer: Claude Sonnet 5.6 · Builder: Claude Opus 5.6 ·"), "the names come from the real footer");

  // Main swaps two alike functions. Git merges cleanly and the PR's edit lands in the other one.
  // Git lines files up by their rarest lines, so the two names also stand in a list below, more often than the shared lines.
  const same4 = (from) => Array.from({ length: 4 }, (_, i) => `  same${from + i}();\n`).join("");
  const block = (name, line) => `${name} = () => {\n${same4(0)}  ${line}\n${same4(4)}}\n`;
  const names = "// index\n" + "solo = () => {\nbots = () => {\n".repeat(3);
  const pair = (...blocks) => blocks.join("") + names;
  git("checkout", "-q", "main"); put("swap.js", pair(block("solo", "x();"), block("bots", "x();"))); const twins = commit("two alike functions");
  git("checkout", "-q", "-b", "swap-pr"); put("swap.js", pair(block("solo", "y();"), block("bots", "x();"))); const edited = commit("the PR edits solo");
  git("checkout", "-q", "-b", "swap-main", twins); put("swap.js", pair(block("bots", "x();"), block("solo", "x();"))); const swapped = commit("main swaps them");
  git("checkout", "-q", "swap-pr"); git("merge", "-q", "--no-edit", swapped);
  assert.match(git("show", "HEAD:swap.js"), /^bots = \(\) => \{\n(?:  same\d\(\);\n){4}  y\(\);/, "the fixture's clean merge does move the edit");
  refused("main moved the PR's lines into another function", { pr: open(git("rev-parse", "HEAD").trim()), comments: [review(edited)], main: swapped }, /main changed a file/);

  // A second update from main carries again, and still names the head a model read.
  git("checkout", "-q", "main"); put("e.txt", "more\n"); const later = commit("main moves on again");
  git("checkout", "-q", "updated"); git("merge", "-q", "--no-edit", later);
  const again = carry({ pr: open(git("rev-parse", "HEAD").trim()), comments: posted, git, main: later });
  assert.ok(again.body?.includes(`from the clean review at ${reviewed}.`), "a second carry names the head that was read");
  console.log("ok carried over twice: it still names the head that was read");

  // The whole run, against a pretend GitHub. `during` acts between the first read and the last one.
  const whole = ({ during = () => {}, base = "main", shallow = "false", dryRun = false }) => {
    const state = { pr: { ...open(updated), base: { ref: base } }, comments: [{ id: 1, ...review(reviewed) }], posts: [], reads: 0 };
    const api = (url, ...args) => {
      if (args.length) { state.posts.push(args[1]); return { html_url: "posted" }; }
      if (url.startsWith("pulls/")) { if (++state.reads === 2) during(state); return structuredClone(state.pr); }
      return structuredClone(state.comments);
    };
    const fake = (...args) => args[0] === "fetch" ? "" : args[1] === "--is-shallow-repository" ? shallow : args[1] === "FETCH_HEAD" ? far : git(...args);
    return { ...run({ number: 7, dryRun, git: fake, api }), posts: state.posts.length };
  };
  assert.deepEqual(whole({}), { ok: true, line: "PR 7: carried over, posted", posts: 1 });
  assert.equal(whole({ dryRun: true }).posts, 0, "a dry run posts nothing");
  for (const [what, args, line] of [
    ["a review lands meanwhile", { during: (s) => s.comments.push({ id: 2, ...review(reviewed, { clean: false, text: "1 blocking finding." }) }) }, /changed while this ran/],
    ["a push lands meanwhile", { during: (s) => { s.pr.head.sha = other; } }, /changed while this ran/],
    ["another base branch", { base: "other" }, /not main/],
    ["a shallow clone", { shallow: "true" }, /shallow/],
  ]) {
    const got = whole(args);
    assert.deepEqual([got.ok, got.posts], [false, 0], what);
    assert.match(got.line, line, what);
    console.log(`ok nothing posted: ${what}`);
  }
  console.log("desk-gate-carry-prove: PASS");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
