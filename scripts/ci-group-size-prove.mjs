// A claude/group-<number> branch is judged by each member's own growth, and by the ceilings as a whole (#3048).
// Runs the real scripts/ci-group-size.mjs and size-prove.mjs on made-up repos whose build writes chunks of a chosen size.
// 1. Members that each fit pass together, where the same growth in one PR fails. The same members past a ceiling fail.
// 2. A member over its allowance fails, even beside one that shrinks the file, and in either order.
// 3. A member's own raise in size-prove.mjs counts for it alone, in either order.
// 4. A branch that is not one clean merge for each member is judged as one PR, and the reason is printed.
// 5. ci.yml runs it for group branches only, and size-prove --base for every other PR.
// No network, no browser. Run: npm run ci-group-size-prove
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const RULES = "scripts/size-prove.mjs";
const rules = readFileSync(RULES, "utf8");
const chunks = [...rules.slice(rules.indexOf("const CEILINGS"), rules.indexOf("// Growth allowance")).matchAll(/^  \{ name: "([^"]+)", gzipBytes: (\d+)/gm)].map(([, name, max]) => ({ name, max: Number(max) }));
assert.ok(chunks.length > 20 && chunks.some((c) => c.name === "index"), "read the chunk list of size-prove.mjs");
const INDEX_MAX = chunks.find((c) => c.name === "index").max;
assert.match(rules, /^  index: 400,$/m, "index may grow by 400 B in one PR");

// Every file under parts/<chunk>/ says how many random bytes it adds to that chunk, so gzip can't shrink them.
const BUILD = `import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/assets", { recursive: true });
for (const chunk of readdirSync("parts")) {
  const bytes = readdirSync("parts/" + chunk).sort().map((part) => {
    const size = Number(readFileSync("parts/" + chunk + "/" + part, "utf8")), blocks = [];
    for (let i = 0; i * 32 < size; i++) blocks.push(createHash("sha256").update(chunk + part + i).digest());
    return Buffer.concat(blocks).subarray(0, size);
  });
  writeFileSync("dist/assets/" + chunk + "-AAAAAAAA.js", Buffer.concat(bytes));
}
`;
const root = mkdtempSync(path.join(tmpdir(), "emberisle-group-size-prove-"));
let made = 0;

// A repo whose main has an index chunk of `index` bytes. Each member is a branch from main: { name: { file: text } }.
function repo(members, index = 100_000) {
  const dir = path.join(root, `${made++}`);
  const write = (files, at = dir) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(at, file)), { recursive: true });
      writeFileSync(path.join(at, file), `${text}`);
    }
  };
  const git = (...args) => {
    const r = spawnSync("git", ["-c", "user.name=x", "-c", "user.email=x@x", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stdout}${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (message, files) => { write(files); git("add", "-A"); git("commit", "-qm", message); };
  mkdirSync(dir);
  git("init", "-qb", "main");
  write(Object.fromEntries(chunks.map(({ name }) => [`parts/${name}/a`, name === "index" ? index : 100])));
  write({ "package.json": JSON.stringify({ type: "module", scripts: { build: "node build.mjs" } }), "package-lock.json": "{}", "build.mjs": BUILD, ".gitignore": "dist\nnode_modules\n", "docs/x.md": "x" });
  for (const file of [RULES, "scripts/ci-group-size.mjs"]) { mkdirSync(path.join(dir, "scripts"), { recursive: true }); cpSync(file, path.join(dir, file)); }
  git("add", "-A"); git("commit", "-qm", "main");
  for (const [name, files] of Object.entries(members)) { git("switch", "-qc", name, "main"); commit(name, files); }
  return {
    dir, git, commit,
    // Merges the members in this order, then judges the merge of main and the group, as CI does.
    judge(order, extra = () => {}) {
      git("switch", "-qC", "claude/group-1", "main");
      for (const name of order) git("merge", "-q", "--no-ff", "-m", name, name);
      extra();
      git("switch", "-q", "--detach", "main");
      git("merge", "-q", "--no-ff", "-m", "merge the group", "claude/group-1");
      const base = path.join(root, `${made++}-base`);
      git("worktree", "add", "-q", "--detach", base, "main");
      for (const cwd of [base, dir]) assert.equal(spawnSync("npm", ["run", "build"], { cwd }).status, 0);
      const go = (...args) => { const r = spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8" }); return { code: r.status, out: r.stdout + r.stderr }; };
      return { group: go("scripts/ci-group-size.mjs", "--base", base), plain: go(RULES, "--base", base) };
    },
  };
}
const index = (part, size) => ({ [`parts/index/${part}`]: size });
const both = [["one", "two"], ["two", "one"]];

try {
  const three = { one: index("b", 300), two: index("c", 300), three: index("d", 300) };
  const names = Object.keys(three);
  let r = repo(three).judge(names);
  assert.equal(r.group.code, 0, r.group.out);
  assert.match(r.group.out, /^ok   two: index \+300 B$/m);
  assert.equal(r.plain.code, 1, "the same growth in one PR fails");
  r = repo(three, INDEX_MAX - 700).judge(names);
  assert.equal(r.group.code, 1, "past the ceiling, the group fails");
  assert.match(r.group.out, /^FAIL index: .* over\)$/m);
  assert.doesNotMatch(r.group.out, /^FAIL (one|two|three)/m, "though each member fits");
  console.log("ok   three members of +300 B pass where one PR of +900 B fails, and the ceiling still holds the group");

  for (const order of both) {
    r = repo({ one: index("b", 600), two: index("a", 99_000) }).judge(order);
    assert.equal(r.plain.code, 0, "judged as one PR, the shrink would hide the growth");
    assert.equal(r.group.code, 1, `${order}: a member over its allowance fails`);
    assert.match(r.group.out, /^FAIL one: index \+600 B$/m);
    assert.match(r.group.out, /^ok   two: index -1000 B$/m);
  }
  console.log("ok   a member of +600 B fails beside one of -1000 B, in either order");

  const raised = { ...index("b", 600), [RULES]: rules.replace("\n  index: 400,\n", "\n  index: 700,\n") };
  for (const order of both) {
    r = repo({ one: raised, two: index("c", 300) }).judge(order);
    assert.equal(r.group.code, 0, `${order}: a member's own raise counts for it\n${r.group.out}`);
    r = repo({ one: raised, two: index("c", 600) }).judge(order);
    assert.equal(r.group.code, 1);
    assert.match(r.group.out, /^ok   one: /m);
    assert.match(r.group.out, /^FAIL two: index \+600 B$/m, `${order}: and for no other`);
  }
  console.log("ok   a member's own raise in size-prove.mjs counts for it alone, in either order");

  const group = repo(three);
  const whole = (label, why, extra, order = names) => {
    const { group: got } = group.judge(order, extra);
    assert.match(got.out, why, `${label}: says why`);
    assert.equal(got.code, 1, `${label}: judged as one PR of +900 B or more`);
  };
  whole("a commit on top", /^The whole group is judged as one PR: \w{8} \(fix\) is not a merge of one PR\.$/m, () => group.commit("fix", index("e", 10)));
  whole("a squashed member", /\(squash\) is not a merge of one PR\./, () => { group.git("merge", "-q", "--squash", "three"); group.git("commit", "-qm", "squash"); }, ["one", "two"]);
  whole("a merge with a change slipped in", /\(three\) is not the merge git makes by itself\./, () => { group.commit("x", index("e", 10)); group.git("reset", "-q", "--soft", "HEAD^"); group.git("commit", "-q", "--amend", "--no-edit"); });
  group.git("switch", "-q", "main"); group.commit("main moves", { "docs/y.md": "y" });
  whole("main merged in", /: main was merged into it\./, () => { group.git("reset", "-q", "--hard", "main^"); for (const n of names) group.git("merge", "-q", "--no-ff", "-m", n, n); group.git("merge", "-q", "--no-ff", "-m", "main", "main"); });
  console.log("ok   a branch that is not one clean merge for each member is judged as one PR, and says why");
} finally {
  rmSync(root, { recursive: true, force: true });
}

const build = readFileSync(".github/workflows/ci.yml", "utf8").match(/^  build:\n[\s\S]*?(?=^  \w[\w-]*:\n)/m)[0].split(/(?=^      - )/m);
const PR = "needs.changes.outputs.docs_only != 'true' && github.event_name == 'pull_request'";
const step = (command) => { const found = build.filter((s) => s.includes(command)); assert.equal(found.length, 1, `one step runs ${command}`); return found[0].match(/^      - if: (.+)$/m)[1]; };
assert.equal(step('node scripts/ci-group-size.mjs --base "$RUNNER_TEMP/base"'), `${PR} && startsWith(github.head_ref, 'claude/group-')`);
assert.equal(step('node scripts/size-prove.mjs --base "$RUNNER_TEMP/base"'), `${PR} && !startsWith(github.head_ref, 'claude/group-')`);
console.log("ok   ci.yml: group branches are judged by member, every other PR as before");
console.log("ci-group-size-prove: all passed");
