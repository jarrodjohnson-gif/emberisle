// The five fog helpers in server/fog.mjs, case by case, with no host and no sockets (#2330). server/fog-prove.mjs plays
// them end to end; this one pins each edge case on a game from createGame.
// 1. touchedHexes: one outpost gives the hexes at its corner; a path adds only the hexes both its ends share; empty is empty.
// 2. revealedFor: null for an Off table or a room with no game; On is the saved set plus the touched hexes.
// 3. syncReveals: the saved set only grows, even when the building is gone, and stays sorted.
// 4. wayfarerMoved: no move leaves the same array; a move adds the new hex once, sorted; an Off table is untouched.
// 5. revealedLoad: strings only, deduped and sorted; the old per-seat object loads as a union; anything else is empty.
// Run: npm run fog-helpers-prove
import assert from "node:assert/strict";
import { createGame } from "../src/lib/game/board.ts";
import { fogOn, revealedFor, revealedLoad, syncReveals, touchedHexes, veil, wayfarerMoved } from "./fog.mjs";

const fresh = () => createGame({ seed: 7, humans: [{ name: "Ember" }, { name: "Tide" }], bots: 0 });
const sorted = (xs) => [...xs].sort();
const on = (game, extra = {}) => ({ fog: "on", game, ...extra });

// 1. touchedHexes
{
  const game = fresh();
  assert.deepEqual([...touchedHexes(game)], [], "an empty board touches nothing");
  const corner = game.vertices.find((v) => v.hexes.length === 3);
  assert.ok(corner, "the board has an inland corner");
  corner.building = { owner: 0, kind: "outpost" };
  assert.deepEqual(sorted(touchedHexes(game)), sorted(corner.hexes), "an outpost touches exactly its 3 hexes");
  corner.building = null;

  const byId = new Map(game.vertices.map((v) => [v.id, v]));
  const shared = (e) => byId.get(e.va).hexes.filter((h) => byId.get(e.vb).hexes.includes(h));
  const inland = game.edges.find((e) => shared(e).length === 2);
  const coast = game.edges.find((e) => shared(e).length === 1);
  assert.ok(inland && coast, "the board has inland and coastal edges");
  inland.path = { owner: 0 };
  assert.deepEqual(sorted(touchedHexes(game)), sorted(shared(inland)), "an inland path touches the 2 hexes its ends share");
  assert.equal(touchedHexes(game).size, 2);
  inland.path = null;
  coast.path = { owner: 0 };
  assert.deepEqual(sorted(touchedHexes(game)), sorted(shared(coast)), "a coastal path touches the 1 hex its ends share");
  assert.equal(touchedHexes(game).size, 1);
}

// 2. revealedFor
{
  const game = fresh();
  assert.equal(revealedFor({ fog: "off", game }), null, "Off is null");
  assert.equal(revealedFor({ game }), null, "no setting plays Off");
  assert.equal(revealedFor({ fog: "on" }), null, "no game is null");
  const corner = game.vertices.find((v) => v.hexes.length === 3);
  corner.building = { owner: 0, kind: "outpost" };
  const seen = revealedFor(on(game, { revealedHexIds: ["saved-a", corner.hexes[0]] }));
  assert.deepEqual(sorted(seen), sorted(new Set(["saved-a", ...corner.hexes])), "On is the saved set plus the touched hexes");
}

// 3. syncReveals
{
  const game = fresh();
  const corner = game.vertices.find((v) => v.hexes.length === 3);
  corner.building = { owner: 0, kind: "outpost" };
  const room = on(game, { revealedHexIds: ["zzz"] });
  syncReveals(room);
  assert.deepEqual(room.revealedHexIds, sorted(new Set(["zzz", ...corner.hexes])), "saved plus touched, sorted");
  const before = [...room.revealedHexIds];
  corner.building = null;
  syncReveals(room);
  assert.deepEqual(room.revealedHexIds, before, "a removed building drops no saved id");
  const off = { fog: "off", game, revealedHexIds: ["q"] };
  syncReveals(off);
  assert.deepEqual(off.revealedHexIds, ["q"], "an Off table is untouched");
}

