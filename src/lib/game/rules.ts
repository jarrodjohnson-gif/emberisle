import { COST, LARGEST_ARMY_MIN, LONGEST_PATH_MIN, POINTS, RESOURCES, RESOURCE_LABEL, type Action, type DevKind, type Extra, type GameState, type PlayerState, type Resource, type VictoryTarget, type WinTrigger } from "./types";

// An action works on a draft (#3125). The board and the log are shared with the state before it, never written in place:
// `mark` and `log` put a new list there instead. Every other field is copied, so a field added later is safe without a line here.
const SHARED = ["hexes", "vertices", "edges", "log", "variant"];

function copy<T>(v: T): T {
  if (Array.isArray(v)) return v.map(copy) as T;
  if (!v || typeof v !== "object") return v;
  const o = { ...v };
  for (const k in o) o[k] = copy(o[k]);
  return o;
}

export function draft(prev: GameState): GameState {
  const next = { ...prev };
  for (const k in next) if (!SHARED.includes(k)) next[k as "seq"] = copy(next[k as "seq"]);
  return next;
}

// The one way to change a corner or an edge of a draft.
function mark<K extends "vertices" | "edges">(state: GameState, list: K, id: string, change: Partial<GameState[K][number]>) {
  state[list] = (state[list] as { id: string }[]).map((x) => (x.id === id ? { ...x, ...change } : x)) as GameState[K];
}

function rollDie(): number {
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x1_0000_0000 / 6) * 6;
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0]! < limit) return 1 + (buf[0]! % 6);
  }
}

