// #442: the table's one top-right control. A 44 px quiet "…" button opens a small sheet holding what the top chrome used
// to spread out: the turn number and watcher count, How to play, Costs, Sound, the table code (online), Copy log (#899, online) and Leave table.
// A watcher's own "Watching" chip stays in the header beside the button (docs/design/spectator.md), not in here.
// Opens with focus on the first row; Escape, a pointerdown outside or focus leaving closes it, and Escape puts the focus
// back on the button. Leaving an online seat asks first (the seat goes to a bot for good), and so does leaving hotseat (#1449:
// the game ends, with nothing saved); Stay, Escape or 5 s cancels.
// #669: Sound opens the Sound panel (SoundSheet.tsx) in the same place, with every level showing; Back and Escape return to the rows.
import { useCallback, useEffect, useRef, useState } from "react";
import { Ellipsis } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConnectionOverlay, GameLog, gameLog as logSheet, soundSheet, TableMenuPanel, tableMenuPanel } from "@/components/game/chunks";
import { TrayFailed } from "@/components/game/TrayFailed";
import { useCopy } from "@/components/game/CopyText";
import { useGame } from "@/lib/game/store";
import { play } from "@/lib/sound";
import { OPEN_SOUND_EVENT } from "@/lib/sound-settings";
import { LazyBoundary } from "@/lib/lazy";

export function TableMenu() {
  const state = useGame((s) => s.state)!;
  const mode = useGame((s) => s.mode);
  const spectator = useGame((s) => s.spectator);
  const { state: copied, copy, reset } = useCopy<"code" | "log">();
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [sound, setSound] = useState(false);
  const [log, setLog] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const leaveRef = useRef<HTMLButtonElement>(null);
  const stayRef = useRef<HTMLButtonElement>(null);
  const confirm = (mode === "online" || mode === "hotseat") && !spectator && state.phase !== "over";

  // Set by Stay, Escape and the timer: the Leave row is back on the next render, and takes the focus then.
  const refocusLeave = useRef(false);

  const close = (refocus: boolean) => {
    reset();
    setOpen(false);
    setAsking(false);
    if (refocus) trigger.current?.focus();
  };
  const back = () => setSound(false);
  // The log chunk could not load: the sheet never took the focus, so the menu button gets it back; the next press tries again.
  const closeLog = useCallback(() => {
    setLog(false);
    trigger.current?.focus();
  }, []);
  const stay = () => {
    refocusLeave.current = true;
    setAsking(false);
  };

  // #2993: the panel is fetched with the table, so it is in memory before the first press.
  useEffect(() => void tableMenuPanel.prefetch(), []);

  // The chunk is fetched as the menu opens, so Sound shows at once when it is pressed.
  useEffect(() => {
    if (!open) {
      setSound(false);
      return;
    }
    void soundSheet.prefetch();
    void logSheet.prefetch();
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (sheet.current?.contains(t) || trigger.current?.contains(t)) return;
      reset();
      setOpen(false);
      setAsking(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  // Capture phase, so this Escape closes only the menu (or only the question) and nothing behind it hears the key
  // (see Hud's useEscapeDisarm for the order).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      play("ui_back");
      if (asking) stay();
      else if (sound) back();
      else close(true);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, asking, sound]);

  // The Mute players list in the chat (Chat.tsx) points here.
  useEffect(() => {
    const show = () => {
      reset();
      setAsking(false);
      setLog(false);
      setSound(true);
      setOpen(true);
    };
    window.addEventListener(OPEN_SOUND_EVENT, show);
    return () => window.removeEventListener(OPEN_SOUND_EVENT, show);
  }, []);

  useEffect(() => {
    if (!asking) {
      if (refocusLeave.current) leaveRef.current?.focus();
      refocusLeave.current = false;
      return;
    }
    stayRef.current?.focus();
    const timer = setTimeout(stay, 5000);
    return () => clearTimeout(timer);
  }, [asking]);

  useEffect(() => {
    if (!confirm && asking) stay();
  }, [confirm, asking]);

  return (
    <div className="relative">
      {mode === "online" ? <LazyBoundary failed={null}><ConnectionOverlay /></LazyBoundary> : null}
      <Button
        ref={trigger}
        variant="ghost"
        size="icon"
        className="size-11 bg-glass backdrop-blur-md"
        aria-label="Table menu"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="table-menu"
        onClick={() => (open ? close(false) : setOpen(true))}
      >
        <Ellipsis className="size-5" />
      </Button>
      {open ? (
        <LazyBoundary failed={<TrayFailed close={() => close(true)} />}>
          <TableMenuPanel {...{ sheet, trigger, stayRef, leaveRef, asking, sound, confirm, copied, copy, reset, close, back, stay, setAsking, setSound, setLog }} built={__BUILD_TIME__} />
        </LazyBoundary>
      ) : null}
      {log ? (
        <LazyBoundary failed={<TrayFailed close={closeLog} />}>
          <GameLog opener={trigger.current} onClose={() => setLog(false)} />
        </LazyBoundary>
      ) : null}
    </div>
  );
}
