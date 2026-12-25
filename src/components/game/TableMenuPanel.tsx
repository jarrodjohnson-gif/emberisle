// #2993: what the Table menu shows while it is open. TableMenu.tsx keeps the button, the open, asking and Sound state and
// their keys and timers; this draws the rows and loads as its own chunk, fetched as the table starts, to leave room in index.
import { useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import { ArrowLeftRight, BookOpen, Box, Bug, Copy, Eye, Hammer, History, LogOut, ScrollText, Volume2, VolumeX, Waves } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SoundSheet } from "@/components/game/chunks";
import { CopyFallback, type useCopy } from "@/components/game/CopyText";
import { useGame } from "@/lib/game/store";
import { haptics, useMuted } from "@/lib/sound";
import { useSoundMix } from "@/lib/sound-settings";
import { LazyBoundary } from "@/lib/lazy";
import { bugReportUrl } from "@/lib/bug-report";
import { useViewport } from "@/lib/viewport";

const ROW = "h-11 w-full justify-start px-3 text-body";
const ICON = "size-4 shrink-0 text-muted";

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
      className={`absolute right-0 top-full z-20 mt-2 flex max-h-[calc(100dvh-5rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] flex-col ${sound ? "ss" : "@container w-64 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-sheet bg-surface p-2 shadow-[0_8px_32px_rgb(28_25_21_/_0.18)]"}`}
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
      <p hidden={sound} className="flex items-center gap-2 px-3 py-1 text-caption text-muted">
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
          {/* #669: one row for every sound setting; the levels live in the Sound panel. */}
          <Button variant="ghost" className={ROW} data-testid="sound-entry" onClick={() => { reset(); setSound(true); }}>
            {muted ? <VolumeX className={ICON} /> : <Volume2 className={ICON} />}
            Sound
            <span className="ml-auto flex items-center gap-1 text-caption text-muted">
              {muted ? "Off" : `${Math.round(master * 100)}%`}
              <span aria-hidden="true" className="text-body">›</span>
            </span>
          </Button>
          {haptics.row}
          {/* Owner q1503-menu-gap D: Water and View are one grid. A label column as wide as the wider label, then two equal
              choice columns, so Crystal sits over Diorama and Simple over Overhead with the same edges. Each row is a subgrid
              with the px-3 inset of the other rows and py-1 (8 px between the rows' boxes). The inset lives on the wrapper,
              and each row cancels it with -mx-3 and puts it back as padding: a subgrid's own padding would otherwise be
              added to the edge columns and make the second choice column narrower than the first. */}
          <div className="grid grid-cols-[max-content_minmax(0,1fr)_minmax(0,1fr)] gap-x-1 px-3">
          {/* The sea's look; the choice is remembered and overrides the GPU probe (docs/design/crystal-water.md).
              The label sits under the icon, same as View, so the choices share the row (#1501). */}
          {/* One row shape for the three local choices. Water: the sea's look, remembered over the GPU probe (docs/design/crystal-water.md).
              View (#597): the tilted diorama or the overhead board; unchosen, the renderer's default for the screen's shape. Board
              (#760): Jelly or Classic land; a load failure says so under the row, with Retry. #1501: the label sits under the icon so
              the choices share the row and stay inside the panel at phone width; text stays 15 px, each choice at least 44 px.
              Owner q1503-menu-fit D: py-1 leaves an 8 px gap between the rows' choice boxes.
              #2165: a panel narrower than its 16rem (large text on a small phone) stacks them; see styles.css. */}
          {([
            ["Water", Waves, water, setWaterChoice, [["crystal", "Crystal"], ["simple", "Simple"]]],
            ["View", Box, view, setViewChoice, [["diorama", "Diorama"], ["overhead", "Overhead"]]],
            ["Board", Eye, boardLook, setBoardLook, [["jelly", "Jelly"], ["classic", "Classic"]]],
            // Owner 2026-12-01 ("Buttons should be on right side"): the sideways column's side. "Side", not "Buttons": a wider label squeezes Overhead past the 844x390 menu (button-system-prove).
            ...(phone && !portrait ? [["Side", ArrowLeftRight, side, setSide, [["left", "Left"], ["right", "Right"]]] as const] : []),
          ] as const).map(([name, Icon, now, choose, choices]) => (
            <div key={name} role="group" aria-label={name} data-testid={`${name.toLowerCase()}-toggle`} className="-mx-3 grid grid-cols-subgrid col-span-3 items-center px-3 py-1 text-body">
              <span className="flex flex-col items-center leading-none">
                <Icon className={ICON} />
                {name}
              </span>
              <span className="contents">
                {choices.map(([value, label]) => (
                  <Button key={value} size="sm" variant={now === value ? "default" : "ghost"} aria-pressed={now === value} className="min-w-11 px-1.5" onClick={() => (choose as (v: string) => void)(value)}>
                    {label}
                  </Button>
                ))}
              </span>
              {name === "Board" && boardFail && (
                <>
                  <span role="alert" className="col-span-2 mt-2 text-caption text-danger">{boardFail.text}</span>
                  <Button size="sm" variant="ghost" className="mt-2 min-w-11 px-1.5" onClick={boardFail.retry}>Retry</Button>
                </>
              )}
            </div>
          ))}
          </div>
          {mode === "online" && code ? (
            <Button variant="ghost" className={ROW} onClick={() => copy("code", code)}>
              <Copy className={ICON} /> {copied?.ok && copied.what === "code" ? "Copied" : `Copy code ${code}`}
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
          <Button ref={leaveRef} variant="ghost" className={ROW} onClick={confirm ? () => setAsking(true) : goTitle}>
            <LogOut className={ICON} /> Leave table
          </Button>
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
