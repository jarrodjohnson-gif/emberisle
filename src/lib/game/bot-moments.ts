// #720 (#608): bot moments, the presentation-only events behind a CPU seat's centre line. docs/design/bot-action-moments.md,
// "Capture and public projection". This module only describes what a bot did. It keeps no raw action or full state, never
// dispatches, and never touches GameState, saves or messages. Showing and sounding the events is #721 to #723.
//
// Three sources:
// - practice-action: practice's own commit, with the action, the actor and the `automated` flag from store.ts. Exact.
// - host-event: the host's bot event feed on a `state` (#725, docs/design/bot-event-feed.md). Exact and in host order.
// - online-observation: two host pushes compared, when no feed vouches for them (an old host, a gap). The host sends
//   settled views, so a batch of changes is never given an order (npm run bot-action-order-prove). Only changes with one
//   clear bot owner count.
import { EVENT_KEYS, FEED_MAX, type BotEvent, type FeedEnvelope, type FeedEvent } from "./feed";
import type { CommitNote } from "./store";
import { RESOURCES, RESOURCE_LABEL, type Action, type GameState, type PlayerState, type Resource } from "./types";

export type BotMomentKind =
  | "path"
  | "outpost"
  | "stronghold"
  | "wayfarer"
  | "fortune"
  | "pathFortune"
  | "wayfarerFortune"
  | "plenty"
  | "monopoly"
  | "discard"
  | "bankTrade"
  | "ask"
  | "changes";

export interface BotMoment {
  // `${epoch}-${n}`: unique in this tab, never sent anywhere.
  id: string;
  epoch: number;
  actor: string;
  // When it was captured, on the monotonic clock.
  at: number;
  source: "practice-action" | "online-observation" | "host-event";
  kind: BotMomentKind;
  // The public line, in the game's own words.
  text: string;
  // Stable edge, vertex or hex ids for a decorative cue (#722); empty when there is nothing to point at.
  targets: string[];
  // False for an online summary: the changes in it happened in some order the client cannot know.
  ordered: boolean;
  // Public counts only: paths placed, goods discarded, goods taken, changes summed. Never what kind.
  count?: number;
  // A table ask's real trade id.
  tradeId?: string;
}

type Draft = Omit<BotMoment, "id" | "epoch" | "at">;
type Bag = Partial<Record<Resource, number>>;

const seatName = (p: PlayerState | undefined, id: string) => p?.name.replace(/ \(bot\)$/i, "") ?? id;
const goods = (bag: Bag) =>
  RESOURCES.filter((r) => (bag[r] ?? 0) > 0)
    .map((r) => `${bag[r]} ${RESOURCE_LABEL[r]}`)
    .join(" and ");
const total = (p: PlayerState | undefined) => (p ? RESOURCES.reduce((n, r) => n + p.resources[r], 0) : 0);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
function hexPlace(state: GameState, hexId: string) {
  const pip = state.hexes.find((h) => h.id === hexId)?.pip;
  return pip ? `the ${pip}` : "the wastes";
}
const newPaths = (before: GameState, after: GameState, owner: string) =>
  after.edges.filter((e) => e.path === owner && before.edges.find((b) => b.id === e.id)?.path !== owner).map((e) => e.id);

// The public line for one public event, in the same words in practice and online (docs/design/bot-event-feed.md, section 3,
// "Words and source"). Names and the wayfarer's number come from `state`, the board after the event.
function eventLine(e: BotEvent, state: GameState, source: BotMoment["source"]): Draft {
  const name = seatName(state.players.find((p) => p.id === e.actorId), e.actorId);
  const line = (text: string, targets: string[] = [], count?: number): Draft => ({
    actor: e.actorId,
    source,
    kind: e.kind,
    text,
    targets,
    ordered: true,
    ...(count === undefined ? {} : { count }),
  });
  // The actual victim is whoever lost a good, which can differ from the request. Which good stays private.
  const to = (hexId: string, victimId: string | null) =>
    `to ${hexPlace(state, hexId)}${victimId ? ` and takes from ${seatName(state.players.find((p) => p.id === victimId), victimId)}` : ""}`;
  switch (e.kind) {
    case "path":
      return line(`${name} lays a path`, [e.edgeId]);
    case "outpost":
      return line(`${name} builds an outpost`, [e.vertexId]);
    case "stronghold":
      return line(`${name} raises a stronghold`, [e.vertexId]);
    case "fortune":
      // Which fortune came off the deck stays private.
      return line(`${name} buys a fortune`);
    case "pathFortune":
      // What committed, not what was asked: the fortune can place one path or two.
      return line(`${name} places ${plural(e.edgeIds.length, "path", "paths")}`, e.edgeIds, e.edgeIds.length);
    case "wayfarer":
      return line(`${name} moves the wayfarer ${to(e.hexId, e.victimId)}`, [e.hexId]);
    case "wayfarerFortune":
      // Wayfarer off: the fortune only musters, nothing moves.
      return e.hexId ? line(`${name} plays Wayfarer, moves it ${to(e.hexId, e.victimId)}`, [e.hexId]) : line(`${name} plays Wayfarer and musters`);
    case "plenty": {
      const n = RESOURCES.reduce((sum, r) => sum + (e.gains[r] ?? 0), 0);
      return line(`${name} plays Plenty and takes ${goods(e.gains)}`, [], n);
    }
    case "monopoly":
      return line(`${name} plays Monopoly and takes ${e.count} ${RESOURCE_LABEL[e.resource]}`, [], e.count);
    case "discard":
      // How many is public; which goods is not.
      return line(`${name} discards ${plural(e.count, "good", "goods")}`, [], e.count);
    case "bankTrade":
      return line(`${name} trades ${e.rate} ${RESOURCE_LABEL[e.give]} for 1 ${RESOURCE_LABEL[e.want]} ${e.rate < 4 ? "at a dock" : "with the bank"}`);
    case "ask":
      return { ...line(askText(name, e.give, e.want)), tradeId: e.tradeId };
  }
}
const askText = (name: string, give: Bag, want: Bag) => `${name} offers ${goods(give) || "nothing"} for ${goods(want) || "nothing"}`;

