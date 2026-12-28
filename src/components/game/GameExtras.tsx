// The table extras' own UI (docs/design/extras.md), part of the options chunk: the switches in Game options, what is on in the lobby and
// in How to play, and the line in the tray that says where each one stands. The title loads it with Game options.
import { useState } from "react";
import { BottleWine, Flag, Flame, Handshake, Swords } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useMomentUp } from "@/components/game/Dice";
import { RESOURCE_ICON, RESOURCE_PAINT } from "@/components/game/Hand";
import { SeatDot } from "@/components/game/SeatDot";
import { cards, pointsToWin, publicVP, teamOf } from "@/lib/game/rules";
import { useGame } from "@/lib/game/store";
import { RESOURCES, RESOURCE_LABEL, type Extra, type PlayerState } from "@/lib/game/types";
import { cn } from "@/lib/utils";
import "./game-extras.css";

// Each extra's name and its whole rule, in the order they are listed. The numbers are extras.ts's and rules.ts's.
export const EXTRA_TEXT: [Extra, string, string][] = [
  ["volcano", "Volcano", "Every fifth 7, the wastes erupt. The lands around them pay nothing for 4 rolls, then pay one extra the next time their number comes up."],
  ["teams", "Two against two", "Four players. Partners sit across from each other, add their points together and can pass goods on their turn. The first pair to 17 wins, or 12 in a game to 7."],
  ["bottle", "Message in a bottle", "After 5 rolls that pay you nothing, a bottle washes up. Open it for one good of your choice."],
  ["flag", "Champion's flag", "In a rematch, the last winner flies a gold flag."],
  ["rivals", "Rivalries", "Online. Tap a friend's name in the lobby to see who leads. You both need a profile."],
];

const EXTRA_ICON = { volcano: Flame, teams: Handshake, bottle: BottleWine, flag: Flag, rivals: Swords };

// Game options: five switches, all off until pressed, in the calm rows of its other settings (OptionRow.tsx).
export function ExtrasOptions() {
  const on = useGame((s) => s.extrasChoice);
  return (
    <fieldset data-testid="extras-options" className="option-group min-w-0">
      <legend className="option-legend">Extras</legend>
      {EXTRA_TEXT.map(([extra, name, rule]) => {
        const Icon = EXTRA_ICON[extra];
        return (
          <label key={extra} className="extras-option">
            <input
              type="checkbox"
              role="switch"
              data-testid={`extra-${extra}`}
              aria-label={name}
              aria-describedby={`extra-${extra}-help`}
              checked={on.includes(extra)}
              onChange={(e) => useGame.setState({ extrasChoice: e.target.checked ? [...on, extra] : on.filter((x) => x !== extra) })}
            />
            <Icon />
            {name}
            <span className="extras-switch" aria-hidden="true" />
            <span id={`extra-${extra}-help`} className="extras-rule">{rule}</span>
          </label>
        );
      })}
    </fieldset>
  );
}

const names = (on: Extra[]) => EXTRA_TEXT.filter(([x]) => on.includes(x)).map(([, name]) => name);

// The lobby says what the table plays with, and who is with whom once four are seated.
// It sits under the lobby's button bar, over the 20 px of card colour the bar paints below itself.
export function ExtrasNote() {
  const on = useGame((s) => s.tableExtras);
  const seats = useGame((s) => s.seats);
  const target = useGame((s) => (s.tableVictoryTarget === 7 ? 12 : 17));
  const pair = (a: number) => `${seats[a]!.name} and ${seats[a + 2]!.name}`;
  return (
    <p data-testid="lobby-extras" className="relative z-[3] shrink-0 break-words px-1 py-1 text-xs text-muted">
      Extras: {names(on).join(", ")}.
      {on.includes("teams") ? ` ${seats.length === 4 ? `${pair(0)} play ${pair(1)}, to ${target} points a pair.` : "Pairs need exactly four players."}` : null}
    </p>
  );
}

// How to play: the rule of each extra on in this game, at this table or picked for the next one.
export function ExtrasHelp() {
  const on = useGame((s) => (s.state ? s.state.extras?.on : s.screen === "lobby" ? s.tableExtras : s.extrasChoice));
  return EXTRA_TEXT.filter(([x]) => on?.includes(x)).map(([x, name, rule]) => <div key={x} data-testid={`help-${x}`}><h3 className="inline font-semibold">{name}</h3> <p className="inline">{rule}</p></div>);
}

// The rivals extra: your games against this player, the leader first, and the run that is still going.
export function Versus({ name, won, lost, streak }: { name: string; won: number; lost: number; streak: number }) {
  const lead = won > lost ? "You lead" : `${name} leads you`;
  const run = Math.abs(streak);
  return (
    <div data-testid="rival-record" className="mt-3 border-t border-border pt-3">
      {won + lost === 0 ? <p className="text-muted">No games between you yet.</p> : (
        <>
          <p className="break-words text-base font-semibold tabular-nums">{won === lost ? `You are level at ${won} each.` : `${lead} ${Math.max(won, lost)} to ${Math.min(won, lost)}.`}</p>
          {run > 1 ? <p className="break-words text-muted">{streak > 0 ? "You" : name} won the last {run}.</p> : null}
        </>
      )}
    </div>
  );
}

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
