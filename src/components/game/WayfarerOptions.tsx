import type { WayfarerMode } from "@/lib/game/types";

// The title's closed settings body loads separately from the first-load index. The summary stays eager.
export function WayfarerOptions({ rules, choose }: {
  rules: Record<"ai" | "online" | "hotseat", WayfarerMode>;
  choose: (context: "ai" | "online" | "hotseat", mode: WayfarerMode) => void;
}) {
  const row = (context: "ai" | "online" | "hotseat", label: string) => (
    <label key={context} className="mt-2 flex min-h-11 items-center justify-between gap-2 text-sm">
      {label}
      <select aria-label={label + " wayfarer"} aria-describedby="wayfarer-help" value={rules[context]} onChange={e => choose(context, e.target.value as WayfarerMode)} className="h-11 w-32 min-w-0 max-w-full rounded-control border bg-surface px-2 text-fg">
        <option value="on">On</option><option value="off">Off</option>
      </select>
    </label>
  );
  return [
    row("ai", "Practice"),
    row("online", "Online"),
    row("hotseat", "Hotseat"),
    <p key="h" id="wayfarer-help" className="py-2 text-xs text-muted">Off never moves or blocks. Sevens still discard. Off fortunes add to the army.</p>,
  ];
}
