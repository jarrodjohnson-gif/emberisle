// #3396: src/lib/class-merge.ts lists only the Tailwind classes the game writes. This holds it to tailwind-merge's full table:
//   1. Every ordered pair of two different classes in src merges the same way in both. Merging only ever compares two classes,
//      so equal pairs mean equal class lists.
//   2. Long lists of those classes, drawn with a fixed seed, merge the same way too.
// A class that shares its job with no other class in src needs no line there. The full table would also drop a second copy of
// it, which changes nothing on screen, so pairs of one class with itself are left out.
// A failure names the classes. Add the missing line to classGroups or conflictingClassGroups in class-merge.ts.
// Run: npm run class-merge-prove
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { twMerge } from "tailwind-merge";

const { mergeClasses } = await import("../src/lib/class-merge.ts");
const { cn } = await import("../src/lib/utils.ts");

// Any word in the source may be a class, so none is missed: a word that is not one stays as it is in both tables. Quotes end a
// word, except inside a class's own brackets, as in content-['x'] or data-[state='open']:flex.
const BRACKET = String.raw`\[(?:[^\[\]\s]|\[[^\[\]\s]*\])*\]`;
const QUOTED = new RegExp(String.raw`[-!*@\w:/.()&>]*(?:${BRACKET}[-!*@\w:/.()&>]*)+`, "g");
const wordsIn = (text) => [...text.split(/[\s"'`]+/), ...(text.match(QUOTED) ?? [])].filter((w) => /^[-!*@\[\w][^\s${}]*$/.test(w));
for (const c of ["before:content-['']", "content-['x']", 'content-["x"]', "font-['Inter']", "data-[state='open']:flex", "[&_a[href='x']]:p-1", "bg-[url('/a.png')]", "h-[12px]!", "px-3"])
  for (const line of [`<p className="a ${c}">`, `cn('${c}', b)`, "`b " + c + "`"]) assert.ok(wordsIn(line).includes(c), `${c} is read from ${line}`);

const words = new Set();
for (const f of readdirSync("src", { recursive: true })) if (/\.tsx?$/.test(f)) for (const w of wordsIn(readFileSync(`src/${f}`, "utf8"))) words.add(w);
// A table knows a class when it drops a repeat of it. A word only one table knows is in the list, and its pairs then differ.
const known = [...words].filter((w) => twMerge(`${w} ${w}`) === w || mergeClasses(`${w} ${w}`) === w);

const wrong = [];
let merged = 0;
for (const a of known)
  for (const b of known) {
    if (a === b) continue;
    const list = `${a} ${b}`;
    const want = twMerge(list);
    if (want !== list) merged++;
    if (mergeClasses(list) !== want) wrong.push(`"${list}" gives "${mergeClasses(list)}", the full table gives "${want}"`);
  }
assert.ok(known.length > 500 && merged > 5000, `the classes were read from src (${known.length} classes, ${merged} pairs that merge)`);
assert.deepEqual(wrong.slice(0, 20), [], `${wrong.length} pairs merge differently from tailwind-merge's full table`);
console.log(`ok   ${known.length} classes: every pair of two merges as in the full table (${merged} pairs drop a class)`);

let seed = 3394;
const next = (n) => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) % n;
for (let i = 0; i < 20000; i++) {
  const list = [...new Set(Array.from({ length: 2 + next(20) }, () => known[next(known.length)]))].join(" ");
  assert.equal(mergeClasses(list), twMerge(list), list);
}
console.log("ok   20000 long class lists merge as in the full table");

assert.equal(cn("h-11 px-4 text-fg", false, ["h-8", { "p-0": true }]), "text-fg h-8 p-0");
console.log("ok   cn uses it: a later class wins");
console.log("class-merge-prove: ok");
