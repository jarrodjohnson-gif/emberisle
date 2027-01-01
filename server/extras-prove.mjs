// The table extras (docs/design/extras.md), rules and host. First the rules alone on real games: a game with every extra off
// is the same, move for move, as one that never heard of them; then each extra's own rule. Then a real host: who may open,
// join and see a table with extras on, a bottle opened out of turn, a pair's win recorded for both partners, and the record
// between two players. Run: node --import ./server/register.mjs server/extras-prove.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "./node_modules/ws/wrapper.mjs";
import { hostPort as waitForHostPort } from "../scripts/proof-host-port.mjs";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { botReaction } from "../src/lib/game/bot-reactions.ts";
import { createExpandedGame } from "../src/lib/game/expanded.ts";
import { addExtras, ASH, DRY, EXTRAS, extrasBotAction, extrasStep, HEAT, readExtras, TEAM_TARGET } from "../src/lib/game/extras.ts";
import { applyAction, stealTargets, teamOf, totalVP } from "../src/lib/game/rules.ts";
import { RESOURCES } from "../src/lib/game/types.ts";
import { runEnded } from "./extras.mjs";
import { validOutcome } from "./result-journal.mjs";
import { viewFor } from "./views.mjs";
import { veil } from "./fog.mjs";

let checks = 0;
const check = (name, fn) => {
  fn();
  checks++;
  console.log(`ok   ${name}`);
};

// The dice come from crypto; here they come from a seed, so every run plays the same games.
let dice = 1;
crypto.getRandomValues = (buf) => {
  for (let i = 0; i < buf.length; i++) buf[i] = (dice = (dice * 48271) % 2147483647) >>> 8;
  return buf;
};
const deal = (on, seed, more = {}) => addExtras(createGame({ seed, humans: [], bots: 4, ...more }), on);
const waited = (g) => (g.phase === "discard" ? g.players.find((p) => (g.discardNeeded[p.id] ?? 0) > 0).id : g.current);
function step(g, choose = extrasBotAction) {
  const pid = waited(g);
  const action = choose(g, pid) ?? { type: "endTurn" };
  const r = applyAction(g, pid, action);
  assert.equal(r.error, undefined, `${pid} ${JSON.stringify(action)}: ${r.error}`);
  return r.state;
}
// Plays to `until`, giving each state to `seen`.
function playOn(g, until = (s) => s.phase === "over", seen = () => {}) {
  for (let i = 0; i < 6000 && !until(g); i++) {
    const next = step(g);
    seen(g, next);
    g = next;
  }
  assert(until(g), "the game got there");
  return g;
}
const goods = (g) => RESOURCES.map((r) => g.bank[r] + g.players.reduce((n, p) => n + p.resources[r], 0)).join();

check("every extra off: no field, and the same game move for move", () => {
  for (let seed = 1; seed <= 6; seed++) {
    let a = createGame({ seed, humans: [], bots: 4 });
    let b = deal([], seed);
    assert(!("extras" in b));
    for (let i = 0; i < 400 && a.phase !== "over"; i++) {
      const pid = waited(a);
      const action = chooseBotAction(a, pid) ?? { type: "endTurn" };
      const roll = dice;
      a = step(a, () => action);
      dice = roll;
      b = step(b, () => action);
    }
    assert.deepEqual(b, a);
  }
});

check("a list from a client: known names only, each once", () => {
  assert.deepEqual(readExtras(["teams", "volcano", "volcano", "lava", 7, null]), ["volcano", "teams"]);
  for (const bad of [undefined, null, "volcano", {}, 5]) assert.deepEqual(readExtras(bad), []);
});

