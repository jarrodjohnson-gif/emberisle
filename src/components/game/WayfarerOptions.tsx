import { Bot, Globe, Smartphone, type LucideIcon } from "lucide-react";
import { OptionRow } from "@/components/game/OptionRow";
import type { WayfarerMode } from "@/lib/game/types";

// The title's closed settings body loads separately from the first-load index. The summary stays eager.
export function WayfarerOptions({ rules, choose }: {
  rules: Record<"ai" | "online" | "hotseat", WayfarerMode>;
  choose: (context: "ai" | "online" | "hotseat", mode: WayfarerMode) => void;
}) {
  const row = (context: "ai" | "online" | "hotseat", label: string, icon: LucideIcon) => (
    <OptionRow icon={icon} name={label} className="mt-2" aria-label={label + " wayfarer"} aria-describedby="wayfarer-help" value={rules[context]} onChange={e => choose(context, e.target.value as WayfarerMode)}>
      <option value="on">On</option><option value="off">Off</option>
    </OptionRow>
  );
  // #3154: the legend is the visible heading, and a screen reader says it on the way in to the three switches.
  // Its 1rem comes out of the first row's margin and the help line's padding, so the card scrolls no further.
  return (
    <fieldset className="option-group min-w-0">
      <legend className="option-legend">Wayfarer moves</legend>
      {row("ai", "Practice", Bot)}
      {row("online", "Online", Globe)}
      {row("hotseat", "Pass and play", Smartphone)}
      <p id="wayfarer-help" className="option-help">Off: the wayfarer never moves or blocks. Sevens still discard, and its fortunes add to the army.</p>
    </fieldset>
  );
}