// The public line for one successful practice commit by `actor`, or null for an action with no bot line of its own: a roll
// and an end of turn keep their own moments, and a reply to a table offer belongs to that offer. A rejected or no-op action
// never commits (store.ts sends no note), and a commit that changed nothing is dropped here too. It is told as the event the
// host would record for the same commit (feed.ts), so practice and online read the same.
export function projectAction(before: GameState, after: GameState, action: Action, actor: string): Draft | null {
  if (after === before || after.seq <= before.seq) return null;
  const was = before.players.find((p) => p.id === actor);
  const me = after.players.find((p) => p.id === actor);
  const at = { seq: after.seq, actorId: actor };
  let e: BotEvent | null = null;
  switch (action.type) {
    case "setupRoad":
    case "buildPath":
      e = { ...at, kind: "path", edgeId: action.edgeId };
      break;
    case "setupSettle":
    case "buildOutpost":
      e = { ...at, kind: "outpost", vertexId: action.vertexId };
      break;
    case "buildStronghold":
      e = { ...at, kind: "stronghold", vertexId: action.vertexId };
      break;
    case "buyCard":
      e = { ...at, kind: "fortune" };
      break;
    case "playRoad":
      e = { ...at, kind: "pathFortune", edgeIds: newPaths(before, after, actor) };
      break;
    case "moveRobber":
    case "playKnight": {
      // Wayfarer off: the fortune only musters, nothing moves. Otherwise the victim is whoever lost a good.
      const hexId = action.type === "playKnight" && !action.hexId ? null : after.robberHex;
      const victimId = (hexId && after.players.find((p) => p.id !== actor && total(p) < total(before.players.find((b) => b.id === p.id)))?.id) || null;
      e = { ...at, kind: action.type === "playKnight" ? "wayfarerFortune" : "wayfarer", hexId: hexId!, victimId };
      break;
    }
    case "playPlenty":
    case "playMonopoly": {
      const gains: Bag = {};
      for (const r of RESOURCES) {
        const d = (me?.resources[r] ?? 0) - (was?.resources[r] ?? 0);
        if (d > 0) gains[r] = d;
      }
      e = action.type === "playPlenty" ? { ...at, kind: "plenty", gains } : { ...at, kind: "monopoly", resource: action.resource, count: gains[action.resource] ?? 0 };
      break;
    }
    case "discard": {
      const count = total(was) - total(me);
      if (count > 0) e = { ...at, kind: "discard", count };
      break;
    }
    case "bankTrade": {
      const rate = (was?.resources[action.give] ?? 0) - (me?.resources[action.give] ?? 0);
      if (rate > 0) e = { ...at, kind: "bankTrade", give: action.give, want: action.want, rate };
    }
  }
  return e && eventLine(e, after, "practice-action");
}

