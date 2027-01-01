// The browser (or a Node proof) talking to server/host.mjs. Design: docs/design/online-client.md.
import type { Action, Extra, GameState, NumberTokens, Resource, VictoryTarget, WayfarerMode } from "@/lib/game/types";
import type { FeedEnvelope } from "@/lib/game/feed";
import { PROTO, TABLE_CAPS as CAPS, TABLE_EVENTS as ALLOWED_EVENTS } from "@/lib/net/proto";
import type { ProfileAttachment } from "@/lib/net/profiles";

export interface Seat {
  id: string;
  name: string;
  color: string;
  avatarId: string | null;
  ready: boolean;
  host: boolean;
  url: string | null;
  // The host marks a seat whose socket is gone (#195); it is held for the player to rejoin.
  away?: boolean;
  // A lobby bot the host seated (README: addBot). It is always ready and never away.
  bot?: boolean;
  player?: string | null;
  needs?: Resource[];
  // #1411: the player said they want another game. Only once a game is over; the next game clears it.
  again?: boolean;
  // #764: the public profile of a bound seat. A guest seat has no such field.
  profile?: { profileId: string; displayName: string };
}

// What a peek answers (G10): enough to dim taken swatches, no names or pictures.
type PeekSeat = Pick<Seat, "id" | "color" | "ready">;

export interface Legal {
  outpost: string[];
  path: string[];
  stronghold: string[];
  wayfarer: string[];
  steal: Record<string, string[]>;
  discard: number;
  actions: string[];
}

export interface Gain {
  player: string;
  name: string;
  resource: Resource;
  amount: number;
}

interface ActionStamp {
  turn: number;
  baseSeq: number;
  connection: string;
}

export interface ChatLine {
  id: number;
  seat: string;
  player: string | null;
  name: string;
  color: string;
  text: string;
  at: number;
  // A soundboard line (README: sound): the clip id; `text` is its chip.
  sound?: string;
}

export interface Reaction {
  seat: string;
  player: string | null;
  emote: string;
  to: string | null;
  at: number;
}

// An ask-the-table offer (README "Messages between client and host"). Bags are resource counts, empty when absent.
export type Bag = Partial<Record<Resource, number>>;

interface TurnExtensionState {
  target: string | null;
  key: string | null;
  used: boolean;
  vote: { id: string; target: string; until: number; voters: string[]; yes: string[]; no: string[] } | null;
  result: { id: string; target: string; outcome: "passed" | "failed" | "cancelled" } | null;
}

// Lobby tic-tac-toe (#1263, README "Messages between client and host"): seat ids, and nine cells of "x", "o" or ".".
interface TttGame {
  id: string;
  x: string;
  o: string;
  board: string;
  status: "invited" | "playing" | "won" | "draw";
  turn: string | null;
  winner: string | null;
  line: number[] | null;
}
// `game` is null once the game closes, with why and which seat closed it (null at Start).
export interface TttMsg {
  game: TttGame | null;
  reason?: "closed" | "declined" | "left" | "start";
  by?: string | null;
}

export type ConnectionHealth = { status: "Reachable" | "Reconnecting" | "Offline"; rtt: number | null };

