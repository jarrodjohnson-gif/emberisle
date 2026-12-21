// #2156: sort order, the 80% mark, a job with no steps, a skipped step (null completed_at),
// and minutes rounded to one decimal. Run: npm run ci-leg-times-prove
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { formatLegTimes, parseJobsJson } from "./ci-leg-times.mjs";

const fixturePath = fileURLToPath(new URL("./fixtures/ci-leg-times/jobs.json", import.meta.url));
const fixtureText = readFileSync(fixturePath, "utf8");
const scriptPath = fileURLToPath(new URL("./ci-leg-times.mjs", import.meta.url));

const AT_30 = `build-cache  27.0 min  90.0% of 30  OVER
  (no steps)
browser-flows-a  25.3 min  84.3% of 30  OVER
  8.0  trade-prove
  1.7  client-prove
  1.5  dice-prove
  1.3  lobby-prove
  1.2  night-prove
browser-presentation  24.0 min  80.0% of 30
  (no steps)
browser-scene-life  10.0 min  33.3% of 30
  (no steps)
build  10.0 min  33.3% of 30
  (no steps)
server  4.0 min  13.3% of 30
  4.0  npm test
browser-running  n/a
  (no steps)
`;

const AT_10 = `build-cache  27.0 min  270.0% of 10  OVER
  (no steps)
browser-flows-a  25.3 min  253.0% of 10  OVER
  8.0  trade-prove
  1.7  client-prove
  1.5  dice-prove
  1.3  lobby-prove
  1.2  night-prove
browser-presentation  24.0 min  240.0% of 10  OVER
  (no steps)
browser-scene-life  10.0 min  100.0% of 10  OVER
  (no steps)
build  10.0 min  100.0% of 10  OVER
  (no steps)
server  4.0 min  40.0% of 10
  4.0  npm test
browser-running  n/a
  (no steps)
`;

let checks = 0;
const eq = (a, b, msg) => {
  assert.equal(a, b, msg);
  checks++;
};

const report = formatLegTimes(JSON.parse(fixtureText));
eq(report, AT_30, "fixture report at the default 30 minute limit");
eq(formatLegTimes(JSON.parse(fixtureText), 30), AT_30, "an explicit limit of 30 matches the default");
eq(formatLegTimes(JSON.parse(fixtureText), 10), AT_10, "the limit argument changes the share and the 80% mark");

const headers = AT_30.trimEnd().split("\n").filter((line) => !line.startsWith(" "));
eq(
  headers.map((line) => line.split("  ")[0]).join(","),
  "build-cache,browser-flows-a,browser-presentation,browser-scene-life,build,server,browser-running",
  "jobs are slowest first, with equal minutes broken by name",
);
eq(
  headers.filter((line) => line.endsWith("  OVER")).map((line) => line.split("  ")[0]).join(","),
  "build-cache,browser-flows-a",
  "only jobs over 80% are marked; 80.0% exactly is not",
);
eq(headers.find((line) => line.startsWith("browser-presentation")), "browser-presentation  24.0 min  80.0% of 30", "24.0 of 30 is 80.0% and is not marked");
assert.ok(report.includes("  (no steps)"), "a job with no steps is shown");
checks++;
assert.ok(!report.includes("only-skipped"), "a step with a null completed_at is skipped");
checks++;
assert.ok(!report.includes("skipped-long"), "a null completed_at step is not one of the slowest");
checks++;
assert.ok(!report.includes("skipped-install"), "a skipped step is omitted even when it started earlier");
checks++;
assert.ok(!report.includes("chat-prove"), "only the five slowest steps are printed");
checks++;
assert.ok(report.includes("  1.7  client-prove"), "100 seconds rounds to 1.7 minutes");
checks++;
assert.ok(report.includes("browser-flows-a  25.3 min"), "25 minutes 20 seconds rounds to 25.3");
checks++;
assert.ok(!/^checks /m.test(report) && !/^browser /m.test(report) && !/^not-a-leg /m.test(report) && !/^dependencies /m.test(report), "other job names are left out");
checks++;
eq(formatLegTimes({ jobs: [] }), "", "no matching jobs prints nothing");

const pageA = JSON.stringify({ jobs: [{ name: "server", started_at: "2026-06-01T12:00:00Z", completed_at: "2026-06-01T12:04:00Z", steps: [] }] });
const pageB = JSON.stringify({ jobs: [{ name: "build", started_at: "2026-06-01T12:00:00Z", completed_at: "2026-06-01T12:10:00Z", steps: [] }] });
eq(
  formatLegTimes(parseJobsJson(`${pageA}\n${pageB}`)),
  "build  10.0 min  33.3% of 30\n  (no steps)\nserver  4.0 min  13.3% of 30\n  (no steps)\n",
  "concatenated paginated pages are both read",
);

function run(args, input) {
  const result = spawnSync(process.execPath, [scriptPath, ...args], { input, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
eq(run([fixturePath]), AT_30, "the file path matches the formatting function");
eq(run([], fixtureText), AT_30, "stdin matches the formatting function");
eq(run([fixturePath, "10"]), AT_10, "a limit after the file path is used");
eq(run(["10"], fixtureText), AT_10, "a limit on stdin is used");

console.log(`ci-leg-times-prove: ok (${checks} checks)`);
