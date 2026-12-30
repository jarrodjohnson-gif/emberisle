// Shared host-spawning helper for server socket proofs (#3451).
// Always creates the rooms folder under the system temp dir so a proof never touches the real host's folders (#3192).
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export function tempRoomsDir(prefix) {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

export async function bootProofHost(roomsDir, env = {}, cwd = new URL(".", import.meta.url)) {
  const target = roomsDir ?? mkdtempSync(path.join(tmpdir(), "emberisle-rooms-"));
  const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd,
    env: {
      ...process.env,
      PORT: "0",
      ROOMS_DIR: target,
      RESULTS_DIR: `${target}/results`,
      ...env,
    },
  });
  const port = await new Promise((resolve, reject) => {
    host.stdout.on("data", (d) => {
      const m = String(d).match(/listening (\d+)/);
      if (m) resolve(Number(m[1]));
    });
    host.on("exit", (c) => reject(new Error(`host exited ${c}`)));
  });
  return { host, port, roomsDir: target };
}
