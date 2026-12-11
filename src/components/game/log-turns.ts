// The log grouped into turns, for the log sheet (GameLog.tsx) and the log card over a tall sideways column (GapLog.tsx, #2018).
// Its own module, so the card does not pull the sheet into its chunk.
export type Turn = { name: string; sum?: number; lines: string[] };

// rules.ts writes "<name>'s turn." as a turn starts and "<name> rolled <sum>!" for its roll. When a bot ends a turn, ai.ts
// (logBotAction) puts "Bot passed for <seat>; " in front of that turn line, in practice and for a host's stand-in bot: the
// heading is still the next seat's name. The first turn of a game has no turn line, and a full log may have dropped one,
// so a roll with no open heading of its own starts that seat's turn.
export function turnsOf(lines: { text: string }[]): Turn[] {
  const turns: Turn[] = [{ name: "", lines: [] }];
  for (const { text } of lines) {
    const turn = turns[0]!;
    const start = /^(?:Bot passed for [^;]+; )?(.+)'s turn\.$/.exec(text);
    const roll = /^(.+) rolled (\d+)!$/.exec(text);
    if (start) turns.unshift({ name: start[1]!, lines: [] });
    else if (roll && roll[1] === turn.name && !turn.sum) turn.sum = Number(roll[2]);
    else if (roll) turns.unshift({ name: roll[1]!, sum: Number(roll[2]), lines: [] });
    else {
      // The roll's gain line is "<gains; gains> — <name>'s roll<; a short bank>.": under that seat's own heading the roll
      // need not be named again, and each seat's gain gets its own line.
      const [gains, rest] = turn.name ? text.split(` — ${turn.name}'s roll`) : [text];
      if (rest === undefined) turn.lines.push(text);
      else turn.lines.push(...gains!.split("; ").map((g) => `${g}.`), ...(rest.length > 1 ? [`T${rest.slice(3)}`] : []));
    }
  }
  return turns.filter((t) => t.name || t.lines.length);
}
