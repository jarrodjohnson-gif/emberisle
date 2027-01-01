// The table extras' own UI (docs/design/extras.md), part of the options chunk: the switches in Game options, what is on in the lobby and
// in How to play, and a rival's record. The title loads it with Game options. The line in the tray is ExtrasRow.tsx.
import { BottleWine, Flag, Flame, Swords, Trophy } from "lucide-react";
import { useGame } from "@/lib/game/store";
import type { Extra } from "@/lib/game/types";
import "./game-extras.css";

// Each extra's name and its whole rule, in the order they are listed. The numbers are extras.ts's and rules.ts's.
export const EXTRA_TEXT: [Extra, string, string][] = [
  ["volcano", "Volcano", "Every fifth 7, the wastes erupt. The lands around them pay nothing for 4 rolls, then pay one extra the next time their number comes up."],
  ["teams", "Two against two", "Four players. Partners sit across from each other, add their points together and can pass goods on their turn. The first pair to 17 wins, or 12 in a game to 7."],
  ["bottle", "Message in a bottle", "After 5 rolls that pay you nothing, a bottle washes up. Open it for one good of your choice."],
  ["flag", "Champion's flag", "In a rematch, the last winner flies a gold flag."],
  ["rivals", "Rivalries", "Online. Tap a friend's name in the lobby to see who leads. You both need a profile."],
];

const EXTRA_ICON = { volcano: Flame, teams: Swords, bottle: BottleWine, flag: Flag, rivals: Trophy };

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