check(`volcano: every ${HEAT} sevens, ${ASH} rolls of ash, then one rich payout`, () => {
  let eruptions = 0, bonus = 0;
  for (let seed = 1; seed <= 12; seed++) {
    let sevens = 0, ash = 0;
    playOn(deal(["volcano"], seed), undefined, (was, now) => {
      if (was.phase !== "roll" || !now.dice || now.rolls === was.rolls) return;
      const sum = now.dice[0] + now.dice[1];
      const paid = now.lastProduction ?? [];
      for (const g of paid) {
        const h = was.hexes.find((x) => x.id === g.hex);
        assert(!h.ash, "a land under ash paid");
        const home = was.vertices.find((v) => v.id === g.vertex);
        if (h.rich && home) {
          assert.equal(g.n, (home.building.kind === "stronghold" ? 2 : 1) + 1);
          bonus++;
        }
      }
      if (ash && --ash === 0) assert(!now.hexes.some((h) => h.ash), "the ash cleared");
      for (const h of was.hexes) if (h.rich && h.pip === sum) assert(!now.hexes.find((x) => x.id === h.id).rich, "rich soil pays once");
      if (sum !== 7) return;
      sevens++;
      if (sevens % HEAT) return assert.equal(now.extras.heat, sevens % HEAT);
      eruptions++;
      ash = ASH;
      const top = now.hexes.find((h) => h.volcano);
      assert.equal(top.terrain, "waste");
      const near = now.hexes.filter((h) => h !== top && Math.max(Math.abs(h.q - top.q), Math.abs(h.r - top.r), Math.abs(h.q + h.r - top.q - top.r)) === 1);
      assert.deepEqual(now.hexes.filter((h) => h.ash).map((h) => h.id), near.map((h) => h.id));
      // Nothing is destroyed.
      assert.equal(now.vertices.filter((v) => v.building).length, was.vertices.filter((v) => v.building).length);
    });
  }
  assert(eruptions > 5 && bonus > 5, `${eruptions} eruptions, ${bonus} rich payouts`);
  console.log(`     ${eruptions} eruptions, ${bonus} rich payouts in 12 games`);
});

check("the state before a move is left as it was, its lands and log too, when the base step shares them", () => {
  const freeze = (v) => (v && typeof v === "object" && (Object.values(v).forEach(freeze), Object.freeze(v)), v);
  // As #3125's rules do it: the new state holds the same lands and log as the old one. A write in place throws here.
  const share = (dice, more = {}) => (prev) => ({ state: { ...structuredClone(prev), hexes: prev.hexes, log: prev.log, dice, ...more } });
  let g = { ...playOn(deal(["volcano"], 5), (s) => s.phase === "main"), phase: "roll" };
  const roll = (a, b) => {
    const was = freeze(g);
    g = extrasStep(was, was.current, { type: "roll" }, share([a, b])).state;
    return g.hexes.filter((h, i) => h !== was.hexes[i]).length;
  };
  g.extras = { ...g.extras, heat: 0 };
  for (let i = 1; i < HEAT; i++) assert.equal(roll(3, 4), 0, "a rumble changes no land");
  assert(roll(3, 4) > 2, "the eruption covers the lands around it");
  const ash = g.hexes.filter((h) => h.ash);
  for (let i = 1; i < ASH; i++) assert.equal(roll(1, 1), 0);
  assert.equal(roll(1, 1), ash.length, "only the lands under ash change");
  assert.deepEqual(g.hexes.filter((h) => h.rich).map((h) => h.id), ash.map((h) => h.id));
  const { pip } = ash.find((h) => h.pip !== 2);
  const same = g.hexes.filter((h) => h.rich && h.pip === pip).length;
  assert.equal(roll(Math.max(1, pip - 6), Math.min(6, pip - 1)), same, "rich soil is used up where the number came up, and nowhere else");

  const start = deal(["teams"], 7);
  const first = start.players[0];
  start.log = [...start.log, `${first.name} places first, then the rest.`];
  freeze(start);
  const sat = extrasStep(start, first.id, { type: "roll" }, share(null, { phase: "setupSettle" })).state;
  assert.equal(sat.log.at(-1), `${first.name} places first, then ${sat.players.slice(1, 3).map((p) => p.name).join(", ")}, and ${sat.players[3].name}.`);
  assert.equal(teamOf(sat, first.id).includes(sat.players[2].id), true);
});
check("volcano on the five-seat island, with paired turns", () => {
  const g = addExtras(createExpandedGame({ seed: 3, humans: [], bots: 5 }), ["volcano", "bottle", "teams"]);
  assert.equal(g.hexes.filter((h) => h.volcano).length, 1);
  assert.equal(g.extras.teams, undefined, "five players play without pairs");
  playOn(g);
});

