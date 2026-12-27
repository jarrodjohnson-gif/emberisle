// #2050: a redial socket that never opens, or a rejoin hello that gets no answer, is cut after 10 s and dialled again;
// wake() replaces a socket connecting for 3 s or more; a hung dial never outlives the host's hold. Fake socket, fake clock.
import assert from "node:assert/strict";

let now = 1_000_000;
let timers = [];
let nextId = 1;
globalThis.setTimeout = (fn, ms = 0) => {
  const id = nextId++;
  timers.push({ id, at: now + Math.max(0, ms), fn });
  return id;
};
globalThis.clearTimeout = (id) => {
  timers = timers.filter((t) => t.id !== id);
};
Date.now = () => now;
Object.defineProperty(performance, "now", { value: () => now });
const advance = (ms) => {
  const end = now + ms;
  for (;;) {
    timers.sort((a, b) => a.at - b.at || a.id - b.id);
    const t = timers[0];
    if (!t || t.at > end) break;
    timers.shift();
    now = t.at;
    t.fn();
  }
  now = end;
};

const { connectTable } = await import("../src/lib/net/table.ts");

let sockets = [];
class FakeSocket {
  readyState = 0;
  sent = [];
  closed = false;
  onopen = null;
  onmessage = null;
  onclose = null;
  constructor() {
    sockets.push(this);
  }
  send(data) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
    if (this.readyState > 1) return;
    this.readyState = 3;
    setTimeout(() => this.onclose?.({}), 0);
  }
}
const open = (s) => {
  s.readyState = 1;
  s.onopen?.({});
};
const tell = (s, msg) => s.onmessage?.({ data: JSON.stringify(msg) });
const hostCloses = (s) => {
  s.readyState = 3;
  s.onclose?.({});
};
const last = () => sockets.at(-1);

// A seated client: Join, welcome with the host's holds, then the host side of the socket goes away.
const seated = (lobbyHoldMs = 90_000) => {
  now = 1_000_000;
  timers = [];
  sockets = [];
  const seen = { reconnecting: [], closed: [] };
  const client = connectTable("ws://host", {
    reconnecting: (n) => seen.reconnecting.push(n),
    closed: (keep) => seen.closed.push({ keep, at: now }),
  }, FakeSocket);
  client.join("ABCD", { name: "Ann", color: "red", avatarId: null });
  open(sockets[0]);
  tell(sockets[0], { type: "welcome", code: "ABCD", you: "p1", secret: "s3cret", holdMs: 600_000, lobbyHoldMs });
  hostCloses(sockets[0]);
  return { client, seen, droppedAt: now };
};

const failures = [];
const check = (name, fn) => {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`FAIL ${name}\n     ${e.message.split("\n")[0]}`);
  }
};

check("a redial socket that never opens is closed within 10 s and dialled again (attempt 2)", () => {
  const { seen } = seated();
  advance(1000);
  assert.equal(sockets.length, 2, "first redial after 1 s");
  const hung = last();
  advance(10_000);
  assert.ok(hung.closed, "the hung redial socket was not closed after 10 s");
  assert.deepEqual(seen.reconnecting, [1, 2]);
  advance(2000);
  assert.equal(sockets.length, 3, "a second redial after the 2 s backoff");
});

check("a rejoin hello with no answer is cut within 10 s and dialled again", () => {
  const { seen } = seated();
  advance(1000);
  const quiet = last();
  open(quiet);
  assert.deepEqual(quiet.sent.map((m) => [m.type, m.secret]), [["hello", "s3cret"]]);
  advance(10_000);
  assert.ok(quiet.closed, "the silent socket was not closed after 10 s");
  assert.deepEqual(seen.reconnecting, [1, 2]);
  advance(2000);
  assert.equal(sockets.length, 3, "a second redial after the 2 s backoff");
});

check("a rejoin that is answered keeps its socket: no deadline after welcome", () => {
  seated();
  advance(1000);
  const s = last();
  open(s);
  advance(5000);
  tell(s, { type: "welcome", code: "ABCD", you: "p1", secret: "s3cret", holdMs: 600_000, lobbyHoldMs: 90_000 });
  // #3054: the host answers health checks, as the real one does. One that says nothing is a dead link, and is redialled.
  for (let i = 0; i < 60; i++) {
    advance(1000);
    const ping = s.sent.findLast((m) => m.type === "healthPing");
    if (ping) tell(s, { type: "healthPong", nonce: ping.nonce });
  }
  assert.equal(s.closed, false);
  assert.equal(sockets.length, 2);
});

check("wake() leaves a socket connecting for 1 s, replaces one connecting for 3 s, never an open one", () => {
  const { client, seen } = seated();
  advance(1000);
  const slow = last();
  advance(1000);
  client.wake();
  assert.equal(sockets.length, 2, "wake() replaced a socket connecting for 1 s");
  advance(2000);
  client.wake();
  assert.ok(slow.closed, "wake() did not close a socket connecting for 3 s");
  assert.equal(sockets.length, 3, "wake() did not dial at once");
  assert.deepEqual(seen.reconnecting, [1, 2]);
  open(last());
  advance(5000);
  client.wake();
  assert.equal(sockets.length, 3, "wake() replaced an open socket");
});

check("with a 90 s lobby hold, hung dials end in closed(false) by the time the hold ends, never after", () => {
  const { seen, droppedAt } = seated(90_000);
  advance(200_000);
  assert.ok(sockets.length - 1 >= 3, `only ${sockets.length - 1} redials`);
  assert.equal(seen.closed.length, 1, "closed() was never called");
  assert.equal(seen.closed[0].keep, false);
  assert.ok(seen.closed[0].at <= droppedAt + 90_000, `closed at ${seen.closed[0].at - droppedAt} ms, hold is 90000 ms`);
  assert.ok(sockets.every((s) => s.closed || s.readyState === 3), "a hung socket was left open");
});

check("a first Host or Join dial that never opens gives up within 10 s, as a failed dial does today", () => {
  now = 1_000_000;
  timers = [];
  sockets = [];
  const closed = [];
  connectTable("ws://host", { closed: (keep) => closed.push(keep) }, FakeSocket);
  advance(10_000);
  assert.ok(sockets[0].closed, "the first socket was not closed");
  assert.deepEqual(closed, [false]);
  assert.equal(sockets.length, 1, "a first dial is never retried");
});

check("a first dial that opens has no reply deadline before its hello", () => {
  now = 1_000_000;
  timers = [];
  sockets = [];
  const closed = [];
  connectTable("ws://host", { closed: (keep) => closed.push(keep) }, FakeSocket);
  open(sockets[0]);
  advance(60_000);
  assert.equal(sockets[0].closed, false);
  assert.deepEqual(closed, []);
});

if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\ndial-deadline-prove: all passed");
