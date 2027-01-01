// #3125: an action copies only what it can change, and shares the board and the log with the state before it. Full seeded
// games of 3 to 6 seats, with the wayfarer on and off, both targets and the fog mask, on states frozen in depth:
// 1. No action, accepted or refused, writes to the state it was given: a write to a frozen object throws.
// 2. Every result equals the one from the same engine with a full copy: same text, same fields in the same order.
// 3. The sharing is real: an action hands on the corners, edges, lands and log lines it does not change.
// 4. Each planted fault, a field shared by mistake or a corner written in place, makes the games above fail.
// Then four seated games with the table extras on (extras.ts), whose rules wrap the same engine and write to its results.
// Every random number is seeded, so a failure's seed and step replay exactly.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";
import { revealedFor, veil } from "../server/fog.mjs";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { extrasBotAction } from "../src/lib/game/extras.ts";
import { mulberry32 } from "../src/lib/game/random.ts";
import { RESOURCES } from "../src/lib/game/types.ts";

// Engines of their own, each with one edit to rules.ts. [text to find, text to put there]
const SHARED = 'const SHARED = ["hexes", "vertices", "edges", "log", "variant"];';
const share = (field) => [SHARED, SHARED.replace("]", `, "${field}"]`)];
const EDITS = {
  full: ["  const next = { ...prev };\n", "  return structuredClone(prev);\n  const next = { ...prev };\n"],
  "plant: the seats are shared": share("players"),
  "plant: the bank is shared": share("bank"),
  "plant: the fortune deck is shared": share("deck"),
  "plant: the roll-off is shared": share("rollOff"),
  "plant: the discards owed are shared": share("discardNeeded"),
  "plant: the sums rolled are shared": share("rollSums"),
  "plant: a seat's hand is shared": ["for (const k in o) o[k] = copy(o[k]);", 'for (const k in o) if (k !== "resources") o[k] = copy(o[k]);'],
  "plant: a corner or an edge is written in place": ["(x.id === id ? { ...x, ...change } : x)", "(x.id === id ? Object.assign(x, change) : x)"],
  "plant: the wayfarer's land is written in place": ["{ ...x, blocked: x.id === hexId }", "Object.assign(x, { blocked: x.id === hexId })"],
};
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.includes("?engine=")) return { url: new URL(specifier, context.parentURL).href, format: "module-typescript", shortCircuit: true };
    const engine = context.parentURL && new URL(context.parentURL).searchParams.get("engine");
    if (!engine || !specifier.startsWith("./")) return next(specifier, context);
    const url = new URL(`${specifier}.ts`, context.parentURL);
    url.searchParams.set("engine", engine);
    return { url: url.href, format: "module-typescript", shortCircuit: true };
  },
  load(url, context, next) {
    const engine = url.startsWith("file:") && new URL(url).searchParams.get("engine");
    if (!engine) return next(url, context);
    let source = readFileSync(fileURLToPath(url), "utf8");
    if (new URL(url).pathname.endsWith("/rules.ts") && engine !== "real") {
      const [find, put] = EDITS[engine];
      assert.equal(source.split(find).length, 2, `rules.ts holds the text that "${engine}" edits exactly once`);
      source = source.replace(find, () => put);
    }
    return { source, format: "module-typescript", shortCircuit: true };
  },
});
const load = async (engine) => {
  const at = (file) => import(`../src/lib/game/${file}.ts?engine=${encodeURIComponent(engine)}`);
  const [{ applyAction }, { createAnyGame }, { addExtras }] = [await at("rules"), await at("expanded"), await at("extras")];
  return { applyAction, createAnyGame, addExtras };
};

let dice;
crypto.getRandomValues = (buf) => {
  for (let i = 0; i < buf.length; i++) buf[i] = dice() * 2 ** 32;
  return buf;
};
Math.random = () => assert.fail("the engine used Math.random, so a run cannot be replayed");