check(`bottle: ${DRY} dry rolls, sevens aside, and one good`, () => {
  let washed = 0;
  for (let seed = 1; seed <= 8; seed++) {
    const dry = {};
    const g = deal(["bottle"], seed);
    // People, so a bottle waits to be opened. The bot code still picks their other moves.
    playOn(g, undefined, (was, now) => {
      if (was.phase !== "roll" || now.rolls === was.rolls) return;
      const sum = now.dice[0] + now.dice[1];
      if (sum === 7) return assert.deepEqual(now.extras.dry, was.extras.dry);
      for (const p of now.players) {
        dry[p.id] = now.lastProduction?.some((x) => x.player === p.id) ? 0 : (dry[p.id] ?? 0) + 1;
        if (dry[p.id] === DRY) (dry[p.id] = 0), washed++;
        assert.equal(now.extras.dry[p.id], dry[p.id]);
      }
      if (now.phase === "main") assert(Object.values(now.extras.bottles).every((n) => n === 0), "bots open at once");
    });
  }
  assert(washed > 8, `${washed} bottles`);
  // Opening by hand: on another seat's turn, one good from the bank, once.
  let g = playOn(deal(["bottle"], 4), (s) => s.phase === "main");
  const idle = g.players.find((p) => p.id !== g.current);
  g = structuredClone(g);
  assert.match(applyAction(g, idle.id, { type: "openBottle", resource: "ore" }).error, /No bottle/);
  g.extras.bottles[idle.id] = 1;
  assert.match(applyAction(g, idle.id, { type: "openBottle", resource: "gold" }).error, /Choose/);
  const opened = applyAction(g, idle.id, { type: "openBottle", resource: "ore" });
  assert.equal(opened.error, undefined);
  assert.equal(opened.state.players.find((p) => p.id === idle.id).resources.ore, idle.resources.ore + 1);
  assert.equal(goods(opened.state), goods(g), "the good comes from the bank");
  assert.match(applyAction(opened.state, idle.id, { type: "openBottle", resource: "ore" }).error, /No bottle/);
  const owing = structuredClone(g);
  owing.phase = "discard";
  assert.match(applyAction(owing, idle.id, { type: "openBottle", resource: "ore" }).error, /discards/);
  const empty = structuredClone(g);
  empty.bank.ore = 0;
  assert.match(applyAction(empty, idle.id, { type: "openBottle", resource: "ore" }).error, /no ore|no stone/i);
});

check("a game without the bottle or the pairs refuses their moves", () => {
  for (const on of [[], ["volcano"]]) {
    const g = playOn(deal(on, 5), (s) => s.phase === "main");
    for (const a of [{ type: "openBottle", resource: "ore" }, { type: "passGoods", to: g.players.find((p) => p.id !== g.current).id, resource: "ore" }]) {
      const r = applyAction(g, g.current, a);
      assert(on.length === 0 ? r.error || JSON.stringify(goods(r.state)) === JSON.stringify(goods(g)) : r.error, "refused");
    }
  }
});

