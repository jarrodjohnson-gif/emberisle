export const RESOURCES = ["timber", "clay", "wool", "grain", "ore"] as const;
export type Resource = (typeof RESOURCES)[number];
export type Terrain = Resource | "waste";
export type HarborKind = Resource | "any";
export type DevKind = "knight" | "road" | "plenty" | "monopoly" | "vp";
export type Phase =
  | "rollOff"
  | "setupSettle"
  | "setupRoad"
  | "roll"
  | "discard"
  | "robber"
  | "main"
  | "over";

export type PlayerKind = "human" | "bot";

export const RESOURCE_LABEL: Record<Resource, string> = {
  timber: "Wood",
  clay: "Brick",
  wool: "Sheep",
  grain: "Wheat",
  ore: "Stone",
};

export const TERRAIN_LABEL: Record<Terrain, string> = {
  timber: "Forest",
  clay: "Hills",
  wool: "Pasture",
  grain: "Fields",
  ore: "Mountains",
  waste: "Wastes",
};

export const PLAYER_COLORS = ["#e23d2e", "#2d6ee8", "#f3ecd9", "#8a4fd3"] as const;
export const PLAYER_NAMES = ["Ember", "Tide", "Dune", "Pine"] as const;

export const COST = {
  path: { timber: 1, clay: 1 } as Partial<Record<Resource, number>>,
  outpost: { timber: 1, clay: 1, wool: 1, grain: 1 } as Partial<Record<Resource, number>>,
  stronghold: { grain: 3, ore: 2 } as Partial<Record<Resource, number>>,
  card: { wool: 1, grain: 1, ore: 1 } as Partial<Record<Resource, number>>,
};

// What a piece and each award is worth, and the win line; rules.ts scores with these and the Costs card shows them.
// SeatRail and WinScreen count `p.hidden.vp` raw (one per points fortune), so they stay right only while pointsFortune is 1.
export const POINTS = { outpost: 1, stronghold: 2, longestPath: 2, largestArmy: 2, pointsFortune: 1, win: 10 } as const;
export const LONGEST_PATH_MIN = 5;
export const LARGEST_ARMY_MIN = 3;

// #2120: fog of war (Option A, Neighbour veil) for an online table. Off is the default.
export type FogMode = "off" | "on";

// The table extras: five switches, each off unless the host turns it on (src/lib/game/extras.ts).
export type Extra = "flag" | "rivals" | "bottle" | "volcano" | "teams";
// What the extras that are on keep in the game. All of it is public.
export interface Extras {
  on: Extra[];
  // flag: the last game's winner at this table, who flies the gold flag.
  champion?: string;
  // volcano: sevens since the last eruption, and rolls until the ash clears.
  heat?: number;
  ash?: number;
  // bottle: rolls in a row that paid each player nothing, and the bottles each has not opened yet.
  dry?: Record<string, number>;
  bottles?: Record<string, number>;
  // teams: two pairs of player ids, and the points a pair needs.
  teams?: string[][];
  target?: number;
}

export interface HexCell {
  id: string;
  q: number;
  r: number;
  terrain: Terrain;
  pip: number | null;
  blocked: boolean;
  // #2120: online at a fog table, a hex this seat has not revealed. The host sends no terrain or pip for it.
  veiled?: true;
  // The volcano extra: the waste that erupts, a land under ash (it pays nothing) and a land with rich soil (it pays one more).
  volcano?: true;
  ash?: true;
  rich?: true;
}

export interface Vertex {
  id: string;
  x: number;
  z: number;
  hexes: string[];
  building: { playerId: string; kind: "outpost" | "stronghold" } | null;
  harbor: HarborKind | null;
}

export interface Edge {
  id: string;
  va: string;
  vb: string;
  path: string | null;
}

export interface PlayerState {
  id: string;
  name: string;
  color: string;
  kind: PlayerKind;
  // Online, the host sends other players' `resources` as `goods` (the card count) and their
  // `hidden` fortunes as `fortunes` (the count); only your own hand arrives in full.
  resources: Record<Resource, number>;
  goods?: number;
  fortunes?: number;
  hidden: Record<DevKind, number>;
  // Fortunes drawn during this player's current turn; they cannot be played until a later turn.
  boughtThisTurn: Record<DevKind, number>;
  knightsPlayed: number;
  // Goods this seat lost to successful wayfarer steals (#550); absent reads as 0. Online the host keeps it out of every
  // view until the game is won, then sends it to every seat and watcher with the rest of the final state (server/host.mjs).
  goodsLost?: number;
  // #1452: what the results screen's awards count, kept like goodsLost: hidden from every view until the win.
  tally?: Tally;
  pathsLeft: number;
  outpostsLeft: number;
  strongholdsLeft: number;
  // #1608: the seat's number, 1 to 6, on five and six seat tables only (docs/design/six-players.md, "Colours and non-colour
  // identification"). It never changes in a game. A five or six seat rematch must copy it to the new player (owed to piece 8). Classic games leave it out, so a
  // classic seat shows no number.
  seat?: number;
}

