// #3309: rules in the lobby's tic-tac-toe (tictactoe.mjs) and the open-table list (open-table.mjs) that no other proof noticed
// when broken. Most checks call the two modules directly with stand-in sockets; the refill rate is checked against the host.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { getOpenTables, registerOpenTable, unregisterOpenTable } from "./open-table.mjs";
import { closeTtt, tictactoe } from "./tictactoe.mjs";

const ok = (what) => console.log(`ok ${what}`);

// Two seats at one table. Each socket keeps what it was sent.
function table() {
  const socket = () => ({ readyState: 1, OPEN: 1, got: [] });
  const room = { seats: [{ id: "s0", name: "Ember", secret: "s0-secret", ws: socket() }, { id: "s1", name: "Tide", secret: "s1-secret", ws: socket() }] };
  const [ember, tide] = room.seats;
  const send = (ws, msg) => ws.got.push(structuredClone(msg));
  const act = (seat, msg) => tictactoe(room, seat, msg, send);
  const game = () => ember.ws.got.at(-1).game;
  const invite = () => assert.equal(act(ember, { type: "tttInvite", to: tide.id }), undefined);
  const start = () => {
    invite();
    assert.equal(act(tide, { type: "tttAnswer", id: game().id, yes: true }), undefined);
  };
  // Cells in turn order, from whichever seat is up.
  const play = (...cells) => {
    for (const cell of cells) assert.equal(act(game().turn === ember.id ? ember : tide, { type: "tttMove", id: game().id, cell }), undefined, `cell ${cell}`);
  };
  return { ember, tide, act, game, invite, start, play };
}

// Every one of the eight lines wins.
for (const line of [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]]) {
  const t = table();
  t.start();
  const [a, b] = [0, 1, 2, 3, 4, 5, 6, 7, 8].filter((c) => !line.includes(c));
  t.play(line[0], a, line[1], b, line[2]);
  assert.equal(t.game().status, "won", `line ${line} wins`);
  assert.equal(t.game().winner, t.ember.id);
  assert.deepEqual(t.game().line, line);
}
ok("all eight lines win");

// A line made with the ninth square is a win, not a draw.
{
  const t = table();
  t.start();
  t.play(0, 4, 1, 5, 3, 6, 8, 7, 2);
  assert.equal(t.game().status, "won", "a win on the last square");
  assert.deepEqual(t.game().line, [0, 1, 2]);
  ok("a win on the last square is a win");
}

// The table start closes every game, not only the first.
{
  const pairs = [table(), table()];
  for (const t of pairs) t.start();
  const seats = pairs.flatMap((t) => [t.ember, t.tide]);
  closeTtt(seats, "start", null, (ws, msg) => ws.got.push(structuredClone(msg)));
  for (const seat of seats) {
    assert.equal(seat.ttt, null, "every game closes");
    assert.equal(seat.ws.got.at(-1).reason, "start");
  }
  ok("a table start closes both games");
}

// What a seat is sent holds these fields and nothing else.
{
  const t = table();
  t.invite();
  for (const seat of [t.ember, t.tide]) {
    assert.deepEqual(Object.keys(seat.ws.got[0]), ["type", "game"]);
    assert.deepEqual(Object.keys(seat.ws.got[0].game).sort(), ["board", "id", "line", "o", "status", "turn", "winner", "x"]);
  }
  ok("a game is sent with its eight fields only");
}

// A table-mate whose socket is closing is away.
{
  const t = table();
  t.tide.ws.readyState = 2;
  assert.equal(t.act(t.ember, { type: "tttInvite", to: t.tide.id }), "Tide is away.");
  assert.equal(t.tide.ttt, undefined);
  ok("an invite to a closing socket is refused");
}

// An answer counts once, and only `true` is a yes.
{
  const t = table();
  t.start();
  const before = t.game();
  for (const yes of [false, true]) assert.equal(t.act(t.tide, { type: "tttAnswer", id: before.id, yes }), "That game is over.", `answer ${yes} after the start`);
  assert.deepEqual(t.game(), before, "the game goes on");
  for (const yes of [undefined, "true", 1, null]) {
    const n = table();
    n.invite();
    assert.equal(n.act(n.tide, { type: "tttAnswer", id: n.game().id, yes }), undefined);
    assert.equal(n.ember.ws.got.at(-1).game, null, `yes: ${yes} does not start a game`);
    assert.equal(n.ember.ws.got.at(-1).reason, "declined");
  }
  ok("a second answer is refused, and only true accepts");
}