export interface TableEvents {
  health(value: ConnectionHealth): void;
  // #1664: the host clock less this one as the hello went out, from the welcome that answers it. Never below the true skew,
  // above it only by the hello's trip to the host, and true however late a busy page reads the welcome.
  clock(skew: number): void;
  // A watcher's welcome (docs/design/spectator.md) has `spectator: true` and no `you`, `host` or `secret`. `proto` is the
  // host's wire protocol (G2): newer than PROTO means this page is out of date.
  // `holdMs`/`lobbyHoldMs`: how long the host holds this seat after a drop, in a game and in the lobby (G7).
  // `variant` is set only at an expanded table (#1611), five or six seats on the expanded island.
  // `serverNow` is the host's clock as it answered the hello.
  welcome(msg: { proto?: number; serverSha?: string; serverNow?: number; code: string; you?: string; host?: boolean; chat?: ChatLine[]; secret?: string; spectator?: true; holdMs?: number; lobbyHoldMs?: number; victoryTarget?: VictoryTarget; wayfarerMode?: WayfarerMode; numberTokens?: NumberTokens; variant?: "expanded"; fog?: "on"; extras?: Extra[] }): void;
  // `watching`: how many spectators the table has (#347). `choose`: the host is choosing how to rematch an expanded game
  // with fewer than five at the table, from these choices (#1611; only the host may pick).
  seats(msg: { code: string; seats: Seat[] | PeekSeat[]; watching?: number; victoryTarget?: VictoryTarget; wayfarerMode?: WayfarerMode; numberTokens?: NumberTokens; variant?: "expanded"; fog?: "on"; extras?: Extra[]; choose?: Rematch[] }): void;
  // `you` is null on a watcher's state. `turnDeadline` is the host's clock (epoch ms) for the seat `turnPlayer`;
  // `serverNow` is the host's clock as it sent this.
  state(msg: { you: string | null; game: GameState; legal: Legal; actionStamp?: ActionStamp; turnDeadline?: number | null; turnPlayer?: string | null; serverNow?: number | undefined; result?: unknown; outcome?: unknown; feed?: FeedEnvelope }): void;
  rolled(msg: { dice: [number, number]; sum: number; gains: Gain[]; short: Resource[] }): void;
  chat(line: ChatLine): void;
  react(r: Reaction): void;
  log(text: string): void;
  // `table`: the code of this player's own open table, when that is why the host refused a new one (#3333).
  error(message: string, request?: "need", table?: string): void;
  // The answer to closeTable: the table is gone.
  tableClosed(): void;
  tradeOffer(msg: { tradeId: string; from: string; give: Bag; want: Bag; seconds: number | null; counter?: true }): void;
  tradeCounter(msg: { tradeId: string; counterId: string; by: string; name: string; give: Bag; want: Bag }): void;
  tradeCounterClosed(msg: { tradeId: string; counterId: string; why: "no" | "back" | "gone" }): void;
  tradeDeclined(msg: { tradeId: string; by: string; name: string }): void;
  tradeClosed(msg: { tradeId: string; taker?: string }): void;
  // The socket dropped and the client is dialing again (attempt 1, 2, ...); `closed` follows only if it gives up.
  reconnecting(attempt: number): void;
  // `keepSeat`: the seat is still ours but open in another tab, so the saved secret stays. `why`: the host's words, when its
  // host closed the table (#3333).
  closed(keepSeat?: boolean, why?: string): void;
  // Open tables on this host (#833); never includes private codes. Seatless `list` replies only.
  openTables(tables: OpenTableEntry[]): void;
  ttt(msg: TttMsg): void;
  // #1350: the host's answers to profileCard, carrying the request's `id`.
  tableProfileCard(msg: ProfileCardReply): void;
  profileError(msg: ProfileCardReply): void;
}

// A card holds public fields only (server/profiles.mjs publicCard); a profileError has no card.
export interface ProfileCardReply {
  type: "tableProfileCard" | "profileError";
  id: number;
  card?: { profileId: string; displayName: string; catchphrase: string; versus?: { won: number; lost: number; streak: number } };
}

export interface Me {
  name: string;
  color?: string | undefined;
  avatarId?: string;
  profile?: ProfileAttachment | undefined;
}

// An open table entry from the server's openTables list (never includes private table codes).
export interface OpenTableEntry {
  code: string;
  name: string;
  seated: number;
  total: number;
  status: "lobby" | "playing" | "over";
}

// How the host rematches an expanded game with fewer than five at the table (#1611): fill with bots up to five, or the
// classic island with those present. "dismiss" closes the choice and changes nothing.
export type Rematch = "bots" | "classic";

