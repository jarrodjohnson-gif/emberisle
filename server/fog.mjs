// Fog of war, Option A "Neighbour veil" (docs/design/fog-of-war.md; owner pick 2026-12-10, #842).
// A fog table hides every hex's terrain and pip from a seat until that seat reveals it. A seat's building or path reveals
// the hexes it touches and every neighbour of those hexes. A seat that moves the wayfarer onto a veiled hex reveals that
// hex for itself. Reveals stay for the seat. Docks stay public. The full map lives only in host memory and the room save.
//
// The wire shape of a veiled hex: `{ id, q, r, blocked, veiled: true }`. `terrain` and `pip` are left out.

export const FOG = ["off", "on"];
// A room from before the setting, or any other value, plays Off.
export const fogOn = (room) => room.fog === "on";

// The hexes that share a corner with each hex. On a hex board two hexes that share a corner share a side.
function neighbours(game) {
  const out = new Map(game.hexes.map((h) => [h.id, new Set()]));
  for (const v of game.vertices) for (const a of v.hexes) for (const b of v.hexes) if (a !== b) out.get(a)?.add(b);
  return out;
}

// The hexes `pid`'s buildings and paths reveal: the hexes they touch, and every neighbour of those.
export function contactHexes(game, pid) {
  const touched = new Set();
  const corner = new Map(game.vertices.map((v) => [v.id, v]));
  for (const v of game.vertices) if (v.building?.playerId === pid) for (const h of v.hexes) touched.add(h);
  for (const e of game.edges) {
    if (e.path !== pid) continue;
    const b = corner.get(e.vb)?.hexes ?? [];
    for (const h of corner.get(e.va)?.hexes ?? []) if (b.includes(h)) touched.add(h);
  }
  const near = neighbours(game);
  const out = new Set(touched);
  for (const h of touched) for (const n of near.get(h) ?? []) out.add(n);
  return out;
}

// Brings every seat's saved reveal set up to date with the board. Reveals only grow.
export function syncReveals(room) {
  if (!fogOn(room) || !room.game) return;
  const sets = (room.revealedHexIds ??= {});
  for (const p of room.game.players) {
    const seen = new Set([...(sets[p.id] ?? []), ...contactHexes(room.game, p.id)]);
    sets[p.id] = [...seen].sort();
  }
}

// `pid` moved the wayfarer: a move onto a veiled hex reveals that hex for `pid` only.
export function wayfarerMoved(room, before, pid) {
  if (!fogOn(room) || !room.game || room.game.robberHex === before?.robberHex) return;
  const sets = (room.revealedHexIds ??= {});
  sets[pid] = [...new Set([...(sets[pid] ?? []), room.game.robberHex])].sort();
}

// What `pid` may see: its saved set and whatever its pieces reveal now. A watcher (`pid` null) sees no hex.
// Off tables return null: nothing is masked.
export function revealedFor(room, pid) {
  if (!fogOn(room) || !room.game) return null;
  if (!pid) return new Set();
  return new Set([...(room.revealedHexIds?.[pid] ?? []), ...contactHexes(room.game, pid)]);
}

// Masks a view for a seat that has seen `seen`. A veiled hex loses its terrain and pip. A grant from a veiled hex keeps
// its seat and goods (public goods counts) but not the hex or corner that paid. Vertices and docks are untouched.
// The expanded island's `variant` names both wastes and the token spiral's start and direction, which rebuild every pip:
// a fogged view keeps only its kind, version and turn rule. Nothing in the client reads the two fields.
export function veil(view, seen) {
  if (!seen) return view;
  return {
    ...view,
    ...(view.variant ? { variant: withoutLayout(view.variant) } : {}),
    hexes: view.hexes.map(({ terrain, pip, ...rest }) => (seen.has(rest.id) ? { ...rest, terrain, pip } : { ...rest, veiled: true })),
    ...(view.lastProduction ? { lastProduction: view.lastProduction.map((g) => (seen.has(g.hex) ? g : { player: g.player, res: g.res, n: g.n })) } : {}),
  };
}

function withoutLayout({ wastes, spiral, ...rest }) {
  return rest;
}
