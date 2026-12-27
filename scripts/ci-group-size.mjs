// Judges the size of a claude/group-<number> branch, which holds several reviewed PRs (#3048):
//   node scripts/ci-group-size.mjs --base <dir>   <dir> is a checkout of main, already built, as for size-prove.mjs --base
// 1. Each member's growth is measured at its own merge commit, against the commit before it, and must fit the allowance one PR
//    has. So no member hides behind another that shrank a file, and a group is never too big only because it holds many PRs.
// 2. The allowances are main's, with the member's own changes to size-prove.mjs. One member's raise never helps another.
// 3. The ceilings in size-prove.mjs hold for the whole group.
// The branch must be one merge that git made by itself for each member, and nothing else. If it is not, the whole group is judged
// as one PR, as size-prove.mjs --base does, and this says why. Each member also passed size-prove alone, in its own run.
// Run it at the merge of main and the group, with the group's history fetched and dist/ built.
// Proof: scripts/ci-group-size-prove.mjs.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Smaller changes are only new file names inside a chunk. They count, but the line for each member leaves them out.
const NOISE = 10;

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] }).trim();
const quietly = (...args) => spawnSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });
const isOn = (commit, branch) => quietly("merge-base", "--is-ancestor", commit, branch).status === 0;

// The group's members, oldest first, as { commit, before, title, sizeProve }, or a string that says why they can't be told apart.
function members(main, head) {
  const start = git("merge-base", main, head);
  const chain = git("rev-list", "--first-parent", "--reverse", `${start}..${head}`).split("\n").filter(Boolean);
  if (!chain.length) return "the group holds no commit";
  if (chain.some((commit) => git("show", "-s", "--format=%P", commit).split(" ").slice(1).some((parent) => isOn(parent, main)))) return "main was merged into it";
  let before = start;
  const found = [];
  for (const commit of chain) {
    const [tree, title, ...parents] = git("show", "-s", "--format=%T%n%s%n%P", commit).split(/\n/).flatMap((line, i) => (i === 2 ? line.split(" ") : [line]));
    const name = `${commit.slice(0, 8)} (${title})`;
    if (parents.length !== 2) return `${name} is not a merge of one PR`;
    if (parents[0] !== before) return `${name} does not follow the commit before it`;
    const own = quietly("merge-tree", "--write-tree", ...parents);
    if (own.status !== 0 || own.stdout.split("\n")[0] !== tree) return `${name} is not the merge git makes by itself`;
    // main with this member alone, for its size-prove.mjs.
    const alone = quietly("merge-tree", "--write-tree", start, parents[1]);
    if (alone.status !== 0) return `${name} does not merge into main without the members before it`;
    found.push({ commit, before, title, sizeProve: git("show", `${alone.stdout.split("\n")[0]}:scripts/size-prove.mjs`) });
    before = commit;
  }
  return found;
}

const run = (cwd, command, args) => {
  const { status, stdout, stderr } = spawnSync(command, args, { cwd, encoding: "utf8", maxBuffer: 1 << 28 });
  if (status !== 0) throw new Error(`${command} ${args.join(" ")} failed in ${cwd}:\n${stdout}\n${stderr}`);
};
const PACKAGES = ["package.json", "package-lock.json"];
const packages = (commit) => PACKAGES.map((file) => git("rev-parse", `${commit}:${file}`)).join();

// A built copy of a commit, without the pictures in docs/, which no build reads. It shares this checkout's node_modules when the packages match.
function build(commit, dir) {
  mkdirSync(dir);
  execFileSync("git", [`--work-tree=${dir}`, "checkout", commit, "--", ".", ":(exclude,glob)docs/**/*.png", ":(exclude,glob)docs/**/*.jpg"], { env: { ...process.env, GIT_INDEX_FILE: `${dir}.index` }, stdio: "pipe" });
  if (packages(commit) === packages("HEAD")) symlinkSync(path.resolve("node_modules"), path.join(dir, "node_modules"));
  else run(dir, "npm", ["ci"]);
  run(dir, "npm", ["run", "build"]);
}

const i = process.argv.indexOf("--base");
const base = i > 0 && process.argv[i + 1];
if (!base) throw new Error("usage: ci-group-size.mjs --base <dir>");
const sizeProve = (...args) => spawnSync(process.execPath, ["scripts/size-prove.mjs", ...args], { stdio: "inherit" }).status;
const [main, head] = git("show", "-s", "--format=%P", "HEAD").split(" ");
const group = head ? members(main, head) : "HEAD is not a merge of main and the group";
if (typeof group === "string") {
  console.log(`The whole group is judged as one PR: ${group}.`);
  process.exit(sizeProve("--base", base) === 0 ? 0 : 1);
}

console.log(`${group.length} members, each judged by its own growth. The ceilings are for the whole group.`);
const dir = mkdtempSync(path.join(tmpdir(), "emberisle-group-size-"));
let failed = 0;
try {
  build(group[0].before, path.join(dir, "0"));
  for (const [n, { commit, title, sizeProve: rules }] of group.entries()) {
    const [last, here] = [n, n + 1].map((k) => path.join(dir, `${k}`));
    build(commit, here);
    writeFileSync(path.join(here, "scripts/size-prove.mjs"), rules);
    const { stdout, stderr } = spawnSync(process.execPath, ["scripts/size-prove.mjs", "--base", last], { cwd: here, encoding: "utf8" });
    // Only the growth lines: this copy also holds the members before it, so the ceilings are checked on the group below.
    const growth = stdout.split("\n").filter((line) => /^(ok  |FAIL) \S+ growth: /.test(line));
    if (!growth.length) throw new Error(`${title}: size-prove printed no growth\n${stdout}\n${stderr}`);
    const over = growth.filter((line) => line.startsWith("FAIL"));
    const grew = growth.map((line) => line.match(/^.{4} (\S+) growth: .* ([+-]?\d+) B, allowance/)).filter((m) => m && Math.abs(m[2]) >= NOISE).map((m) => `${m[1]} ${m[2]} B`);
    console.log(`${over.length ? "FAIL" : "ok  "} ${title}: ${grew.join(", ") || "no change to speak of"}`);
    for (const line of over) console.log(`       ${line}`);
    failed += over.length ? 1 : 0;
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
const ceilings = sizeProve();
if (failed || ceilings !== 0) process.exit(1);
console.log(`ci-group-size: ${group.length} members each inside one PR's allowance, and the group inside every ceiling`);