// What one bot seat visibly did between two online pushes of the same game. Each seat is judged alone: one change is told
// with its target, several are one unordered summary with no targets, and anything not plainly that seat's is left out.
// Only `kind: "bot"` seats count. A person's seat the host is playing for has no public sign, so it gets no line.
export function observeSnapshot(before: GameState, after: GameState): Draft[] {
  const out: Draft[] = [];
  for (const p of after.players) {
    if (p.kind !== "bot") continue;
    const was = before.players.find((b) => b.id === p.id);
    if (!was) continue;
    const name = seatName(p, p.id);
    const changes: { kind: BotMomentKind; text: string; target?: string }[] = [];
    for (const id of newPaths(before, after, p.id)) changes.push({ kind: "path", text: `${name} lays a path`, target: id });
    for (const v of after.vertices) {
      if (v.building?.playerId !== p.id) continue;
      const old = before.vertices.find((b) => b.id === v.id)?.building;
      if (old?.playerId === p.id && old.kind === v.building.kind) continue;
      if (v.building.kind === "outpost" && !old) changes.push({ kind: "outpost", text: `${name} builds an outpost`, target: v.id });
      else if (v.building.kind === "stronghold" && (!old || (old.playerId === p.id && old.kind === "outpost"))) {
        changes.push({ kind: "stronghold", text: `${name} raises a stronghold`, target: v.id });
      }
    }
    // A rise in the public fortune count is that many buys. A fall (a fortune played) is not counted: it can hide a buy.
    const bought = (p.fortunes ?? 0) - (was.fortunes ?? 0);
    for (let i = 0; i < bought; i++) changes.push({ kind: "fortune", text: `${name} buys a fortune` });
    // The wayfarer is the mover's only when that seat held the turn on both pushes.
    if (after.robberHex !== before.robberHex && before.current === p.id && after.current === p.id) {
      changes.push({ kind: "wayfarer", text: `${name} moves the wayfarer to ${hexPlace(after, after.robberHex)}`, target: after.robberHex });
    }
    if (changes.length === 1) {
      const c = changes[0]!; // length 1
      out.push({ actor: p.id, source: "online-observation", kind: c.kind, text: c.text, targets: c.target ? [c.target] : [], ordered: true });
    } else if (changes.length > 1) {
      out.push({
        actor: p.id,
        source: "online-observation",
        kind: "changes",
        // "Changes", not "moves": it counts what is visible, and must not read as the overflow line ("made 3 more moves").
        text: `${name} makes ${changes.length} changes`,
        targets: [],
        ordered: false,
        count: changes.length,
      });
    }
  }
  return out;
}

// The seen-set key of one envelope event. A bot's theft shares its seq with its wayfarer event, so a robbery has its own.
const keyOf = (e: FeedEvent) => (e.kind === "ask" ? `t${e.tradeId}` : e.kind === "robbery" ? `r${e.seq}` : `a${e.seq}`);

// An envelope's events when it continues the last one exactly and every event is well formed, otherwise null: the whole
// envelope then falls back to the summary (docs/design/bot-event-feed.md, section 3, steps 5 to 7). An event must have
// exactly its kind's keys (feed.ts), name only seats, edges, vertices and hexes on this board, and never step back in seq.
// A robbery record must carry the envelope's gameId and one card (#725, leaf 3).
function admit({ gameId, fromSeq, toSeq, complete, events }: FeedEnvelope, last: number, state: GameState): FeedEvent[] | null {
  const on = (list: { id: string }[]) => (id: unknown) => list.some((x) => x.id === id);
  const edge = on(state.edges);
  const player = on(state.players);
  const ids: Record<string, (v: never) => unknown> = {
    actorId: player,
    edgeId: edge,
    edgeIds: (v: string[]) => v.length && v.length < 3 && v.every(edge),
    vertexId: on(state.vertices),
    hexId: (v) => v === null || on(state.hexes)(v),
    victimId: (v) => v === null || player(v),
  };
  const keys = new Set<string>();
  let seq = fromSeq!;
  const fine = (e: FeedEvent) => {
    const allowed = EVENT_KEYS[e.kind] ?? [];
    const ask = e.kind === "ask";
    const key = keyOf(e);
    const ok =
      allowed.length === Object.keys(e).length &&
      allowed.every((k) => k in e && (ids[k]?.(e[k as keyof FeedEvent] as never) ?? true)) &&
      (e.kind !== "robbery" || (e.gameId === gameId && e.quantity === 1 && e.victimId !== null)) &&
      e.seq >= seq && e.seq <= toSeq && (ask || e.seq > fromSeq!) && !keys.has(key);
    keys.add(key);
    seq = e.seq;
    return ok;
  };
  return fromSeq === last && toSeq === state.seq && complete && events.length <= FEED_MAX && events.every(fine) ? events : null;
}

const SEEN_MAX = 64;
const clock = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

export interface BotMomentFeed {
  note: (note: CommitNote) => void;
  // A leave, a hide or a test: drop everything and wait for a new baseline.
  reset: () => void;
  readonly epoch: number;
}

