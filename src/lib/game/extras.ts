// The table extras: five switches, all off by default (docs/design/extras.md). This file holds every rule they add. It
// registers `turnRules.extras`, as expanded.ts does for paired turns, so a normal game never loads it.
import { chooseBotAction } from "@/lib/game/ai";
import type { GameOptions } from "@/lib/game/board";
import { createAnyGame as deal } from "@/lib/game/expanded";
import { cards, teamOf, turnRules, victoryTarget } from "@/lib/game/rules";
import { RESOURCE_LABEL, RESOURCES, type Action, type Extra, type GameState, type HexCell, type PlayerState, type Resource } from "@/lib/game/types";

export const EXTRAS: readonly Extra[] = ["flag", "rivals", "bottle", "volcano", "teams"];
// The volcano erupts on this many sevens, and its ash lies for this many rolls.
export const HEAT = 5;
export const ASH = 4;
// A bottle washes up after this many rolls in a row that pay a player nothing. A seven neither counts nor starts again.
export const DRY = 5;

// A pair's win line for each table target. Set from bot games: about as many rolls as a normal game (docs/design/extras.md).
export const TEAM_TARGET = { 7: 12, 10: 17 } as const;

// Client input is untrusted: only known names, each once, in this file's order.
export function readExtras(value: unknown): Extra[] {
  return Array.isArray(value) ? EXTRAS.filter((x) => value.includes(x)) : [];
}

const log = (s: GameState, line: string) => {
  s.log = [...s.log.slice(-199), line];
};
const seat = (s: GameState, id: string) => s.players.find((p) => p.id === id);
const partner = (s: GameState, pid: string) => teamOf(s, pid).find((id) => id !== pid);
const word = (r: Resource) => RESOURCE_LABEL[r].toLowerCase();

// The page's deal at a table with extras: three to six seats, as expanded.ts deals them, with the extras turned on.
export const createAnyGame = (o: GameOptions, ...more: [Extra[], (GameState | null)?, string[]?]) => addExtras(deal(o), ...more);

// Turns `on` extras on in a game just dealt. A rematch gives the game it follows, `old`, and `was`: each new player's id in
// that game, in the new players' order (left out, the seats keep their ids). Nothing on: the game as it was.
export function addExtras(s: GameState, on: Extra[], old?: GameState | null, was: (string | undefined)[] = old?.players.map((p) => p.id).sort() ?? []): GameState {
  if (!on.length) return s;
  s.extras = { on };
  const ids = s.players.map((p) => p.id);
  const now = (id?: string | null) => (id ? ids[was.indexOf(id)] : undefined);
  const champion = now(old?.winner);
  if (on.includes("flag") && champion) {
    s.extras.champion = champion;
    log(s, `${seat(s, champion)!.name} won last time and flies the gold flag.`);
  }
  if (on.includes("volcano")) {
    s.extras.heat = 0;
    s.hexes.find((h) => h.terrain === "waste")!.volcano = true;
  }
  if (on.includes("bottle")) {
    s.extras.dry = {};
    s.extras.bottles = {};
  }
  // Seats 1 and 3 play seats 2 and 4, and a rematch keeps its pairs. Any other number of players plays without teams.
  if (on.includes("teams") && ids.length === 4) {
    const mate = now(old && was[0] ? partner(old, was[0]) : null) ?? ids[2]!;
    s.extras.teams = [[ids[0]!, mate], ids.slice(1).filter((id) => id !== mate)];
    s.extras.target = TEAM_TARGET[victoryTarget(s)];
  }
  return s;
}

const near = (a: HexCell, b: HexCell) => Math.hypot(a.q - b.q, a.r - b.r, a.q + a.r - b.q - b.r) < 2;

// Lands may be shared with the state before this one (#3125), so a changed land is a new object and the old one stays as it was.
function turnLand(s: GameState, hit: (h: HexCell) => unknown, to?: "ash" | "rich") {
  s.hexes = s.hexes.map((h) => {
    if (!hit(h)) return h;
    const { ash, rich, ...land } = h;
    return to ? { ...land, [to]: true } : land;
  });
}

function volcano(s: GameState, sum: number) {
  const x = s.extras!;
  turnLand(s, (h) => h.rich && h.pip === sum);
  if (x.ash) {
    x.ash -= 1;
    if (!x.ash) {
      turnLand(s, (h) => h.ash, "rich");
      log(s, "The ash clears. The soil it leaves pays one more next time.");
    }
  }
  if (sum !== 7) return;
  x.heat = (x.heat ?? 0) + 1;
  if (x.heat < HEAT) return log(s, `The volcano rumbles: ${x.heat} of ${HEAT}.`);
  x.heat = 0;
  x.ash = ASH;
  const top = s.hexes.find((h) => h.volcano)!;
  turnLand(s, (h) => h.terrain !== "waste" && near(h, top), "ash");
  log(s, `The volcano erupts! The lands around it pay nothing for ${ASH} rolls.`);
}