check("two against two: seated apart, no theft between partners, goods passed, points shared", () => {
  let g = playOn(deal(["teams"], 7), (s) => s.phase === "setupSettle");
  const [a, b, c, d] = g.players.map((p) => p.id);
  assert.deepEqual(teamOf(g, a).slice().sort(), [a, c].sort());
  assert.deepEqual(teamOf(g, b).slice().sort(), [b, d].sort());
  assert.equal(g.extras.target, TEAM_TARGET[10]);
  assert.equal(deal(["teams"], 7, { victoryTarget: 7 }).extras.target, TEAM_TARGET[7]);
  let passes = 0;
  const end = playOn(g, undefined, (was, now) => {
    for (const h of now.hexes) for (const p of now.players) for (const t of stealTargets(now, h.id, p.id)) assert(!teamOf(now, p.id).includes(t), "a partner is never robbed");
    if (now.log.at(-1).includes(" passes 1 ")) passes++;
  });
  const pair = teamOf(end, end.winner);
  assert(pair.reduce((n, id) => n + totalVP(end, id), 0) >= TEAM_TARGET[10]);
  assert.match(end.log.join("\n"), / and .+ claim the isle with \d+ points\./);
  assert.equal(end.winReason.target, TEAM_TARGET[10]);
  console.log(`     ${passes} goods passed in one game`);
  g = structuredClone(playOn(deal(["teams"], 7), (s) => s.phase === "main"));
  const me = g.players.find((p) => p.id === g.current);
  const mate = teamOf(g, me.id).find((id) => id !== me.id);
  const other = g.players.find((p) => !teamOf(g, me.id).includes(p.id)).id;
  me.resources.ore = 1;
  assert.match(applyAction(g, me.id, { type: "passGoods", to: other, resource: "ore" }).error, /partner/);
  assert.match(applyAction(g, me.id, { type: "passGoods", to: me.id, resource: "ore" }).error, /partner/);
  assert.match(applyAction(g, mate, { type: "passGoods", to: me.id, resource: "ore" }).error, /your turn/);
  const passed = applyAction(g, me.id, { type: "passGoods", to: mate, resource: "ore" });
  assert.equal(passed.state.players.find((p) => p.id === me.id).resources.ore, 0);
  assert.match(applyAction(passed.state, me.id, { type: "passGoods", to: mate, resource: "ore" }).error, /lack/);
  assert.equal(addExtras(createGame({ seed: 1, humans: [], bots: 3 }), ["teams"]).extras.teams, undefined, "three players play without pairs");
});

check("teams: at the end, the winner's partner does not say \"So close.\"; a bot of the other pair does", () => {
  let before;
  const over = playOn(deal(["teams"], 7), undefined, (g) => (before = g));
  const mates = teamOf(over, over.winner);
  // A copy where only the given seats have 8 points or more to show: four strongholds each.
  const close = (ids) => {
    const g = structuredClone(over);
    g.vertices.forEach((v, i) => (v.building = i < ids.length * 4 ? { kind: "stronghold", playerId: ids[Math.floor(i / 4)] } : null));
    return g;
  };
  const partner = mates.find((id) => id !== over.winner);
  const other = over.players.find((p) => !mates.includes(p.id)).id;
  assert.equal(botReaction(before, close([partner])), null);
  assert.equal(botReaction(before, close([partner, other]))?.seat, other);
});

// Did this step move the wayfarer onto a partner's land while another hex would have blocked only the other pair? Null: no move.
function hitsPartner(g, next) {
  const to = next.hexes.find((h) => h.blocked).id;
  if (g.hexes.find((h) => h.blocked).id === to) return null;
  const owners = (id) => g.vertices.filter((v) => v.building && v.hexes.includes(id)).map((v) => v.building.playerId);
  const ours = teamOf(g, g.current);
  const free = g.hexes.some((h) => h.pip && !h.blocked && owners(h.id).length && owners(h.id).every((id) => !ours.includes(id)));
  return free && owners(to).some((id) => id !== g.current && ours.includes(id));
}
check("a partner's land is left alone while another hex would block only the other pair", () => {
  let [moves, bad] = [0, 0];
  for (let seed = 1; seed <= 24; seed++) {
    playOn(deal(["teams"], seed), undefined, (g, next) => {
      const hit = hitsPartner(g, next);
      if (hit === null) return;
      moves++;
      if (hit) bad++;
    });
  }
  console.log(`     ${bad} of ${moves} wayfarer moves blocked a partner`);
  assert(moves > 200, "the wayfarer moved often enough to tell");
  assert(bad <= moves / 100, `${bad} of ${moves} moves blocked a partner`);
});

check("a rematch: the last winner flies the flag, and pairs stay together", () => {
  const old = playOn(deal(["flag", "teams"], 9));
  assert.equal(old.extras.champion, undefined, "nobody flies it in a first game");
  const order = [old.winner, ...old.players.map((p) => p.id).filter((id) => id !== old.winner)];
  const next = addExtras(createGame({ seed: 10, humans: order.map((id) => ({ name: old.players.find((p) => p.id === id).name })), bots: 0, winnerFirst: true }), ["flag", "teams"], old, order);
  assert.equal(next.extras.champion, "p0");
  const mate = teamOf(old, old.winner).find((id) => id !== old.winner);
  assert.deepEqual(teamOf(next, "p0"), ["p0", `p${order.indexOf(mate)}`]);
  // The winner left: nobody flies it.
  assert.equal(addExtras(createGame({ seed: 10, humans: [], bots: 4 }), ["flag"], old, order.slice(1)).extras.champion, undefined);
});