// Turns store.ts's commit notes into bot moments. Every new deal, every welcome (a join, a reconnect) and every rematch
// starts a new epoch: ids, the seen keys and the baseline start over, and nothing from before is replayed. Within an
// epoch a commit, a push and a trade id each make at most one moment, and a push that is not newer than the last is ignored.
// A push with the host's feed (#725) plays each bot event in host order; one the feed cannot vouch for falls back to the
// summary. The feed keeps one game id, one watermark, one base state and the seen keys: never an event list.
// Epochs count up across feeds in this tab, so the board's cue layer (#722) never refuses a later feed's line (#723).
let epochs = 0;
export function createBotMomentFeed(emit: (moment: BotMoment) => void, now: () => number = clock): BotMomentFeed {
  let epoch = 0;
  let deal: number | null = null;
  let n = 0;
  let lastSeq = -Infinity;
  let base: GameState | null = null;
  // The feed's game id once this epoch has had an envelope; null before, or from a host without the feed.
  let game: string | null = null;
  const seen = new Set<string>();
  const fresh = () => {
    epoch = ++epochs;
    n = 0;
    lastSeq = -Infinity;
    base = null;
    game = null;
    seen.clear();
  };
  const once = (key: string) => {
    if (seen.has(key)) return false;
    seen.add(key);
    if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value as string);
    return true;
  };
  const push = (draft: Draft) => emit({ ...draft, id: `${epoch}-${++n}`, epoch, at: now() });
  return {
    get epoch() {
      return epoch;
    },
    reset: () => {
      fresh();
      deal = null;
    },
    note: (c) => {
      if (c.deal !== deal) {
        fresh();
        deal = c.deal;
      }
      if ("action" in c) {
        if (c.after.seq <= lastSeq) return;
        lastSeq = c.after.seq;
        base = c.after;
        if (!c.automated) return;
        const draft = projectAction(c.before, c.after, c.action, c.actor);
        if (draft && once(`a${c.after.seq}`)) push(draft);
        return;
      }
      if ("offer" in c) {
        const { tradeId, from, fromName, give, want } = c.offer;
        // Online the host does not say who is playing a seat: only a bot seat's ask is a bot's. Once this epoch has had an
        // envelope, the envelope's ask owns the line, so a resent offer after a rejoin announces nothing.
        const bot = c.automated ?? (!game && base?.players.find((p) => p.id === from)?.kind === "bot");
        if (!bot || !once(`t${tradeId}`)) return;
        push({
          actor: from,
          source: c.automated === null ? "online-observation" : "practice-action",
          kind: "ask",
          text: askText(fromName.replace(/ \(bot\)$/i, ""), give, want),
          targets: [],
          ordered: true,
          tradeId,
        });
        return;
      }
      const { before, after, first, feed } = c;
      // A welcome, a first push, a rematch, an older game, or the feed's own baseline (a new game id, or the socket's first
      // state of this game): a silent baseline in a new epoch.
      const rematch = before?.phase === "over" && after.phase !== "over";
      const restart = !!feed && (feed.gameId !== game || feed.fromSeq === null);
      // Without a feed an older seq is an older game; with one, the game id says so, and an older seq is only stale.
      const older = !feed && after.seq < lastSeq;
      if (first || !before || !base || rematch || restart || older) {
        if (base || rematch || older) fresh();
        base = after;
        lastSeq = after.seq;
        if (feed) game = feed.gameId;
        return;
      }
      // Stale, or the same push again with nothing new. A bot ask opens with no commit, so it can come at the same seq.
      if ((feed ? feed.toSeq : after.seq) < lastSeq || (after.seq === lastSeq && !feed?.events?.length)) return;
      const from = base;
      const events = feed && admit(feed, lastSeq, after);
      base = after;
      lastSeq = after.seq;
      if (events) {
        // A robbery record is for the rat, never a line (section 3, step 8).
        for (const e of events) if (e.kind !== "robbery" && once(keyOf(e))) push(eventLine(e, after, "host-event"));
        return;
      }
      if (!once(`s${after.seq}`)) return;
      for (const draft of observeSnapshot(from, after)) push(draft);
    },
  };
}

// Connects a feed to store.ts. Returns the undo, which leaves a newer listener in place.
export function listenBotMoments(emit: (moment: BotMoment) => void, tap: { on?: ((note: CommitNote) => void) | undefined; last?: Extract<CommitNote, { first: boolean }> }, now?: () => number) {
  const feed = createBotMomentFeed(emit, now);
  const on = feed.note;
  tap.on = on;
  // The state already on the board when this listener mounts is its baseline, so the next push's bot events play (#725).
  if (tap.last) on({ ...tap.last, first: true });
  return {
    feed,
    stop: () => {
      if (tap.on === on) tap.on = undefined;
    },
  };
}