export interface TableClient {
  open(me: Me, options?: { wayfarerMode?: WayfarerMode; numberTokens?: NumberTokens; visibility?: "open" | "private"; variant?: "expanded"; fog?: "on"; extras?: Extra[] }): void;
  join(code: string, me: Me): void;
  // Watch a started table, read-only: hello {code, watch:true} (docs/design/spectator.md). No seat, no secret, so no redial.
  watch(code: string): void;
  // Ask which seats a lobby holds before sitting down (docs/design/color-peek.md). Answered as `seats`.
  peek(code: string): void;
  // Ask for the open-table list on a seatless socket (#833). Answered as `openTables`.
  list(): void;
  // Sit back down in a held seat (#196): hello {code, secret} from an earlier welcome.
  rejoin(code: string, secret: string): void;
  // End the table whose host seat has this secret, for everyone at it (#3333). Answered as `tableClosed`, or an error.
  closeTable(code: string, secret: string): void;
  // Close the socket the way a lost network would (not on purpose), so the client dials again. For proofs.
  drop(): void;
  ready(value: boolean): void;
  start(): void;
  setVictoryTarget(value: VictoryTarget): void;
  // Lobby: change your own seat's name; the host cleans it and answers with `seats`.
  rename(name: string): void;
  // Lobby, host only: seat a practice bot, or take the bot at seat `id` out.
  addBot(): void;
  removeBot(id: string): void;
  // A rematch at the same table (#266). Host only, once the game is over; `choice` answers the host's rematch choice (#1611).
  again(choice?: Rematch | "dismiss"): void;
  // #1411: say "I'll play again" (or take it back) on the results screen. It never starts the next game.
  wantAgain(value: boolean): void;
  act(action: Action): boolean;
  // Ask-the-table trades are host-run (not rules Actions): offer `give` for `want` to every other seat, and answer one.
  ask(give: Bag, want: Bag): void;
  tradeCounter(tradeId: string, give: Bag, want: Bag): void;
  tradeCounterAnswer(tradeId: string, counterId: string, yes: boolean): void;
  tradeCounterCancel(tradeId: string, counterId: string): void;
  answer(tradeId: string, yes: boolean): void;
  need(kinds: Resource[]): void;
  cancel(tradeId: string): void;
  requestTurnExtension(target: string, key: string): boolean;
  answerTurnExtension(voteId: string, yes: boolean): boolean;
  getTurnExtension(): TurnExtensionState | null;
  subscribeTurnExtension(listener: () => void): () => void;
  say(text: string): void;
  sound(id: string): void;
  react(emote: string, to?: string): void;
  // Lobby tic-tac-toe: one of the five ttt messages, e.g. ttt("tttMove", { id, cell }).
  // #1350: it also sends the card read, ttt("tableProfileCard", { id, profileId }); the host answers with the same `id`.
  // The table chunk sits at its size ceiling, so the read shares this sender and adds no second one.
  // #1156: and the host's number tokens, ttt("setNumberTokens", { value }), which keeps the table chunk inside its ceiling.
  ttt(type: "tttInvite" | "tttAnswer" | "tttMove" | "tttAgain" | "tttClose" | "tableProfileCard" | "setNumberTokens", fields: Record<string, unknown>): void;
  // The browser says the network or the tab is back: if a backoff timer is pending, dial now. An open socket is probed at
  // once, and replaced if nothing comes back in 3 s (#3054).
  wake(): void;
  // Leave on purpose: the host frees a lobby seat at once. `leave: false` only closes, and the seat is held as a drop.
  close(leave?: boolean): void;
}

interface SocketLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
}

type SocketCtor = new (url: string) => SocketLike;

// A rules Action becomes the host intent from build bible section 10. Trades between players are host-run, so they are null here.
export function toIntent(action: Action): Record<string, unknown> | null {
  switch (action.type) {
    case "setupSettle":
    case "buildOutpost":
      return { type: "place", kind: "outpost", id: action.vertexId };
    case "setupRoad":
    case "buildPath":
      return { type: "place", kind: "path", id: action.edgeId };
    case "buildStronghold":
      return { type: "place", kind: "stronghold", id: action.vertexId };
    // These three go as they are.
    case "roll":
    case "openBottle":
    case "passGoods":
      return action;
    case "buyCard":
      return { type: "buy" };
    case "endTurn":
      return { type: "pass" };
    case "moveRobber":
      return { ...action, type: "rob" };
    case "playKnight":
      return { ...action, type: "play", card: "knight" };
    case "playRoad":
      return { type: "play", card: "road", ids: action.edgeIds };
    case "playPlenty":
      return { ...action, type: "play", card: "plenty" };
    case "playMonopoly":
      return { ...action, type: "play", card: "monopoly" };
    case "discard":
      return { type: "discard", cards: action.resources };
    case "bankTrade":
      return { ...action, type: "tradeBank", take: action.want };
    default:
      return null;
  }
}

export { hostUrl } from "./host-url";