check("fog: a veiled volcano is not given away", () => {
  const g = deal(["volcano"], 2);
  const top = g.hexes.find((h) => h.volcano);
  const seen = new Set(g.hexes.filter((h) => h !== top).slice(0, 4).map((h) => h.id));
  const view = viewFor(g, "p0", seen);
  assert(!JSON.stringify(view.hexes.filter((h) => h.veiled)).match(/volcano|ash|rich|terrain|pip/), "a veiled hex says nothing about itself");
  assert(!JSON.stringify(view.extras).includes(top.id));
  assert(veil(g, null) === g);
});

check("the frozen result: two winners only in a game of pairs", () => {
  const row = (pid, won) => ({ pid, profileId: null, name: pid, kind: "human", points: 8, won, assisted: false });
  const o = { v: 1, gameId: "00000000-0000-4000-8000-000000000001", startedAt: 1, endedAt: 2, policy: 1, eligible: true, winner: "p0", players: [row("p0", true), row("p1", false), row("p2", true), row("p3", false)] };
  assert.equal(validOutcome({ ...o, teams: true }), true);
  assert.equal(validOutcome(o), false);
  assert.equal(validOutcome({ ...o, teams: true, players: [row("p0", true), row("p1", false)] }), false);
});

check("rivals: a win that ends a run of two or more says so", () => {
  const room = { extras: ["rivals"], game: { winner: "p0" }, roster: { players: [{ pid: "p0", profileId: "a", name: "You" }, { pid: "p1", profileId: "b", name: "Tide" }, { pid: "p2", profileId: null, name: "Guest" }] } };
  const store = (streak) => ({ versus: () => ({ won: 1, lost: 3, streak }) });
  assert.equal(runEnded(room, store(-3)), "You ended Tide's run of 3 wins between them.");
  assert.equal(runEnded(room, store(-1)), undefined);
  assert.equal(runEnded(room, store(4)), undefined);
  assert.equal(runEnded({ ...room, extras: ["flag"] }, store(-3)), undefined);
});

// --- a real host, with its own dice
delete crypto.getRandomValues;
const dir = mkdtempSync(path.join(tmpdir(), "emberisle-extras-"));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const spawnHost = (name, more) => spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL("./", import.meta.url),
  env: { ...process.env, PORT: "0", ROOMS_DIR: path.join(dir, name), PROFILES_DIR: path.join(dir, name, "profiles"), RESULTS_DIR: path.join(dir, name, "results"), SAVE_MS: "20", GRACE_MS: "600000", HOLD_MS: "600000", LOBBY_HOLD_MS: "600000", TURN_MS: "600000", TURN_TOTAL_MS: "6000000", ACT_CAP: "100000", ACT_RATE: "100000", ...more },
  stdio: ["ignore", "pipe", "pipe"],
});
const host = spawnHost("a");
// Here nobody moves in time, so the host makes every move. Faster than this, a busy machine reads the states too slowly
// and the host drops the players, as it should.
const idleHost = spawnHost("idle", { TURN_MS: "60", TURN_TOTAL_MS: "360" });
process.on("exit", () => {
  host.kill("SIGKILL");
  idleHost.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});
