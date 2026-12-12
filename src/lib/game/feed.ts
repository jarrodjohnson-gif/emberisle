// #725, leaf 1: the host's public bot event feed. docs/design/bot-event-feed.md, sections 1 and 4.
// The host keeps one bounded list of public events per game, in memory only, and each `state` to a socket with the `feed`
// capability carries the events since that socket's last `state`. This module is pure: it never touches a socket, a save
// or the game. An event carries only what the public log already shows: no hand, deck, fortune identity or stolen good.
// Leaf 3 adds any actor's committed theft as the #1924 robbery record (docs/design/rat-robbery.md), unchanged.
import { captureRobbery, type PublicRobbery } from "./robbery";
import { RESOURCES, type Action, type GameState, type Resource } from "./types";

// One list of 64 events per room (section 1, "The bound", A). The largest slice measured needs at most 54.
export const FEED_MAX = 64;

type Bag = Partial<Record<Resource, number>>;
type Base = { seq: number; actorId: string };

export type BotEvent =
  | (Base & { kind: "path"; edgeId: string })
  | (Base & { kind: "outpost" | "stronghold"; vertexId: string })
  | (Base & { kind: "fortune" })
  | (Base & { kind: "pathFortune"; edgeIds: string[] })
  | (Base & { kind: "wayfarer"; hexId: string; victimId: string | null })
  | (Base & { kind: "wayfarerFortune"; hexId: string | null; victimId: string | null })
  | (Base & { kind: "plenty"; gains: Bag })
  | (Base & { kind: "monopoly"; resource: Resource; count: number })
  | (Base & { kind: "discard"; count: number })
  | (Base & { kind: "bankTrade"; give: Resource; want: Resource; rate: number })
  | (Base & { kind: "ask"; tradeId: string; give: Bag; want: Bag });

export type FeedEvent = BotEvent | PublicRobbery;

// The exact keys each kind may carry (section 4). Nothing else is allowed.
export const EVENT_KEYS: Record<FeedEvent["kind"], readonly string[]> = {
  path: ["kind", "seq", "actorId", "edgeId"],
  outpost: ["kind", "seq", "actorId", "vertexId"],
  stronghold: ["kind", "seq", "actorId", "vertexId"],
  fortune: ["kind", "seq", "actorId"],
  pathFortune: ["kind", "seq", "actorId", "edgeIds"],
  wayfarer: ["kind", "seq", "actorId", "hexId", "victimId"],
  wayfarerFortune: ["kind", "seq", "actorId", "hexId", "victimId"],
  plenty: ["kind", "seq", "actorId", "gains"],
  monopoly: ["kind", "seq", "actorId", "resource", "count"],
  discard: ["kind", "seq", "actorId", "count"],
  bankTrade: ["kind", "seq", "actorId", "give", "want", "rate"],
  ask: ["kind", "seq", "actorId", "tradeId", "give", "want"],
  robbery: ["kind", "gameId", "seq", "actorId", "victimId", "hexId", "quantity"],
};

export interface FeedEnvelope {
  // Opaque; new for every game and every host process.
  gameId: string;
  // This socket's previous state seq; null on its first state of this game.
  fromSeq: number | null;
  // The attached state's game.seq.
  toSeq: number;
  // True when every event recorded since this socket's last state is in `events`.
  complete: boolean;
  // Host order; empty when complete is false or fromSeq is null.
  events: FeedEvent[];
}

// The room's list. `n` numbers each recorded event and never goes on the wire; `floor` is the newest dropped number.
export interface Feed {
  gameId: string;
  n: number;
  floor: number;
  events: { n: number; event: FeedEvent }[];
}

// What one socket was last sent: the game, the state seq and the feed number.
export interface FeedMark {
  game: string;
  seq: number;
  n: number;
}

export function createFeed(gameId: string): Feed {
  return { gameId, n: 0, floor: 0, events: [] };
}

export function record(feed: Feed, event: FeedEvent): void {
  feed.events.push({ n: ++feed.n, event });
  while (feed.events.length > FEED_MAX) feed.floor = feed.events.shift()!.n;
}

const total = (state: GameState, id: string) => {
  const p = state.players.find((x) => x.id === id);
  return p ? RESOURCES.reduce((n, r) => n + p.resources[r], 0) : 0;
};
const delta = (before: GameState, after: GameState, id: string, r: Resource) =>
  (after.players.find((p) => p.id === id)?.resources[r] ?? 0) - (before.players.find((p) => p.id === id)?.resources[r] ?? 0);