// Play again: after a draw too, the first move changes hands each time, and the old winning line is gone.
{
  const t = table();
  t.start();
  t.play(0, 1, 2, 4, 3, 5, 7, 6, 8);
  assert.equal(t.game().status, "draw");
  assert.equal(t.act(t.ember, { type: "tttAgain", id: t.game().id }), undefined, "Play again after a draw");
  assert.equal(t.game().turn, t.tide.id);
  t.play(0, 3, 1, 4, 2);
  assert.equal(t.game().status, "won");
  assert.equal(t.game().winner, t.tide.id, "O can be the winner");
  assert.equal(t.act(t.ember, { type: "tttAgain", id: t.game().id }), undefined);
  assert.equal(t.game().turn, t.ember.id, "the first move comes back to the inviter");
  assert.equal(t.game().line, null, "no winning line on a fresh board");
  ok("Play again: after a draw, the first move alternates, and the line is cleared");
}

// The invited seat can quit too.
{
  const t = table();
  t.start();
  const id = t.game().id;
  assert.equal(t.act(t.tide, { type: "tttClose", id }), undefined);
  for (const seat of [t.ember, t.tide]) {
    assert.equal(seat.ttt, null);
    assert.deepEqual(seat.ws.got.at(-1), { type: "ttt", game: null, id, reason: "closed", by: t.tide.id });
  }
  ok("the invited seat closes the game for both");
}

// The open-table list: its fields, a finished table, a missing host seat and an expanded table's places.
{
  const room = { code: "ABCD", host: "s0", variant: "expanded", seats: [{ id: "s0", name: "Ember", secret: "s0-secret" }], game: { phase: "over" } };
  registerOpenTable(room);
  assert.deepEqual(getOpenTables(), [{ code: "ABCD", name: "Ember's table", seated: 1, total: 6, status: "over" }]);
  ok("an expanded, finished table is listed as over with 6 places, and with those five fields only");
  room.host = "gone";
  assert.equal(getOpenTables()[0].name, "Ember's table");
  ok("a list entry whose host seat is missing takes the first seat's name");
  room.seats.push({ id: "s1", name: "Tide" });
  assert.equal(getOpenTables()[0].name, "Ember's table", "the first seat, not the last");
  unregisterOpenTable(room);
  assert.deepEqual(getOpenTables(), []);
}

// The game's flood bucket refills slowly: after it empties, a short wait buys only a few more messages.
{
  const ROOMS_DIR = mkdtempSync(path.join(tmpdir(), "emberisle-gaps-"));
  const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, PORT: "0", ROOMS_DIR, RESULTS_DIR: `${ROOMS_DIR}/results` },
  });
  process.on("exit", () => {
    host.kill("SIGKILL");
    rmSync(ROOMS_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const port = await new Promise((resolve, reject) => {
    host.stdout.on("data", (d) => {
      const m = String(d).match(/listening (\d+)/);
      if (m) resolve(Number(m[1]));
    });
    host.on("exit", (c) => reject(new Error(`host exited ${c}`)));
  });
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const got = [];
  ws.on("message", (raw) => got.push(JSON.parse(String(raw))));
  await new Promise((resolve) => ws.on("open", resolve));
  const until = async (fn, what) => {
    const end = Date.now() + 5000;
    while (!fn()) {
      assert.ok(Date.now() < end, `waited for ${what}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  ws.send(JSON.stringify({ type: "hello", name: "Ember" }));
  await until(() => got.some((m) => m.type === "welcome"), "welcome");
  // A message for no game: the host answers each one, so the answers count what got past the bucket.
  const burst = async (n) => {
    const from = got.length;
    for (let i = 0; i < n; i++) ws.send(JSON.stringify({ type: "tttClose", id: "none" }));
    const errors = () => got.slice(from).filter((m) => m.type === "error").map((m) => m.message);
    await until(() => errors().length === n, "every answer");
    return errors().filter((m) => m !== "Slow down.").length;
  };
  const began = Date.now();
  await burst(20);
  await new Promise((r) => setTimeout(r, 1100));
  const passed = await burst(8);
  // 2 a second since the bucket emptied, however long this machine took.
  const most = Math.floor(((Date.now() - began) / 1000) * 2);
  assert.ok(passed >= 1 && passed <= Math.min(most, 7), `${passed} of 8 got through; at 2 a second at most ${most}`);
  ok(`after a flood and 1.1 s, ${passed} of 8 get through`);
  ws.close();
}

console.log("lobby-games-gaps prove ok");
process.exit(0);