function wash(s: GameState, sum: number) {
  if (sum === 7) return;
  const { dry, bottles } = s.extras! as Required<NonNullable<GameState["extras"]>>;
  for (const p of s.players) {
    dry[p.id] = s.lastProduction?.some((g) => g.player === p.id) ? 0 : (dry[p.id] ?? 0) + 1;
    if (dry[p.id]! < DRY) continue;
    dry[p.id] = 0;
    log(s, `A bottle washes up for ${p.name}.`);
    bottles[p.id] = (bottles[p.id] ?? 0) + 1;
    // A bot opens its bottle at once and takes the good it holds least of.
    const least = RESOURCES.filter((r) => s.bank[r] > 0).sort((a, b) => p.resources[a] - p.resources[b])[0];
    if (p.kind === "bot" && least) uncork(s, p, least);
  }
}

function uncork(s: GameState, p: PlayerState, r: Resource) {
  s.extras!.bottles![p.id]! -= 1;
  s.bank[r] -= 1;
  p.resources[r] += 1;
  log(s, `${p.name} gains 1 ${word(r)} — message in a bottle.`);
}

// The roll-off decides who starts; the pairs then take turns alternately, so partners sit across from each other.
function sitAcross(s: GameState) {
  const [first, ...rest] = s.players;
  const mate = rest.find((p) => p.id === partner(s, first!.id))!;
  const [second, last] = rest.filter((p) => p !== mate);
  s.players = [first!, second!, mate, last!];
  s.log = s.log.map((l) => (l.startsWith(`${first!.name} places first`) ? `${first!.name} places first, then ${second!.name}, ${mate.name}, and ${last!.name}.` : l));
}

type Step = (prev: GameState, actor: string, action: Action) => { state: GameState; error?: string };

export function extrasStep(prev: GameState, actor: string, action: Action, base: Step): ReturnType<Step> {
  if (action.type === "openBottle" || action.type === "passGoods") {
    const refuse = (error: string) => ({ state: prev, error });
    if (prev.phase === "over") return refuse("The game is over.");
    const r = action.resource;
    if (!RESOURCES.includes(r)) return refuse("Choose a resource.");
    const s = structuredClone(prev);
    const me = seat(s, actor);
    if (!me) return refuse("Unknown player.");
    s.seq += 1;
    if (action.type === "openBottle") {
      if (!s.extras!.bottles?.[actor]) return refuse("No bottle to open.");
      // The discard owed for a seven is counted from the hand, so the hand holds still until it is paid.
      if (s.phase === "discard") return refuse("Wait for the discards.");
      if (s.bank[r] < 1) return refuse(`The bank has no ${word(r)}.`);
      uncork(s, me, r);
      return { state: s };
    }
    const mate = seat(s, action.to);
    if (!mate || mate.id !== partner(s, actor)) return refuse("Pass goods only to your partner.");
    if (s.current !== actor || s.phase !== "main") return refuse("Pass goods on your turn, after the roll.");
    if (me.resources[r] < 1) return refuse("You lack those goods.");
    me.resources[r] -= 1;
    mate.resources[r] += 1;
    log(s, `${me.name} passes 1 ${word(r)} to ${mate.name}.`);
    return { state: s };
  }
  const result = base(prev, actor, action);
  if (result.error) return result;
  const s = result.state;
  if (s.extras!.teams && prev.phase === "rollOff" && s.phase === "setupSettle") sitAcross(s);
  if (action.type === "roll" && prev.phase === "roll" && s.dice) {
    const sum = s.dice[0] + s.dice[1];
    if (s.extras!.bottles) wash(s, sum);
    if (s.extras!.heat !== undefined) volcano(s, sum);
  }
  return result;
}

// A move `choose` makes for a seat. Where it moves the wayfarer, the hex and the player to steal from are picked as if the
// partner's buildings were the seat's own, so a pair is not blocked by its own side while another hex would do.
// The host also asks it for the move of a person who ran out of time.
export function forPair(s: GameState, pid: string, choose: typeof chooseBotAction): Action | null {
  const a = choose(s, pid);
  const to = partner(s, pid);
  if (!to || (a?.type !== "moveRobber" && a?.type !== "playKnight")) return a;
  const vertices = s.vertices.map((v) => (v.building?.playerId === to ? { ...v, building: { ...v.building, playerId: pid } } : v));
  const b = choose({ ...s, vertices }, pid);
  return b?.type === a.type ? b : a;
}

// The bots' move. A bot with a partner passes a good it has plenty of before it ends its turn, if the partner's hand is short.
export function extrasBotAction(s: GameState, pid: string): Action | null {
  const a = forPair(s, pid, chooseBotAction);
  const to = partner(s, pid);
  if (a?.type !== "endTurn" || !to) return a;
  const me = seat(s, pid)!;
  const mate = seat(s, to)!;
  const most = [...RESOURCES].sort((x, y) => me.resources[y] - me.resources[x])[0]!;
  return cards(me) > 5 && cards(mate) < 5 && me.resources[most] > 2 ? { type: "passGoods", to, resource: most } : a;
}

turnRules.extras = extrasStep;
turnRules.bot = extrasBotAction;
