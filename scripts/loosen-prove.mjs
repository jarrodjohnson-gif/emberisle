// #924: flag a pull request that loosens a proof (AGENTS.md rule 7). For each *-prove.mjs in scripts/ or server/ changed
// between the base and HEAD, fail on a removed or edited check line, a new `.skip`, fewer checks, an added
// process.exit(0) or process.exitCode = 0, or a deleted proof.
// A check is assert(...), assert.x(...), expect(...), check(...), fail(...), throw, process.exit(1) or process.exitCode = 1.
// Comments (/* */ blocks and whole // lines) are removed first, so a commented-out check counts as removed. A comment mark
// inside a string, a template literal or a regular expression starts no comment, and a check moved into one of those, or
// into a trailing comment, counts as removed.
// Advisory: CI runs it as the non-required `loosen` job. It does not replace a human review of REVIEWING.md item 4.
// A check that continues past its line is compared from the start of that line (so a guard before the token is seen)
// through the matching close parenthesis of its call and of any call chained to it, like expect(x).toBe(1) (so a
// tolerance on a later line is seen). Parentheses inside strings, template literals and regular expressions do not count. Whitespace outside those literals is squeezed, so a reformat is the
// same call. A call that opens and closes on one line is still that whole line.
// #947 retirement: a proof whose feature was removed on purpose may be deleted only when docs/retired-proofs.json on the
// base already lists that exact path, so the owner lists it in an earlier PR. A rename away from *-prove.mjs still fails,
// listed or not, and a listed proof that is edited rather than deleted is compared like any other.
// Guard proofs cannot be retired, and a retired path cannot be reused by an added or renamed proof. Each entry copies
// an exact dated decision row naming its file in backticks; that row must already exist in docs/DECISIONS.md on the base.
// The list is owner-only: any change to it fails unless the PR's author and the account that started the run are both
// the repo owner, read from GitHub's event payload as label-commands.yml does for its owner-only labels. The one
// exception is creating it with no entries where the base has none: an empty list lets no proof go. CI runs the base's
// copy of this file and reads the list from the base, so a PR can change neither the rule nor the list that judges it.
// Outside Actions there is no payload, so a local run fails any owner-only change to the list.
// Also proves the check itself on inline fixtures.
// Run: npm run loosen-prove [-- --base <commit>]   (default base: git merge-base origin/main HEAD)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const CHECK = /\bassert(?:\.\w+)?\s*\(|\bexpect\s*\(|\bcheck\s*\(|\bfail\s*\(|\bthrow\b|process\.exit\(\s*1\s*\)|process\.exitCode\s*=\s*1\b/g;
const PASS_EXIT = /process\.exit\(\s*0?\s*\)|process\.exitCode\s*=\s*0\b/g;
const SKIP = /\.skip\b/g;
const PROOF = /^(scripts|server)\/[^/]+-prove\.mjs$/;
const RETIRED = "docs/retired-proofs.json";
const DECISIONS = "docs/DECISIONS.md";
const GUARDS = new Set(["scripts/loosen-prove.mjs", "scripts/registered-prove.mjs"]);

const count = (text, re) => text.match(re)?.length ?? 0;

