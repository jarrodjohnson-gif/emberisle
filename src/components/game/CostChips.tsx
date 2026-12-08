// A build's cost as one chip per good, painted like its hand card. As on the board game's card, a chip alone means one
// and carries its count only above that. With a hand, a good the hand is short of rings in #b23a2e. The Costs card is
// the only caller; the build button reads the same COST table through buildStatus.
import { RESOURCE_ICON, RESOURCE_PAINT } from "@/components/game/Hand";
import { shortfall, type Price } from "@/components/game/BuildCost";
import { COST, RESOURCES, type Resource } from "@/lib/game/types";
import { cn } from "@/lib/utils";

export function CostChips({ kind, hand, className }: { kind: Price; hand?: Record<Resource, number>; className?: string }) {
  const cost = COST[kind];
  if (!cost) return null;
  const short = hand ? shortfall(hand, kind) : {};
  return (
    <span aria-hidden className={cn("inline-flex items-center gap-0.5", className)}>
      {RESOURCES.filter((r) => cost[r]).map((r) => {
        const Icon = RESOURCE_ICON[r];
        const missing = short[r];
        return (
          <span key={r} data-testid={`cost-${kind}-${r}`} data-short={missing} className="relative inline-flex">
            <span
              className={cn(
                "inline-flex h-5 items-center gap-0.5 rounded-[6px] px-1 text-caption tabular-nums ring-1 ring-inset ring-black/10",
                RESOURCE_PAINT[r],
                missing && "ring-2 ring-[#b23a2e]",
              )}
            >
              <Icon className="size-3" />
              {(cost[r] ?? 0) > 1 ? cost[r] : null}
            </span>
          </span>
        );
      })}
    </span>
  );
}
