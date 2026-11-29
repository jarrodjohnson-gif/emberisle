// #1924 (docs/design/rat-robbery.md, "Committed capture contract"): a successful local theft makes one public robbery
// record, from src/lib/game/robbery.ts through the store's `robberyTap`. Runs the real store and real rules; only sound and
// the table socket are stubbed.
//   1. Practice: a person's theft and a bot's theft each make one record, with the right actor, victim and hex.
//   2. A Wayfarer fortune's theft makes the same record, with no fortune in it.
//   3. A move with no theft, an empty victim, two victims and no pick, a rejected action and a fortune with the wayfarer
//      off make none. The capture check refuses unchanged and malformed results without repairing them.
//   4. Privacy: the keys are exactly the allowlist, and thefts of each good make the same record.
//   5. Hotseat makes records too; a rematch on an identical island gets a new gameId; online seats and watchers get none.
//   6. The tap never steers play: the store holds the rules' own state, and a throwing listener changes nothing.
// Run: npm run robbery-capture-prove
import assert from "node:assert/strict";
import { createServer } from "vite";

let checks = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  checks++;
};
const eq = (a, b, msg) => {
  assert.deepEqual(a, b, msg);
  checks++;
};

function makeStorage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
}
globalThis.window = {
  location: { href: "https://emberisle.example/" },
  matchMedia: () => ({ matches: false }),
  addEventListener() {},
  removeEventListener() {},
};
globalThis.document = { visibilityState: "visible", activeElement: null };
globalThis.localStorage = makeStorage();
globalThis.sessionStorage = makeStorage();

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: "custom",
  logLevel: "error",
  plugins: [
    {
      name: "robbery-capture-mocks",
      enforce: "pre",
      resolveId(source) {
        if (source === "@/lib/sound" || source.endsWith("/sound") || source.endsWith("/sound.ts")) return "\0mock-sound";
        if (source === "@/lib/net/table" || source.endsWith("/net/table") || source.endsWith("/net/table.ts")) return "\0mock-table";
        return null;
      },
      load(id) {
        if (id === "\0mock-sound") {
          return `export const haptics = {}; export function play() {} export function playLater() {} export function playTradePlease() {}
            export function stop() {} export function resetTradePlease() {} export function yourTurn() {}
            export function playForeground() {} export function cancelForeground() {} export function afterOutcome() {} export const foregroundScope = 0;`;
        }
        if (id === "\0mock-table") return `export function hostUrl() { return "wss://emberisle.example/"; } export function connectTable() { return {}; }`;
        return null;
      },
    },
  ],
});

