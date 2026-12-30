// #3088: a page opened before an update goes on asking for the files of its own build, and a new build empties dist/. So the
// build first copies the hashed files of the finished build it is about to replace to dist-previous/assets/, and the host
// looks there for a file dist/ no longer has (static.mjs). One earlier build is kept, never more.
import { copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

// The names the build gives: a hash of the content before the ending. The same name is always the same bytes.
const HASHED = /^[\w.-]+-[\w-]{8}\.[a-z0-9]+$/;
export const isHashed = (name) => HASHED.test(name);
// The whole game is about 2 MB of these. A build past this is not kept.
const MAX_BYTES = 20 * 1024 * 1024;

export const previousDir = (dist) => `${path.resolve(dist)}-previous`;
const listFile = (dist) => path.join(previousDir(dist), "current.json");

function sizeOf(file) {
  const s = lstatSync(file, { throwIfNoEntry: false });
  return s?.isFile() ? s.size : -1;
}

// Called when a build has written every file: notes each hashed file and its size.
export function noteBuild(dist) {
  const assets = path.join(dist, "assets");
  const files = {};
  for (const name of readdirSync(assets)) {
    const size = isHashed(name) ? sizeOf(path.join(assets, name)) : -1;
    if (size >= 0) files[name] = size;
  }
  mkdirSync(previousDir(dist), { recursive: true });
  // Under another name first, so a list cut short is never read.
  writeFileSync(`${listFile(dist)}.part`, JSON.stringify(files));
  renameSync(`${listFile(dist)}.part`, listFile(dist));
}

// Called just before a build empties `dist`. Keeps the build there and drops the one kept before it. When a listed file is
// missing or has another size, a build stopped half way, so the one kept before it stays. Returns what it did.
export function keepBuild(dist, { maxBytes = MAX_BYTES } = {}) {
  let files;
  try {
    files = Object.entries(JSON.parse(readFileSync(listFile(dist), "utf8")));
  } catch {
    return "no finished build to keep";
  }
  const from = path.join(dist, "assets");
  if (!files.length || files.some(([name, size]) => !isHashed(name) || sizeOf(path.join(from, name)) !== size)) return "no finished build to keep";

  const to = path.join(previousDir(dist), "assets");
  const remove = (name) => rmSync(path.join(to, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  mkdirSync(to, { recursive: true });
  const fits = files.reduce((sum, [, size]) => sum + size, 0) <= maxBytes;
  // The new files go in before the old ones go out, each under another name until it is whole: a host may be reading here.
  if (fits) {
    for (const [name, size] of files) {
      if (sizeOf(path.join(to, name)) === size) continue;
      copyFileSync(path.join(from, name), path.join(to, `${name}.part`));
      renameSync(path.join(to, `${name}.part`), path.join(to, name));
    }
  }
  const wanted = new Set(fits ? files.map(([name]) => name) : []);
  for (const name of readdirSync(to)) if (!wanted.has(name)) remove(name);
  return fits ? `kept ${files.length} files` : `not kept: over ${maxBytes} bytes`;
}

// The Vite plugin. A failure here is a warning: it must never stop a build.
export function keepPreviousBuild() {
  let dist = null;
  const attempt = (step) => {
    try {
      if (dist) step(dist);
    } catch (e) {
      console.warn(`emberisle-keep-previous-build: ${e}`);
    }
  };
  return {
    name: "emberisle-keep-previous-build",
    apply: "build",
    enforce: "pre",
    configResolved(c) {
      const out = path.resolve(c.root, c.build.outDir);
      // A proof builds into a temp folder it deletes. Nothing may be left beside that.
      if (c.build.write && out.startsWith(path.resolve(c.root) + path.sep)) dist = out;
    },
    // First of all in this step: Vite empties the folder in the same one. The code has compiled by now, so a build that fails
    // on a mistake in the source changes nothing.
    renderStart: { order: "pre", handler: () => attempt(keepBuild) },
    writeBundle: { order: "post", sequential: true, handler: () => attempt(noteBuild) },
  };
}
