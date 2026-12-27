// #3123: the browsers play the sounds, so the host has no reason to touch public/audio during a game. It used to read
// one sound file on every move and throw it away.
// The real host runs here as if public/audio were missing, and every file call on that folder is counted. Two people,
// driven by chooseBotAction, and two bots play to a win. On the way come a refused move, an ask everyone declines and
// a gift that is taken. Then the host itself calls cue(), the old reader, to show that the count does see a read.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { RESOURCES } from "../src/lib/game/types.ts";
import { PROTO } from "../src/lib/net/proto.ts";

// Loaded into the host before its own code. Any fs call whose path is in public/audio is noted, then fails with ENOENT.
const preload = `data:text/javascript,${encodeURIComponent(`
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const touched = [];
const inAudio = (p) => /[\\\\/]public[\\\\/]audio([\\\\/]|$)/.test(p instanceof URL ? p.pathname : String(p));
const wrap = (owner, name) => {
  const real = owner[name];
  owner[name] = function (p, ...rest) {
    if (!inAudio(p)) return real.call(this, p, ...rest);
    touched.push(name + " " + String(p).split(/[\\\\/]/).pop());
    return real.call(this, "/no-such-folder/x.wav", ...rest);
  };
};
for (const name of ["accessSync", "createReadStream", "existsSync", "open", "openSync", "readdir", "readdirSync", "readFile", "readFileSync", "stat", "statSync", "lstatSync"]) wrap(fs, name);
for (const name of ["access", "open", "readdir", "readFile", "stat"]) wrap(fs.promises, name);
syncBuiltinESMExports();
process.on("message", async (ask) => {
  if (ask.cue) (await import(ask.cue)).cue("win");
  process.send({ touched: touched.splice(0) });
});
`)}`;

function intent(a) {
  switch (a.type) {
    case "setupSettle":
    case "buildOutpost": return { type: "place", kind: "outpost", id: a.vertexId };
    case "buildStronghold": return { type: "place", kind: "stronghold", id: a.vertexId };
    case "setupRoad":
    case "buildPath": return { type: "place", kind: "path", id: a.edgeId };
    case "moveRobber": return { ...a, type: "rob" };
    case "discard": return { type: "discard", cards: a.resources };
    case "buyCard": return { type: "buy" };
    case "bankTrade": return { type: "tradeBank", give: a.give, take: a.want };
    case "endTurn": return { type: "pass" };
    default: return a.type.startsWith("play") ? { ...a, type: "play", card: a.type.slice(4).toLowerCase(), ids: a.edgeIds } : a;
  }
}