function freeze(x) {
  if (x === null || typeof x !== "object" || Object.isFrozen(x)) return x;
  Object.freeze(x);
  for (const k of Object.keys(x)) freeze(x[k]);
  return x;
}

const JUNK = ["", "nowhere", null, undefined, -1, {}];
// One action of the given type. Most name real things, so that they get far into the rules before a refusal.
function anyAction(type, g, rand) {
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const id = (list) => (rand() < 0.9 ? pick(list).id : pick(JUNK));
  const good = () => (rand() < 0.9 ? pick(RESOURCES) : pick(JUNK));
  const bag = () => (rand() < 0.9 ? { [pick(RESOURCES)]: 1 + Math.floor(rand() * 2) } : pick(JUNK));
  const land = () => ({ hexId: id(g.hexes), stealFrom: rand() < 0.3 ? null : id(g.players) });
  const fields = {
    setupSettle: () => ({ vertexId: id(g.vertices) }),
    setupRoad: () => ({ edgeId: id(g.edges) }),
    discard: () => ({ resources: bag() }),
    moveRobber: land,
    buildPath: () => ({ edgeId: id(g.edges) }),
    buildOutpost: () => ({ vertexId: id(g.vertices) }),
    buildStronghold: () => ({ vertexId: id(g.vertices) }),
    playKnight: land,
    playRoad: () => ({ edgeIds: [id(g.edges), id(g.edges)] }),
    playPlenty: () => ({ resources: [good(), good()] }),
    playMonopoly: () => ({ resource: good() }),
    bankTrade: () => ({ give: good(), want: good() }),
    offerTrade: () => ({ to: id(g.players), give: bag(), want: bag() }),
    respondTrade: () => ({ accept: rand() < 0.7 }),
    openBottle: () => ({ resource: good() }),
    passGoods: () => ({ to: id(g.players), resource: good() }),
  };
  return { type, ...fields[type]?.() };
}
const TYPES = ["setupSettle", "setupRoad", "roll", "discard", "moveRobber", "buildPath", "buildOutpost", "buildStronghold", "buyCard", "playKnight", "playRoad", "playPlenty", "playMonopoly", "bankTrade", "offerTrade", "respondTrade", "endTurn", "openBottle", "passGoods"];
const union = /export type Action =([\s\S]*?);\n\n/.exec(readFileSync(new URL("../src/lib/game/types.ts", import.meta.url), "utf8"))[1];
assert.deepEqual([...union.matchAll(/\| \{ type: "(\w+)"/g)].map((m) => m[1]).sort(), [...TYPES].sort(), "the proof tries every type in the Action union");

// 3 to 6 seats, wayfarer on and off, both targets: 16 games. Bots play each to its end. At every step a random seat also
// tries a random action on the side, whose result is checked and then dropped, or answered first when it is an offer.
async function play(engine) {
  const { applyAction, createAnyGame, addExtras } = await load(engine);
  const full = engine === "full" ? null : (await load("full")).applyAction;
  const seen = { steps: 0, wins: 0, accepted: {}, refused: {}, late: 0, sameBoard: 0, veiled: 0 };
  for (let seed = 0; seed < 20; seed++) {
    const extras = seed >= 16;
    const rand = mulberry32(seed + 100);
    let step = 0;
    let actor;
    let action;
    const act = (g) => {
      const roll = seed * 100_000 + step;
      freeze(action);
      dice = mulberry32(roll);
      const got = applyAction(g, actor, action);
      dice = mulberry32(roll);
      const want = full(g, actor, action);
      assert.equal(got.error, want.error, "case 2: the same refusal");
      const tried = got.error ? seen.refused : seen.accepted;
      tried[action.type] = (tried[action.type] ?? 0) + 1;
      if (got.error) {
        assert.equal(got.state, g, "case 2: a refusal returns the state it was given");
        if (got.error === "Cannot steal from them." || (action.type === "playRoad" && got.error === "Illegal path.")) seen.late++;
        return null;
      }
      assert.equal(JSON.stringify(got.state), JSON.stringify(want.state), "case 2: the same text as with a full copy");
      assert.ok(isDeepStrictEqual(got.state, want.state), "case 2: the same state as with a full copy");
      for (const list of ["hexes", "vertices", "edges"])
        got.state[list].forEach((x, i) => assert.equal(x === g[list][i], isDeepStrictEqual(x, g[list][i]), `case 3: ${list} ${x.id} is a new object only when it changed`));
      if (got.state.vertices === g.vertices && got.state.edges === g.edges && got.state.hexes === g.hexes) seen.sameBoard++;
      freeze(got.state);
      // What a fog table's host does with the state before it sends it.
      const view = (state) => JSON.stringify(veil(state, revealedFor({ fog: "on", game: state })));
      assert.equal(view(got.state), view(want.state), "case 2: the same view through the fog");
      if (view(got.state).includes('"veiled":true')) seen.veiled++;
      return got.state;
    };
    const opts = { humans: [], bots: 3 + (seed % 4), seed, wayfarerMode: seed & 4 ? "off" : "on", victoryTarget: seed & 8 ? 7 : 10 };
    // People, not bots, at a table with extras: a bot opens its bottle at once, a person's waits for an action.
    if (extras) Object.assign(opts, { humans: ["Ada", "Ben", "Cy", "Di"].map((name) => ({ name })), bots: 0 });
    let g = createAnyGame(opts);
    if (extras) addExtras(g, ["volcano", "bottle", "teams", "flag"]);
    freeze(g);
    try {
      for (; g.phase !== "over"; step++) {
        assert.ok(step < 4000, "the game ends");
        actor = rand() < 0.7 ? g.current : g.players[Math.floor(rand() * g.players.length)].id;
        action = anyAction(TYPES[Math.floor(rand() * TYPES.length)], g, rand);
        const side = act(g);
        if (side?.trade) {
          [actor, action] = [side.trade.to, { type: "respondTrade", accept: rand() < 0.8 }];
          act(side);
        }
        actor = g.phase === "discard" ? Object.keys(g.discardNeeded)[0] : g.current;
        action = structuredClone((extras ? extrasBotAction : chooseBotAction)(g, actor) ?? { type: "endTurn" });
        const next = act(g);
        assert.ok(next, "a bot's move is legal");
        g = next;
        seen.steps++;
      }
    } catch (error) {
      error.at = `seed ${seed} (${opts.bots || 4} seats), step ${step}, ${actor} ${inspect(action)}`;
      throw error;
    }
    seen.wins++;
  }
  return seen;
}

const started = Date.now();
const seen = await play("real").catch((error) => {
  console.error(error.at ?? "before the first game");
  throw error;
});
const list = (counts) => TYPES.map((t) => `${t} ${counts[t] ?? 0}`).join(", ");
console.log(`accepted: ${list(seen.accepted)}`);
console.log(`refused: ${list(seen.refused)}`);
for (const t of TYPES) assert.ok(seen.accepted[t] && seen.refused[t], `the run both accepts and refuses ${t}`);
assert.ok(seen.late && seen.sameBoard && seen.veiled, "the run reaches a refusal half way, an unchanged board and a veiled land");
console.log(`${seen.wins} games won, ${seen.steps} moves, ${seen.late} refusals half way, ${seen.sameBoard} actions that kept the whole board, ${seen.veiled} views with veiled land`);

for (const plant of Object.keys(EDITS).filter((e) => e.startsWith("plant"))) {
  const error = await play(plant).then(() => null, (e) => e);
  assert.ok(error, `case 4: ${plant}, and no check failed`);
  assert.match(error.message, /read only|not extensible|Cannot delete/, `case 4: ${plant}, and a write to the frozen state was refused`);
  console.log(`${plant}: caught at ${error.at.replace(/\s+/g, " ")}: ${error.message}`);
}
console.log(`rules-draft-prove: ok, ${((Date.now() - started) / 1000).toFixed(1)} s`);
