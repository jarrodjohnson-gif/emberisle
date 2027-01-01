// The table extras' line in the tray (docs/design/extras.md). Its own chunk: only a game with an extra on loads it.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useMomentUp } from "@/components/game/Dice";
import { RESOURCE_ICON, RESOURCE_PAINT } from "@/components/game/Hand";
import { SeatDot } from "@/components/game/SeatDot";
import { cards, pointsToWin, publicVP, teamOf, turnRules } from "@/lib/game/rules";
import { useGame } from "@/lib/game/store";
import { RESOURCES, RESOURCE_LABEL, type PlayerState } from "@/lib/game/types";
import { cn } from "@/lib/utils";
import "./extras-row.css";

// How much taller the line makes the tray, so the island keeps clear of it: one line of facts, or 44 px where a button can come,
// with its gap (on a computer also the 8 px that keep an offer the same height, extras-row.css). extras-ui-prove holds it to the live tray.
turnRules.tray = (on, phone) => {
  const line = on.includes("bottle") || on.includes("teams") ? 44 : on.includes("volcano") ? 20 : 0;
  return line && line + (phone ? 10 : 16);
};

// The sideways phone's column has room for the short words only (game-extras.css).
const Label = ({ long, short }: { long: string; short: string }) => <><span className="extras-long">{long}</span><span className="extras-short">{short}</span></>;

// The tray's line: how hot the volcano is, how long a dry run is, each pair's points, and the two things a player can do.
export function ExtrasRow({ me }: { me: PlayerState }) {
  const watching = useGame((s) => s.spectator);
  const state = useGame((s) => s.state)!;
  // #3234: the counts wait for your own dice to land, as the rest of the tray does.
  const seen = useMomentUp((s) => s.before)?.state ?? state;
  const dispatch = useGame((s) => s.dispatch);
  const [open, setOpen] = useState<"bottle" | "pass" | null>(null);
  // A picker closes when your own turn starts or ends. It stays open while the others play: a bottle opens on any turn.
  const at = state.current === me.id;
  const [openedAt, setOpenedAt] = useState(at);
  if (openedAt !== at) {
    setOpenedAt(at);
    setOpen(null);
  }
  const x = state.extras!;
  const playing = !watching && state.phase !== "over";
  const bottles = Math.min(x.bottles?.[me.id] ?? 0, seen.extras!.bottles?.[me.id] ?? 0);
  const mate = state.players.find((p) => p.id !== me.id && teamOf(state, me.id).includes(p.id));
  const canOpen = playing && bottles > 0 && state.phase !== "discard";
  const canPass = playing && !!mate && state.current === me.id && state.phase === "main" && cards(me) > 0;
  const picking = open === "bottle" ? canOpen && open : open === "pass" ? canPass && open : null;
  if (picking) {
    return (
      <div data-testid="extras-picker" role="group" aria-label={picking === "bottle" ? "Take one good" : `Pass goods to ${mate!.name}`} className="extras-row extras-pick">
        <p className="min-w-0">{picking === "bottle" ? "Take one good." : `Tap a good for ${mate!.name}.`}</p>
        <div className="extras-goods">
          {RESOURCES.map((r) => {
            const Icon = RESOURCE_ICON[r];
            const left = picking === "bottle" ? state.bank[r] : me.resources[r];
            return (
              <Button
                key={r}
                variant="secondary"
                data-testid={`extras-good-${r}`}
                aria-label={`${RESOURCE_LABEL[r]}, you have ${me.resources[r]}`}
                disabled={left < 1}
                className={cn("h-[44px] min-w-[44px] flex-1 border-0 px-0 ring-1 ring-inset ring-black/10 disabled:opacity-40", RESOURCE_PAINT[r])}
                onClick={() => {
                  if (picking === "pass") return dispatch({ type: "passGoods", to: mate!.id, resource: r });
                  if (dispatch({ type: "openBottle", resource: r }).ok) setOpen(null);
                }}
              >
                <Icon className="size-[16px]" aria-hidden />
                <span className="extras-held text-[13px] tabular-nums">{me.resources[r]}</span>
              </Button>
            );
          })}
        </div>
        <Button size="sm" variant="ghost" data-testid="extras-done" className="h-[44px] shrink-0 px-[12px] text-[14px]" onClick={() => setOpen(null)}>{picking === "bottle" ? "Later" : "Done"}</Button>
      </div>
    );
  }
  const facts: [string, string, string][] = [];
  const was = seen.extras!;
  if (was.heat !== undefined) facts.push(was.ash ? ["ash", "Ash", `${was.ash} roll${was.ash > 1 ? "s" : ""}`] : ["heat", "Volcano", `${was.heat}/5`]);
  if (was.dry && !watching) facts.push(["dry", "Dry rolls", `${was.dry[me.id] ?? 0}/5`]);
  // Last: a narrow tray has no room for a third line, and the ring on the land says it too.
  if (seen.hexes.some((h) => h.rich)) facts.push(["rich", "Rich soil", "+1"]);
  if (!facts.length && !x.teams && !canOpen) return null;
  return (
    <div data-testid="extras-row" className={cn("extras-row", !watching && (x.dry || x.teams) && "extras-tall")}>
      <div className="extras-facts">
      {x.teams?.map((team) => {
        const pair = team.map((id) => state.players.find((p) => p.id === id)!);
        const points = pair.reduce((n, p) => n + publicVP(state, p.id), 0);
        return (
          <span key={team[0]} data-testid="extras-team" className={cn("flex items-center gap-[4px] tabular-nums", team.includes(me.id) && !watching && "font-bold")}>
            <span className="sr-only">{pair.map((p) => p.name).join(" and ")}: </span>
            {pair.map((p) => <SeatDot key={p.id} color={p.color} className="size-[10px]" />)}
            {points}<span className="extras-goal font-normal text-muted">/{pointsToWin(state)}</span>
          </span>
        );
      })}
      {facts.map(([id, label, value]) => <span key={id} data-testid={`extras-${id}`} className="tabular-nums">{id === "dry" ? <Label long={label} short="Dry" /> : label} {value}</span>)}
      </div>
      {canOpen || canPass ? (
        <div className="extras-do">
          {canOpen ? <Button size="sm" variant="secondary" data-testid="open-bottle" aria-label={bottles > 1 ? `Open bottle, ${bottles} left` : "Open bottle"} onClick={() => setOpen("bottle")}><Label long="Open bottle" short="Bottle" />{bottles > 1 ? <span className="extras-count">· {bottles}</span> : null}</Button> : null}
          {canPass ? <Button size="sm" variant="secondary" data-testid="pass-goods" onClick={() => setOpen("pass")}><Label long="Pass goods" short="Give" /></Button> : null}
        </div>
      ) : null}
    </div>
  );
}
