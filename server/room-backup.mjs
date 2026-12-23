// A ring of room-folder backups (#2400). Each boot copies the saved rooms before load() reads, rewrites or drops any of
// them, so a bug that saves a wrong but readable room does not leave that file as the only copy.
// The backups are never read back by the host: restoring one is a manual step (README, "Restore a saved table").
import { copyFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { redactText } from "./profiles.mjs";
import { writeDurable } from "./result-journal.mjs";

export const BACKUPS = 3;

const numbered = (dir) => readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && /^\d+$/.test(e.name)).map((e) => Number(e.name)).sort((a, b) => a - b);

// Copies every room file of `rooms` to `<rooms>.bak/<n>/`, one number above the newest, and keeps the newest BACKUPS.
// The copy is built in `partial/` and renamed once it is whole, and only then is an old one removed, so a copy that fails
// (a full or read-only disk) costs no backup. With no saved room there is nothing to copy, and an empty backup would push
// out a real one, so the ring stays as it is. It only reads `rooms`, and a failure never stops the host.
export function backupRooms(rooms) {
  const bak = `${rooms}.bak`;
  const partial = path.join(bak, "partial");
  let names;
  try {
    names = readdirSync(rooms).filter((n) => n.endsWith(".json"));
  } catch (e) {
    if (e.code !== "ENOENT") console.error(`rooms: no backup made (${e.message})`);
    return;
  }
  if (!names.length) return;
  try {
    // Room files hold seat secrets, so the copies are private to the host's user.
    mkdirSync(bak, { recursive: true, mode: 0o700 });
    rmSync(partial, { recursive: true, force: true });
    mkdirSync(partial, { mode: 0o700 });
    for (const name of names) copyFileSync(path.join(rooms, name), path.join(partial, name));
    renameSync(partial, path.join(bak, String((numbered(bak).at(-1) ?? 0) + 1)));
    for (const n of numbered(bak).slice(0, -BACKUPS)) rmSync(path.join(bak, String(n)), { recursive: true, force: true });
  } catch (e) {
    console.error(`rooms: backup failed (${e.message})`);
    try {
      rmSync(partial, { recursive: true, force: true });
    } catch {}
  }
}

// A deleted profile (#891) leaves the backups too, as it leaves every other file kept for repair by hand. A backup that
// names no deleted profile is not touched. Runs after load(), which has the live rooms to clean first. A failure is logged and tried again on the next boot.
export async function redactBackups(rooms, gone) {
  const bak = `${rooms}.bak`;
  let backups;
  try {
    backups = numbered(bak);
  } catch {
    return;
  }
  for (const n of backups) {
    const dir = path.join(bak, String(n));
    try {
      for (const name of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
        const clean = redactText(readFileSync(path.join(dir, name), "utf8"), gone);
        if (clean === null) continue;
        await writeDurable(dir, name, clean);
        console.log(`rooms: a deleted profile was redacted from backup ${n}/${name}`);
      }
    } catch (e) {
      console.error(`rooms: cannot redact deleted profiles from backup ${n} (${e.message})`);
    }
  }
}
