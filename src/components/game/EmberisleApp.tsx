import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { BookOpen, ChevronLeft, Volume2, VolumeX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FogChoice, HostingCard, OpenModeToggle, HowTo, island, LoadingScreen, Lobby, NumberChoice, online, openTables, OpenTables, ProfileSheet, profileSheet, SeatChoice, SetupPipHints, sheets, tableMenuPanel, WayfarerOptions } from "@/components/game/chunks";
import { Hud } from "@/components/game/Hud";
import { PlaceList } from "@/components/game/PlaceList";
import { TableRecoveryBoundary } from "@/components/game/TableRecoveryBoundary";
import { SeatDot } from "@/components/game/SeatDot";
import { checkPractice, dropDeal, hasPractice, leavePractice, resumePractice, useGame } from "@/lib/game/store";
import { JOIN_CODE, LazyBoundary, preloadOnIdle, reloadOnStaleChunk } from "@/lib/lazy";
import { play, setMusicWanted, setMuted, useMuted } from "@/lib/sound";
import { useTurnTitle } from "@/lib/turn-title";
import { PLAYER_COLORS, PLAYER_NAMES } from "@/lib/game/types";
import { cn, composing } from "@/lib/utils";
import { useViewport } from "@/lib/viewport";

// The island mounts once its chunk is in, never on the first pass. A failed download leaves the title standing and waits for
// the next try (`tries`, bumped by the loading screen's Try again); a render fault still reaches the table's recovery.
function ClientCanvas({ tries }: { tries: number }) {
  const [Canvas, setCanvas] = useState<ComponentType | null>(null);
  useEffect(() => {
    let live = true;
    island.load().then((m) => live && setCanvas(() => m.default), () => {});
    return () => {
      live = false;
    };
  }, [tries]);
  return Canvas ? <Canvas /> : null;
}

export function EmberisleApp() {
  const screen = useGame((s) => s.screen);
  const restoring = useGame((s) => s.restoring);
  const runBots = useGame((s) => s.runBots);
  const seq = useGame((s) => s.state?.seq);
  // A bot's turn waits while its own ask is open (#363); the offer's close wakes it again.
  const offerOpen = useGame((s) => s.offer !== null);
  // #1281: a page load that opens at the title opens on the loading screen ("load"), and the title card rises in at the end
  // of the push ("arrive"). A reload into a held seat skips it, and so does a page that sets `__emberisleSkipIntro` before it
  // loads (the proofs, through scripts/proof-browser.mjs). `true` also opens the title on its Play page; "front" does not.
  const [intro, setIntro] = useState(() =>
    screen === "title" && !restoring && !(window as { __emberisleSkipIntro?: unknown }).__emberisleSkipIntro ? "load" : "",
  );
  const [tries, setTries] = useState(0);
  useTurnTitle();
  // #814, #1279: background music from the title through the lobby and play, after the first tap or key.
  // The end screen stays quiet, where end_music plays.
  const over = useGame((s) => s.state?.phase === "over");
  useEffect(() => {
    setMusicWanted(!(screen === "play" && over));
  }, [screen, over]);

  useEffect(() => {
    (window as unknown as { __emberisle: typeof useGame }).__emberisle = useGame;
    // `__emberisle.water`: the sea's path, why, and the probe's ms a frame, for proofs and the console (crystal-water.md).
    Object.defineProperty(useGame, "water", { configurable: true, get: () => useGame.getState().water });
    // #488: a chunk that fails to load while still at the title is read as a stale page after a deploy: reload once.
    return reloadOnStaleChunk(() => useGame.getState().screen === "title");
  }, []);

  // #492: a link whose chunk never loaded at the title still leaves the URL once the title is left.
  useEffect(() => {
    if (screen === "title") return;
    stripLink();
    setIntro("");
  }, [screen]);

  useEffect(() => {
    if (screen !== "play") return;
    // #3445: at once, only an end of turn; then the usual pause. The next roll also waits while the last one's dice are
    // still up, so a turn that was only a roll keeps its moment.
    let t = setTimeout(function step(end?: boolean) {
      if (end) {
        t = setTimeout(step, 700);
        runBots(true);
      } else if (useGame.getState().state?.phase === "roll" && document.querySelector(".roll-moment")) t = setTimeout(step, 50);
      else runBots();
    }, 0, true);
    return () => clearTimeout(t);
  }, [seq, screen, offerOpen, runBots]);

  return (
    <div data-game-shell className="relative h-dvh w-full overflow-hidden bg-studio">
      <TableRecoveryBoundary>
        <ClientCanvas tries={tries} />
        {/* #488: the lobby (with chat) is online-only, so it is a lazy chunk; Host and Join prefetch it on hover or focus. */}
        {screen === "title" ? restoring ? <Restoring /> : (
          <>
            {intro ? (
              <LazyBoundary failed={<Gone then={() => setIntro("")} />}>
                <LoadingScreen onArrive={() => setIntro("arrive")} onDone={() => setIntro("")} onRetry={() => setTries((n) => n + 1)} />
              </LazyBoundary>
            ) : null}
            {intro !== "load" ? <Title arrive={intro === "arrive"} /> : null}
          </>
        ) : screen === "lobby" ? (
          <LazyBoundary failed={<LobbyFailed />}>
            <Lobby />
          </LazyBoundary>
        ) : (
          <>
            <Hud />
            <PlaceList />
            <LazyBoundary failed={null}>
              <SetupPipHints />
            </LazyBoundary>
          </>
        )}
      </TableRecoveryBoundary>
    </div>
  );
}