// The kind of every character of `src`. Code inside a template's ${} is CODE. A slash starts a regular expression only
// where a value may start and when it closes on its line; anywhere else it divides.
const [CODE, STRING, TEMPLATE, REGEX, LINE_COMMENT, BLOCK_COMMENT] = [0, 1, 2, 3, 4, 5];
const REGEX_LITERAL = /\/(?![*/])(?:[^\\/[\n]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*/y;
const BEFORE_VALUE = /(?:^|[^\w$.])(?:return|typeof|case|in|of|delete|void|throw|new|else|do|instanceof|yield|await)$/;
const BEFORE_BODY = /(?:^|[^\w$.])(?:if|while|for|for await)\s*$/;
export function kinds(src) {
  const kind = new Uint8Array(src.length);
  const braces = []; // one entry per open brace: true when it is a template's ${
  const parens = []; // one entry per open parenthesis: true when it follows if, while or for
  let valueNext = true;
  let i = 0;
  const take = (end, k) => {
    kind.fill(k, i, end);
    i = end;
  };
  // The end of a quoted run that starts at `from`: past its closing `quote`, or before `stop`.
  const quoted = (from, quote, stop) => {
    let j = from;
    while (j < src.length && src[j] !== quote && !src.startsWith(stop, j)) j += src[j] === "\\" ? 2 : 1;
    return Math.min(src.length, src[j] === quote ? j + 1 : j);
  };
  const template = () => {
    const end = quoted(i + 1, "`", "${");
    const opens = src.startsWith("${", end);
    if (opens) braces.push(true);
    take(opens ? end + 2 : end, TEMPLATE);
    valueNext = opens;
  };
  while (i < src.length) {
    const c = src[i];
    if (src.startsWith("//", i)) {
      const end = src.indexOf("\n", i);
      take(end < 0 ? src.length : end, LINE_COMMENT);
    } else if (src.startsWith("/*", i)) {
      const end = src.indexOf("*/", i + 2);
      take(end < 0 ? src.length : end + 2, BLOCK_COMMENT);
    } else if (c === "'" || c === '"') {
      take(quoted(i + 1, c, "\n"), STRING);
      valueNext = false;
    } else if (c === "`" || (c === "}" && braces.pop())) {
      template();
    } else if (c === "/" && valueNext && ((REGEX_LITERAL.lastIndex = i), REGEX_LITERAL.test(src))) {
      take(REGEX_LITERAL.lastIndex, REGEX);
      valueNext = false;
    } else if (src.startsWith("++", i) || src.startsWith("--", i)) {
      i += 2; // the value is before or after it, so what may come next stays as it was
    } else {
      const last = src.slice(Math.max(0, i - 12), i);
      if (c === "{") braces.push(false);
      if (c === "(") parens.push(BEFORE_BODY.test(last));
      if (c === ")") valueNext = Boolean(parens.pop());
      else if (/[\w$]/.test(c)) valueNext = BEFORE_VALUE.test(last + c);
      else if (/\S/.test(c)) valueNext = c !== "]";
      i++;
    }
  }
  return kind;
}

// The text without comments: no /* */ blocks, no lines that are only a // comment. Every line is trimmed.
const code = (text) => {
  const kind = kinds(text);
  const bare = [...Array(text.length).keys()].filter((i) => kind[i] !== BLOCK_COMMENT);
  const lines = [[]];
  for (const i of bare) {
    if (text[i] === "\n") lines.push([]);
    else lines.at(-1).push(i);
  }
  return lines
    .filter((line) => kind[line.find((i) => /\S/.test(text[i]))] !== LINE_COMMENT)
    .map((line) => line.map((i) => text[i]).join("").trim())
    .join("\n");
};

// The offset of the parenthesis that closes the first call at or after `from`, or null. Only characters of the kind at
// `from` count, and a call inside a literal or a comment ends with it.
const callClose = (src, kind, from) => {
  let depth = 0;
  for (let i = from; i < src.length; i++) {
    if (kind[from] === TEMPLATE ? src[i] === "`" : kind[from] !== CODE && kind[i] !== kind[from]) return null;
    if (kind[i] !== kind[from]) continue;
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth <= 0) return depth ? null : i;
    else if (src[i] === ";" && !depth) return null;
  }
  return null;
};

// The last offset of the chain after a call that closes at `end`: `.not.toBe(1)`, also on later lines.
const chainEnd = (src, kind, end) => {
  const link = /\s*\??\.\s*[\w$]+(\s*\()?/y;
  for (;;) {
    link.lastIndex = end + 1;
    const m = link.exec(src);
    if (!m) return end;
    const next = m[1] ? callClose(src, kind, link.lastIndex - 1) : link.lastIndex - 1;
    if (next == null) return end;
    end = next;
  }
};

// Code without its spaces and // comments; literals keep theirs.
const squeeze = (src, kind, from, to) => {
  let out = "";
  for (let i = from; i <= to; i++) if (kind[i] !== LINE_COMMENT && (kind[i] !== CODE || /\S/.test(src[i]))) out += src[i];
  return out;
};

// One entry per check: { text, squeezed, live }. A check that stays on its line has that whole line as its text, and
// `squeezed` is the same call as it would read if it continued, or null. A check that continues has the squeezed text from
// the start of its line through the end of its call. live: false when the check is text in a literal or a comment.
const checkUnits = (src) => {
  const kind = kinds(src);
  const units = [];
  const emitted = new Set();
  const found = [...src.matchAll(CHECK)];
  for (const m of found) {
    const start = src.lastIndexOf("\n", m.index - 1) + 1;
    const stop = src.indexOf("\n", m.index) < 0 ? src.length : src.indexOf("\n", m.index);
    const open = m.index + (m[0].endsWith("(") ? m[0].length - 1 : 0);
    const close = m[0].includes("exitCode") ? null : callClose(src, kind, open);
    const end = close == null ? null : chainEnd(src, kind, close);
    if (end != null && end >= stop) {
      units.push({ text: squeeze(src, kind, start, end), squeezed: null, live: kind[m.index] === CODE });
      continue;
    }
    if (emitted.has(start)) continue;
    emitted.add(start);
    const onLine = found.filter((o) => o.index >= start && o.index < stop);
    const text = src.slice(start, stop);
    const squeezed = end == null || onLine.some((o) => o.index > end) ? null : squeeze(src, kind, start, end);
    units.push({ text, squeezed: squeezed === text ? null : squeezed, live: onLine.some((o) => kind[o.index] === CODE) });
  }
  return units;
};

// Returns the reasons `after` is looser than `before` (empty when it is not).
export function loosened(before, after) {
  const [bText, aText] = [code(before), code(after)];
  const reasons = [];
  const left = checkUnits(aText);
  for (const unit of checkUnits(bText)) {
    const find = (same) => left.findIndex((u) => u.live === unit.live && same(u));
    const l = unit.text;
    let i = find((u) => u.text === l);
    if (i < 0 && unit.squeezed) i = find((u) => u.text === unit.squeezed);
    if (i < 0) i = find((u) => u.squeezed === l);
    if (i < 0) reasons.push(`removed or edited check line: ${l}`);
    else left.splice(i, 1);
  }
  for (const [what, re, rose] of [
    [".skip count", SKIP, true],
    ["check count", CHECK, false],
    ["process.exit(0) / process.exitCode = 0 count", PASS_EXIT, true],
  ]) {
    const [n0, n1] = [count(bText, re), count(aText, re)];
    if (rose ? n1 > n0 : n1 < n0) reasons.push(`${what} ${rose ? "rose" : "fell"} from ${n0} to ${n1}`);
  }
  return reasons;
}

// The proofs the base's retirement list lets a PR delete, as path -> entry. A missing list is empty; a malformed one throws.
export function retiredProofs(text) {
  const listed = new Map();
  if (text == null) return listed;
  const list = JSON.parse(text);
  if (!Array.isArray(list?.entries)) throw new Error('no "entries" array');
  list.entries.forEach((e, i) => {
    const bad = !PROOF.test(e?.file ?? "") ? "file" : !/^\d{4}-\d{2}-\d{2}$/.test(e.date ?? "") ? "date"
      : !Number.isInteger(e.issue) || e.issue < 1 ? "issue" : typeof e.reason !== "string" || !e.reason.trim() ? "reason" : null;
    if (bad) throw new Error(`entry ${i} has no valid ${bad}`);
    if (GUARDS.has(e.file)) throw new Error(`entry ${i} cannot retire a proof guard`);
    if (typeof e.decision !== "string" || !/^\| \d{4}-\d{2}-\d{2} \|.+\|$/.test(e.decision)
      || !e.decision.includes(`\`${e.file}\``)) throw new Error(`entry ${i} has no valid decision row naming its file`);
    listed.set(e.file, e);
  });
  return listed;
}

function decisionRows(retired, decisions) {
  const rows = new Set((decisions ?? "").split("\n"));
  for (const e of retired.values()) {
    if (!rows.has(e.decision)) throw new Error(`decision row for ${e.file} is missing from ${DECISIONS} on the base`);
  }
}

// Both authorization documents come from the same base ref. HEAD cannot authorize its own deletion.
export function readRetirements(base, show) {
  const retired = retiredProofs(show(base, RETIRED));
  decisionRows(retired, show(base, DECISIONS));
  return retired;
}

// The reasons one `git diff --name-status` row loosens a proof (empty when it does not). retired: retiredProofs of the
// base's list. show(side, path) returns the file's text at "base" or at "head".
export function changeReasons([status, from, to = from], retired, show) {
  if (status === "D") return retired.has(from) ? [] : [`deleted, and ${RETIRED} on the base does not list it`];
  if ((status === "A" || (status.startsWith("R") && from !== to)) && retired.has(to)) return ["added proof reuses a retired path"];
  if (status === "A") return [];
  if (!PROOF.test(to)) return ["renamed away from *-prove.mjs (a retired proof is deleted, not renamed)"];
  return loosened(show("base", from), show("head", to));
}

// True only when the PR's author and the account that started this run are both the repo owner.
// event: GitHub's pull_request payload (GITHUB_EVENT_PATH), read as data; null outside Actions.
export function byOwner(event) {
  const owner = event?.repository?.owner?.login;
  return typeof owner === "string" && owner !== "" && event?.pull_request?.user?.login === owner && event?.sender?.login === owner;
}

// The reasons a change to the retirement list fails (empty when it passes). status: its `git diff --no-renames` status.
// headText: the list at HEAD (null when deleted). owner: byOwner of the run. Only the owner may change the list, except
// that anyone may create it with no entries where the base has none, because an empty list lets no proof go.
export function listReasons(status, headText, owner, who = "", decisions = "") {
  const reasons = [];
  let head = null;
  if (status !== "D") {
    try {
      head = retiredProofs(headText);
      decisionRows(head, decisions);
    } catch (e) {
      reasons.push(`not a valid list: ${e.message}`);
    }
  }
  if (!owner && !(status === "A" && head?.size === 0))
    reasons.push(`owner-only file${who && `, changed ${who}`}; only the repo owner may change it (anyone may create it empty where the base has none)`);
  return reasons;
}

// Self-test on inline fixtures: [label, before, after, a reason that must appear, or null when it must pass].
const proof = `import assert from "node:assert/strict";
const check = (ok, what) => { if (!ok) fail(what); };
function fail(what) { console.log("FAIL", what); process.exitCode = 1; }
assert.ok(width <= 320, "fits in 320 px");
check(score === 10, "score is 10");
if (!ready) throw new Error("not ready");
expect(rows).toHaveLength(3);
/* a block comment: assert.ok(old) */
console.log("ok");
`;
const cases = [
  ["an unchanged proof passes", proof, proof, null],
  ["re-indenting passes", proof, proof.replace(/^/gm, "  "), null],
  ["an added check passes", proof, `${proof}assert.equal(a, 1);\n`, null],
  ["editing only the block comment passes", proof, proof.replace("assert.ok(old)", "old notes"), null],
  ["a removed assert fails", proof, proof.replace(/^assert\.ok\(width.*\n/m, ""), "removed or edited check line: assert.ok(width"],
  ["a removed assert lowers the count", proof, proof.replace(/^assert\.ok\(width.*\n/m, ""), "check count fell"],
  ["a wider tolerance fails", proof, proof.replace("width <= 320", "width <= 400"), "removed or edited check line: assert.ok(width <= 320"],
  ["a //-commented assert fails", proof, proof.replace("assert.ok(width", "// assert.ok(width"), "removed or edited check line: assert.ok(width"],
  ["a /* */-commented assert fails", proof, proof.replace(/^(assert\.ok\(width.*)$/m, "/* $1 */"), "removed or edited check line: assert.ok(width"],
  ["a check wrapped in a multi-line /* */ fails", proof, proof.replace(/^(check\(score.*)$/m, "/*\n$1\n*/"), "removed or edited check line: check(score"],
  ["a removed throw fails", proof, proof.replace('throw new Error("not ready")', 'console.log("not ready")'), "removed or edited check line: if (!ready)"],
  ["a removed expect fails", proof, proof.replace(/^expect.*\n/m, ""), "removed or edited check line: expect(rows)"],
  ["a fail() that no longer sets exitCode 1 fails", proof, proof.replace("process.exitCode = 1", "process.exitCode = 0"), "process.exit(0) / process.exitCode = 0 count rose from 0 to 1"],
  ["an added process.exit(0) fails", proof, proof.replace('console.log("ok");', 'process.exit(0);\nconsole.log("ok");'), "process.exit(0) / process.exitCode = 0 count rose from 0 to 1"],
  ["an added process.exit() fails", proof, proof.replace('console.log("ok");', "process.exit();"), "process.exit(0) / process.exitCode = 0 count rose"],
  ["a new .skip fails", proof, `${proof}test.skip("later", () => {});\n`, ".skip count rose from 0 to 1"],
  ["a multi-line check with a wider tolerance on a later line fails", "check(\n  Math.abs(a - b) <= 1,\n  'near');\n", "check(\n  Math.abs(a - b) <= 50,\n  'near');\n", "removed or edited check line: check(Math.abs(a-b)<=1,'near')"],
  ["a multi-line assert.ok with a wider tolerance on a later line fails", "assert.ok(\n  Math.abs(a - b) <= 1,\n  'near');\n", "assert.ok(\n  Math.abs(a - b) <= 50,\n  'near');\n", "removed or edited check line: assert.ok(Math.abs(a-b)<=1,'near')"],
  ["a multi-line assert.equal with a changed number on a later line fails", "assert.equal(\n  got,\n  1);\n", "assert.equal(\n  got,\n  50);\n", "removed or edited check line: assert.equal(got,1)"],
  ["a reformatted multi-line check passes", "check(\n  Math.abs(a - b) <= 1,\n  'near');\n", "check(Math.abs(a-b)<=1,\n  'near');\n", null],
  ["a reformatted multi-line assert.ok passes", "assert.ok(\n  Math.abs(a - b) <= 1,\n  'near');\n", "assert.ok(Math.abs(a-b)<=1,\n  'near');\n", null],
  ["a reformatted multi-line assert.equal passes", "assert.equal(\n  got,\n  1);\n", "assert.equal( got ,\n  1 );\n", null],
  ["an unchanged multi-line check passes", "check(\n  Math.abs(a - b) <= 1,\n  'near');\n", "check(\n  Math.abs(a - b) <= 1,\n  'near');\n", null],
  ["a ) inside a string on a later line does not hide a changed number", "check(\n  name === 'a)',\n  1);\n", "check(\n  name === 'a)',\n  50);\n", "removed or edited check line: check(name==='a)',1)"],
  ["a ) inside a template literal on a later line does not hide a changed number", "check(\n  name === `a)`,\n  1);\n", "check(\n  name === `a)`,\n  50);\n", "removed or edited check line: check(name===`a)`,1)"],
  ["a single-line call with only a space removed still fails", "assert.ok(a <= 1);\n", "assert.ok(a<=1);\n", "removed or edited check line: assert.ok(a <= 1);"],
  ["a multi-line check collapsed onto one line passes", "check(\n  Math.abs(a - b) <= 1,\n  'near');\n", "check(Math.abs(a - b) <= 1, 'near');\n", null],
  ["a single-line check broken onto later lines passes", "check(Math.abs(a - b) <= 1, 'near');\n", "check(\n  Math.abs(a - b) <= 1,\n  'near');\n", null],
  ["a collapsed multi-line check with a new tolerance fails", "check(\n  Math.abs(a - b) <= 1,\n  'near');\n", "check(Math.abs(a - b) <= 50, 'near');\n", "removed or edited check line: check(Math.abs(a-b)<=1,'near')"],
  ["a changed number before the token of a multi-line throw fails", "if (Math.abs(d) > 1) throw new Error(\n  `off`,\n);\n", "if (Math.abs(d) > 50) throw new Error(\n  `off`,\n);\n", "removed or edited check line: if(Math.abs(d)>1)thrownewError(`off`,)"],
  ["a changed guard before the token of a multi-line check fails", "if (ready) check(\n  a <= 1,\n  'n');\n", "if (false) check(\n  a <= 1,\n  'n');\n", "removed or edited check line: if(ready)check(a<=1,'n')"],
  ["a guard changed while a check is broken onto later lines fails", "if (ready) check(a <= 1, 'n');\n", "if (false) check(\n  a <= 1,\n  'n');\n", "removed or edited check line: if (ready) check(a <= 1, 'n');"],
  ["a guard changed while a check is collapsed onto one line fails", "if (ready) check(\n  a <= 1,\n  'n');\n", "if (false) check(a <= 1, 'n');\n", "removed or edited check line: if(ready)check(a<=1,'n')"],
  // A comment mark, a quote or a parenthesis inside a literal hides nothing after it.
  ...[["strings", 'const a = "/*";\n', 'const b = "*/";\n'], ["template literals", "const a = `x/*`;\n", "const b = `*/`;\n"], ["regular expressions", "const a = /[/*]/;\n", "const b = /[*/]/;\n"], ["// comments", "go(); // scripts/*\n", "go(); // */\n"]]
    .map(([where, open, close]) => [`an assert removed between /* and */ in ${where} fails`, `${open}assert.ok(x);\n${close}`, open + close, "removed or edited check line: assert.ok(x);"]),
  ["a check in a template line that starts with // fails when removed", "run(`\n//${assert.ok(x)}\n`);\n", "run(`\n`);\n", "removed or edited check line: //${assert.ok(x)}"],
  ...[["an escaped slash and a quote", "/\\/'/"], ["an escaped parenthesis", "/\\)/"], ["a class with // in it", "/[//]\\)/"], ["a backtick", "/`/"]]
    .map(([what, re]) => [`a wider limit after a regular expression with ${what} fails`, `check(\n  ${re}.test(s) && n,\n  1);\n`, `check(\n  ${re}.test(s) && n,\n  50);\n`, `removed or edited check line: check(${re}.test(s)&&n,1)`]),
  ["a division is no regular expression", "check(\n  a / b, ')', c / d,\n  1);\n", "check(\n  a / b, ')', c / d,\n  50);\n", "removed or edited check line: check(a/b,')',c/d,1)"],
  ...["++", "--"].map((op) => [`a check commented out after a division by ${op} fails`, "assert.ok(x);\n", `i${op} / 1; "/"; /*\nassert.ok(x);\n*/\n`, "removed or edited check line: assert.ok(x);"]),
  ["a check moved into a template literal fails", "assert.ok(x);\n", "const old = `\nassert.ok(x);\n`;\n", "removed or edited check line: assert.ok(x);"],
  ["a check moved into a trailing comment fails", "check(\n  a,\n  1);\n", "go(); // check(a,1)\n", "removed or edited check line: check(a,1)"],
  ["the word throw in a message does not read on into later lines", 'assert.ok(x, "on throw");\ngo("(a)");\n', 'assert.ok(x, "on throw");\ngo("(b)");\n', null],
  ["an open call named in a string does not read on into later lines", 'log("assert.ok(x");\ngo("a)");\n', 'log("assert.ok(x");\ngo("b)");\n', null],
  ["a wider limit on a later line inside a template literal fails", "run(`\ncheck(\n  a,\n  1);\n`);\n", "run(`\ncheck(\n  a,\n  50);\n`);\n", "removed or edited check line: check("],
  ["a check removed from a template literal fails", "run(`\nassert.ok(x);\n`);\n", "run(`\n`);\n", "removed or edited check line: assert.ok(x);"],
  ["a changed number in a call chained to a multi-line expect fails", "expect(\n  a,\n).toBeLessThan(1);\n", "expect(\n  a,\n).toBeLessThan(50);\n", "removed or edited check line: expect(a,).toBeLessThan(1)"],
  ["a changed number in a call chained on the next line fails", "expect(a)\n  .not.toBe(1);\n", "expect(a)\n  .not.toBe(50);\n", "removed or edited check line: expect(a).not.toBe(1)"],
  ["a reformatted chained call passes", "expect(\n  a\n).toBe(1);\n", "expect(a)\n  .toBe(1);\n", null],
  ["an edited // line that names a check passes", "// assert.ok(old);\ngo();\n", "// assert.ok(older);\ngo();\n", null],
  ["an edited line comment inside a multi-line check passes", "check(\n  a, // it's one\n  1);\n", "check(\n  a, // now (two\n  1);\n", null],
];
for (const [label, before, after, want] of cases) {
  const got = loosened(before, after);
  if (want === null) assert.deepEqual(got, [], label);
  else assert.ok(got.some((r) => r.startsWith(want)), `${label}: got ${JSON.stringify(got)}`);
  console.log(`ok   self-test: ${label}`);
}
assert.deepEqual(
  loosened("check(\n  Math.abs(a - b) <= 1,\n  'near');\n", "check(\n  Math.abs(a - b) <= 50,\n  'near');\n"),
  ["removed or edited check line: check(Math.abs(a-b)<=1,'near')"],
  "a tolerance on a later line of a multi-line check is one reason",
);
console.log("ok   self-test: a tolerance on a later line of a multi-line check is one reason");

// #947 self-test: [label, diff row, the base's list, HEAD's text (the base's is `proof`), a reason that must appear or null].
const gone = "scripts/gone-prove.mjs";
const decision = `| 2026-10-21 | Retire \`${gone}\` because its feature was removed. | Jarrod, #923 |`;
const listed = retiredProofs(JSON.stringify({ entries: [{ file: gone, date: "2026-10-21", issue: 923, reason: "feature removed", decision }] }));
const unlisted = retiredProofs(`{ "about": "seed", "entries": [] }`);
const retireCases = [
  ["an unlisted deletion fails", ["D", gone], unlisted, null, `deleted, and ${RETIRED} on the base does not list it`],
  ["a listed deletion passes", ["D", gone], listed, null, null],
  ["a deletion listed only under another path fails", ["D", "server/gone-prove.mjs"], listed, null, "deleted, and"],
  ["a listed proof with a weakened assert fails", ["M", gone], listed, proof.replace("width <= 320", "width <= 400"), "removed or edited check line: assert.ok(width <= 320"],
  ["a listed proof with a removed check fails", ["M", gone], listed, proof.replace(/^check\(score.*\n/m, ""), "check count fell"],
  ["a listed proof renamed away fails", ["R100", gone, "scripts/gone.mjs"], listed, proof, "renamed away from *-prove.mjs"],
  ["an unlisted proof renamed away fails", ["R100", gone, "scripts/gone.mjs"], unlisted, proof, "renamed away from *-prove.mjs"],
  ["an added proof cannot reuse a retired path", ["A", gone], listed, proof, "added proof reuses a retired path"],
  ["a rename cannot reuse a retired path", ["R100", "scripts/other-prove.mjs", gone], listed, proof, "added proof reuses a retired path"],
  ["an unlisted new proof passes", ["A", gone], unlisted, proof, null],
];
for (const [label, row, retired, head, want] of retireCases) {
  const got = changeReasons(row, retired, (side) => (side === "base" ? proof : head));
  if (want === null) assert.deepEqual(got, [], label);
  else assert.ok(got.some((r) => r.startsWith(want)), `${label}: got ${JSON.stringify(got)}`);
  console.log(`ok   self-test: ${label}`);
}
const entry = (over) => JSON.stringify({ entries: [{ file: gone, date: "2026-10-21", issue: 923, reason: "feature removed", decision, ...over }] });
for (const [label, text, want] of [
  ["a missing list allows no deletion", null, 0],
  ["the empty seed list allows no deletion", `{ "about": "seed", "entries": [] }`, 0],
  ["a full entry is listed", entry({}), 1],
  ["an entry naming a file that is not a proof fails", entry({ file: "src/main.tsx" }), /entry 0 has no valid file/],
  ["an entry with no date fails", entry({ date: undefined }), /entry 0 has no valid date/],
  ["an entry with no issue fails", entry({ issue: "#923" }), /entry 0 has no valid issue/],
  ["an entry with an empty reason fails", entry({ reason: " " }), /entry 0 has no valid reason/],
  ["a list with no entries array fails", `{ "files": ["${gone}"] }`, /no "entries" array/],
  ["a list that is not JSON fails", `entries: ["${gone}"]`, /JSON/],
  ["loosen-prove cannot be retired", entry({ file: "scripts/loosen-prove.mjs" }), /cannot retire a proof guard/],
  ["registered-prove cannot be retired", entry({ file: "scripts/registered-prove.mjs" }), /cannot retire a proof guard/],
  ["an entry must cite a decision row", entry({ decision: undefined }), /no valid decision row/],
  ["the decision row must name the exact proof", entry({ decision: decision.replace(gone, "scripts/other-prove.mjs") }), /no valid decision row/],
  ["prose cannot stand in for a decision row", entry({ decision: `Retire \`${gone}\`` }), /no valid decision row/],
]) {
  if (typeof want === "number") assert.equal(retiredProofs(text).size, want, label);
  else assert.throws(() => retiredProofs(text), want, label);
  console.log(`ok   self-test: ${label}`);
}
const payloadOf = (author, sender, owner = "jarrodjohnson-gif") =>
  ({ repository: { owner: { login: owner } }, pull_request: { user: { login: author } }, sender: { login: sender } });
for (const [label, payload, want] of [
  ["the owner may change the list", payloadOf("jarrodjohnson-gif", "jarrodjohnson-gif"), true],
  ["a collaborator may not change the list", payloadOf("joshspicy2", "joshspicy2"), false],
  ["a collaborator's push to the owner's PR may not change the list", payloadOf("jarrodjohnson-gif", "joshspicy2"), false],
  ["the owner's run on a collaborator's PR may not change the list", payloadOf("joshspicy2", "jarrodjohnson-gif"), false],
  ["a local run with no payload may not change the list", null, false],
  ["a payload with no owner may not change the list", { pull_request: { user: {} }, sender: {} }, false],
]) {
  assert.equal(byOwner(payload), want, label);
  console.log(`ok   self-test: ${label}`);
}
// [label, diff status, the list at HEAD, byOwner, a reason that must appear or null].
const seed = `{ "about": "seed", "entries": [] }`;
for (const [label, status, headText, owner, want] of [
  ["a non-owner creating the empty seed where the base has none passes", "A", seed, false, null],
  ["a non-owner creating a seed with one entry fails", "A", entry({}), false, "owner-only file"],
  ["a non-owner creating a malformed seed fails", "A", `{ "about": "seed" }`, false, "not a valid list"],
  ["a non-owner adding an entry to the list fails", "M", entry({}), false, "owner-only file"],
  ["a non-owner emptying the list fails", "M", seed, false, "owner-only file"],
  ["a non-owner deleting the list fails", "D", null, false, "owner-only file"],
  ["the owner adding an entry passes", "M", entry({}), true, null],
  ["the owner creating a seed with one entry passes", "A", entry({}), true, null],
  ["the owner breaking the list fails", "M", entry({ issue: 0 }), true, "not a valid list: entry 0 has no valid issue"],
]) {
  const got = listReasons(status, headText, owner, "", decision);
  if (want === null) assert.deepEqual(got, [], label);
  else assert.ok(got.some((r) => r.startsWith(want)), `${label}: got ${JSON.stringify(got)}`);
  console.log(`ok   self-test: ${label}`);
}

const fixtureShow = (baseList, baseDecisions, headList = entry({}), headDecisions = decision) => (ref, path) =>
  ref === "fixture-base" ? (path === RETIRED ? baseList : baseDecisions) : (path === RETIRED ? headList : headDecisions);
assert.equal(readRetirements("fixture-base", fixtureShow(seed, decision)).size, 0, "HEAD-only listing cannot authorize retirement");
assert.equal(readRetirements("fixture-base", fixtureShow(null, decision)).size, 0, "missing base list ignores a HEAD list");
assert.equal(readRetirements("fixture-base", fixtureShow(entry({}), decision, seed, "")).size, 1, "valid base authorization survives a different HEAD");
assert.throws(() => readRetirements("fixture-base", fixtureShow(entry({}), "")), /decision row.*missing/, "HEAD-only decision cannot authorize retirement");
assert.throws(() => readRetirements("fixture-base", fixtureShow(entry({}), decision.replace(gone, "scripts/other-prove.mjs"))), /decision row.*missing/, "another file's row is not authorization");
assert.throws(() => readRetirements("fixture-base", fixtureShow(entry({}), null)), /decision row.*missing/, "missing decisions fail closed");
assert.ok(listReasons("M", entry({}), true).some((r) => r.includes("decision row") && r.includes("missing")), "even the owner needs an existing base decision");
console.log("ok   self-test: retirement list and exact decision rows come from the base only; HEAD grants no permission");

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 << 20 });
const flag = process.argv.indexOf("--base");
const base = flag > 0 ? process.argv[flag + 1] : git("merge-base", "origin/main", "HEAD").trim();
const changes = git("diff", "--name-status", "-M", base, "HEAD", "--", "scripts", "server")
  .split("\n")
  .filter(Boolean)
  .map((l) => l.split("\t"));

// The retirement list is read from the base only. Missing (an older base) means empty; malformed means empty, so no deletion passes.
let retired = new Map();
const showOrMissing = (ref, path) => {
  try { return execFileSync("git", ["show", `${ref}:${path}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); }
  catch { return null; }
};
try {
  retired = readRetirements(base, showOrMissing);
} catch (e) {
  console.log(`note: ${RETIRED} on the base is not a valid list (${e.message}), so no proof may be deleted`);
}

let failed = 0;
let compared = 0;
let retiredNow = 0;
for (const [status, from, to = from] of changes) {
  if (!PROOF.test(from) && !PROOF.test(to)) continue;
  if (status !== "A") compared++;
  const reasons = changeReasons([status, from, to], retired, (side, path) => git("show", `${side === "base" ? base : "HEAD"}:${path}`));
  if (status === "D" && !reasons.length) {
    const e = retired.get(from);
    console.log(`retired ${from}: listed in ${RETIRED} on the base (#${e.issue}, ${e.date}): ${JSON.stringify(e.reason)}`);
    retiredNow++;
  }
  for (const r of reasons) console.log(`FAIL ${from === to ? from : `${from} -> ${to}`}: ${r}`);
  if (reasons.length) failed++;
}

// Any change to the list itself is owner-only (but for creating it empty), and the changed list must still parse.
let payload = null;
try {
  payload = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
} catch {}
const who = `in a PR by ${payload?.pull_request?.user?.login ?? "(no event payload)"} in a run started by ${payload?.sender?.login ?? "(no event payload)"}`;
for (const [status] of git("diff", "--name-status", "--no-renames", base, "HEAD", "--", RETIRED).split("\n").filter(Boolean).map((l) => l.split("\t"))) {
  const reasons = listReasons(status, status === "D" ? null : git("show", `HEAD:${RETIRED}`), byOwner(payload), who, showOrMissing(base, DECISIONS));
  if (!reasons.length) console.log(`${RETIRED}: ${status === "A" && !byOwner(payload) ? "created with no entries, which lets no proof go" : "changed by the repo owner"}`);
  for (const r of reasons) console.log(`FAIL ${RETIRED}: ${r}`);
  if (reasons.length) failed++;
}
if (failed) {
  console.log(`${failed} proof(s) loosened, or owner-only file(s) changed, against ${base.slice(0, 12)}. Restore the checks, or keep them and add new ones (AGENTS.md rule 7).`);
  console.log(`To retire a proof whose feature is gone, the owner first lists it in ${RETIRED} on main; a later PR then deletes it.`);
  process.exit(1);
}
console.log(`loosen-prove: ${compared} changed proof(s) against ${base.slice(0, 12)}, none loosened${retiredNow ? `, ${retiredNow} retired by ${RETIRED}` : ""}`);