// The public event for one committed bot action, or null for one with no line of its own (a roll, an end of turn, a
// roll-off die, a trade reply). Every field comes from the committed result; the action only names which rule ran.
export function botEvent(before: GameState, after: GameState, action: Action, actorId: string): BotEvent | null {
  if (after.seq <= before.seq) return null;
  const base = { seq: after.seq, actorId };
  const newPaths = () =>
    after.edges.filter((e) => e.path === actorId && before.edges.find((b) => b.id === e.id)?.path !== actorId).map((e) => e.id);
  const newBuilding = (kind: "outpost" | "stronghold") =>
    after.vertices.find((v) => v.building?.playerId === actorId && v.building.kind === kind && before.vertices.find((b) => b.id === v.id)?.building?.kind !== kind)?.id;
  // Whoever lost a good, which can differ from the request. Which good stays private.
  const victim = () => after.players.find((p) => p.id !== actorId && total(after, p.id) < total(before, p.id))?.id ?? null;
  switch (action.type) {
    case "setupRoad":
    case "buildPath": {
      const [edgeId] = newPaths();
      return edgeId ? { ...base, kind: "path", edgeId } : null;
    }
    case "setupSettle":
    case "buildOutpost":
    case "buildStronghold": {
      const kind = action.type === "buildStronghold" ? "stronghold" : "outpost";
      const vertexId = newBuilding(kind);
      return vertexId ? { ...base, kind, vertexId } : null;
    }
    case "buyCard":
      return { ...base, kind: "fortune" };
    case "playRoad":
      return { ...base, kind: "pathFortune", edgeIds: newPaths() };
    case "moveRobber":
      return { ...base, kind: "wayfarer", hexId: after.robberHex, victimId: victim() };
    case "playKnight": {
      // Wayfarer off: the fortune only musters, nothing moves.
      const moved = after.robberHex !== before.robberHex;
      return { ...base, kind: "wayfarerFortune", hexId: moved ? after.robberHex : null, victimId: moved ? victim() : null };
    }
    case "playPlenty": {
      const gains: Bag = {};
      for (const r of RESOURCES) {
        const d = delta(before, after, actorId, r);
        if (d > 0) gains[r] = d;
      }
      return { ...base, kind: "plenty", gains };
    }
    case "playMonopoly":
      return { ...base, kind: "monopoly", resource: action.resource, count: Math.max(0, delta(before, after, actorId, action.resource)) };
    case "discard": {
      const count = total(before, actorId) - total(after, actorId);
      return count > 0 ? { ...base, kind: "discard", count } : null;
    }
    case "bankTrade": {
      const gave = -delta(before, after, actorId, action.give);
      const got = delta(before, after, actorId, action.want);
      return gave > 0 && got > 0 ? { ...base, kind: "bankTrade", give: action.give, want: action.want, rate: gave / got } : null;
    }
    default:
      return null;
  }
}

// The one helper at every bot commit site (section 1, host rule 4).
export function recordCommit(feed: Feed, before: GameState, after: GameState, action: Action, actorId: string): void {
  const event = botEvent(before, after, action, actorId);
  if (event) record(feed, event);
}

// Any actor's committed theft, a person's, a timed-out person's or a bot's (leaf 3): the PublicRobbery record under the
// feed's own gameId, so it matches its envelope. Called after every successful action, never for a rejected one; a move
// with no theft makes no record. A bot's theft comes after that move's own event, with the same seq.
export function recordRobbery(feed: Feed, before: GameState, after: GameState, action: Action, actorId: string): void {
  const robbery = captureRobbery(feed.gameId, before, after, actorId, action);
  if (robbery) record(feed, robbery);
}

// A bot's table ask makes no commit: its seq is the game's seq when it opens.
export function recordAsk(feed: Feed, seq: number, actorId: string, tradeId: string, give: Bag, want: Bag): void {
  record(feed, { kind: "ask", seq, actorId, tradeId, give: { ...give }, want: { ...want } });
}

// The envelope for one socket's next state (section 1, host rule 8).
export function envelope(feed: Feed, mark: FeedMark | null | undefined, toSeq: number): FeedEnvelope {
  const out = { gameId: feed.gameId, toSeq };
  if (!mark || mark.game !== feed.gameId) return { ...out, fromSeq: null, complete: false, events: [] };
  if (mark.n < feed.floor) return { ...out, fromSeq: mark.seq, complete: false, events: [] };
  return { ...out, fromSeq: mark.seq, complete: true, events: feed.events.filter((e) => e.n > mark.n).map((e) => e.event) };
}

// The socket's mark once that state is sent.
export function markAfter(feed: Feed, toSeq: number): FeedMark {
  return { game: feed.gameId, seq: toSeq, n: feed.n };
}
