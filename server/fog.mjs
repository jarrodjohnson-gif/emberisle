// Fog of war, one shared veil (#2124; owner rule 2026-12-10: "foggy until you or someone places there").
// A fog table hides every hex's terrain and pip until a piece reveals it. Any seat's building or path reveals the hexes it
// touches, for every seat and watcher. A wayfarer move onto a veiled hex reveals that hex for everyone. Neighbours stay
// veiled. Reveals stay. Docks stay public. The full map lives only in host memory and the room save.
//
// The wire shape of a veiled hex: `{ id, q, r, blocked, veiled: true }`. `terrain` and `pip` are left out.

export const FOG = ["off", "on"];
// A room from before the setting, or any other value, plays Off.
export const fogOn = (room) => room.fog === "on";

// The hexes every building and path on the board touches, whoever owns it.
export function touchedHexes(game) {
  const touched = new Set();
  const corner = new Map(game.vertices.map((v) => [v.id, v]));
  for (const v of game.vertices) if (v.building) for (const h of v.hexes) touched.add(h);
  for (const e of game.edges) {
    if (!e.path) continue;
    const b = corner.get(e.vb)?.hexes ?? [];
    for (const h of corner.get(e.va)?.hexes ?? []) if (b.includes(h)) touched.add(h);
  }
  return touched;
}

// Brings the table's saved reveal set up to date with the board. Reveals only grow.
export function syncReveals(room) {
  if (!fogOn(room) || !room.game) return;
  room.revealedHexIds = [...revealedFor(room)].sort();
}

// The wayfarer moved: a move onto a veiled hex reveals that hex for everyone.
export function wayfarerMoved(room, before) {
  if (!fogOn(room) || !room.game || room.game.robberHex === before?.robberHex) return;
  room.revealedHexIds = [...new Set([...(room.revealedHexIds ?? []), room.game.robberHex])].sort();
}

// What every seat and watcher may see: the saved set and whatever the pieces reveal now. Off tables return null.
export function revealedFor(room) {
  if (!fogOn(room) || !room.game) return null;
  return new Set([...(room.revealedHexIds ?? []), ...touchedHexes(room.game)]);
}

// A saved reveal set keeps only string hex ids. A room saved with one set per seat (#2122) loads as their union.
export function revealedLoad(saved) {
  const ids = Array.isArray(saved) ? saved : saved && typeof saved === "object" ? Object.values(saved).filter(Array.isArray).flat() : [];
  return [...new Set(ids.filter((id) => typeof id === "string"))].sort();
}

// Masks a view for a table that has seen `seen`. A veiled hex keeps its place and nothing else: no terrain,
// no pip, and no volcano, ash or rich soil (the table extras). A grant from a veiled hex keeps
// its seat and goods (public goods counts) but not the hex or corner that paid. Vertices and docks are untouched.
// Under the shared rule an owned hex is always revealed, so no grant is masked; the mask stays as a guard.
// The expanded island's `variant` names both wastes and the token spiral's start and direction, which rebuild every pip:
// a fogged view keeps only its kind, version and turn rule. Nothing in the client reads the two fields.
export function veil(view, seen) {
  if (!seen) return view;
  return {
    ...view,
    ...(view.variant ? { variant: withoutLayout(view.variant) } : {}),
    hexes: view.hexes.map((h) => (seen.has(h.id) ? h : { id: h.id, q: h.q, r: h.r, blocked: h.blocked, veiled: true })),
    ...(view.lastProduction ? { lastProduction: view.lastProduction.map((g) => (seen.has(g.hex) ? g : { player: g.player, res: g.res, n: g.n })) } : {}),
  };
}

function withoutLayout({ wastes, spiral, ...rest }) {
  return rest;
}