const port = await waitForHostPort(host);
const idlePort = await waitForHostPort(idleHost);
const CAPS = ["expanded", "counter", "fog", "feed", "extras"];
async function client(hello, at = port) {
  const ws = new WebSocket(`ws://127.0.0.1:${at}`);
  const all = [];
  const c = { all, ws, state: null, send: (m) => ws.send(JSON.stringify(m)) };
  ws.on("message", (d) => {
    const m = JSON.parse(String(d));
    all.push(m);
    if (m.type === "state") c.state = m;
  });
  await new Promise((r) => ws.on("open", r));
  c.next = async (type, test = () => true) => {
    for (let i = 0; i < 1500; i++) {
      const m = all.find((x) => x.type === type && test(x));
      if (m) return m;
      await wait(10);
    }
    throw Error(`timeout ${type}: ${JSON.stringify(all.slice(-2)).slice(0, 400)}`);
  };
  c.act = (m) => c.send({ ...c.state.actionStamp, cid: crypto.randomUUID(), ...m });
  c.send({ type: "hello", caps: CAPS, ...hello });
  return c;
}
const passed = (name) => (checks++, console.log(`ok   ${name}`));

for (const bad of ["volcano", ["lava"], ["volcano", "volcano"], [7]]) {
  const c = await client({ name: "Bad", extras: bad });
  assert.match((await c.next("error")).message, /table extras/);
  c.ws.close();
}
const old = await client({ name: "Old", extras: ["volcano"], caps: ["expanded"] });
assert.equal((await old.next("error")).update, true);
old.ws.close();
passed("a table opens with known extras only, from a page that knows them");

const plain = await client({ name: "Plain" });
assert(!("extras" in (await plain.next("welcome"))) && !("extras" in (await plain.next("seats"))));
plain.ws.close();
passed("a table with every extra off carries no field");

const on = ["bottle", "volcano", "teams", "flag", "rivals"];
const a = await client({ name: "Ada", extras: on });
const { code, extras } = await a.next("welcome");
assert.deepEqual([...extras].sort(), [...EXTRAS].sort());
const stale = await client({ code, name: "Stale", caps: ["expanded", "fog"] });
assert.equal((await stale.next("error")).update, true);
stale.ws.close();
const people = [a];
for (const name of ["Ben", "Cy", "Di"]) people.push(await client({ code, name }));
assert.equal((await people[3].next("seats", (m) => m.seats.length === 4)).extras.length, 5);
for (const p of people) p.send({ type: "ready", value: true });
await a.next("seats", (m) => m.seats.length === 4 && m.seats.every((s) => s.ready));
a.send({ type: "start" });
for (const p of people) await p.next("state");
passed("guests see the extras; an older page is refused");

// The bot code plays all four seats through the wire, each from its own view.
const toMsg = (x) =>
  ({
    roll: () => ({ type: "roll" }), setupSettle: () => ({ type: "place", kind: "outpost", id: x.vertexId }), buildOutpost: () => ({ type: "place", kind: "outpost", id: x.vertexId }),
    setupRoad: () => ({ type: "place", kind: "path", id: x.edgeId }), buildPath: () => ({ type: "place", kind: "path", id: x.edgeId }), buildStronghold: () => ({ type: "place", kind: "stronghold", id: x.vertexId }),
    buyCard: () => ({ type: "buy" }), endTurn: () => ({ type: "pass" }), moveRobber: () => ({ type: "rob", hexId: x.hexId, stealFrom: x.stealFrom }), playKnight: () => ({ type: "play", card: "knight", hexId: x.hexId, stealFrom: x.stealFrom }),
    playRoad: () => ({ type: "play", card: "road", ids: x.edgeIds }), playPlenty: () => ({ type: "play", card: "plenty", resources: x.resources }), playMonopoly: () => ({ type: "play", card: "monopoly", resource: x.resource }),
    discard: () => ({ type: "discard", cards: x.resources }), bankTrade: () => ({ ...x, type: "tradeBank", take: x.want }), passGoods: () => x,
  })[x.type]();
