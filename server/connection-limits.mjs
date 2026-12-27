// Limits for all of the host's connections together (docs/design/connection.md). Tables, seats and watchers have their own
// limits in host.mjs. No limit here refuses a new connection, so a player can always come back to a seat.
//
// 1. Connections that hold no seat and watch no table: past `looseMax`, the oldest one of the address with the most is let go.
// 2. Incoming messages: a connection over its pace is read again once it is back under it. Nothing is dropped. The connections
//    of one address that hold no seat also share a pace, wide enough for a full house. Seats never wait for each other.
// 3. Unsent updates: past `unsentMax` bytes for the whole host, the connection with the most of them is let go.
const FRAME_COST = 256; // what a message costs on top of its own bytes

// Adds to a meter that drains at `rate` a second, and says how many ms it takes to come back down to `burst`.
// `longest` seconds is the most one meter can be behind, so an address is never slowed for long after a busy moment.
function charge(meter, cost, { burst, rate, longest = Infinity }, now) {
  meter.used = Math.min(Math.max(0, meter.used - ((now - meter.at) / 1000) * rate) + cost, burst + rate * longest);
  meter.at = now;
  return Math.max(0, ((meter.used - burst) / rate) * 1000);
}

export function connectionLimits({ clients, held, looseMax, unsentMax, socketPace, addressPace, checkMs = 1000 }) {
  const addresses = new Map(); // ipKey -> meter
  const open = (ws) => ws.readyState === ws.OPEN;

  function admit(ws) {
    ws.pace = { used: 0, at: performance.now() };
    const loose = [...clients].filter((c) => c !== ws && open(c) && !held(c)); // oldest first
    if (loose.length < looseMax) return;
    const count = new Map();
    for (const c of loose) count.set(c.ipKey, (count.get(c.ipKey) ?? 0) + 1);
    const most = Math.max(...count.values());
    loose.find((c) => count.get(c.ipKey) === most)?.terminate();
  }

  // Called after a message is handled, so the first one on a new connection, a player's hello, never waits.
  // `shared` is false for what the host asked for itself (a pong): that only counts for the connection's own pace.
  function heard(ws, bytes, shared = true) {
    const now = performance.now();
    const cost = bytes + FRAME_COST;
    let wait = charge(ws.pace, cost, socketPace, now);
    // Loopback without a relayed address has no key: everyone may share it, so it has no shared pace.
    if (shared && ws.ipKey && !held(ws)) {
      let meter = addresses.get(ws.ipKey);
      if (!meter) addresses.set(ws.ipKey, (meter = { used: 0, at: now }));
      wait = Math.max(wait, charge(meter, cost, addressPace, now));
    }
    if (!wait) return;
    ws.readAt = now + wait;
    if (ws.isPaused) return;
    ws.pausedAt = now;
    ws.pause();
    resumeLater(ws, wait);
  }

  function resumeLater(ws, ms) {
    setTimeout(() => {
      if (!open(ws)) return;
      const left = ws.readAt - performance.now();
      if (left > 0) resumeLater(ws, left);
      else {
        ws.alive = true; // its pong may still be unread, so the heartbeat starts afresh
        ws.resume();
      }
    }, Math.ceil(ms)).unref();
  }

  // The host is not reading this connection, so a missing pong says nothing about it. An address's wait is never longer than
  // `longest` seconds; past that the heartbeat counts again.
  const waiting = (ws) => ws.isPaused && performance.now() - ws.pausedAt <= addressPace.longest * 1000;

  const timer = setInterval(() => {
    const now = performance.now();
    for (const [key, meter] of addresses) if (((now - meter.at) / 1000) * addressPace.rate >= meter.used) addresses.delete(key);
    const unsent = [...clients].filter((c) => open(c) && c.bufferedAmount > 0).sort((a, b) => b.bufferedAmount - a.bufferedAmount);
    let total = unsent.reduce((sum, c) => sum + c.bufferedAmount, 0);
    for (const c of unsent) {
      if (total <= unsentMax) break;
      total -= c.bufferedAmount;
      c.terminate();
    }
  }, checkMs);
  timer.unref();

  return { admit, heard, waiting, stop: () => clearInterval(timer) };
}
