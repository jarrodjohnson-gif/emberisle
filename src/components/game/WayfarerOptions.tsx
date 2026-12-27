import type { WayfarerMode } from "@/lib/game/types";

// The title's closed settings body loads separately from the first-load index. The summary stays eager.
export function WayfarerOptions({ rules, choose }: {
  rules: Record<"ai" | "online" | "hotseat", WayfarerMode>;
  choose: (context: "ai" | "online" | "hotseat", mode: WayfarerMode) => void;
}) {
  const row = (context: "ai" | "online" | "hotseat", label: string) => (
    <label className="mt-2 flex min-h-11 items-center justify-between gap-2 text-sm">
      {label}
      <select aria-label={label + " wayfarer"} aria-describedby="wayfarer-help" value={rules[context]} onChange={e => choose(context, e.target.value as WayfarerMode)} className="h-11 w-32 min-w-0 max-w-full rounded-control border bg-surface px-2 text-fg">
        <option value="on">On</option><option value="off">Off</option>
      </select>
    </label>
  );
  // #3154: the legend is the visible heading, and a screen reader says it on the way in to the three switches.
  // Its 1rem comes out of the first row's margin and the help line's padding, so the card scrolls no further.
  return (
    <fieldset className="min-w-0">
      <legend className="-mb-2 text-xs font-semibold">Wayfarer moves</legend>
      {row("ai", "Practice")}
      {row("online", "Online")}
      {row("hotseat", "Pass and play")}
      <p id="wayfarer-help" className="py-1 text-xs text-muted">Off: the wayfarer never moves or blocks. Sevens still discard, and its fortunes add to the army.</p>
    </fieldset>
  );
}
