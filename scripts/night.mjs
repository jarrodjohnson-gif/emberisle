// #87: build the client, start the rules host, and print the join line. #321: restart the host when it dies.
// The tunnel is Jarrod's step. This process does not start cloudflared.
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HELD_EXIT, heldBy, heldLine, portFree } from "../server/data-lock.mjs";
import { readTunnel, tunnelPort } from "./named-tunnel.mjs";

// Prefer a real LAN address (192.168.x, 10.x, 172.16-31.x) over a virtual adapter's
// (Hyper-V, WSL, a VPN), which is often unreachable from another machine on the network.
const PRIVATE_RANGES = [/^192\.168\./, /^10\./, /^172\.(1[6-9]|2\d|3[01])\./];

export function lanAddress() {
  const candidates = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const iface of list ?? []) {
      if (iface.family === "IPv4" && !iface.internal) candidates.push(iface.address);
    }
  }
  for (const pattern of PRIVATE_RANGES) {
    const hit = candidates.find((a) => pattern.test(a));
    if (hit) return hit;
  }
  return candidates[0] ?? null;
}

export function joinLines(port, lan, named = null) {
  return [
    `On this PC:        http://127.0.0.1:${port}`,
    lan ? `On your network:   http://${lan}:${port}` : "On your network:   (no LAN address found)",
    ...(named ? [
      `Permanent link:    https://${named.hostname}`,
      "Run this in a second terminal and leave it open:",
      "  node scripts/named-tunnel.mjs --run",
      "Open the permanent link before hosting, then tap the table code and share the link with friends.",
      "Friends open that link and press Join table.",
      "The address stays the same. This PC, the host, and the tunnel must be running.",
    ] : [
      "Friends on the internet — run this in a second terminal and leave it open:",
      `  cloudflared tunnel --url http://127.0.0.1:${port}`,
      "Open the https://….trycloudflare.com link before hosting.",
      "Tap the table code in the lobby to copy the join link, and share it.",
      "Friends open that link and press Join table.",
      "For a permanent address, configure a named tunnel once: docs/named-tunnel.md",
    ]),
  ].join("\n");
}

// #321: keep the host up for the night. An exit nobody asked for (no stop() call, a non-zero code or a
// signal) spawns it again at once, without rebuilding; the saved rooms reload and the clients redial.
// More than maxRestarts such exits inside windowMs is a real bug, so give up with exit code 1.
export function supervise(spawnHost, { maxRestarts = 5, windowMs = 60_000, log = console.log, now = Date.now } = {}) {
  let host;
  let stopping = false;
  const exits = [];
  const done = new Promise((resolve) => {
    const start = () => {
      host = spawnHost();
      host.once("exit", (code, signal) => {
        // #3112: another host has the saved games. The host said so, and starting it again cannot help.
        if (stopping || (code === 0 && !signal) || code === HELD_EXIT) return resolve(code ?? 0);
        const t = now();
        while (exits.length && t - exits[0] > windowMs) exits.shift();
        exits.push(t);
        if (exits.length > maxRestarts) {
          log(`host keeps dying (${exits.length} exits in ${Math.round(windowMs / 1000)} s), giving up`);
          return resolve(1);
        }
        log(`host exited (${signal ? `signal ${signal}` : `code ${code}`}), restarting (${exits.length}/${maxRestarts})…`);
        start();
      });
    };
    start();
  });
  const stop = () => {
    stopping = true;
    host.kill("SIGTERM");
  };
  return { done, stop };
}

const serverDir = fileURLToPath(new URL("../server/", import.meta.url));
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
let named = null;
let port;
if (isMain) {
  try {
    named = readTunnel();
    port = tunnelPort(named, process.env.PORT);
  } catch (error) {
    console.error(`Game night: ${error.message}`);
    process.exit(1);
  }
}

if (isMain && process.argv.includes("--print")) {
  console.log(joinLines(port, lanAddress(), named));
} else if (isMain) {
  if (!(await portFree(port))) {
    const next = named ? "Close the other host; the named tunnel needs its saved origin port." : `Close it. To run a second one beside it, use PORT=${Number(port) + 1} and give it its own ROOMS_DIR, RESULTS_DIR and PROFILES_DIR.`;
    console.error(`Port ${port} is busy: another npm run night or host is already running. ${next}`);
    process.exit(1);
  }
  // Before the build, which would replace the page the other host is serving. Relative folders start at server/, as in the host.
  const owner = await heldBy([process.env.ROOMS_DIR ?? "rooms", process.env.RESULTS_DIR ?? "results"].map((dir) => path.resolve(serverDir, dir)));
  if (owner) {
    console.error(heldLine(owner));
    process.exit(HELD_EXIT);
  }
  // Call Vite's build() in-process (as scripts/tabs-prove.mjs does with createServer): no shell,
  // works the same on Windows, macOS, and Linux, and a build error throws with a readable message
  // instead of spawning "npm", which is npm.cmd on Windows and needs shell: true to find.
  // --built: emberisle-up.sh has built this commit already, while the old host was still serving (#3384).
  if (!process.argv.includes("--built")) try {
    const { build } = await import("vite");
    await build({ root: fileURLToPath(new URL("../", import.meta.url)) });
  } catch (err) {
    console.error("Build failed:", err.message ?? err);
    process.exit(1);
  }

  // Same env (PORT, ROOMS_DIR) on every spawn, so a restarted host reloads the same saved rooms.
  const spawnHost = () => {
    const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
      cwd: serverDir,
      env: { ...process.env, PORT: String(port) },
      stdio: ["inherit", "pipe", "inherit"],
    });
    host.stdout.on("data", (chunk) => {
      process.stdout.write(chunk);
      const heard = String(chunk).match(/listening (\d+)/);
      if (heard) console.log(`\n${joinLines(heard[1], lanAddress(), named)}\n`);
    });
    return host;
  };
  const supervisor = supervise(spawnHost);
  process.on("SIGINT", supervisor.stop);
  process.on("SIGTERM", supervisor.stop);
  process.exit(await supervisor.done);
}