// Waits between reconnect attempts: 1, 2, 4, 8 s, then every 15 s, for as long as the host holds the seat (docs/research/rejoin.md).
// The last redial lands LAST_CALL_MS, 1 s, before the host lets the seat go, so the hold always outlasts the retries (G7, #528).

// Both action IDs and health challenges use 128 random bits, including on plain-HTTP LAN joins.
const randomNonce = () => crypto.getRandomValues(new Uint8Array(16)).reduce((hex, b) => hex + (b + 256).toString(16).slice(1), "");

// `giveUpMs` is only for proofs that cannot wait 10 minutes: it stands in for both holds until a welcome says otherwise.
export function connectTable(url: string, on: Partial<TableEvents>, Socket?: SocketCtor, giveUpMs?: number): TableClient {
  const Ctor = Socket ?? (globalThis.WebSocket as unknown as SocketCtor);
  let queue: (Record<string, unknown> | (() => Record<string, unknown>))[] = [];
  let ws: SocketLike;
  let closedByUs = false;
  // Set by the first welcome. With a seat to go back to, an unexpected close means dial again.
  let seat: { code: string; secret: string } | null = null;
  let attempt = 0;
  // Infinity until the first drop, so the first dial's deadline is the full 10 s (#2050).
  let lostAt = Infinity;
  let dialAt = 0;
  // The host's hold on a dropped seat, from the welcome; which one applies is whether a game has started.
  let hold: [number, number] = [giveUpMs ?? 9e4, giveUpMs ?? 6e5]; // lobby, game; until a welcome says otherwise, the host's own `LOBBY_HOLD_MS` (90 s) and `HOLD_MS` (10 min) defaults
  let inGame = false;
  // True while a hello {code, secret} is out; an error then means the seat is gone for good.
  let rejoining = false;
  // The last rejoin answer was "Seat is taken.": another tab of ours holds the seat, so giving up must keep the secret.
  let taken = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stamp: ActionStamp | null = null;
  let extension: TurnExtensionState | null = null;
  const extensionListeners = new Set<() => void>();
  const setExtension = (value: TurnExtensionState | null) => {
    extension = value;
    extensionListeners.forEach((listener) => listener());
  };
  let healthTimer: ReturnType<typeof setTimeout> | undefined;
  // Undefined until welcome (or after close), null while authenticated and idle, otherwise the outstanding nonce.
  // lastProbe is its send time; another probe cannot start until it is cleared.
  let probe: string | null | undefined;
  let lastProbe = -Infinity;
  // The host answers two probes at once, then one per 30 s (`healthPing` in server/host.mjs). `fullAt` is when both are free
  // again. An idle probe waits for that, so one is always left for an urgent probe: the retry after a miss, or a wake() (#3054).
  let fullAt = 0;
  let urgent = false;
  let heardAt = 0;
  let awaitingState = false;
  const health = (status: ConnectionHealth["status"], rtt: number | null = null) => on.health?.({ status, rtt });
  // #3254: runs from a move until the host's next frame of any kind. The host answers every move, so 5 s without one means
  // the connection is dead, and a move uses none of the probes' budget. A page that slept or froze through the 5 s may not
  // have read its answer yet, so it listens for another 5 s.
  let answerTimer: ReturnType<typeof setTimeout> | undefined;
  const awaitAnswer = () => {
    const late = performance.now() + 5500;
    answerTimer = setTimeout(() => (performance.now() > late ? awaitAnswer() : drop()), 5000);
  };
  const answered = () => {
    clearTimeout(answerTimer);
    answerTimer = undefined;
  };
  // The connection is over: no more probes, moves or votes on it.
  const stopHealth = () => {
    answered();
    clearTimeout(healthTimer);
    healthTimer = probe = undefined;
    stamp = null;
    setExtension(null);
  };
  // Any frame counts as an answer, as a busy link can hold the pong back. One in the first 250 ms may have been waiting in a
  // page that just woke up, so only the pong itself counts that early.
  const missed = () => heardAt <= lastProbe + 250;
  const settle = () => {
    urgent = missed();
    if (!urgent && !awaitingState) health("Reachable");
    probeHealth();
  };
  const probeHealth = () => {
    // A repeated welcome must not cancel the timeout of a challenge already in flight.
    if (probe !== null || closedByUs || ws.readyState !== 1) return;
    clearTimeout(healthTimer);
    // An urgent probe keeps 1 s clear of the budget's edge, so uneven delays cannot make the host refuse it.
    const wait = fullAt - (urgent ? 29_000 : 0) - performance.now();
    if (wait > 0) {
      healthTimer = setTimeout(probeHealth, wait);
      return;
    }
    const nonce = randomNonce();
    lastProbe = performance.now();
    fullAt = Math.max(fullAt, lastProbe) + 30_000;
    probe = nonce;
    send({ type: "healthPing", nonce });
    healthTimer = setTimeout(() => {
      probe = null;
      if (!missed()) settle();
      else if (urgent && seat) drop();
      else {
        health("Reconnecting");
        // One slow answer never drops a good connection: give it 2 s more, then ask once again before the redial.
        healthTimer = setTimeout(settle, 2000);
      }
    }, 3000);
  };

  // When the last hello went out on this socket, on this clock, and how many have gone out since the last welcome. A welcome
  // measures the skew from its hello only when that hello is the one out: one may be answered by an error instead (#1664).
  let helloAt = 0;
  let hellos = 0;
  // The profile the last Host or Join hello asked for a credential, and the credential it sent: it hears the host's refusal,
  // signedOut included (#1939), for that credential (#2036).
  let attached: ProfileAttachment | undefined;
  let attachedCredential: string | undefined;
  const raw = (msg: Record<string, unknown>) => {
    if (msg["type"] === "hello") helloAt = Date.now(), hellos++;
    ws.send(JSON.stringify(msg));
  };
  const send = (msg: Record<string, unknown> | (() => Record<string, unknown>)) => {
    if (ws.readyState === 1 && !rejoining) raw(typeof msg === "function" ? msg() : msg);
    else queue.push(msg);
  };

  // Gameplay is never queued. Only the latest state on this connection authorizes an intent; a closed client has no stamp.
  const act = (msg: Record<string, unknown> | null) => {
    if (!msg || !stamp || ws.readyState !== 1 || rejoining) return false;
    raw({ ...msg, ...stamp, cid: randomNonce() });
    if (!answerTimer) awaitAnswer();
    return true;
  };

  const giveUp = (keepSeat: boolean, why?: string) => {
    stopHealth();
    health("Offline");
    closedByUs = true;
    seat = null;
    rejoining = false;
    on.closed?.(keepSeat, why);
  };

  // The socket `sock` is gone: redial with the seat secret while the host still holds the seat, or give up.
  const lost = (sock: SocketLike) => {
    // A socket a later dial replaced closing late is not a drop of the live one.
    if (sock !== ws) return;
    stopHealth();
    if (closedByUs) return;
    if (!attempt) lostAt = Date.now();
    // Redial until the last call before the host's hold ends; by then the seat is as good as gone.
    const left = lostAt + hold[+inGame as 0 | 1] - 1000 - Date.now(); // +inGame is 0 or 1, and hold has both
    if (!seat || left <= 0) {
      giveUp(taken);
      return;
    }
    attempt += 1;
    // Set before the listeners hear of it, so one that throws cannot stop the redial (#3056).
    timer = setTimeout(dial, Math.min(500 * 2 ** attempt, 15000, left));
    health("Reconnecting");
    on.reconnecting?.(attempt);
  };

  // The connection is lost, as when the network goes: recovery starts now. A plain close() waits for the host to
  // answer the closing handshake first, and Chromium waits up to 60 s for that answer (#1442).
  const drop = () => {
    const sock = ws;
    if (sock.readyState > 1) return;
    sock.onopen = sock.onmessage = sock.onclose = null;
    sock.close();
    lost(sock);
  };

  // A dial or a rejoin hello is cut after 10 s, or when the host lets the seat go if that is sooner (#2050). Until a
  // welcome, healthTimer is this deadline: the welcome's probeHealth clears it, and lost() and giveUp() stop it.
  const cut = () => (healthTimer = setTimeout(drop, Math.min(1e4, lostAt + hold[+inGame as 0 | 1] - Date.now())));

  // A message that could not be applied (#3056) is logged once per type, without its body: that can hold a hand. A broken
  // `state` or `welcome` authorizes no move, and a seat asks for a fresh copy by dropping and rejoining, once. It may ask
  // again only after two good states in a row, the rejoin's own and a live one, so a bad update after every rejoin cannot loop.
  const logged: Record<string, true> = {};
  let strikes = 0;

  const dial = () => {
    timer = null;
    const sock = (ws = new Ctor(url));
    hellos = 0;
    dialAt = Date.now();
    // A new socket has its own budget at the host, so a wake() can always probe it.
    fullAt = Math.min(fullAt, performance.now() + 29_000);
    urgent = false;
    cut();
    ws.onopen = () => {
      clearTimeout(healthTimer);
      // The rejoin hello goes out here only, never through the queue, so it is sent once per socket.
      if (seat && (attempt || rejoining)) {
        rejoining = true;
        cut();
        raw({ type: "hello", proto: PROTO, caps: CAPS, ...seat });
        // Anything sent while the socket was down is stale after a rejoin (a second roll, an old placement), except chat
        // (#3057). `send` holds everything until the welcome, so the host never gets a line from a socket with no seat.
        queue = queue.filter((m) => "text" in m);
      } else queue.splice(0).forEach(send);
    };
    ws.onclose = () => lost(sock);
    ws.onmessage = (ev) => {
      if (sock !== ws) return;
      heardAt = performance.now();
      answered();
      let msg: { type: string }, type: string;
      try { type = (msg = JSON.parse(ev.data as string)).type; } catch { return; }
      try { handle(msg); } catch (err) {
        if (!logged[type]) console.error("table", type, err);
        logged[type] = true;
        if (type === "state" || type === "welcome") {
          stamp = null;
          // Counted before the drop, as a listener that throws there would skip it and the rejoins would never stop.
          const asked = strikes;
          strikes = 2;
          if (!asked && seat) drop();
        }
      }
    };
  };

  const handle = (msg: { type?: string; [k: string]: unknown }) => {
    switch (msg.type) {
      case "healthPong": {
        if (!probe || msg["nonce"] !== probe) break;
        const elapsed = performance.now() - lastProbe;
        if (elapsed >= 3000) break;
        clearTimeout(healthTimer);
        probe = null;
        urgent = false;
        if (!awaitingState) health("Reachable", Math.round(elapsed));
        probeHealth();
        break;
      }
      case "welcome": {
        stamp = null;
        const m = msg as Parameters<TableEvents["welcome"]>[0];
        if (m.secret) seat = { code: m.code, secret: m.secret };
        hold = [m.lobbyHoldMs ?? hold[0], m.holdMs ?? hold[1]];
        awaitingState = rejoining && inGame;
        rejoining = false;
        probe ??= null;
        if (!awaitingState) health("Reachable");
        probeHealth();
        taken = false;
        attempt = 0;
        on.welcome?.(m);
        // Chat keeps its newest 5 lines, as the host takes a burst of 5 from a seat. The rest was sent since the rejoin hello,
        // so it isn't stale. A message leaves the queue as it is sent, so none goes twice.
        let chats = queue.filter((m) => "text" in m).length;
        for (const m of queue.splice(0)) if (!("text" in m) || chats-- <= 5) send(m);
        if (m.serverNow && hellos === 1) on.clock?.(m.serverNow - helloAt);
        hellos = 0;
        break;
      }
      case "turnExtension":
        setExtension(msg as unknown as TurnExtensionState);
        break;
      case "state":
        setExtension((msg["turnExtension"] as TurnExtensionState) ?? null);
        stamp = (msg as { actionStamp?: ActionStamp }).actionStamp ?? null;
        inGame = true;
        on.state?.(msg as never);
        if (awaitingState) health("Reachable");
        awaitingState = false;
        if (strikes) strikes--;
        break;
      case "log":
        on.log?.(msg["text"] as string);
        break;
      case "openTables":
        on.openTables?.(msg["tables"] as OpenTableEntry[]);
        break;
      case "error": {
        const message = msg["message"] as string;
        taken = rejoining && message === "Seat is taken.";
        if (taken && attempt) {
          // After a drop the host can still see our old socket as open (no keepalive yet, #202).
          // Close this one and keep backing off until the host lets the old one go.
          ws.close();
          break;
        }
        attached?.refused?.(url, msg["code"], attachedCredential);
        on.error?.(message, msg["request"] as "need" | undefined, msg["table"] as string | undefined);
        // #3333: a seat at a table its host closed has nothing to redial.
        const gone = seat && message === "The table closed.";
        if (rejoining || gone) {
          // "Seat is taken." on a fresh rejoin: another tab of ours is sitting in it, so keep the secret.
          // "Seat is gone." or no such table: nothing to go back to.
          ws.close();
          giveUp(taken, gone ? message : undefined);
        }
        break;
      }
      default:
        if (ALLOWED_EVENTS.includes(msg.type as string)) (on as Record<string, ((m: unknown) => void) | undefined>)[msg.type!]?.(msg);
    }
  };

  dial();

  const initialHello = (me: Me, extra?: Record<string, unknown>) =>
    send(() => ({
      type: "hello", proto: PROTO, caps: CAPS, name: me.name, color: me.color, avatarId: me.avatarId, ...extra,
      credential: attachedCredential = (attached = me.profile)?.credentialForHost(url) || undefined,
    }));

  return {
    open: initialHello,
    join: (code, me) => initialHello(me, { code: code.toUpperCase() }),
    watch: (code) => send({ type: "hello", proto: PROTO, caps: CAPS, watch: true, code: code.toUpperCase() }),
    peek: (code) => send({ type: "peek", code: code.toUpperCase() }),
    list: () => send({ type: "list" }),
    rejoin: (code, secret) => {
      stamp = null;
      seat = { code: code.toUpperCase(), secret };
      rejoining = true;
      // Not queued: onopen sends it, so a failed first dial cannot leave a second hello behind.
      if (ws.readyState === 1) raw({ type: "hello", proto: PROTO, caps: CAPS, ...seat });
    },
    closeTable: (code, secret) => send({ type: "closeTable", code, secret }),
    ready: (value) => send({ type: "ready", value }),
    start: () => send({ type: "start" }),
    setVictoryTarget: (value) => send({ type: "setVictoryTarget", value }),
    rename: (name) => send({ type: "rename", name }),
    addBot: () => send({ type: "addBot" }),
    removeBot: (id) => send({ type: "removeBot", id }),
    again: (choice) => send({ type: "again", choice }),
    wantAgain: (value) => send({ type: "wantAgain", value }),
    act: (action) => act(toIntent(action)),
    ask: (give, want) => act({ type: "tradeAsk", give, want }),
    tradeCounter: (tradeId, give, want) => act({ type: "tradeCounter", tradeId, give, want }),
    tradeCounterAnswer: (tradeId, counterId, yes) => act({ type: "tradeCounterAnswer", tradeId, counterId, yes }),
    tradeCounterCancel: (tradeId, counterId) => act({ type: "tradeCounterCancel", tradeId, counterId }),
    answer: (tradeId, yes) => act({ type: "tradeAnswer", tradeId, yes }),
    need: (kinds) => send({ type: "need", kinds }),
    cancel: (tradeId) => act({ type: "tradeCancel", tradeId }),
    requestTurnExtension: (target, key) => act({ type: "turnExtensionAsk", target, key }),
    answerTurnExtension: (voteId, yes) => act({ type: "turnExtensionAnswer", voteId, yes }),
    getTurnExtension: () => extension,
    subscribeTurnExtension: (listener) => {
      extensionListeners.add(listener);
      return () => extensionListeners.delete(listener);
    },
    say: (text) => send({ type: "chat", text }),
    sound: (id) => send({ type: "sound", id }),
    react: (emote, to) => send({ type: "react", emote, to }),
    ttt: (type, fields) => send({ type, ...fields }),
    drop,
    // A socket still connecting after 3 s is replaced; an open one only if it does not answer.
    wake: () => {
      if (seat && !ws.readyState && Date.now() - dialAt >= 3000) drop();
      // Before a welcome `probe` is undefined, and the rejoin hello has its own deadline. Browsers often report the network
      // and the tab together: the second wake leaves the first one's probe alone.
      if (seat && probe !== undefined && !(urgent && probe)) {
        urgent = true;
        probe = null;
        probeHealth();
      }
      if (!timer) return;
      clearTimeout(timer);
      dial();
    },
    close: (leave = true) => {
      stopHealth();
      closedByUs = true;
      clearTimeout(timer!);
      timer = null;
      if (leave && ws.readyState === 1) raw({ type: "leave" });
      ws.close();
    },
  };
}
