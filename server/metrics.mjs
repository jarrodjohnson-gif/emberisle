// The host's health numbers for GET /metrics (#2399, docs/research/backend-excellence.md G4). In memory, since boot, and only
// numbers: nothing here ever takes a room code, a name, a seat or a secret.
import { monitorEventLoopDelay } from "node:perf_hooks";

// Percentiles come from the newest samples only, so an hour of quiet does not hide a bad five minutes.
const KEEP = 1000;
const LAG_EVERY_MS = 1000;
const LAG_KEEP = 600; // ten minutes of seconds
const LAG_RESOLUTION_MS = 10;

const round = (ms) => Math.round(ms * 100) / 100;

export function samples(keep = KEEP) {
  const ring = [];
  let next = 0;
  return {
    add(ms) {
      ring[next] = ms;
      next = (next + 1) % keep;
    },
    // Nearest rank; null until there is a sample.
    read() {
      const sorted = [...ring].sort((a, b) => a - b);
      const at = (p) => (sorted.length ? round(sorted[Math.ceil(p * sorted.length) - 1]) : null);
      return { p50: at(0.5), p95: at(0.95), max: at(1), samples: sorted.length };
    },
  };
}

export function openMetrics() {
  const counters = { messagesIn: 0, messagesOut: 0, actionsAccepted: 0, actionsRefused: 0, turnOut: 0, takeOver: 0, rejoins: 0, letGo: 0, saveFailures: 0 };
  const broadcast = samples();
  const save = samples();
  const lag = samples(LAG_KEEP);
  // The worst delay in each second. The histogram counts the whole gap between its own ticks, so the tick itself comes off.
  const loop = monitorEventLoopDelay({ resolution: LAG_RESOLUTION_MS });
  loop.enable();
  setInterval(() => {
    lag.add(Math.max(0, loop.max / 1e6 - LAG_RESOLUTION_MS));
    loop.reset();
  }, LAG_EVERY_MS).unref();
  return {
    counters,
    broadcast,
    save,
    read: (gauges) => ({ uptimeSec: Math.round(process.uptime()), gauges, counters, actionToBroadcastMs: broadcast.read(), saveMs: save.read(), eventLoopLagMs: lag.read() }),
  };
}