const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
try {
  const { useGame, robberyTap } = await vite.ssrLoadModule("/src/lib/game/store.ts");
  const { createGame } = await vite.ssrLoadModule("/src/lib/game/board.ts");
  const { applyAction } = await vite.ssrLoadModule("/src/lib/game/rules.ts");
  const { RESOURCES, RESOURCE_LABEL } = await vite.ssrLoadModule("/src/lib/game/types.ts");
  const { captureRobbery } = await vite.ssrLoadModule("/src/lib/game/robbery.ts");
  ok(robberyTap && typeof robberyTap === "object", "store.ts exports robberyTap");
  // Banners and offers run on timers; none of them matter here, so none ever fire.
  globalThis.setTimeout = () => 0;
  globalThis.clearTimeout = () => {};

  const store = () => useGame.getState();
  const records = [];
  robberyTap.on = (r) => records.push(r);
  const KEYS = ["actorId", "gameId", "hexId", "kind", "quantity", "seq", "victimId"];
  const zero = () => Object.fromEntries(RESOURCES.map((r) => [r, 0]));
  const total = (p) => RESOURCES.reduce((n, r) => n + p.resources[r], 0);

  // One fixed island. Every hand is empty and no building stands; `place` puts the chosen buildings and cards on it.
  // `hex` is a land beside nobody yet, away from the wayfarer; `away` is another land no building here touches.
  const island = createGame({ humans: [{ name: "Ember" }], bots: 3, seed: 1924 });
  const hex = island.hexes.find((h) => h.id !== island.robberHex && h.terrain !== "waste").id;
  const ring = island.vertices.filter((v) => v.hexes.includes(hex)).map((v) => v.id);
  const away = island.hexes.find((h) => h.id !== island.robberHex && h.id !== hex && !island.vertices.some((v) => ring.includes(v.id) && v.hexes.includes(h.id))).id;
  function fixture({ phase = "robber", current = "p0", buildings = { p1: 0 }, hands = { p1: { grain: 2 } }, wayfarerMode, kinds } = {}) {
    const g = structuredClone(island);
    g.rollOff = null;
    g.phase = phase;
    g.current = current;
    g.dice = [3, 4];
    g.turn = 9;
    if (wayfarerMode) g.wayfarerMode = wayfarerMode;
    for (const v of g.vertices) v.building = null;
    for (const [pid, i] of Object.entries(buildings)) g.vertices.find((v) => v.id === ring[i]).building = { playerId: pid, kind: "outpost" };
    for (const p of g.players) {
      p.resources = { ...zero(), ...(hands[p.id] ?? {}) };
      if (kinds?.[p.id]) p.kind = kinds[p.id];
    }
    return g;
  }
  function local(mode, state) {
    if (mode === "hotseat") store().startHotseat(4);
    else store().startAi();
    useGame.setState({ state, mode, localId: "p0", offer: null, declined: [], spectator: false, net: null });
    records.length = 0;
  }
  // Every record is public ids and numbers only, under exactly the allowlisted keys.
  function publicOnly(r, msg) {
    eq(Object.keys(r).sort(), KEYS, `${msg}: the keys are exactly the allowlist`);
    ok(Object.values(r).every((x) => typeof x === "string" || typeof x === "number"), `${msg}: every value is a plain string or number`);
    const json = JSON.stringify(r);
    const words = new RegExp(RESOURCES.flatMap((x) => [x, RESOURCE_LABEL[x]]).join("|") + "|knight|plenty|monopoly|fortune|hidden|seed|rng|resources|hand|deck", "i");
    ok(!words.test(json), `${msg}: no resource, hand, deck or fortune: ${json}`);
  }

  // 1. A person's theft in practice.
  let gameId;
  {
    const g = fixture();
    local("ai", g);
    gameId = undefined;
    const want = applyAction(g, "p0", { type: "moveRobber", hexId: hex, stealFrom: null });
    ok(!want.error && total(want.state.players[0]) === 1, "control: the rules steal one card from the only victim");
    ok(store().dispatch({ type: "moveRobber", hexId: hex, stealFrom: null }).ok, "control: the person's wayfarer move commits");
    eq(records.length, 1, "a person's theft makes one record");
    const r = records[0];
    gameId = r.gameId;
    ok(typeof gameId === "string" && gameId.length > 0, "the gameId is an opaque string");
    ok(gameId !== String(g.seed) && gameId !== String(g.rng), "the gameId is not the seed or the RNG");
    eq(r, { kind: "robbery", gameId, seq: g.seq + 1, actorId: "p0", victimId: "p1", hexId: hex, quantity: 1 }, "the person's record is exact");
    eq(r.seq, store().state.seq, "the record's seq is the committed state's");
    publicOnly(r, "the person's record");
    eq(store().state, want.state, "the store holds the rules' own result: capture changes no state, seed or RNG");
  }

  // 1b. A bot's theft in practice, through the bots' own turn.
  {
    const g = fixture({ current: "p1", buildings: { p2: 0 }, hands: { p2: { ore: 3 } } });
    local("ai", g);
    store().runBots();
    const after = store().state;
    ok(after.robberHex !== g.robberHex && total(after.players[1]) === 1, `control: the bot moved the wayfarer and stole (to ${after.robberHex})`);
    eq(records.length, 1, "a bot's theft makes one record");
    eq(records[0], { kind: "robbery", gameId: records[0].gameId, seq: g.seq + 1, actorId: "p1", victimId: "p2", hexId: after.robberHex, quantity: 1 }, "the bot's record is exact");
    ok(records[0].gameId !== gameId, "a new practice game has a new gameId");
    publicOnly(records[0], "the bot's record");
  }

  // 2. A Wayfarer fortune's theft: the same record, with no fortune in it.
  {
    const g = fixture({ phase: "main" });
    g.players[0].hidden.knight = 1;
    local("ai", g);
    ok(store().dispatch({ type: "playKnight", hexId: hex, stealFrom: null }).ok, "control: the Wayfarer fortune commits");
    ok(store().state.players[0].knightsPlayed === 1 && total(store().state.players[0]) === 1, "control: the fortune stole one card");
    eq(records.length, 1, "a fortune's theft makes one record");
    eq(records[0], { kind: "robbery", gameId: records[0].gameId, seq: g.seq + 1, actorId: "p0", victimId: "p1", hexId: hex, quantity: 1 }, "the fortune's record is the same shape");
    publicOnly(records[0], "the fortune's record");
  }

  // 3. No theft, no record.
  {
    const none = (label, g, action, actor) => {
      local("ai", g);
      store().dispatch(action, actor);
      eq(records.length, 0, `${label} makes no record`);
    };
    let g = fixture();
    none("a move beside nobody", g, { type: "moveRobber", hexId: away, stealFrom: null });
    ok(store().state.robberHex === away, "control: that move committed");
    g = fixture({ hands: {} });
    none("a move beside an empty victim", g, { type: "moveRobber", hexId: hex, stealFrom: null });
    ok(store().state.robberHex === hex, "control: that move committed");
    g = fixture({ hands: {} });
    none("an explicit empty victim", g, { type: "moveRobber", hexId: hex, stealFrom: "p1" });
    ok(store().state.robberHex === g.robberHex && store().error, "control: the explicit empty victim was refused");
    g = fixture({ buildings: { p1: 0, p2: 1 }, hands: { p1: { wool: 1 }, p2: { clay: 1 } } });
    none("two victims and no pick", g, { type: "moveRobber", hexId: hex, stealFrom: null });
    ok(store().state.robberHex === hex && total(store().state.players[0]) === 0, "control: that move committed without a theft");
    g = fixture();
    none("a rejected move onto the same land", g, { type: "moveRobber", hexId: g.robberHex, stealFrom: null });
    ok(store().error, "control: that move was refused");
    g = fixture({ phase: "main" });
    none("a wayfarer move outside its phase", g, { type: "moveRobber", hexId: hex, stealFrom: null });
    g = fixture({ phase: "main", wayfarerMode: "off" });
    g.players[0].hidden.knight = 1;
    none("a Wayfarer fortune with the wayfarer off", g, { type: "playKnight", hexId: "", stealFrom: null });
    ok(store().state.players[0].knightsPlayed === 1, "control: the muster committed");
  }

  // 3b. The capture check itself: a malformed or unchanged result is no record, and evidence is never repaired.
  {
    const g = fixture();
    const move = { type: "moveRobber", hexId: hex, stealFrom: null };
    const good = applyAction(g, "p0", move).state;
    ok(captureRobbery("x", g, good, "p0", move), "control: the real result is a record");
    const bent = (fn) => {
      const s = structuredClone(good);
      fn(s);
      return s;
    };
    eq(captureRobbery("x", g, g, "p0", move), null, "an unchanged state is no record");
    eq(captureRobbery("x", g, good, "p0", { type: "endTurn" }), null, "another action type is no record");
    eq(captureRobbery("x", g, good, "p0", { ...move, hexId: away }), null, "a result away from the action's hex is no record");
    eq(captureRobbery("x", g, good, "p2", move), null, "the wrong actor is no record");
    eq(captureRobbery("x", g, bent((s) => (s.robberHex = g.robberHex)), "p0", move), null, "an unmoved wayfarer is no record");
    eq(captureRobbery("x", g, bent((s) => (s.players[0].resources.grain = 0)), "p0", move), null, "a victim's loss with no gain is no record");
    eq(captureRobbery("x", g, bent((s) => (s.players[0].resources.ore = 1)), "p0", move), null, "an actor gaining two is no record");
    eq(captureRobbery("x", g, bent((s) => (s.players[2].resources.wool = 1)), "p0", move), null, "a third hand changing is no record");
    eq(captureRobbery("x", g, bent((s) => s.players.pop()), "p0", move), null, "a missing player is no record");
    eq(captureRobbery("x", g, bent((s) => (s.vertices.find((v) => v.id === ring[0]).building = null)), "p0", move), null, "a victim with no building by the hex is no record");
  }

  // 4. Thefts of each good make the same record: only public ids and the sequence could differ, and here none do.
  {
    const seen = RESOURCES.map((res) => {
      local("ai", fixture({ hands: { p1: { [res]: 1 } } }));
      ok(store().dispatch({ type: "moveRobber", hexId: hex, stealFrom: "p1" }).ok, `control: the theft of ${res} commits`);
      ok(store().state.players[0].resources[res] === 1, `control: the thief holds the ${res}`);
      eq(records.length, 1, `the theft of ${res} makes one record`);
      const { gameId: _id, ...rest } = records[0];
      return rest;
    });
    for (const r of seen) eq(r, seen[0], "every good's theft makes an identical record");
  }

  // 5. Hotseat, a rematch on an identical island, online seats and watchers.
  {
    const g = fixture({ current: "p2", buildings: { p3: 2 }, hands: { p3: { timber: 1 } }, kinds: { p1: "human", p2: "human", p3: "human" } });
    local("hotseat", g);
    ok(store().dispatch({ type: "moveRobber", hexId: hex, stealFrom: null }).ok, "control: the hotseat move commits");
    eq(records.length, 1, "a hotseat theft makes one record");
    const first = records[0];
    eq(first, { kind: "robbery", gameId: first.gameId, seq: g.seq + 1, actorId: "p2", victimId: "p3", hexId: hex, quantity: 1 }, "the hotseat record uses the actor, not the next player");

    useGame.setState({ state: { ...store().state, phase: "over", winner: "p0" } });
    store().playAgain();
    ok(store().state && store().state.phase !== "over", "control: the hotseat rematch dealt a new game");
    useGame.setState({ state: structuredClone(g) });
    records.length = 0;
    ok(store().dispatch({ type: "moveRobber", hexId: hex, stealFrom: null }).ok, "control: the rematch theft commits");
    eq(records.length, 1, "the rematch theft makes one record");
    const { gameId: a, ...restA } = first;
    const { gameId: b, ...restB } = records[0];
    eq(restB, restA, "control: the identical island makes the same public fields");
    ok(a !== b, `an identical-island rematch gets a new gameId (${a} then ${b})`);

    // Online: the host is the rules. A seat's own intent, a pushed theft and a watcher make no record.
    const theft = applyAction(fixture(), "p0", { type: "moveRobber", hexId: hex, stealFrom: null }).state;
    useGame.setState({ mode: "online", spectator: false, net: { act: () => true, close() {} }, state: fixture() });
    records.length = 0;
    ok(store().dispatch({ type: "moveRobber", hexId: hex, stealFrom: null }).ok, "control: an online seat sends its intent");
    store().loadState(theft, "p0", false, "ABCD");
    eq(records.length, 0, "an online seat gets no record, for its intent or the host's push");
    useGame.setState({ spectator: true, state: fixture() });
    ok(!store().dispatch({ type: "moveRobber", hexId: hex, stealFrom: null }).ok, "control: a watcher cannot act");
    store().loadState(theft, "p0", false, "ABCD");
    eq(records.length, 0, "a watcher gets no record");
    useGame.setState({ spectator: false, net: null });
  }

  // 6. A throwing listener changes nothing; with no listener play goes on.
  {
    robberyTap.on = () => {
      throw new Error("listener broke");
    };
    local("ai", fixture());
    const res = store().dispatch({ type: "moveRobber", hexId: hex, stealFrom: null });
    ok(res.ok && store().state.robberHex === hex && total(store().state.players[0]) === 1, "a throwing listener never stops the theft");
    robberyTap.on = undefined;
    local("ai", fixture());
    ok(store().dispatch({ type: "moveRobber", hexId: hex, stealFrom: null }).ok, "no listener: the theft commits");
  }

  console.log(`robbery-capture-prove: ${checks} checks passed`);
} finally {
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
  await vite.close();
}