function nextRand(state: GameState): number {
  let a = state.rng | 0;
  a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  state.rng = a >>> 0;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function player(state: GameState, id: string) {
  return state.players.find((p) => p.id === id);
}

// An opponent in the host's view carries only `goods`, the size of the hand (#186).
export function cards(p: PlayerState) {
  return p.goods ?? RESOURCES.reduce((n, r) => n + p.resources[r], 0);
}

function hasCost(p: PlayerState, cost: Partial<Record<Resource, number>>) {
  return RESOURCES.every((r) => p.resources[r] >= (cost[r] ?? 0));
}

function pay(state: GameState, p: PlayerState, cost: Partial<Record<Resource, number>>) {
  for (const r of RESOURCES) {
    const n = cost[r] ?? 0;
    if (!n) continue;
    p.resources[r] -= n;
    state.bank[r] += n;
  }
}

function give(state: GameState, p: PlayerState, res: Resource, n: number) {
  const take = Math.min(n, state.bank[res]);
  p.resources[res] += take;
  state.bank[res] -= take;
  return take;
}

function log(state: GameState, line: string) {
  state.log = [...state.log.slice(-199), line];
}

function vertex(state: GameState, id: string) {
  return state.vertices.find((v) => v.id === id);
}

function edge(state: GameState, id: string) {
  return state.edges.find((e) => e.id === id);
}

function hex(state: GameState, id: string) {
  return state.hexes.find((h) => h.id === id);
}

function neighborsOfVertex(state: GameState, vid: string): string[] {
  const out: string[] = [];
  for (const e of state.edges) {
    if (e.va === vid) out.push(e.vb);
    else if (e.vb === vid) out.push(e.va);
  }
  return out;
}

function distanceOk(state: GameState, vid: string) {
  const v = vertex(state, vid);
  if (!v || v.building) return false;
  return neighborsOfVertex(state, vid).every((n) => !vertex(state, n)?.building);
}

function playerVertices(state: GameState, pid: string) {
  return state.vertices.filter((v) => v.building?.playerId === pid);
}

function connectedToNetwork(state: GameState, pid: string, eid: string) {
  const e = edge(state, eid);
  if (!e) return false;
  const touch = (vid: string) => {
    const v = vertex(state, vid);
    if (v?.building?.playerId === pid) return true;
    // An opponent's building cuts your network at that corner (README Setup, #98).
    if (v?.building) return false;
    return state.edges.some((x) => x.path === pid && (x.va === vid || x.vb === vid));
  };
  return touch(e.va) || touch(e.vb);
}

export function heldRates(state: GameState, pid: string, res: Resource): number[] {
  let any = false;
  let specific = false;
  for (const v of playerVertices(state, pid)) {
    if (v.harbor === res) specific = true;
    if (v.harbor === "any") any = true;
  }
  return [4, ...(any ? [3] : []), ...(specific ? [2] : [])];
}

export function harborRate(state: GameState, pid: string, res: Resource): number {
  return Math.min(...heldRates(state, pid, res));
}

export function legalSettle(state: GameState, pid: string, setup: boolean): string[] {
  return state.vertices
    .filter((v) => {
      if (!distanceOk(state, v.id)) return false;
      if (setup) return true;
      return state.edges.some(
        (e) => e.path === pid && (e.va === v.id || e.vb === v.id),
      );
    })
    .map((v) => v.id);
}

const EDGE_TAKEN = "That edge already has a path.";

// Why a corner is not a legal outpost spot, in the table's decided wording (#558); null when it is legal. A corner that is not on
// the board has no reason in that wording and keeps the old "Illegal outpost.".
export function settleError(state: GameState, pid: string, vid: string, setup: boolean): string | null {
  const v = vertex(state, vid);
  if (!v) return "Illegal outpost.";
  if (v.building) return "That corner is taken.";
  if (!distanceOk(state, vid)) return "Too close. Leave a corner between buildings.";
  if (!setup && !state.edges.some((e) => e.path === pid && (e.va === vid || e.vb === vid))) return "Outpost must touch your path.";
  return null;
}

export function legalRoads(state: GameState, pid: string, setup: boolean): string[] {
  return state.edges
    .filter((e) => {
      if (e.path) return false;
      if (setup) {
        const last = state.lastSetupVertex;
        if (!last) return false;
        return e.va === last || e.vb === last;
      }
      return connectedToNetwork(state, pid, e.id);
    })
    .map((e) => e.id);
}

export function legalCities(state: GameState, pid: string): string[] {
  return state.vertices.filter((v) => v.building?.playerId === pid && v.building.kind === "outpost").map((v) => v.id);
}

export function wayfarerMode(state: Pick<GameState, "wayfarerMode">): import("./types").WayfarerMode {
  // Anything but "off" plays On, so a table saved under the dropped Gentle mode stays playable.
  return state.wayfarerMode === "off" ? "off" : "on";
}

export function stealTargets(state: GameState, hexId: string, pid: string): string[] {
  if (wayfarerMode(state) === "off") return [];
  const h = hex(state, hexId);
  if (!h) return [];
  const ids = new Set<string>();
  const team = teamOf(state, pid);
  for (const v of state.vertices) {
    if (!v.hexes.includes(hexId) || !v.building) continue;
    if (!team.includes(v.building.playerId)) {
      const pl = player(state, v.building.playerId);
      if (pl && cards(pl) > 0) ids.add(pl.id);
    }
  }
  return [...ids];
}

// Longest real trail: walk corner to corner, entering each segment at one end and leaving at the other.
// An opponent's building ends a trail at that corner (it may still start there).
// The longest legal trail of pid's paths, as ordered edge and vertex ids (one more vertex than edge, or both empty). It may
// start on an opponent's building but stops on arriving at one; no edge twice; corners may repeat. Equal lengths: the
// smaller edge-id list, then the smaller vertex-id list, in raw string order. The board's banner draws it (#743).
export function roadWitness(state: GameState, pid: string): { edgeIds: string[]; vertexIds: string[] } {
  const mine = state.edges.filter((e) => e.path === pid).sort((a, b) => order(a.id, b.id));
  const byCorner = new Map<string, typeof mine>();
  for (const e of mine) {
    for (const v of [e.va, e.vb]) {
      if (!byCorner.has(v)) byCorner.set(v, []);
      byCorner.get(v)!.push(e);
    }
  }
  const blocked = (vid: string) => {
    const b = vertex(state, vid)?.building;
    return Boolean(b && b.playerId !== pid);
  };
  const edgeIds: string[] = [];
  const vertexIds: string[] = [];
  let best = { edgeIds: [] as string[], vertexIds: [] as string[] };
  const walk = (corner: string) => {
    vertexIds.push(corner);
    const n = edgeIds.length;
    if (n && (n > best.edgeIds.length || (n === best.edgeIds.length && (listOrder(edgeIds, best.edgeIds) || listOrder(vertexIds, best.vertexIds)) < 0))) {
      best = { edgeIds: [...edgeIds], vertexIds: [...vertexIds] };
    }
    if (!n || !blocked(corner)) {
      for (const e of byCorner.get(corner) ?? []) {
        if (edgeIds.includes(e.id)) continue;
        edgeIds.push(e.id);
        walk(e.va === corner ? e.vb : e.va);
        edgeIds.pop();
      }
    }
    vertexIds.pop();
  };
  for (const corner of [...byCorner.keys()].sort(order)) walk(corner);
  return best;
}

export function roadLength(state: GameState, pid: string): number {
  return roadWitness(state, pid).edgeIds.length;
}

const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
// Two equal-length id lists: the first differing entry decides.
const listOrder = (a: string[], b: string[]) => {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return order(a[i]!, b[i]!);
  return 0;
};

// Official rules: 5+ to hold it; ties keep the holder; a tie with no holder gives it to nobody.
function updateLongest(state: GameState) {
  const lengths = new Map(state.players.map((p) => [p.id, roadLength(state, p.id)]));
  const top = Math.max(...lengths.values());
  const leaders = [...lengths].filter(([, n]) => n === top).map(([id]) => id);
  const holder = state.longestRoad;
  if (top < LONGEST_PATH_MIN) state.longestRoad = null;
  else if (holder && leaders.includes(holder)) state.longestRoad = holder;
  else state.longestRoad = leaders.length === 1 ? leaders[0]! : null;
  if (state.longestRoad !== holder) {
    // A swing is worth 2 points either way, so the table hears it (#188).
    if (state.longestRoad) log(state, `${player(state, state.longestRoad)?.name} holds the longest path.`);
    else log(state, `${player(state, holder!)?.name} loses the longest path.`);
  }
}

function updateArmy(state: GameState, pid: string) {
  const p = player(state, pid);
  if (!p || p.knightsPlayed < LARGEST_ARMY_MIN) return;
  const cur = state.largestArmy ? player(state, state.largestArmy) : null;
  if (!cur || p.knightsPlayed > cur.knightsPlayed) {
    if (state.largestArmy !== pid) log(state, `${p.name} holds the largest army.`);
    state.largestArmy = pid;
  }
}

// Public components only: never inspect held fortunes when deriving an opponent's score.
export function publicScoreBreakdown(state: GameState, pid: string) {
  const parts = { outposts: 0, strongholds: 0, longestPath: 0, largestArmy: 0 };
  for (const v of state.vertices) {
    if (v.building?.playerId !== pid) continue;
    if (v.building.kind === "outpost") parts.outposts += POINTS.outpost;
    else parts.strongholds += POINTS.stronghold;
  }
  if (state.longestRoad === pid) parts.longestPath = POINTS.longestPath;
  if (state.largestArmy === pid) parts.largestArmy = POINTS.largestArmy;
  return parts;
}

export function publicVP(state: GameState, pid: string) {
  return Object.values(publicScoreBreakdown(state, pid)).reduce((sum, n) => sum + n, 0);
}

export function totalVP(state: GameState, pid: string) {
  const p = player(state, pid);
  return publicVP(state, pid) + (p?.hidden.vp ?? 0) * POINTS.pointsFortune;
}

// The teams extra: the player's own pair, or just the player.
export function teamOf(state: GameState, pid: string): string[] {
  return state.extras?.teams?.find((t) => t.includes(pid)) ?? [pid];
}

export function victoryTarget(state: Pick<GameState, "victoryTarget">): VictoryTarget {
  return state.victoryTarget === 7 ? 7 : POINTS.win;
}

// The points that win: a pair adds its points together and plays to a higher line.
export const pointsToWin = (state: GameState) => state.extras?.target ?? victoryTarget(state);

// What a player's side does: "Ember claims", or a pair's "Ember and Pine claim".
const sideDoes = (state: GameState, pid: string, verb: string) => {
  const team = teamOf(state, pid);
  return `${names(team.map((id) => player(state, id)!))} ${verb}${team[1] ? "" : "s"}`;
};

// "Ember wins", or a winning pair's "Ember and Pine win".
export const winLine = (state: GameState) => sideDoes(state, state.winner!, "win");

function checkWin(state: GameState, pid: string, trigger: WinTrigger) {
  if (state.current !== pid) return;
  const team = teamOf(state, pid);
  const points = team.reduce((n, id) => n + totalVP(state, id), 0);
  const target = pointsToWin(state);
  if (points >= target) {
    state.phase = "over";
    state.winner = pid;
    state.winReason = { trigger, points, target };
    log(state, `${sideDoes(state, pid, "claim")} the isle with ${points} points.`);
  }
}

function setupAdvance(state: GameState) {
  const n = state.players.length;
  const totalSteps = n * 2;
  if (state.phase === "setupSettle") {
    state.phase = "setupRoad";
    return;
  }
  state.setupIndex += 1;
  state.lastSetupVertex = null;
  if (state.setupIndex >= totalSteps) {
    state.phase = "roll";
    state.current = state.players[0]!.id;
    state.turn = 1;
    log(state, "The isle is settled. Roll to begin.");
    return;
  }
  const goingBack = state.setupIndex >= n;
  const idx = goingBack ? totalSteps - 1 - state.setupIndex : state.setupIndex;
  state.current = state.players[idx]!.id;
  state.phase = "setupSettle";
}

// "A and B", "A, B, and C".
function names(list: PlayerState[]) {
  const n = list.map((p) => p.name);
  return n.length < 3 ? n.join(" and ") : `${n.slice(0, -1).join(", ")}, and ${n.at(-1)}`;
}

// The pre-setup roll-off (docs/design/first-player.md). Never touches state.rng.
function rollOffRoll(state: GameState, me: PlayerState) {
  const ro = state.rollOff!;
  const die = rollDie();
  ro.rolls[me.id] = die;
  ro.pending.shift();
  log(state, `${me.name} rolls a ${die}.`);
  if (ro.pending.length) {
    state.current = ro.pending[0]!;
    return;
  }
  const seated = state.players.filter((p) => p.id === ro.first);
  const rolling = state.players.filter((p) => p.id !== ro.first);
  const candidates = ro.tied ? rolling.filter((p) => ro.tied!.includes(p.id)) : rolling;
  const top = ro.tied ? Math.max(...candidates.map((p) => ro.rolls[p.id]!)) : Math.max(...Object.values(ro.rolls));
  const leaders = candidates.filter((p) => ro.rolls[p.id] === top);
  if (leaders.length > 1) {
    const out = candidates.filter((p) => ro.rolls[p.id] !== top).sort((a, b) => ro.rolls[b.id]! - ro.rolls[a.id]!);
    ro.settled = [...out.map((p) => p.id), ...(ro.settled ?? [])];
    for (const p of leaders) delete ro.rolls[p.id];
    ro.pending = leaders.map((p) => p.id);
    ro.tied = leaders.map((p) => p.id);
    state.current = leaders[0]!.id;
    log(state, `${names(leaders)} tie at ${top} and roll again.`);
    return;
  }
  const lead = leaders[0]!;
  if (!ro.tied) {
    const rest = rolling.filter((p) => p !== lead).sort((a, b) => ro.rolls[b.id]! - ro.rolls[a.id]!);
    state.players = [...seated, lead, ...rest];
  } else {
    const out = candidates.filter((p) => p !== lead).sort((a, b) => ro.rolls[b.id]! - ro.rolls[a.id]!);
    ro.settled = [...out.map((p) => p.id), ...(ro.settled ?? [])];
    const rest = ro.settled.map((id) => rolling.find((p) => p.id === id)!);
    state.players = [...seated, lead, ...rest];
  }
  const [first, ...after] = state.players;
  state.current = first!.id;
  state.phase = "setupSettle";
  state.setupIndex = 0;
  log(state, `${first!.name} places first, then ${names(after)}.`);
}

function produce(state: GameState, total: number) {
  const demand: Partial<Record<Resource, number>> = {};
  const owed: Partial<Record<Resource, Set<string>>> = {};
  const grants: { p: PlayerState; res: Resource; n: number; pip: number; hex: string; vertex: string }[] = [];
  for (const h of state.hexes) {
    if (h.pip !== total || (wayfarerMode(state) !== "off" && h.blocked) || h.ash || h.terrain === "waste") continue;
    const res = h.terrain as Resource;
    for (const v of state.vertices) {
      if (!v.hexes.includes(h.id) || !v.building) continue;
      const p = player(state, v.building.playerId);
      if (!p) continue;
      const n = (v.building.kind === "stronghold" ? 2 : 1) + (h.rich ? 1 : 0);
      demand[res] = (demand[res] ?? 0) + n;
      (owed[res] ??= new Set()).add(p.id);
      grants.push({ p, res, n, pip: h.pip!, hex: h.id, vertex: v.id });
    }
  }
  // A short bank pays nobody, unless only one player is owed: they take what is left (README "A turn").
  const short = new Set();
  for (const res of Object.keys(demand) as Resource[]) {
    if ((demand[res] ?? 0) > state.bank[res] && (owed[res]?.size ?? 0) > 1) short.add(res);
  }
  if (short.size) log(state, `The bank is short of ${[...short].map((r) => RESOURCE_LABEL[r as Resource].toLowerCase()).join(" and ")}; nobody gathers it.`);
  for (const grant of grants) {
    if (short.has(grant.res)) continue;
    const got = give(state, grant.p, grant.res, grant.n);
    if (got) {
      tally(state, grant.p).earned[grant.res] += got;
      log(state, `${grant.p.name} gathers ${got} ${RESOURCE_LABEL[grant.res].toLowerCase()} from the ${grant.pip}.`);
      (state.lastProduction ??= []).push({ hex: grant.hex, player: grant.p.id, res: grant.res, n: got, vertex: grant.vertex });
    }
  }
}

const LABEL_TO_RESOURCE: Record<string, Resource> = {
  wood: "timber",
  brick: "clay",
  sheep: "wool",
  wheat: "grain",
  stone: "ore",
  ore: "ore",
  timber: "timber",
  clay: "clay",
  wool: "wool",
  grain: "grain",
};

// The shortage travels with the canonical roll event, including after a rejoin.
export function bankShort(state: GameState): Resource[] {
  const i = state.log.findLastIndex((l) => / rolled \d+!| — .+'s roll[;.]/.test(l));
  const m = /[Tt]he bank is short of ([a-z and]+);/.exec(`${state.log[i] ?? ""} ${state.log[i + 1] ?? ""}`);
  return m ? (m[1]!.split(" and ").map((w) => LABEL_TO_RESOURCE[w] ?? (w as Resource))) : [];
}

// The hexes the latest roll actually paid: each grant produce() made is recorded per hex, so a short bank, the wayfarer's hex
// and an empty corner agree with the hands, and a second hex with the same token and resource that got nothing stays out.
export function payingHexes(state: GameState): string[] {
  return [...new Set((state.lastProduction ?? []).map((g) => g.hex))];
}

function grantSecondSettlement(state: GameState, vid: string, pid: string) {
  const v = vertex(state, vid);
  const p = player(state, pid);
  if (!v || !p) return;
  for (const hid of v.hexes) {
    const h = hex(state, hid);
    if (!h || h.terrain === "waste") continue;
    give(state, p, h.terrain as Resource, 1);
  }
}

// #1452: the seat's award counts, made on its first count. Only a game counted from its first roll keeps them (it has
// rollSums, #1453): a game part-way through at deploy keeps none, rather than a partial count that would name a false
// "Dry spell"; its counts are dropped. Online the host strips them from every view until the win.
function tally(state: GameState, p: PlayerState) {
  const fresh = { earned: { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0 }, discarded: 0, stole: 0, tableTrades: 0, bankTrades: 0 };
  return state.rollSums ? (p.tally ??= fresh) : fresh;
}

function stealOne(state: GameState, fromId: string, toId: string) {
  const from = player(state, fromId);
  const to = player(state, toId);
  if (!from || !to || cards(from) === 0) return;
  const pool: Resource[] = [];
  for (const r of RESOURCES) for (let i = 0; i < from.resources[r]; i++) pool.push(r);
  const pick = pool[Math.floor(nextRand(state) * pool.length)]!;
  from.resources[pick] -= 1;
  to.resources[pick] += 1;
  from.goodsLost = (from.goodsLost ?? 0) + 1;
  tally(state, to).stole += 1;
  // The table hears that a card moved, not which one: only the two hands change (#187).
  log(state, `${to.name} steals a card from ${from.name}.`);
}

function afterRobber(state: GameState) {
  state.phase = "main";
}

function applyRobber(state: GameState, pid: string, hexId: string, stealFrom: string | null) {
  if (wayfarerMode(state) === "off") return "The wayfarer is off at this table.";
  if (hexId === state.robberHex) return "The wayfarer must move.";
  const h = hex(state, hexId);
  if (!h) return "Unknown land.";
  state.hexes = state.hexes.map((x) => (x.blocked === (x.id === hexId) ? x : { ...x, blocked: x.id === hexId }));
  state.robberHex = hexId;
  const targets = stealTargets(state, hexId, pid);
  if (stealFrom) {
    if (!targets.includes(stealFrom)) return "Cannot steal from them.";
    stealOne(state, stealFrom, pid);
  } else if (targets.length === 1) {
    stealOne(state, targets[0]!, pid);
  }
  log(state, `${player(state, pid)?.name} sends the wayfarer into new land.`);
  afterRobber(state);
  return null;
}

function setupOrderNote(state: GameState) {
  // second settlement of each player is the reverse-round one
  const n = state.players.length;
  return state.setupIndex >= n;
}

// Client input is untrusted: a card bag is only known resources with whole, non-negative counts.
export function validBag(bag: unknown): bag is Partial<Record<Resource, number>> {
  if (!bag || typeof bag !== "object" || Array.isArray(bag)) return false;
  return Object.entries(bag).every(
    ([k, n]) => (RESOURCES as readonly string[]).includes(k) && Number.isInteger(n) && (n as number) >= 0,
  );
}

function validRes(r: unknown): r is Resource {
  return (RESOURCES as readonly string[]).includes(r as string);
}

// One public event per goods-changing action. Derive amounts from the committed result, never
// from UI guesses; theft and discard choices deliberately stay private. All seats use this voice.
export function applyAction(prev: GameState, actor: string, action: Action): { state: GameState; error?: string } {
  return prev.extras ? turnRules.extras!(prev, actor, action, applyLogged) : applyLogged(prev, actor, action);
}

function applyLogged(prev: GameState, actor: string, action: Action): { state: GameState; error?: string } {
  const result = prev.variant ? turnRules.paired!(prev, actor, action, applyActionInternal) : applyActionInternal(prev, actor, action);
  if (result.error) return result;
  const next = result.state;
  const me = next.players.find((p) => p.id === actor)!;
  const goods = (bag: Partial<Record<Resource, number>>) => RESOURCES.filter((r) => bag[r]).map((r) => `${bag[r]} ${RESOURCE_LABEL[r].toLowerCase()}`).join(", ");
  const changes = next.players.map((p) => {
    const was = prev.players.find((x) => x.id === p.id)!;
    const gain: Partial<Record<Resource, number>> = {}, loss: Partial<Record<Resource, number>> = {};
    for (const r of RESOURCES) {
      const d = p.resources[r] - was.resources[r];
      if (d > 0) gain[r] = d;
      if (d < 0) loss[r] = -d;
    }
    return { p, gain, loss };
  });
  const delta = changes.flatMap(({ p, gain, loss }) => [
    ...(goods(gain) ? [`${p.name} gains ${goods(gain)}`] : []),
    ...(goods(loss) ? [`${p.name} ${action.type.startsWith("build") || action.type === "buyCard" ? "spends" : "loses"} ${goods(loss)}`] : []),
  ]).join("; ");
  let line: string | null = null;
  switch (action.type) {
    case "roll": {
      if (prev.phase === "rollOff") break;
      const short = bankShort(next);
      line = `${delta || "Nobody gains goods"} — ${me.name}'s roll${short.length ? `; the bank is short of ${short.map((r) => RESOURCE_LABEL[r].toLowerCase()).join(" and ")}; nobody gains it` : ""}.`;
      break;
    }
    case "setupSettle": if (delta) line = `${delta} — starting outpost.`; break;
    case "buildPath": line = `${delta} — path.`; break;
    case "buildOutpost": line = `${delta} — outpost.`; break;
    case "buildStronghold": line = `${delta} — stronghold.`; break;
    case "buyCard": line = `${delta} — buys a fortune.`; break;
    case "discard": line = `${me.name} discards ${prev.discardNeeded[actor]} goods.`; break;
    case "moveRobber":
    case "playKnight": {
      const victim = changes.find((c) => goods(c.loss));
      const top = Math.max(...prev.players.map((p) => publicVP(prev, p.id)));
      const leader = victim && publicVP(prev, victim.p.id) === top ? `; ${victim.p.name} is ${prev.players.filter((p) => publicVP(prev, p.id) === top).length === 1 ? "the" : "a joint"} public leader` : "";
      const effect = victim ? `${me.name} gains 1 good; ${victim.p.name} loses 1 good` : "no goods change hands";
      line = `${me.name} ${action.type === "playKnight" ? "plays Wayfarer" : "moves the wayfarer"} — ${effect}${leader}.`;
      break;
    }
    case "playRoad": line = `${me.name} plays Path — places ${prev.players.find((p) => p.id === actor)!.pathsLeft - me.pathsLeft} ${prev.players.find((p) => p.id === actor)!.pathsLeft - me.pathsLeft === 1 ? "path" : "paths"}.`; break;
    case "playPlenty": line = `${me.name} plays Plenty — ${delta}.`; break;
    case "playMonopoly": line = `${me.name} plays Monopoly — ${delta || `gains 0 ${RESOURCE_LABEL[action.resource].toLowerCase()}`}.`; break;
    case "bankTrade": {
      const rate = harborRate(prev, actor, action.give), n = action.count ?? 1;
      line = `${me.name} traded ${rate * n} ${RESOURCE_LABEL[action.give].toLowerCase()} to ${rate < 4 ? "a dock" : "the bank"} for ${n} ${RESOURCE_LABEL[action.want].toLowerCase()}.`;
      break;
    }
    case "respondTrade": {
      const t = prev.trade;
      if (action.accept && t) line = `${prev.players.find((p) => p.id === t.from)!.name} traded ${goods(t.give) || "nothing"} to ${me.name} for ${goods(t.want) || "nothing"}.`;
      break;
    }
  }
  if (!line) return result;
  // Awards and victory remain separate public events; setup's transition also stays in order.
  let overlap = Math.min(prev.log.length, next.log.length);
  while (overlap && !prev.log.slice(-overlap).every((v, i) => v === next.log[i])) overlap--;
  const added = next.log.slice(overlap);
  const awards = added.filter((v) => / (holds|loses) the (longest path|largest army)\./.test(v));
  const endings = added.filter((v) => / claims? the isle |^The isle is settled/.test(v));
  // The roll's own line ("<name> rolled <sum>!", #687) is part of the public log, ahead of what the roll paid.
  const rolled = action.type === "roll" ? added.filter((v) => /^.+ rolled \d+!$/.test(v)) : [];
  next.log = [...prev.log, ...rolled, ...awards, line, ...endings].slice(-200);
  return result;
}

type Step = (prev: GameState, actor: string, action: Action) => { state: GameState; error?: string };
// Five and six seat games take their turns from expanded.ts (#1605), which sets `paired` when it loads. The client never
// loads it yet, so the paired rules stay out of the index chunk.
// extras.ts sets `extras` the same way, before a game with any extra on exists.
type Rule = (prev: GameState, actor: string, action: Action, base: Step) => ReturnType<Step>;
// `bot` is the bots' move at a table with extras, and `tray` how much taller its tray is, in px (ExtrasRow.tsx sets that one).
export const turnRules: { paired?: Rule; extras?: Rule; bot?: (state: GameState, pid: string) => Action | null; tray?: (on: Extra[], phone: boolean) => number } = {};

function applyActionInternal(prev: GameState, actor: string, action: Action): { state: GameState; error?: string } {
  const state = draft(prev);
  state.seq += 1;
  const me = player(state, actor);
  if (!me) return { state: prev, error: "Unknown player." };

  const mustBeCurrent = !["discard", "respondTrade"].includes(action.type);
  if (mustBeCurrent && state.current !== actor && state.phase !== "discard") {
    return { state: prev, error: "Not your turn." };
  }
  if (state.phase === "over") return { state: prev, error: "The game is over." };

  switch (action.type) {
    case "setupSettle": {
      if (state.phase !== "setupSettle") return { state: prev, error: "Not placing outposts." };
      if (!legalSettle(state, actor, true).includes(action.vertexId)) {
        return { state: prev, error: settleError(state, actor, action.vertexId, true) ?? "Illegal outpost." };
      }
      mark(state, "vertices", action.vertexId, { building: { playerId: actor, kind: "outpost" } });
      me.outpostsLeft -= 1;
      state.lastSetupVertex = action.vertexId;
      updateLongest(state);
      if (setupOrderNote(state)) grantSecondSettlement(state, action.vertexId, actor);
      log(state, `${me.name} raises an outpost.`);
      setupAdvance(state);
      return { state };
    }
    case "setupRoad": {
      if (state.phase !== "setupRoad") return { state: prev, error: "Not placing paths." };
      if (!legalRoads(state, actor, true).includes(action.edgeId)) {
        return { state: prev, error: edge(state, action.edgeId)?.path ? EDGE_TAKEN : "Illegal path." };
      }
      mark(state, "edges", action.edgeId, { path: actor });
      me.pathsLeft -= 1;
      log(state, `${me.name} lays a path.`);
      setupAdvance(state);
      return { state };
    }
    case "roll": {
      if (state.phase === "rollOff") {
        rollOffRoll(state, me);
        return { state };
      }
      if (state.phase !== "roll") return { state: prev, error: "Cannot roll now." };
      const a = rollDie();
      const b = rollDie();
      state.dice = [a, b];
      const total = a + b;
      // #1453: counted from a game's first roll, so an older game part-way through gets no partial count.
      if (!state.rolls) state.rollSums = Array(11).fill(0);
      if (state.rollSums) state.rollSums[total - 2]! += 1;
      state.rolls = (state.rolls ?? 0) + 1;
      state.lastProduction = [];
      log(state, `${me.name} rolled ${total}!`);
      if (total === 7) {
        const need: Record<string, number> = {};
        for (const p of state.players) {
          const c = cards(p);
          if (c > 7) need[p.id] = Math.floor(c / 2);
        }
        state.discardNeeded = need;
        state.phase = Object.keys(need).length ? "discard" : wayfarerMode(state) === "off" ? "main" : "robber";
      } else {
        produce(state, total);
        state.phase = "main";
      }
      return { state };
    }
    case "discard": {
      const need = state.discardNeeded[actor] ?? 0;
      if (state.phase !== "discard" || need <= 0) return { state: prev, error: "No discard needed." };
      if (!validBag(action.resources)) return { state: prev, error: "Bad cards." };
      let n = 0;
      for (const r of RESOURCES) n += action.resources[r] ?? 0;
      if (n !== need) return { state: prev, error: `Discard exactly ${need}.` };
      for (const r of RESOURCES) {
        const k = action.resources[r] ?? 0;
        if (me.resources[r] < k) return { state: prev, error: "Not enough cards." };
      }
      for (const r of RESOURCES) {
        const k = action.resources[r] ?? 0;
        me.resources[r] -= k;
        state.bank[r] += k;
      }
      delete state.discardNeeded[actor];
      tally(state, me).discarded += need;
      log(state, `${me.name} discards ${need}.`);
      if (Object.keys(state.discardNeeded).length === 0) state.phase = wayfarerMode(state) === "off" ? "main" : "robber";
      return { state };
    }
    case "moveRobber": {
      if (state.phase !== "robber") return { state: prev, error: "Wayfarer is not moving." };
      const err = applyRobber(state, actor, action.hexId, action.stealFrom);
      if (err) return { state: prev, error: err };
      return { state };
    }
    case "buildPath": {
      if (state.phase !== "main") return { state: prev, error: "Cannot build now." };
      if (me.pathsLeft <= 0) return { state: prev, error: "No paths left." };
      if (!hasCost(me, COST.path)) return { state: prev, error: "Need wood and brick." };
      if (!legalRoads(state, actor, false).includes(action.edgeId)) {
        return { state: prev, error: edge(state, action.edgeId)?.path ? EDGE_TAKEN : "Path must connect to you." };
      }
      pay(state, me, COST.path);
      mark(state, "edges", action.edgeId, { path: actor });
      me.pathsLeft -= 1;
      updateLongest(state);
      log(state, `${me.name} builds a path.`);
      checkWin(state, actor, state.longestRoad === actor && prev.longestRoad !== actor ? "longestPath" : "points");
      return { state };
    }
    case "buildOutpost": {
      if (state.phase !== "main") return { state: prev, error: "Cannot build now." };
      if (me.outpostsLeft <= 0) return { state: prev, error: "No outposts left." };
      if (!hasCost(me, COST.outpost)) return { state: prev, error: "Need wood, brick, sheep, wheat." };
      if (!legalSettle(state, actor, false).includes(action.vertexId)) {
        return { state: prev, error: settleError(state, actor, action.vertexId, false) ?? "Illegal outpost." };
      }
      pay(state, me, COST.outpost);
      mark(state, "vertices", action.vertexId, { building: { playerId: actor, kind: "outpost" } });
      me.outpostsLeft -= 1;
      updateLongest(state);
      log(state, `${me.name} founds an outpost.`);
      checkWin(state, actor, state.longestRoad === actor && prev.longestRoad !== actor ? "longestPath" : "outpost");
      return { state };
    }
    case "buildStronghold": {
      if (state.phase !== "main") return { state: prev, error: "Cannot build now." };
      if (me.strongholdsLeft <= 0) return { state: prev, error: "No strongholds left." };
      if (!hasCost(me, COST.stronghold)) return { state: prev, error: "Need three wheat and two stone." };
      if (!legalCities(state, actor).includes(action.vertexId)) {
        return { state: prev, error: "Upgrade one of your own outposts." };
      }
      pay(state, me, COST.stronghold);
      mark(state, "vertices", action.vertexId, { building: { playerId: actor, kind: "stronghold" } });
      me.strongholdsLeft -= 1;
      me.outpostsLeft += 1;
      log(state, `${me.name} raises a stronghold.`);
      checkWin(state, actor, "stronghold");
      return { state };
    }
    case "buyCard": {
      if (state.phase !== "main") return { state: prev, error: "Cannot buy now." };
      if (!hasCost(me, COST.card)) return { state: prev, error: "Need sheep, wheat, stone." };
      const card = state.deck.shift();
      if (!card) return { state: prev, error: "The fortune deck is empty." };
      pay(state, me, COST.card);
      me.hidden[card] += 1;
      me.boughtThisTurn[card] += 1;
      log(state, `${me.name} draws a fortune.`);
      if (card === "vp") checkWin(state, actor, "pointFortune");
      return { state };
    }
    case "playKnight": {
      if (state.playedCard) return { state: prev, error: "Already played a fortune." };
      if (playable(me, "knight") <= 0) return { state: prev, error: me.hidden.knight > 0 ? BOUGHT_THIS_TURN : "No wayfarer cards." };
      if (state.phase !== "roll" && state.phase !== "main") {
        return { state: prev, error: "Cannot play that now." };
      }
      if (wayfarerMode(state) === "off" && (action.hexId !== "" || action.stealFrom !== null)) return { state: prev, error: "Muster needs no land or target." };
      me.hidden.knight -= 1;
      me.knightsPlayed += 1;
      state.playedCard = true;
      updateArmy(state, actor);
      if (wayfarerMode(state) === "off") {
        log(state, `${me.name} plays Wayfarer — musters army ${me.knightsPlayed}.`);
      } else {
        const err = applyRobber(state, actor, action.hexId, action.stealFrom);
        if (err) return { state: prev, error: err };
      }
      if (state.phase === "roll") {
        /* knight before roll stays in roll unless robber consumed phase */
      }
      if (prev.phase === "roll") state.phase = "roll";
      else state.phase = "main";
      checkWin(state, actor, state.largestArmy === actor && prev.largestArmy !== actor ? "largestArmy" : "points");
      return { state };
    }
    case "playRoad": {
      if (state.phase !== "main" || state.playedCard) return { state: prev, error: "Cannot play that." };
      if (playable(me, "road") <= 0) return { state: prev, error: me.hidden.road > 0 ? BOUGHT_THIS_TURN : "No path fortune." };
      if (me.pathsLeft <= 0) return { state: prev, error: "No paths left to place." };
      if (legalRoads(state, actor, false).length === 0) return { state: prev, error: "No place for a path." };
      if (!Array.isArray(action.edgeIds)) return { state: prev, error: "Place one or two paths." };
      if (action.edgeIds.length < 1 || action.edgeIds.length > 2) {
        return { state: prev, error: "Place one or two paths." };
      }
      me.hidden.road -= 1;
      state.playedCard = true;
      for (const eid of action.edgeIds) {
        if (me.pathsLeft <= 0) break;
        if (!legalRoads(state, actor, false).includes(eid) && edge(state, eid)?.path) {
          return { state: prev, error: "Illegal path." };
        }
        if (!legalRoads(state, actor, false).includes(eid)) {
          return { state: prev, error: "Illegal path." };
        }
        mark(state, "edges", eid, { path: actor });
        me.pathsLeft -= 1;
      }
      updateLongest(state);
      log(state, `${me.name} uses a path fortune.`);
      checkWin(state, actor, state.longestRoad === actor && prev.longestRoad !== actor ? "longestPath" : "points");
      return { state };
    }
    case "playPlenty": {
      if (state.phase !== "main" || state.playedCard) return { state: prev, error: "Cannot play that." };
      if (playable(me, "plenty") <= 0) return { state: prev, error: me.hidden.plenty > 0 ? BOUGHT_THIS_TURN : "No plenty fortune." };
      if (!Array.isArray(action.resources) || action.resources.length !== 2 || !action.resources.every(validRes)) {
        return { state: prev, error: "Choose two resources." };
      }
      // The bank must pay every card named (#360); the HUD greys out what it lacks, this is the backstop.
      for (const r of action.resources) {
        const named = action.resources.filter((x) => x === r).length;
        if (state.bank[r] < named) return { state: prev, error: state.bank[r] === 0 ? `The bank has no ${RESOURCE_LABEL[r].toLowerCase()}.` : `The bank has only ${state.bank[r]} ${RESOURCE_LABEL[r].toLowerCase()}.` };
      }
      me.hidden.plenty -= 1;
      state.playedCard = true;
      for (const r of action.resources) give(state, me, r, 1);
      log(state, `${me.name} calls a year of plenty.`);
      return { state };
    }
    case "playMonopoly": {
      if (state.phase !== "main" || state.playedCard) return { state: prev, error: "Cannot play that." };
      if (playable(me, "monopoly") <= 0) return { state: prev, error: me.hidden.monopoly > 0 ? BOUGHT_THIS_TURN : "No monopoly." };
      if (!validRes(action.resource)) return { state: prev, error: "Choose a resource." };
      me.hidden.monopoly -= 1;
      state.playedCard = true;
      let taken = 0;
      for (const p of state.players) {
        if (p.id === actor) continue;
        taken += p.resources[action.resource];
        p.resources[action.resource] = 0;
      }
      me.resources[action.resource] += taken;
      log(state, `${me.name} monopolizes ${RESOURCE_LABEL[action.resource].toLowerCase()} (${taken}).`);
      return { state };
    }
    case "bankTrade": {
      if (state.phase !== "main") return { state: prev, error: "Cannot trade now." };
      if (!validRes(action.give) || !validRes(action.want)) return { state: prev, error: "Choose resources." };
      if (action.give === action.want) return { state: prev, error: "Trade for a different resource." };
      // Practice and hotseat never reach the host's count check (#1967).
      const count = action.count;
      if (count !== undefined && !(Number.isInteger(count) && count > 0)) return { state: prev, error: "Bad trade." };
      const n = count ?? 1, rate = harborRate(state, actor, action.give) * n;
      if (me.resources[action.give] < rate) return { state: prev, error: `Need ${rate} ${RESOURCE_LABEL[action.give].toLowerCase()}.` };
      if (state.bank[action.want] < n) return { state: prev, error: "Bank is empty." };
      me.resources[action.give] -= rate;
      state.bank[action.give] += rate;
      give(state, me, action.want, n);
      tally(state, me).bankTrades += n;
      return { state };
    }
    case "offerTrade": {
      if (state.phase !== "main") return { state: prev, error: "Cannot trade now." };
      if (action.to === actor) return { state: prev, error: "Cannot trade with yourself." };
      if (!validBag(action.give) || !validBag(action.want)) return { state: prev, error: "Bad trade." };
      const target = player(state, action.to);
      if (!target) return { state: prev, error: "Unknown player." };
      for (const r of RESOURCES) {
        if ((action.give[r] ?? 0) > me.resources[r]) return { state: prev, error: "You lack those goods." };
      }
      if (RESOURCES.every((r) => !action.give[r] && !action.want[r])) return { state: prev, error: "Offer something." };
      state.trade = { from: actor, to: action.to, give: action.give, want: action.want };
      log(state, `${me.name} offers a trade to ${target.name}.`);
      return { state };
    }
    case "respondTrade": {
      const t = state.trade;
      if (!t || t.to !== actor) return { state: prev, error: "No offer for you." };
      if (!action.accept) {
        log(state, `${me.name} declines.`);
        state.trade = null;
        return { state };
      }
      const from = player(state, t.from);
      if (!from) return { state: prev, error: "Gone." };
      for (const r of RESOURCES) {
        if ((t.give[r] ?? 0) > from.resources[r]) return { state: prev, error: "Offer stale." };
        if ((t.want[r] ?? 0) > me.resources[r]) return { state: prev, error: "You lack those goods." };
      }
      for (const r of RESOURCES) {
        const g = t.give[r] ?? 0;
        const w = t.want[r] ?? 0;
        from.resources[r] -= g;
        me.resources[r] += g;
        me.resources[r] -= w;
        from.resources[r] += w;
      }
      tally(state, from).tableTrades += 1;
      tally(state, me).tableTrades += 1;
      log(state, `${me.name} accepts ${from.name}'s trade.`);
      state.trade = null;
      return { state };
    }
    case "endTurn": {
      if (state.phase !== "main") return { state: prev, error: "Finish your turn first." };
      state.trade = null;
      state.playedCard = false;
      me.boughtThisTurn = { knight: 0, road: 0, plenty: 0, monopoly: 0, vp: 0 };
      // The next player rolls fresh; stale dice would show on their roll phase (#188).
      state.dice = null;
      const idx = state.players.findIndex((p) => p.id === actor);
      const next = state.players[(idx + 1) % state.players.length]!;
      state.current = next.id;
      state.phase = "roll";
      if (idx === state.players.length - 1) state.turn += 1;
      log(state, `${next.name}'s turn.`);
      // Points can arrive on someone else's turn (an award handed over by a cut); they win as this turn starts.
      checkWin(state, next.id, "turnStart");
      return { state };
    }
    default:
      return { state: prev, error: "Unknown action." };
  }
}

const BOUGHT_THIS_TURN = "A fortune cannot be played the turn it is bought.";

// Fortunes of this kind held since before this turn (README: a fortune bought this turn cannot be played this turn).
export function playable(p: PlayerState, k: DevKind) {
  return p.hidden[k] - p.boughtThisTurn[k];
}

export function hiddenCount(p: PlayerState) {
  return (Object.keys(p.hidden) as DevKind[]).reduce((n, k) => n + p.hidden[k], 0);
}