let offTurn = 0, passes = 0;
const seq = () => Math.max(...people.map((p) => p.state.game.seq));
async function move(p, m) {
  const was = seq();
  const errors = p.all.filter((x) => x.type === "error").length;
  p.act(m);
  for (let i = 0; i < 1000; i++) {
    if (people.every((q) => q.state.game.seq > was)) return;
    const e = p.all.filter((x) => x.type === "error");
    if (e.length > errors) throw Error(`${JSON.stringify(m)} refused: ${e.at(-1).message}`);
    await wait(2);
  }
  throw Error(`no answer to ${JSON.stringify(m)}`);
}
// The host deals each island at random, and in some games no bottle can be opened on another seat's turn. Then the rematch is
// played too, up to six games in all.
for (let game = 1; ; game++) {
  for (let i = 0; i < 3000 && a.state.game.phase !== "over"; i++) {
    const g = a.state.game;
    // The first bottle waits for another seat's turn, so every game shows one opened there.
    const rich = people.find((p) => p.state.game.extras.bottles[p.state.you] && (offTurn > 0 || p.state.you !== g.current) && g.phase !== "discard" && g.bank.wool > 0);
    if (rich) {
      if (rich.state.you !== g.current) offTurn++;
      await move(rich, { type: "openBottle", resource: "wool" });
      continue;
    }
    const pid = waited(g);
    const p = people.find((q) => q.state.you === pid);
    // Its own view: other hands are counts, so the bot code gets the counts as goods.
    const view = structuredClone(p.state.game);
    for (const q of view.players) q.resources ??= { timber: q.goods, clay: 0, wool: 0, grain: 0, ore: 0 };
    view.deck = Array(view.deckLeft).fill("knight");
    const action = extrasBotAction(view, pid) ?? { type: "endTurn" };
    if (action.type === "passGoods") passes++;
    await move(p, toMsg(action));
  }
  if (offTurn > 0 || game === 6) break;
  a.send({ type: "again" });
  for (let i = 0; i < 5000 && people.some((p) => p.state.game.phase === "over"); i++) await wait(2);
}
const end = a.state.game;
assert.equal(end.phase, "over");
assert(offTurn > 0, "a bottle was opened on another seat's turn");
assert(teamOf(end, end.winner).reduce((n, id) => n + totalVP(end, id), 0) >= TEAM_TARGET[10]);
passed(`a whole online game with all five on: ${offTurn} bottles opened out of turn, ${passes} goods passed`);

const seen = a.all.length;
a.send({ type: "again" });
const again = await a.next("state", (m) => a.all.indexOf(m) >= seen && m.game.phase !== "over" && m.game.extras?.champion);
const champ = again.game.players.find((p) => p.id === again.game.extras.champion);
assert.equal(champ.name, end.players.find((p) => p.id === end.winner).name);
const names = (g, id) => teamOf(g, id).map((x) => g.players.find((p) => p.id === x).name).sort();
assert.deepEqual(names(again.game, champ.id), names(end, end.winner));
passed("the rematch: the winner flies the flag and keeps the same partner");
for (const p of people) p.ws.close();

const timedOut = await Promise.all([1, 2, 3, 4].map(async () => {
  const first = await client({ name: "Ada", extras: ["teams"] }, idlePort);
  const { code } = await first.next("welcome");
  const table = [first];
  for (const name of ["Ben", "Cy", "Di"]) table.push(await client({ code, name }, idlePort));
  await table[3].next("seats", (m) => m.seats.length === 4);
  for (const p of table) p.send({ type: "ready", value: true });
  await first.next("seats", (m) => m.seats.length === 4 && m.seats.every((s) => s.ready));
  first.send({ type: "start" });
  const hits = [];
  let [read, last] = [0, null];
  for (let i = 0; i < 240 && hits.length < 12; i++) {
    await wait(250);
    for (; read < first.all.length; read++) {
      if (first.all[read].type !== "state") continue;
      const { game } = first.all[read];
      const hit = last && hitsPartner(last, game);
      if (hit !== null) hits.push(hit);
      last = game;
    }
  }
  assert(table.every((p) => p.ws.readyState === WebSocket.OPEN), "every idle player stayed connected");
  assert(hits.length >= 12, `only ${hits.length} wayfarer moves at an idle table`);
  for (const p of table) p.ws.close();
  return hits;
})).then((x) => x.flat());
console.log(`     ${timedOut.filter(Boolean).length} of ${timedOut.length} timed-out wayfarer moves blocked a partner`);
assert.equal(timedOut.filter(Boolean).length, 0, "a timed-out move leaves the partner's land alone");
passed("a person who runs out of time: the host's wayfarer move leaves the partner's land alone");
console.log(`extras-prove: ${checks} checks passed`);
process.exit(0);
