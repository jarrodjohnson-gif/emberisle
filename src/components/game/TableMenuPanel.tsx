// #2993: what the Table menu shows while it is open. TableMenu.tsx keeps the button, the open, asking and Sound state and
// their keys and timers; this draws the rows and loads as its own chunk, fetched as the table starts, to leave room in index.
import { useEffect, useLayoutEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import { ArrowLeftRight, BookOpen, Box, Bug, Copy, Eye, Hammer, Hexagon, History, LogOut, PanelLeft, ScrollText, Volume2, VolumeX, Waves } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SoundSheet } from "@/components/game/chunks";
import { CopyFallback } from "@/components/game/CopyFallback";
import type { useCopy } from "@/components/game/CopyText";
import { useGame } from "@/lib/game/store";
import { haptics, useMuted } from "@/lib/sound";
import { useSoundMix } from "@/lib/sound-settings";
import { LazyBoundary } from "@/lib/lazy";
import { sheetMotion } from "@/lib/sheet-motion";
import { bugReportUrl } from "@/lib/bug-report";
import { useViewport } from "@/lib/viewport";

// #3491, Jarrod's pick 2026-12-27: calm rows. One icon, the name, and a grey value on the right; a thin line between groups.
const ROW = "h-11 w-full justify-start gap-3 px-3 text-body font-medium";
const ICON = "size-4.5 shrink-0 text-muted";
const GROUP = "mt-0.5 border-t border-border/60 pt-0.5";

type Copying = ReturnType<typeof useCopy<"code" | "log">>;
type Props = {
  sheet: RefObject<HTMLDivElement | null>;
  trigger: RefObject<HTMLButtonElement | null>;
  stayRef: RefObject<HTMLButtonElement | null>;
  leaveRef: RefObject<HTMLButtonElement | null>;
  asking: boolean;
  sound: boolean;
  confirm: boolean;
  copied: Copying["state"];
  copy: Copying["copy"];
  reset: Copying["reset"];
  close: (refocus: boolean) => void;
  back: () => void;
  stay: () => void;
  setAsking: Dispatch<SetStateAction<boolean>>;
  setSound: Dispatch<SetStateAction<boolean>>;
  setLog: Dispatch<SetStateAction<boolean>>;
  // The build time, written into index by TableMenu: version-prove looks for the stamp there.
  built: string;
};