// #543: a reload into a table in play shows the wordmark, then the board, and never the title in between. The static copy of
// this in index.html paints before any script runs; keep the two alike.
function Restoring() {
  return (
    <div data-testid="restoring" role="status" className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-bg">
      <h1 className="title-wordmark font-display">Emberisle</h1>
      <p className="text-sm text-muted">Back to your table…</p>
    </div>
  );
}

const PEEK_CODE = JOIN_CODE;
// The loading screen's Start lands on the Play page (owner, 2026-11-12). The front page shows on a load that skips the loading
// screen, and after Back. A return from a table opens on the Play page.
let pastFront = false;
// A join link is read on the first Title of a page load only: later visits to the title (goTitle) start empty.
let linkRead = false;
function stripLink() {
  const url = new URL(location.href);
  url.searchParams.delete("code");
  url.searchParams.delete("watch");
  history.replaceState(history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

// #1505: ?code= on the first load. A watch link is not this screen.
function joinLinkCode(): string | null {
  if (typeof location === "undefined") return null;
  const code = new URL(location.href).searchParams.get("code")?.toUpperCase() ?? "";
  return PEEK_CODE.test(code) ? code : null;
}

// A lazy chunk that did not load: carry on without it.
function Gone({ then }: { then: () => void }) {
  useEffect(then, []);
  return null;
}

function SeatColors({ taken, color }: { taken: string[]; color: string | null }) {
  return (
    <div role="radiogroup" aria-label="Your color" className="mt-3 flex flex-wrap gap-2">
      {PLAYER_COLORS.map((c, i) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={!taken.includes(c) && color === c}
          aria-label={taken.includes(c) ? `${PLAYER_NAMES[i]} (taken)` : PLAYER_NAMES[i]}
          title={taken.includes(c) ? `${PLAYER_NAMES[i]} (taken)` : PLAYER_NAMES[i]}
          disabled={taken.includes(c)}
          onClick={() => useGame.getState().setColor(c)}
          className={cn("grid size-11 place-items-center rounded-control border-2 p-1 transition", taken.includes(c) && "cursor-not-allowed opacity-35")}
          style={{ borderColor: !taken.includes(c) && color === c ? "#1c1915" : "transparent" }}
        >
          <SeatDot color={c} className="size-7" />
        </button>
      ))}
    </div>
  );
}

function Title({ arrive }: { arrive: boolean }) {
  const name = useGame((s) => s.name);
  const color = useGame((s) => s.color);
  const choices = useGame((s) => s.wayfarerChoices);
  const rules = { ai: choices.ai ?? "on", online: choices.online ?? "on", hotseat: choices.hotseat ?? "on" };
  const setHowTo = useGame.getState().setHowTo;
  const howTo = useGame((s) => s.howTo);
  const [join, setJoin] = useState(() => joinLinkCode() ?? "");
  // #1505: a ?code= link opens the join card on the first paint, before the effect below.
  const [linkedCode, setLinkedCode] = useState(joinLinkCode);
  const [joinName, setJoinName] = useState("");
  const applyJoinName = () => {
    const typed = joinName.trim();
    if (typed) useGame.getState().setName(typed);
  };
  const joinLinked = () => {
    if (!linkedCode) return;
    applyJoinName();
    useGame.getState().joinTable(linkedCode);
  };
  // #1449: Join or Watch with fewer than four characters says why nothing was sent, until the field changes.
  const [shortCode, setShortCode] = useState(false);
  const [openMode, setOpenMode] = useState(false);
  // docs/design/first-minute: the front page is the wordmark and Play. Play opens the choices in the same tray.
  const [open, setOpen] = useState(() => (pastFront ||= arrive) || (window as { __emberisleSkipIntro?: unknown }).__emberisleSkipIntro === true);
  // Play and Back each remove the button that was pressed, so focus follows the page: Back on the Play page, Play on the front.
  const backButton = useRef<HTMLButtonElement>(null);
  const frontPlay = useRef<HTMLButtonElement>(null);
  const turned = useRef(false);
  useEffect(() => {
    if (turned.current) (open ? backButton : frontPlay).current?.focus();
    turned.current = true;
  }, [open]);
  // #766: the Profile sheet is open while this holds the button that opened it, where focus returns on close.
  const [profileOpener, setProfileOpener] = useState<HTMLElement | null>(null);
  // #1352: the chip replaces "Your seat" while a profile is signed in; closing the sheet puts focus on it when the opener is gone.
  const chip = useGame((s) => s.profileChip);
  const chipRef = useRef<HTMLButtonElement>(null);
  const chipWords = chip ? (chip.pinMustChange ? `${chip.displayName}: Change your PIN` : chip.offline ? `${chip.displayName}: Offline. You can still play as a guest.` : `Signed in as ${chip.displayName}`) : "";
  const closeProfile = () => {
    // The opener is gone when the sheet signed the player in: focus the chip at once, before the sheet unmounts.
    if (!profileOpener?.isConnected) chipRef.current?.focus();
    setProfileOpener(null);
  };
  const watchTable = useGame.getState().watchTable;
  // A ?watch= link makes Watch the primary button for this visit (docs/design/spectator.md).
  const [watchLink, setWatchLink] = useState(false);
  const [discoveryReady, setDiscoveryReady] = useState(false);
  const peekTable = useGame.getState().peekTable;
  const peekedCode = useGame((s) => s.code);
  const peekedSeats = useGame((s) => s.seats);
  const error = useGame((s) => s.error);
  const hosting = useGame((s) => s.hosting);
  const muted = useMuted();
  const { phone, portrait } = useViewport();
  const sheet = phone && portrait;
  const landscape = phone && !portrait;
  // Colors already seated at the table whose code is in the field (docs/design/color-peek.md).
  const taken = peekedCode === join ? peekedSeats.map((s) => s.color) : [];

  useEffect(() => {
    if (!PEEK_CODE.test(join)) return;
    const timer = setTimeout(() => peekTable(join), 300);
    const again = setInterval(() => peekTable(join), 5000);
    return () => {
      clearTimeout(timer);
      clearInterval(again);
    };
  }, [join, peekTable]);

  // Optional discovery keeps its null fallback when a dependency fails (#1493).
  // Resolve the load outside render so a known rejection never enters React's concurrent render.
  useEffect(() => {
    let mounted = true;
    void openTables.load().then(() => { if (mounted) setDiscoveryReady(true); }, () => {});
    return () => { mounted = false; };
  }, []);

  // #304: a join link (?code=K7QP) fills the field so the peek above runs; nothing is sent until Join is pressed. A watch
  // link (?watch=K7QP) does the same and makes Watch the primary button. #492: the link stays in the URL until the online
  // chunk has loaded, so the stale-chunk reload refills the field; then it leaves the URL so a later reload does not refill
  // a dead code. Only the first Title of a page load reads it.
  useEffect(() => {
    if (linkRead) return;
    linkRead = true;
    const url = new URL(location.href);
    const code = url.searchParams.get("code")?.toUpperCase();
    const watch = url.searchParams.get("watch")?.toUpperCase();
    if (code === undefined && watch === undefined) return;
    const fill = code ?? watch!;
    if (!PEEK_CODE.test(fill)) return stripLink();
    setJoin(fill);
    void online.prefetch().then((ok) => ok && stripLink());
    if (code === undefined) {
      setWatchLink(true);
      setOpen(true);
    } else setLinkedCode(fill);
  }, []);

  // #3099: a practice game saved earlier. It shows at once; a save that turns out unplayable takes its button away again.
  const [saved, setSaved] = useState(hasPractice);
  useEffect(() => {
    // This tab plays no practice game now, so a reload stays here.
    leavePractice();
    if (saved) void checkPractice().then(setSaved);
  }, [saved]);

  // #488: How to play is a lazy chunk; idle time on the title fetches it, and so does a pointer or focus on its button.
  // #2993: the Table menu's panel too, so a table started from a title gone stale or offline still has its menu and Leave.
  useEffect(() => preloadOnIdle(() => (void tableMenuPanel.prefetch(), sheets.prefetch())), []);

  // One primary per screen (docs/design/polish.md). Front: Play. Play page: Play with bots, or Watch on a watch link.
  // A join link's one primary is Join table. Watch only shows once there is a code.
  const showWatch = watchLink || (!linkedCode && join.length === 4);
  const wide = landscape && open && !linkedCode;
  // #2493 with #1352: the wide card's 56 px wordmark line leaves no room for a signed-in chip, so with a chip the left
  // column takes the upright header (Back, the 20 px wordmark, sound) and footer (chip, then How to play and Game options).
  const markWide = wide && !chip;
  const words = shortCode ? "Enter the 4-letter code." : error;
  const line = words ? <p role="alert" className="text-sm text-accent-ink">{words}</p> : null;
  // #3333: the player's own open table takes the error line's place, or the line stays if the card can't load.
  const alert = hosting && !shortCode ? <LazyBoundary failed={line}><HostingCard code={hosting.code} /></LazyBoundary> : line;
  const howToButton = (className: string, icon?: ReactNode) => (
    <Button variant="ghost" className={className} onPointerEnter={sheets.prefetch} onFocus={sheets.prefetch} onClick={(e) => setHowTo(!howTo, e.currentTarget)}>
      {icon}
      How to play
    </Button>
  );
  const soundButton = (className?: string) => (
      <Button
        variant="ghost"
        size="icon"
        data-testid="sound-toggle"
        aria-label={muted ? "Table sounds off" : "Table sounds on"}
        aria-pressed={!muted}
        title={muted ? "Table sounds off" : "Table sounds on"}
        silent
        className={className}
        onClick={() => {
          setMuted(!muted);
          if (muted) play("ui_click");
        }}
      >
        {muted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
      </Button>
  );
  // The front page's quiet row, like the Table menu's (docs/design/calm-screens.md): the book lines up with Play's left edge, and the
  // speaker with its right edge. Each button's press area runs 0.5rem past its icon, into the card's 16 px padding.
  const tools = (
    <div className="mt-1 flex items-center justify-between">
      {howToButton("-ml-2 gap-[12px] px-2 font-medium", <BookOpen className="size-4.5 shrink-0 text-muted" />)}
      {soundButton("-mr-2 justify-end pr-2 text-muted [&>svg]:size-4.5")}
    </div>
  );

  return (
    <>
      {/* One tray, like the table's (docs/design/first-minute). It scrolls inside itself if a short window cuts it.
          Upright phone: across the bottom. Sideways phone (`phone` is a coarse pointer or under 768 px wide): bottom left,
          and the Play page is two columns. Desktop: bottom centre.
          #2089: each side edge is max(0.75rem, that side's safe-area inset). The wide card's right edge is the same,
          so a side inset cannot make the width run past the screen. */}
      <div
        data-testid="title-card"
        data-page={linkedCode ? undefined : open ? "play" : "front"}
        data-join-link={linkedCode || undefined}
        className={cn(
          "title-cover absolute z-10 max-h-[calc(100dvh_-_max(0.75rem,env(safe-area-inset-top))_-_max(0.75rem,env(safe-area-inset-bottom)))] overflow-y-auto",
          arrive && "title-arrive",
          wide && "grid grid-cols-[minmax(228px,1fr)_minmax(0,1fr)] grid-rows-[auto_1fr] items-start gap-x-6",
          sheet
            ? "left-safe right-safe bottom-[max(0.75rem,env(safe-area-inset-bottom))]"
            : phone
              ? `bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-safe ${wide ? "right-safe max-w-[44rem]" : "w-80"}`
              : "bottom-3 left-1/2 w-96 -translate-x-1/2",
        )}
      >
        {linkedCode ? (
          <>
            <h1 className="title-wordmark font-display">Emberisle</h1>
            <input
              value={joinName}
              onChange={(e) => setJoinName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || composing(e)) return;
                e.preventDefault();
                joinLinked();
              }}
              placeholder="Your name"
              aria-label="Your name"
              autoComplete="off"
              data-testid="join-name"
              className="mt-3 h-11 w-full rounded-[12px] border border-border bg-surface px-3 text-base text-fg"
            />
            <SeatColors taken={taken} color={color} />
            <Button size="lg" variant="primary" className="mt-3 w-full" data-testid="join-table" onPointerEnter={online.prefetch} onFocus={online.prefetch} onClick={joinLinked}>
              {`Join table ${linkedCode}`}
            </Button>
            <div className="flex justify-center">
              <Button type="button" variant="ghost" data-testid="join-host" data-host-table className="underline decoration-fg/40 underline-offset-4" onPointerEnter={online.prefetch} onFocus={online.prefetch} onClick={() => { applyJoinName(); useGame.getState().hostTable(); }}>
                Host a table
              </Button>
            </div>
            {alert}
          </>
        ) : !open ? (
          <>
            <h1 className="title-wordmark text-center font-display">Emberisle</h1>
            {alert}
            <Button ref={frontPlay} size="lg" variant="primary" className="mt-3 w-full" data-testid="front-play" onClick={() => setOpen((pastFront = true))}>
              Play
            </Button>
            {tools}
          </>
        ) : (
          <>
            {/* #2493 (option B, Fable's pick for Jarrod): the Play page keeps the wordmark between Back and sound; in the wide
                sideways card it takes its own 56 px line under them, and How to play moves up beside Back. */}
            <div className={cn("flex flex-wrap items-center", markWide && "title-head-wide", wide && chip && "title-head-chip")}>
              <Button ref={backButton} variant="ghost" size="icon" back onClick={() => (dropDeal(), setOpen((pastFront = false)))}>
                <ChevronLeft className="size-5" aria-hidden />
                <span className="sr-only">Back</span>
              </Button>
              {markWide ? howToButton("px-3") : null}
              <h1 className="title-play-wordmark flex-1 font-display">Emberisle</h1>
              {soundButton("ml-auto")}
            </div>
            <div className={cn("flex flex-col gap-2", wide && "col-start-2 row-span-2 row-start-1 title-split")}>
              <div className="title-choices flex flex-col gap-2">
              {/* #3099: a saved practice game takes the primary; the row stays one line, as Pass and play's below. */}
              <div className="flex flex-wrap gap-2">
                {saved ? (
                  <Button size="lg" variant={watchLink ? "secondary" : "primary"} className="min-w-fit flex-[1_1_0] px-3" onClick={() => void resumePractice().then(setSaved)}>
                    Continue game
                  </Button>
                ) : null}
                <Button size="lg" variant={watchLink || saved ? "secondary" : "primary"} className="min-w-fit flex-[1_1_0] px-3" onClick={useGame.getState().startAi}>
                  Play with bots
                </Button>
              </div>
              {/* #2493: Pass and play and Host a table share a row while both labels fit on one line (whatever the font); else they stack. */}
              <div className="flex flex-wrap gap-2">
                <Button size="lg" variant="secondary" className="min-w-fit flex-[1_1_0] px-3" title="Pass one device around" onClick={() => useGame.getState().startHotseat(useGame.getState().seatCount ?? 4)}>
                  Pass and play
                </Button>
                {/* #488: a pointer or focus on Host or Join fetches the online chunk (lobby and chat) before either is pressed. */}
                <div className="relative flex min-w-fit flex-[1_1_0] overflow-hidden rounded-control border-control-line" onPointerEnter={online.prefetch} onFocus={online.prefetch}>
                  <Button size="lg" variant="secondary" data-host-table className="mr-11 flex-1 whitespace-nowrap rounded-none border-0 px-1"
                    onClick={() => useGame.getState().hostTable(openMode ? "open" : undefined)}>
                    Host a table
                  </Button>
                  <LazyBoundary failed={null}>
                    {discoveryReady ? <OpenModeToggle openMode={openMode} setOpenMode={setOpenMode} /> : null}
                  </LazyBoundary>
                </div>
              </div>
              <div onPointerEnter={online.prefetch} onFocus={online.prefetch}>
                {/* #2493: the field and Join are one joined control. */}
                <form
                  aria-label="Join code"
                  className="title-join flex"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (join.length !== 4) return setShortCode(true);
                    // Enter does what the primary button does.
                    if (watchLink) watchTable(join);
                    else useGame.getState().joinTable(join);
                  }}
                >
                  <input
                    value={join}
                    onChange={(e) => {
                      setJoin(e.target.value.toUpperCase());
                      setShortCode(false);
                    }}
                    placeholder="Code"
                    aria-label="Join code"
                    aria-describedby="code-help"
                    autoCapitalize="characters"
                    autoComplete="off"
                    maxLength={4}
                    className="h-12 w-0 min-w-12 flex-1 bg-surface px-3 tracking-[0.3em] placeholder:tracking-normal"
                  />
                  <Button size="lg" variant="secondary" type="submit" className="px-4">
                    Join
                  </Button>
                </form>
                <p id="code-help" className="sr-only">Code for private tables</p>
              </div>
              {showWatch ? (
                <Button
                  size="lg"
                  variant={watchLink ? "primary" : "secondary"}
                  type="button"
                  onPointerEnter={online.prefetch}
                  onFocus={online.prefetch}
                  onClick={() => {
                    if (join.length === 4) watchTable(join);
                    else setShortCode(true);
                  }}
                >
                  Watch
                </Button>
              ) : null}
              {/* Always mounted, so the text arriving is what a screen reader hears when the Watch button appears. */}
              <p className="sr-only" aria-live="polite" data-testid="watch-announce">
                {showWatch ? "Watch available" : ""}
              </p>
              {alert}
              </div>
              <LazyBoundary failed={null}>
                {discoveryReady ? <OpenTables /> : null}
              </LazyBoundary>
            </div>
            {/* #2493: the footer: seat and Game options on one row, How to play centred under them. An open one takes its own line. */}
            <div className={cn("title-foot", wide && "self-end")}>
              {chip ? (
                <div className="seat-settings title-foot-chip">
                  <Button
                    ref={chipRef}
                    variant="ghost"
                    data-testid="profile-chip"
                    className="h-auto min-h-11 w-full items-start justify-start gap-2 px-0 py-3 text-left text-sm font-semibold"
                    aria-label={`${chipWords}${chipWords.endsWith(".") ? "" : "."} Open Profile.`}
                    onPointerEnter={profileSheet.prefetch}
                    onFocus={profileSheet.prefetch}
                    onClick={(e) => setProfileOpener(e.currentTarget)}
                  >
                    <SeatDot color={chip.color} className="mt-0.5 size-4 shrink-0" />
                    <span className="min-w-0 break-words">{chip.pinMustChange || chip.offline ? chipWords : chip.displayName}</span>
                    <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="ml-auto mt-0.5 size-4 shrink-0"><path d="m9 6 6 6-6 6" /></svg>
                  </Button>
                </div>
              ) : (
              <details className="seat-settings">
                <summary id="your-seat" aria-label="Your seat" aria-labelledby={name ? "your-seat your-seat-name" : undefined}>
                  <SeatDot color={color ?? PLAYER_COLORS[0]!} className="size-4" />
                  <span id="your-seat-name">{name || "Your seat"}</span>
                </summary>
                <div className="seat-body">
                  <input
                    value={name}
                    onChange={(e) => useGame.getState().setName(e.target.value)}
                    onBlur={useGame.getState().commitName}
                    placeholder="Your name"
                    aria-label="Your name"
                    className="mt-1 h-11 w-full rounded-[12px] border border-border bg-surface px-3 text-base text-fg"
                  />
                  <SeatColors taken={taken} color={color} />
                  <Button variant="ghost" className="seat-profile mt-2 px-3" onPointerEnter={profileSheet.prefetch} onFocus={profileSheet.prefetch} onClick={(e) => setProfileOpener(e.currentTarget)}>
                    Profile
                  </Button>
                </div>
              </details>
              )}
              <details data-testid="wayfarer-setup" className="group">
                <summary className="flex min-h-11 cursor-pointer items-center justify-between text-sm font-semibold">
                  Game options<svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="size-4 group-open:rotate-180"><path d="m6 9 6 6 6-6" /></svg>
                </summary>
                <LazyBoundary failed={null}>
                  <SeatChoice />
                  <WayfarerOptions rules={rules} choose={useGame.getState().setWayfarerChoice} />
                  <FogChoice />
                  <NumberChoice />
                </LazyBoundary>
              </details>
              {markWide ? null : howToButton("title-foot-howto px-3")}
            </div>
          </>
        )}
      </div>
      {/* Beside the card, not inside it: the card is absolute (and scrolls on a phone), so a dialog inside it is
          clipped to the card's box and its Close can sit off-screen. */}
      {howTo ? (
        <LazyBoundary failed={<HowToFailed />}>
          <HowTo onClose={() => setHowTo(false)} />
        </LazyBoundary>
      ) : null}
      {profileOpener ? (
        <LazyBoundary failed={<Closed close={closeProfile} />}>
          <ProfileSheet opener={profileOpener} onClose={closeProfile} />
        </LazyBoundary>
      ) : null}
    </>
  );
}

// The sheets chunk did not load: drop the open flag so the next press mounts How to play again and retries (#492).
function HowToFailed() {
  const setHowTo = useGame((s) => s.setHowTo);
  useEffect(() => setHowTo(false), [setHowTo]);
  return null;
}

// The profile chunk did not load: close it, so the next press mounts the sheet again and retries (#492).
function Closed({ close }: { close: () => void }) {
  useEffect(close, [close]);
  return null;
}

// The online chunk did not load, so there is no lobby to show: say so where the lobby card goes, with the one way out.
function LobbyFailed() {
  return (
    <div data-testid="lobby-failed" role="alert" className="absolute bottom-5 left-5 z-10 w-full max-w-sm rounded-[20px] border border-white/50 bg-surface p-5 backdrop-blur-md sm:bottom-10 sm:left-10">
      <p className="text-sm">Couldn't load the table lobby.</p>
      <Button size="lg" variant="primary" className="mt-3 w-full" onClick={() => location.reload()}>
        Reload
      </Button>
    </div>
  );
}
