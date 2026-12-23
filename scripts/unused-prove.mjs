// #2092: fails on any unused local, import or parameter in what tsconfig.json includes.
// Run: npm run unused-prove
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const manifest = require.resolve("typescript/package.json");
const tsc = join(dirname(manifest), require(manifest).bin.tsc);
const args = [tsc, "--noEmit", "--noUnusedLocals", "--noUnusedParameters", "--pretty", "false"];
const root = fileURLToPath(new URL("..", import.meta.url));
const run = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8", timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });

if (run.status === 0 && !run.error) {
  console.log("ok   no unused locals or parameters");
} else {
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
  for (const line of output.split("\n")) if (line.trim()) console.log(`FAIL ${line}`);
  console.log(`FAIL tsc did not pass: ${run.error?.message ?? (run.signal ? `killed by ${run.signal}` : `exit ${run.status}`)}`);
  process.exitCode = 1;
}