export function TableMenuPanel({ sheet, trigger, stayRef, leaveRef, asking, sound, confirm, copied, copy, reset, close, back, stay, setAsking, setSound, setLog, built }: Props) {
  const state = useGame((s) => s.state)!;
  const mode = useGame((s) => s.mode);
  const serverSha = useGame((s) => s.serverSha);
  const code = useGame((s) => s.code);
  const watching = useGame((s) => s.watching);
  const setHowTo = useGame((s) => s.setHowTo);
  const setCosts = useGame((s) => s.setCosts);
  const goTitle = useGame((s) => s.goTitle);
  const water = useGame((s) => s.water?.path ?? "crystal");
  const setWaterChoice = useGame((s) => s.setWaterChoice);
  const view = useGame((s) => s.playView);
  const setViewChoice = useGame((s) => s.setViewChoice);
  const boardLook = useGame((s) => s.boardLook);
  const setBoardLook = useGame((s) => s.setBoardLook);
  const boardFail = useGame((s) => s.boardFail);
  const side = useGame((s) => s.controlsSide);
  const setSide = useGame((s) => s.setControlsSide);
  // Only a sideways phone has the control column whose side this picks.
  const { phone, portrait } = useViewport();
  const muted = useMuted();
  const master = useSoundMix().master;
  const gameLog = useGame((s) => s.gameLog);

  // #3331: Sound takes the menu's place in this same panel, so going there and back does not move it.
  useLayoutEffect(() => sheetMotion(sheet.current!), []);

  // Focus on the first row as the panel appears.
  useEffect(() => {
    sheet.current?.querySelector<HTMLElement>("button")?.focus();
  }, []);

  return (
    <div
      ref={sheet}
      id="table-menu"
      role="dialog"
      aria-label={sound ? "Sound" : "Table menu"}
      data-testid="table-menu"
      className={`table-menu absolute right-0 top-full z-20 mt-2 flex max-h-[calc(100dvh-5rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] flex-col ${sound ? "ss" : "@container w-64 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-sheet bg-surface p-2 shadow-[0_8px_32px_rgb(28_25_21_/_0.18)]"}`}
      onBlur={(e) => {
        const to = e.relatedTarget as Node | null;
        if (to && !sheet.current?.contains(to) && !trigger.current?.contains(to)) close(false);
      }}
    >
      {sound ? (
        <LazyBoundary failed={<p className="p-2">Sound did not load.</p>}>
          <SoundSheet onBack={back} onClose={() => close(true)} />
        </LazyBoundary>
      ) : null}
      <p hidden={sound} className="flex items-center gap-2 px-3 py-0.5 text-caption text-muted">
        <span>Turn {Math.max(1, state.turn)}</span>
        {watching > 0 ? (
          <span data-testid="watching-count" aria-label={`${watching} watching`} className="ml-auto flex items-center gap-1 tabular-nums">
            <Eye className="size-3.5" aria-hidden="true" />
            {watching}
          </span>
        ) : null}
      </p>
      {sound ? null : asking ? (
        <div
          role="alertdialog"
          aria-label="Leave the table?"
          aria-describedby="leave-confirm-msg"
          data-testid="leave-confirm"
          className="flex flex-col gap-2 px-3 py-2 text-body"
        >
          <p id="leave-confirm-msg">{mode === "hotseat" ? "Leave the table? The game ends." : "Leave the table? Your seat goes to the bot."}</p>
          <div className="flex justify-end gap-2">
            <Button ref={stayRef} back variant="secondary" className="h-11" onClick={stay}>
              Stay
            </Button>
            <Button className="h-11" onClick={goTitle}>
              Leave
            </Button>
          </div>
        </div>
      ) : (
        <>
          <Button
            variant="ghost"
            className={ROW}
            onClick={() => {
              setHowTo(true, trigger.current);
              close(false);
            }}
          >
            <BookOpen className={ICON} /> How to play
          </Button>
          <Button
            variant="ghost"
            className={ROW}
            onClick={() => {
              setCosts(true, trigger.current);
              close(false);
            }}
          >
            <Hammer className={ICON} /> Costs
          </Button>
          {/* The full game log (owner 2026-11-12, docs/design/end-of-game): a sheet over the tray; the menu closes behind it. */}
          <Button
            variant="ghost"
            className={ROW}
            data-testid="log-entry"
            onClick={() => {
              setLog(true);
              close(false);
            }}
          >
            <History className={ICON} /> Game log
          </Button>
          {/* The settings rows keep 4 px between them (owner, q1503-menu-fit D). */}
          <div className={`${GROUP} flex flex-col gap-1`}>
          {/* #669: one row for every sound setting; the levels live in the Sound panel. */}
          <Button variant="ghost" className={ROW} data-testid="sound-entry" onClick={() => { reset(); setSound(true); }}>
            {muted ? <VolumeX className={ICON} /> : <Volume2 className={ICON} />}
            Sound
            <span className="menu-value">
              {muted ? "Off" : `${Math.round(master * 100)}%`}
              <span aria-hidden="true" className="text-[15px]">›</span>
            </span>
          </Button>
          {haptics.row}
          {/* The local two-choice settings: a tap switches to the other choice, and the island behind the menu changes at once.
              Water: the sea's look, remembered over the GPU probe (docs/design/crystal-water.md). View (#597): the tilted diorama or
              the overhead board; unchosen, the renderer's default for the screen's shape. Board (#760): Jelly or Classic land; a load
              failure says so under the row, with Retry. The spoken name has both choices, since only the current one shows. */}
          {([
            ["Water", Waves, water, setWaterChoice, [["crystal", "Crystal"], ["simple", "Simple"]]],
            ["View", Box, view, setViewChoice, [["diorama", "Diorama"], ["overhead", "Overhead"]]],
            ["Board", Hexagon, boardLook, setBoardLook, [["jelly", "Jelly"], ["classic", "Classic"]]],
            // Owner 2026-12-01 ("Buttons should be on right side"): the sideways column's side.
            ...(phone && !portrait ? [["Side", PanelLeft, side, setSide, [["left", "Left"], ["right", "Right"]]] as const] : []),
          ] as const).map(([name, Icon, now, choose, choices]) => {
            const [picked, other] = now === choices[0][0] ? choices : [choices[1], choices[0]];
            return (
              <div key={name} role="group" aria-label={name} data-testid={`${name.toLowerCase()}-toggle`}>
                <Button variant="ghost" className={ROW} aria-label={`${name}: ${picked[1]}. Switch to ${other[1]}.`} onClick={() => (choose as (v: string) => void)(other[0])}>
                  <Icon className={ICON} /> {name}{" "}
                  <span className="menu-value">
                    {picked[1]}
                    <ArrowLeftRight className="size-3.5" aria-hidden="true" />
                  </span>
                </Button>
                {name === "Board" && boardFail && (
                  <div className="flex flex-wrap items-center gap-x-2 pt-2 pl-3">
                    <span role="alert" className="text-caption text-danger">{boardFail.text}</span>
                    <Button size="sm" variant="ghost" className="ml-auto" onClick={boardFail.retry}>Retry</Button>
                  </div>
                )}
              </div>
            );
          })}
          </div>
          <div className={GROUP}>
          {mode === "online" && code ? (
            <Button variant="ghost" className={ROW} onClick={() => copy("code", code)}>
              <Copy className={ICON} /> {copied?.ok && copied.what === "code" ? "Copied" : <>Copy code <span className="menu-value tracking-wider">{code}</span></>}
            </Button>
          ) : null}
          {/* #899: the whole game log on the clipboard (or in a field to copy by hand), moved here from the online chat dock. */}
          {mode === "online" ? (
            <Button variant="ghost" className={ROW} onClick={() => copy("log", gameLog.map((l) => l.text).join("\n"))}>
              <ScrollText className={ICON} /> {copied?.ok && copied.what === "log" ? "Copied" : "Copy log"}
            </Button>
          ) : null}
          {/* #912: opens a prefilled GitHub issue in a new tab; nothing is sent from the app. */}
          <Button
            variant="ghost"
            className={ROW}
            data-testid="report-bug"
            aria-label="Report a bug, opens GitHub in a new tab"
            onClick={() => window.open(bugReportUrl({ version: __BUILD_SHA__, seed: state.seed, seq: state.seq, width: window.innerWidth, height: window.innerHeight }), "_blank", "noopener")}
          >
            <Bug className={ICON} /> Report a bug
          </Button>
          </div>
          {/* Red here because it ends your game; the waiting room's Leave table costs nothing and stays in ink. */}
          <div className={GROUP}>
          <Button ref={leaveRef} variant="ghost" className={`${ROW} text-danger`} onClick={confirm ? () => setAsking(true) : goTitle}>
            <LogOut className="size-4.5 shrink-0" /> Leave table
          </Button>
          </div>
        </>
      )}
      {/* Outside the question's branch: the field focuses itself when it mounts, and must not take the focus back from
          Leave table each time the question folds into the rows (CI has no clipboard, so the field is the common case). */}
      {sound ? null : <CopyFallback state={copied} label={copied?.what === "log" ? "Game log" : "Table code"} className="px-3" />}
      {/* #834/#913: one version line, including the connected host and an unambiguous build time. */}
      <p data-testid="build-version" hidden={sound} className="break-words px-3 pt-1 text-caption text-muted">
        client {__BUILD_SHA__}{mode === "online" ? ` · server ${serverSha ?? "unknown"}${serverSha && serverSha !== "dev" && __BUILD_SHA__ !== "dev" && serverSha !== __BUILD_SHA__ ? " · different builds" : ""}` : ""} · <time dateTime={built}>{new Date(built).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" })}</time>
      </p>
    </div>
  );
}