const dir = mkdtempSync(path.join(tmpdir(), "ember-sound-reads-"));
const host = spawn(process.execPath, ["--import", preload, "--import", "./register.mjs", "host.mjs"], {
  cwd: new URL(".", import.meta.url),
  env: { ...process.env, PORT: "0", ROOMS_DIR: path.join(dir, "rooms"), RESULTS_DIR: path.join(dir, "results"), PROFILES_DIR: path.join(dir, "profiles"),
    ACT_CAP: "100000", ACT_RATE: "100000", BOT_ANSWER_MS: "5", OFFER_MS: "30", PEOPLE_FIRST_MS: "20" },
  stdio: ["ignore", "pipe", "pipe", "ipc"],
});
let output = "";
const deadline = setTimeout(() => { console.log("FAIL no finish within 50 s\n" + output.slice(-2000)); process.exit(1); }, 50_000);
process.on("exit", () => {
  host.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

async function touched(ask = {}) {
  const reply = once(host, "message");
  host.send(ask);
  return (await reply)[0].touched;
}

const port = await new Promise((resolve, reject) => {
  host.stderr.on("data", (d) => { output += d; });
  host.stdout.on("data", (d) => {
    output += d;
    const match = output.match(/listening (\d+)/);
    if (match) resolve(Number(match[1]));
  });
  host.on("exit", (code) => reject(new Error(`the host stopped (${code})\n${output}`)));
});
await touched(); // whatever the start itself read is not a move

const done = { moves: 0, refused: 0, declined: 0, taken: 0 };
const game = await new Promise((resolve, reject) => {
  const peers = [];
  let offer, step = "refused", started = false, serial = 0;
  function join(i, code) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const me = (peers[i] = { moved: -1, send: (m) => ws.send(JSON.stringify({ ...me.state?.actionStamp, cid: String(++serial), ...m })) });
    ws.on("error", reject);
    ws.on("open", () => me.send({ type: "hello", name: ["Ash", "Bay"][i], proto: PROTO, code }));
    ws.on("message", (raw) => {
      try { hear(me, i, JSON.parse(raw)); } catch (error) { reject(error); }
    });
  }
  function hear(me, i, m) {
    if (m.type === "welcome") {
      if (i === 0) join(1, m.code);
      else {
        peers[0].send({ type: "setVictoryTarget", value: 7 });
        for (let n = 0; n < 2; n++) peers[0].send({ type: "addBot" });
        for (const p of peers) p.send({ type: "ready", value: true });
      }
    }
    if (i === 0 && m.type === "seats" && !started && m.seats.length === 4 && m.seats.every((s) => s.ready)) {
      started = true;
      me.send({ type: "start" });
    }
    if (m.type === "error") {
      if (me === peers[1] && done.taken && m.message === "Offer is gone.") return; // a bot took the gift first
      assert.ok(step === "refused" && me.state, m.message);
      done.refused++;
      step = "ask";
      me.moved = -1;
    }
    // Ash's offers: Bay says No to the first and Yes to the second. The bots answer for themselves.
    if (m.type === "tradeOffer") {
      if (i === 0) offer = m;
      else if (m.from === peers[0].state.you) me.send({ type: "tradeAnswer", tradeId: m.tradeId, yes: step === "gift" });
    }
    if (i === 0 && m.type === "tradeClosed" && offer?.tradeId === m.tradeId) {
      if (offer.from === me.state.you) {
        assert.equal(Boolean(m.taker), step === "gift", `the ${step} ended as planned`);
        done[step === "gift" ? "taken" : "declined"]++;
        if (step === "ask") me.moved = -1; // a taken gift brings a new state instead
        step = step === "gift" ? "played" : "gift";
      }
      offer = null;
    }
    if (m.type === "state") me.state = m;
    for (const p of peers) act(p);
  }
  function act(me) {
    const g = me.state?.game;
    if (!g || offer || me.moved === g.seq) return;
    if (g.phase === "over") return resolve(g);
    // One discard at a time: the host refuses the current player's if it was sent before another one landed.
    const mover = g.phase === "discard" ? peers.find((p) => g.discardNeeded[p.state?.you]) : peers.find((p) => p.state?.you === g.current);
    if (mover !== me) return;
    me.moved = g.seq;
    if (step === "refused") return me.send({ type: "pass" }); // nobody can pass before the first roll
    const spare = g.phase === "main" && RESOURCES.find((r) => g.players.find((p) => p.id === me.state.you).resources[r]);
    if (me === peers[0] && spare && step !== "played") {
      const goods = { [spare]: 1 };
      return me.send({ type: "tradeAsk", give: step === "gift" ? goods : {}, want: step === "gift" ? {} : goods });
    }
    done.moves++;
    me.send(intent(chooseBotAction(g, me.state.you)));
  }
  join(0);
});

assert.ok(game.winner, "the game has a winner");
assert.deepEqual({ ...done, moves: done.moves > 10 }, { moves: true, refused: 1, declined: 1, taken: 1 }, "the game covered every kind of move");
const reads = await touched();
const control = await touched({ cue: new URL("./cue.mjs", import.meta.url).href });
assert.ok(control.some((t) => t.endsWith("pluck_001.wav")), "the count sees a sound file being read");
console.log(`${done.moves} moves to a win, with 1 refused move, 1 declined trade and 1 gift; ${reads.length} calls on public/audio`);
assert.deepEqual(reads, [], "the host touches no sound file during a game");
console.log("host-sound-reads-prove ok");
clearTimeout(deadline);
process.exit(0);
