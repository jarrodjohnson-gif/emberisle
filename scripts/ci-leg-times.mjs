// #2156: minutes for each job whose name starts with browser-, server, or build,
// its share of the limit (argument, default 30), and its five slowest steps.
// Reads `gh api repos/<owner>/<repo>/actions/runs/<id>/jobs --paginate` JSON
// from a file path or stdin. A job over 80% of its limit is marked OVER.
// Jobs are slowest first. A step with no completed_at is skipped.
// Run: node scripts/ci-leg-times.mjs [jobs.json] [limitMinutes]
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const PREFIXES = ["browser-", "server", "build"];
const OVER_SHARE = 0.8;
const SLOWEST = 5;

function asJobs(value) {
  if (Array.isArray(value)) {
    if (value.length && value.every((item) => item && typeof item === "object" && Array.isArray(item.jobs))) return value.flatMap((item) => item.jobs);
    return value;
  }
  if (value && typeof value === "object" && Array.isArray(value.jobs)) return value.jobs;
  if (value && typeof value === "object" && typeof value.name === "string") return [value];
  throw new Error("jobs JSON has no jobs");
}

// One object, a jobs array, or several JSON values concatenated (paginated pages).
export function parseJobsJson(text) {
  const source = String(text ?? "").replace(/^\uFEFF/, "").trim();
  if (!source) throw new Error("jobs JSON is empty");
  try {
    return asJobs(JSON.parse(source));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  const values = [];
  let i = 0;
  while (i < source.length) {
    while (i < source.length && /\s/.test(source[i])) i++;
    if (i >= source.length) break;
    if (source[i] !== "{" && source[i] !== "[") throw new Error("jobs JSON must be an object or an array");
    const start = i;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (; i < source.length; i++) {
      const ch = source[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") {
        depth--;
        if (depth === 0) {
          i++;
          values.push(JSON.parse(source.slice(start, i)));
          break;
        }
      }
    }
    if (depth !== 0) throw new Error("jobs JSON ended inside a value");
  }
  if (!values.length) throw new Error("jobs JSON is empty");
  return values.flatMap(asJobs);
}

export function minutesBetween(startedAt, completedAt) {
  if (startedAt == null || completedAt == null) return null;
  const start = Date.parse(startedAt);
  const end = Date.parse(completedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return Math.round(((end - start) / 60000) * 10) / 10;
}

function isLeg(name) {
  return PREFIXES.some((prefix) => String(name ?? "").startsWith(prefix));
}

function byName(a, b) {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function limitLabel(limit) {
  const tenths = Math.round(limit * 10);
  return tenths % 10 === 0 ? String(tenths / 10) : (tenths / 10).toFixed(1);
}

function overLimit(minutes, limit) {
  const pctTenths = Math.round((minutes / limit) * 1000);
  const markTenths = Math.round(OVER_SHARE * 1000);
  return pctTenths > markTenths;
}

// payload is the jobs API object, a jobs array, or one job. Returns the report text.
export function formatLegTimes(payload, limitMinutes = 30) {
  const limit = Number(limitMinutes);
  if (!(limit > 0) || !Number.isFinite(limit)) throw new Error("limit must be a positive number of minutes");
  const rows = asJobs(payload)
    .filter((job) => isLeg(job?.name))
    .map((job) => {
      const minutes = minutesBetween(job.started_at, job.completed_at);
      const steps = (Array.isArray(job.steps) ? job.steps : [])
        .map((step) => ({ name: String(step?.name ?? ""), minutes: minutesBetween(step?.started_at, step?.completed_at) }))
        .filter((step) => step.name && step.minutes != null)
        .sort((a, b) => b.minutes - a.minutes || byName(a, b))
        .slice(0, SLOWEST);
      return { name: String(job.name), minutes, steps };
    })
    .sort((a, b) => {
      if (a.minutes == null && b.minutes == null) return byName(a, b);
      if (a.minutes == null) return 1;
      if (b.minutes == null) return -1;
      return b.minutes - a.minutes || byName(a, b);
    });
  const lines = [];
  for (const row of rows) {
    if (row.minutes == null) lines.push(`${row.name}  n/a`);
    else {
      const pctTenths = Math.round((row.minutes / limit) * 1000);
      const pct = (pctTenths / 10).toFixed(1);
      const over = overLimit(row.minutes, limit) ? "  OVER" : "";
      lines.push(`${row.name}  ${row.minutes.toFixed(1)} min  ${pct}% of ${limitLabel(limit)}${over}`);
    }
    if (!row.steps.length) lines.push("  (no steps)");
    else for (const step of row.steps) lines.push(`  ${step.minutes.toFixed(1)}  ${step.name}`);
  }
  return lines.length ? `${lines.join("\n")}\n` : "";
}

function readArgs(argv) {
  let file = null;
  let limit = 30;
  for (const arg of argv.slice(2)) {
    if (/^\d+(?:\.\d+)?$/.test(arg)) {
      limit = Number(arg);
      continue;
    }
    if (file) throw new Error(`unexpected argument ${arg}`);
    file = arg;
  }
  return { file, limit };
}

function readStdin() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.on("data", (chunk) => chunks.push(chunk));
    process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    process.stdin.on("error", reject);
  });
}

async function main() {
  const { file, limit } = readArgs(process.argv);
  if (!file && process.stdin.isTTY) {
    console.error("usage: node scripts/ci-leg-times.mjs [jobs.json] [limitMinutes]");
    console.error("   or: gh api repos/<owner>/<repo>/actions/runs/<id>/jobs --paginate | node scripts/ci-leg-times.mjs [limitMinutes]");
    process.exit(1);
  }
  const text = file ? readFileSync(file, "utf8") : await readStdin();
  process.stdout.write(formatLegTimes(parseJobsJson(text), limit));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
