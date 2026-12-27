// #3054: a link that goes dead without closing, as when a phone moves from wifi to mobile data. The real client and the real
// host talk through a TCP relay that can stop passing bytes while both ends still read as open. The host's own pinger is set
// far out, so only the client's checks and the host's check on rejoin can bring the player back. All cases run at once.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { connectTable } from "../src/lib/net/table.ts";

const dir = mkdtempSync(path.join(tmpdir(), "emberisle-dead-link-"));
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL(".", import.meta.url),
  env: { ...process.env, PORT: "0", PING_MS: "600000", OPEN_CAP: "20", ROOMS_DIR: `${dir}/rooms`, RESULTS_DIR: `${dir}/results`, PROFILES_DIR: `${dir}/profiles` },
  stdio: ["ignore", "pipe", "inherit"],
});
process.on("exit", () => {
  host.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
const port = await new Promise((resolve, reject) => {
  host.stdout.on("data", (d) => {
    const m = String(d).match(/listening (\d+)/);
    if (m) resolve(Number(m[1]));
  });
  host.on("exit", (c) => reject(new Error(`host exited ${c}`)));
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(ok, ms, label) {
  const from = performance.now();
  while (!ok()) {
    if (performance.now() - from > ms) throw new Error(`timed out after ${ms} ms: ${label}`);
    await wait(20);
  }
  return Math.round(performance.now() - from);
}

// Passes bytes both ways. kill() silences every connection open now, for good: no bytes and no close in either direction.
// Later connections work. `delay` holds back what the host sends.
async function relay() {
  const r = { dials: 0, delay: 0, links: new Set() };
  const server = net.createServer((down) => {
    r.dials++;
    const up = net.connect(port, "127.0.0.1");
    const link = { dead: false };
    r.links.add(link);
    down.on("data", (b) => link.dead || up.write(b));
    up.on("data", (b) => {
      const pass = () => link.dead || down.destroyed || down.write(b);
      if (r.delay) setTimeout(pass, r.delay);
      else pass();
    });
    for (const [from, to] of [[down, up], [up, down]]) {
      from.on("error", () => {});
      from.on("close", () => link.dead || to.destroy());
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  r.url = `ws://127.0.0.1:${server.address().port}`;
  r.kill = () => r.links.forEach((link) => (link.dead = true));
  return r;
}

function connect(url) {
  const c = { state: null, welcomes: [], chats: [], closed: [], reconnecting: 0, botPlayed: false, health: null };
  c.net = connectTable(url, {
    welcome: (m) => c.welcomes.push(m),
    seats: (m) => (c.seats = m.seats),
    state: (m) => {
      c.state = m;
      if (c.watching && m.game.players.find((p) => p.id === c.watching)?.kind === "bot") c.botPlayed = true;
    },
    chat: (m) => c.chats.push(m.text),
    health: (m) => (c.health = m.status),
    reconnecting: () => c.reconnecting++,
    closed: (keep) => c.closed.push(Boolean(keep)),
  }, WebSocket);
  return c;
}

// A started game: Ember plays through a relay, Tide is connected directly and watches Ember's seat, and there is one bot.
async function table() {
  const link = await relay();
  const ember = connect(link.url);
  ember.net.open({ name: "Ember" });
  await until(() => ember.welcomes.length, 5000, "a table");
  const { code, secret } = ember.welcomes[0];
  const tide = connect(`ws://127.0.0.1:${port}`);
  tide.net.join(code, { name: "Tide" });
  await until(() => tide.welcomes.length, 5000, "a second seat");
  ember.net.addBot();
  ember.net.ready(true);
  tide.net.ready(true);
  await until(() => ember.seats?.length === 3 && ember.seats.every((s) => s.ready), 5000, "everyone ready");
  ember.net.start();
  await until(() => ember.state && tide.state, 10000, "a started game");
  tide.watching = ember.state.you;
  assert.equal(link.dials, 1);
  return { link, ember, tide, code, secret, you: ember.state.you };
}

// Ember is live in the same seat, on one new socket, and no bot played it.
async function back(t, label) {
  const { ember, tide, link } = t;
  assert.equal(ember.welcomes[1].secret, t.secret, `${label}: the same seat secret`);
  await until(() => ember.health === "Reachable", 2000, `${label}: health is Reachable after the state`);
  assert.equal(ember.state.you, t.you, `${label}: the same player`);
  assert.equal(link.dials, 2, `${label}: one redial, the host keeps the rejoin while it checks the old socket`);
  ember.net.say(`${label} heard`);
  await until(() => tide.chats.includes(`${label} heard`), 2000, `${label}: the table hears the player again`);
  assert.equal(tide.botPlayed, false, `${label}: the bot took over`);
  assert.deepEqual(ember.closed, [], `${label}: never gave up`);
}

const stays = (t, label) => {
  assert.equal(t.link.dials, 1, `${label}: redialled`);
  assert.equal(t.ember.reconnecting, 0, `${label}: dropped a good connection`);
  assert.equal(t.ember.health, "Reachable", `${label}: health`);
};

const cases = {
  async "wake() on a dead link"() {
    const t = await table();
    t.link.kill();
    await wait(500);
    // A browser often reports the network and the tab together.
    t.ember.net.wake();
    t.ember.net.wake();
    const ms = await until(() => t.ember.welcomes.length > 1, 10_000, "back in the seat after wake()");
    await back(t, "wake");
    return `same seat ${ms} ms after wake()`;
  },
  async "a dead link with no wake()"() {
    const t = await table();
    t.link.kill();
    const ms = await until(() => t.ember.welcomes.length > 1, 75_000, "back in the seat without wake()");
    await back(t, "idle");
    return `same seat after ${ms} ms`;
  },
  async "every answer 2 s late for a minute"() {
    const t = await table();
    t.link.delay = 2000;
    await wait(65_000);
    stays(t, "slow link");
    return "no redial";
  },
  async "wake() every 4 s on a live link, answers 1 s late"() {
    const t = await table();
    t.link.delay = 1000;
    for (let i = 0; i < 16; i++) {
      t.ember.net.wake();
      await wait(4000);
    }
    stays(t, "many wakes");
    return "16 wakes, no redial: no check went over the host's health budget";
  },
  async "one answer 4 s late"() {
    const t = await table();
    // The welcome's own check has been answered, so the next goes out 30 s after it.
    await wait(20_000);
    t.link.delay = 4000;
    await until(() => t.ember.health === "Reconnecting", 20_000, "the late answer shows");
    await until(() => t.ember.health === "Reachable", 4000, "the late answer counts");
    t.link.delay = 0;
    await wait(8000);
    stays(t, "one slow answer");
    return "no redial";
  },
  async "a second live tab"() {
    const t = await table();
    const tab = connect(`ws://127.0.0.1:${port}`);
    tab.net.rejoin(t.code, t.secret);
    const ms = await until(() => tab.closed.length, 2000, "the second tab is refused at once");
    assert.deepEqual(tab.closed, [true], "refused with Seat is taken., so the saved seat is kept");
    await wait(4000);
    assert.equal(tab.welcomes.length, 0);
    stays(t, "first tab");
    t.ember.net.say("still here");
    await until(() => t.tide.chats.includes("still here"), 2000, "the first tab still plays");
    return `refused after ${ms} ms, the first tab plays on`;
  },
  async "a reload while the old link is dead"() {
    const t = await table();
    t.link.kill();
    const page = connect(`ws://127.0.0.1:${port}`);
    page.net.rejoin(t.code, t.secret);
    const ms = await until(() => page.state, 5000, "the reloaded page is seated");
    assert.equal(page.state.you, t.you);
    assert.equal(t.tide.botPlayed, false);
    return `same seat after ${ms} ms`;
  },
};

let failed = 0;
await Promise.all(Object.entries(cases).map(async ([name, run]) => {
  try {
    console.log(`ok   ${name}: ${await run()}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}: ${err.message}`);
  }
}));
console.log(failed ? `dead-link-prove: ${failed} failed` : "dead-link-prove ok");
process.exit(failed ? 1 : 0);