// 4. wayfarerMoved
{
  const game = fresh();
  const [a, b] = game.hexes.map((h) => h.id).filter((id) => id !== game.robberHex);
  const saved = ["m"];
  const room = on(game, { revealedHexIds: saved });
  wayfarerMoved(room, { robberHex: game.robberHex });
  assert.equal(room.revealedHexIds, saved, "no move keeps the same array");
  const none = on(game);
  wayfarerMoved(none, { robberHex: game.robberHex });
  assert.equal(none.revealedHexIds, undefined, "no move creates no set");
  const from = game.robberHex;
  game.robberHex = a;
  wayfarerMoved(room, { robberHex: from });
  assert.deepEqual(room.revealedHexIds, sorted(["m", a]), "a move adds the new hex, sorted");
  wayfarerMoved(room, { robberHex: b });
  assert.deepEqual(room.revealedHexIds, sorted(["m", a]), "the same hex is added once");
  const off = { fog: "off", game, revealedHexIds: ["m"] };
  wayfarerMoved(off, { robberHex: from });
  assert.deepEqual(off.revealedHexIds, ["m"], "an Off table is untouched");
}

// 5. revealedLoad
{
  assert.deepEqual(revealedLoad(["b", "a", "a", 3, null]), ["a", "b"]);
  assert.deepEqual(revealedLoad({ p0: ["x"], p1: ["y", "x"], p2: "junk" }), ["x", "y"]);
  for (const bad of [null, "str", 42]) assert.deepEqual(revealedLoad(bad), [], `${JSON.stringify(bad)} loads empty`);
}

// 6. fogOn
{
  assert.equal(fogOn({ fog: "on" }), true, "on enables fog");
  for (const fog of [undefined, null, "off", "ON", "true", true, 1]) {
    assert.equal(fogOn({ fog }), false, `${JSON.stringify(fog)} leaves fog off`);
  }
}

// 7. veil
{
  const view = {
    hexes: [
      { id: "0,0", q: 0, r: 0, blocked: false, terrain: "ore", pip: 8 },
      { id: "1,0", q: 1, r: 0, blocked: true, terrain: "wool", pip: 5 },
    ],
    variant: { kind: "expanded", version: 1, turnRule: "paired", wastes: ["a", "b"], spiral: { start: "0,0", direction: 1 } },
    lastProduction: [
      { hex: "0,0", vertex: "v0", player: "p0", res: "ore", n: 1 },
      { hex: "1,0", vertex: "v1", player: "p1", res: "wool", n: 2 },
    ],
  };
  assert.equal(veil(view, null), view, "null seen returns view unchanged");
  const masked = veil(view, new Set(["0,0"]));
  assert.deepEqual(masked.hexes[0], { id: "0,0", q: 0, r: 0, blocked: false, terrain: "ore", pip: 8 }, "revealed hex keeps terrain and pip");
  assert.deepEqual(masked.hexes[1], { id: "1,0", q: 1, r: 0, blocked: true, veiled: true }, "veiled hex drops terrain and pip");
  assert.equal("terrain" in masked.hexes[1], false, "veiled hex has no terrain key");
  assert.equal("pip" in masked.hexes[1], false, "veiled hex has no pip key");
  assert.deepEqual(masked.variant, { kind: "expanded", version: 1, turnRule: "paired" }, "fogged variant drops wastes and spiral");
  assert.equal("wastes" in masked.variant, false, "fogged variant has no wastes key");
  assert.equal("spiral" in masked.variant, false, "fogged variant has no spiral key");
  assert.deepEqual(masked.lastProduction, [
    { hex: "0,0", vertex: "v0", player: "p0", res: "ore", n: 1 },
    { player: "p1", res: "wool", n: 2 },
  ], "veiled grant drops hex and vertex while keeping player, res, and n");
  assert.equal(view.hexes[1].terrain, "wool", "original view is not mutated");
  assert.equal(Array.isArray(view.variant.wastes), true, "original variant is not mutated");
}

console.log("fog-helpers-prove: ok");
