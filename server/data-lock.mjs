// One host per data folder (#3112). A second host on the same rooms would load the first one's games, see nobody connected
// and delete their saved files. The host takes `<folder>.lock/`, beside the
// folder like its backups, before it reads or writes anything there.
//
// The lock is a folder holding one file, `owner-<pid>-<port>-<token>`. It is built aside and renamed into place, as the
// profile store does (#1021), so it appears whole or not at all. A process id alone cannot say whether the owner still runs:
// after a reboot the same number may belong to another program. So the owner also answers with its token on a loopback port,
// which the system closes the moment the process dies, however it dies. No answer means a leftover, which the next host clears.
// This covers hosts on one computer. Two computers sharing a network folder cannot see each other's hosts.
import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";

// The exit code of a host that found its folders in use. Starting it again cannot help, so `npm run night` does not.
export const HELD_EXIT = 3;
// An owner that is starting up, or on its way out, may take a moment to answer or to be gone.
const ANSWER_MS = 3000;
const TAKE_MS = 10_000;
const OWNER = /^owner-([1-9]\d*)-([1-9]\d*)-([0-9a-f]{24})$/;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The lock of `dir`, by its real path, so two names for one folder share one lock.
function lockOf(dir) {
  try {
    return `${realpathSync.native(dir)}.lock`;
  } catch {
    return `${path.resolve(dir)}.lock`; // not made yet, so nobody has it
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

// "yes": the owner answered. "no": nothing listens there, or another program does. "silent": cannot tell yet.
function ask(port, token) {
  return new Promise((resolve) => {
    let heard = "";
    const socket = net.connect(port, "127.0.0.1");
    const done = (answer) => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(1000, () => done("silent"));
    // Another program on this port is likely to wait for a request before it says anything. The owner ignores this line.
    socket.on("connect", () => socket.write("emberisle host?\r\n\r\n"));
    socket.on("data", (chunk) => {
      heard += chunk.toString("latin1");
      if (heard === token) done("yes");
      else if (!token.startsWith(heard)) done("no");
    });
    socket.on("error", (e) => done(e.code === "ECONNREFUSED" ? "no" : "silent"));
    socket.on("close", () => done("silent"));
  });
}

// The whole server folder copied while its host was running brings the lock along. The copy belongs to nobody.
function copied(lock, name) {
  try {
    const home = readFileSync(path.join(lock, name), "utf8");
    if (!home || home === lock) return false;
    const [a, b] = [home, lock].map((l) => statSync(path.join(l, name), { bigint: true }));
    return a.ino !== b.ino || a.dev !== b.dev;
  } catch {
    return false;
  }
}

async function runs(lock, name, pid, port, token) {
  const end = Date.now() + ANSWER_MS;
  for (;;) {
    if (!alive(pid) || copied(lock, name)) return false;
    const answer = await ask(port, token);
    if (answer !== "silent") return answer === "yes";
    // Something with this id is there but does not answer, such as a host that was paused. Deleting its games is worse than waiting for it.
    if (Date.now() > end) return true;
    await sleep(100);
  }
}

// Reads `lock` and changes nothing: the running owner, if there is one, and the names in the lock that are leftovers.
async function look(lock) {
  const leftovers = [];
  let names;
  try {
    names = readdirSync(lock);
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return { owner: null, leftovers };
    throw e;
  }
  for (const name of names) {
    const m = OWNER.exec(name);
    if (m && await runs(lock, name, Number(m[1]), Number(m[2]), m[3])) return { owner: { pid: Number(m[1]), token: m[3] }, leftovers };
    leftovers.push(name);
  }
  return { owner: null, leftovers };
}

// The errors another host taking or clearing the same lock can cause. Look again and retry.
const changed = (e) => ["ENOENT", "EEXIST", "ENOTEMPTY", "ENOTDIR", "EISDIR", "EPERM", "EBUSY"].includes(e.code);

// Clears only what look() called a leftover. Every owner file has a name of its own, so a slow host cannot remove the lock
// a faster one took in the meantime: that folder is not empty, and rmdir refuses it.
function clear(lock, leftovers) {
  if (!lstatSync(lock).isDirectory()) return unlinkSync(lock);
  for (const name of leftovers) rmSync(path.join(lock, name), { recursive: true, force: true });
  rmdirSync(lock);
}

// Takes the lock of `dir`, or returns the running host that has it.
async function take(dir, port, token) {
  mkdirSync(dir, { recursive: true });
  const lock = lockOf(dir);
  const end = Date.now() + TAKE_MS;
  for (;;) {
    const { owner, leftovers } = await look(lock);
    if (owner) return owner.token === token ? null : { dir, pid: owner.pid };
    let aside = null;
    try {
      aside = mkdtempSync(`${lock}-`);
      chmodSync(aside, 0o755); // a host run by another user can see who has it
      writeFileSync(path.join(aside, `owner-${process.pid}-${port}-${token}`), lock);
      try {
        renameSync(aside, lock);
      } catch (e) {
        if (!changed(e)) throw e;
        clear(lock, leftovers);
        renameSync(aside, lock);
      }
      aside = null;
      break;
    } catch (e) {
      if (!changed(e) || Date.now() > end) throw e;
    } finally {
      if (aside) rmSync(aside, { recursive: true, force: true });
    }
    await sleep(10);
  }
  // A host killed while taking the lock leaves its half behind. Any that is still in use belongs to a host that lost.
  const [parent, half] = [path.dirname(lock), `${path.basename(lock)}-`];
  try {
    for (const name of readdirSync(parent)) if (name.startsWith(half)) rmSync(path.join(parent, name), { recursive: true, force: true });
  } catch {
    /* the lock is taken, and a leftover half does no harm */
  }
  return null;
}

// The running host that uses one of `dirs`, or null. It only reads.
export async function heldBy(dirs) {
  for (const dir of dirs) {
    try {
      const { owner } = await look(lockOf(dir));
      if (owner) return { dir, pid: owner.pid };
    } catch {
      /* lockFolders() reports a folder that cannot be read */
    }
  }
  return null;
}

// Takes every folder in `dirs` for as long as this process lives, or returns the running host that has one. The lock is not
// removed at exit: a write may still be under way, and the next host clears it. A folder that cannot be locked (a full or
// read-only disk) is reported and used anyway, because a game night must still start.
export async function lockFolders(dirs) {
  const token = randomBytes(12).toString("hex");
  const answering = net.createServer((socket) => {
    socket.on("error", () => {});
    socket.setTimeout(ANSWER_MS, () => socket.destroy());
    socket.unref();
    // Read what was sent: closing with unread data resets the connection, and the answer can be lost with it.
    socket.resume();
    socket.end(token);
  });
  try {
    await new Promise((resolve, reject) => answering.once("error", reject).listen(0, "127.0.0.1", resolve));
  } catch (e) {
    console.error(`host: cannot keep a second host out of the saved games (${e.message})`);
    return heldBy(dirs);
  }
  answering.on("error", () => {});
  answering.unref();
  for (const dir of dirs) {
    try {
      const owner = await take(dir, answering.address().port, token);
      if (owner) return owner;
    } catch (e) {
      console.error(`host: cannot keep a second host out of ${dir} (${e.message})`);
    }
  }
  return null;
}

export const heldLine = ({ dir, pid }) =>
  `Another host is already using the games in ${dir} (process ${pid}). Close that one first, or give this one its own PORT, ROOMS_DIR, RESULTS_DIR and PROFILES_DIR.`;

// #365: false only when something already holds the port (EADDRINUSE). Binds the way the host does
// (no address given), so the answer matches what server.listen would get. Any other error is left
// for the host to report.
export function portFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", (err) => resolve(err.code !== "EADDRINUSE"));
    probe.listen(Number(port), () => probe.close(() => resolve(true)));
  });
}