// #1452: goods gathered from rolls per good, goods thrown away on 7s, goods stolen with the wayfarer, accepted table trades
// (as asker or answerer) and bank or dock trades. Absent in an old save; every count then reads 0.
export interface Tally {
  earned: Record<Resource, number>;
  discarded: number;
  stole: number;
  tableTrades: number;
  bankTrades: number;
}

export interface TradeOffer {
  from: string;
  to: string;
  give: Partial<Record<Resource, number>>;
  want: Partial<Record<Resource, number>>;
}

export type WayfarerMode = "on" | "off";
export type VictoryTarget = 7 | 10;
// How the number tokens are laid (#1141, #1156): the official letter spiral (the default) or a random deal.
export type NumberTokens = "official" | "random";
export type WinTrigger = "outpost" | "stronghold" | "longestPath" | "largestArmy" | "pointFortune" | "turnStart" | "points";

// The five and six seat island (#1604, src/lib/game/expanded.ts). Versioned so a later format can be told apart.
export interface ExpandedVariant {
  kind: "expanded";
  version: 1;
  // The official letter spiral's starting corner hex and direction; absent for the random token layout.
  spiral?: { start: string; direction: 1 | -1 };
  // Both wastes, which the token spiral skips. The wayfarer starts on the first when it is enabled.
  wastes: string[];
  // The turn rule, fixed before setup (#1605): the official paired turns. Versioned so a later rule can be told apart.
  turns: { rule: "paired"; version: 1 };
}

export interface GameState {
  // Legacy saves use classic On. Fixed when the table is created.
  wayfarerMode?: WayfarerMode;
  seed: number;
  rng: number;
  seq: number;
  hexes: HexCell[];
  vertices: Vertex[];
  edges: Edge[];
  robberHex: string;
  players: PlayerState[];
  current: string;
  phase: Phase;
  turn: number;
  dice: [number, number] | null;
  // Pre-setup roll-off (docs/design/first-player.md): the die on each seat, and who still rolls this round.
  // `first` is a rematch's last winner (#266): it places first without rolling, and the rest roll off behind it.
  rollOff: { rolls: Record<string, number>; pending: string[]; first?: string; tied?: string[]; settled?: string[] } | null;
  setupIndex: number;
  lastSetupVertex: string | null;
  longestRoad: string | null;
  largestArmy: string | null;
  winner: string | null;
  // Optional for existing saves; absent means the standard ten-point game.
  victoryTarget?: VictoryTarget;
  // Written only when the game ends, then persisted with the final state.
  winReason?: { trigger: WinTrigger; points: number; target: number };
  bank: Record<Resource, number>;
  deck: DevKind[];
  // Online the host hides the deck order and sends only its size (server/host.mjs).
  deckLeft?: number;
  // Absent with every extra off, so a normal game is unchanged.
  extras?: Extras;
  trade: TradeOffer | null;
  log: string[];
  discardNeeded: Record<string, number>;
  playedCard: boolean;
  // Dice rolls so far (not the roll-off) and what the latest one paid, per hex; a missing field in an old save reads as none.
  rolls?: number;
  // #1453: how often each sum 2 to 12 came up (not the roll-off), started at a game's first roll; absent in an older game.
  // Public, like every roll in the log; only the results screen draws it.
  rollSums?: number[];
  lastProduction?: { hex: string; player: string; res: Resource; n: number; vertex?: string }[];
  hostId: string;
  // Absent means the classic island, as in every game saved before #1604; never inferred from the seat count.
  variant?: ExpandedVariant;
  // Paired turns only (#1605, src/lib/game/expanded.ts); classic games never have them. Set when setup ends. `current`
  // is still the seat that may act now; `primary` is the seat whose dice this paired turn is, and `role` says whether
  // `current` is that primary or its partner. `activation` counts actor activations from 1, the first primary's.
  primary?: string;
  role?: "primary" | "partner";
  activation?: number;
}

export type Action =
  | { type: "setupSettle"; vertexId: string }
  | { type: "setupRoad"; edgeId: string }
  | { type: "roll" }
  | { type: "discard"; resources: Partial<Record<Resource, number>> }
  | { type: "moveRobber"; hexId: string; stealFrom: string | null }
  | { type: "buildPath"; edgeId: string }
  | { type: "buildOutpost"; vertexId: string }
  | { type: "buildStronghold"; vertexId: string }
  | { type: "buyCard" }
  | { type: "playKnight"; hexId: string; stealFrom: string | null }
  | { type: "playRoad"; edgeIds: string[] }
  | { type: "playPlenty"; resources: Resource[] }
  | { type: "playMonopoly"; resource: Resource }
  | { type: "bankTrade"; give: Resource; want: Resource; count?: number }
  | { type: "offerTrade"; to: string; give: Partial<Record<Resource, number>>; want: Partial<Record<Resource, number>> }
  | { type: "respondTrade"; accept: boolean }
  | { type: "openBottle"; resource: Resource }
  | { type: "passGoods"; to: string; resource: Resource }
  | { type: "endTurn" };

export type BuildMode = "none" | "path" | "outpost" | "stronghold" | "robber" | "knight" | "roadCard";
