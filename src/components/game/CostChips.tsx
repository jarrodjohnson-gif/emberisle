// A build's cost as one chip per good, painted like its hand card. As on the board game's card, a chip alone means one
// and carries its count only above that. The Costs card is the only caller; the build button reads the same COST table
// through buildStatus.
import { RESOURCE_ICON, RESOURCE_PAINT } from "@/components/game/Hand";
import type { Price } from "@/components/game/BuildCost";
import { COST, RESOURCES } from "@/lib/game/types";

export function CostChips({ kind }: { kind: Price }) {
  const cost = COST[kind];
  if (!cost) return null;
  return (
    <span aria-hidden className="inline-flex items-center gap-0.5">
      {RESOURCES.filter((r) => cost[r]).map((r) => {
        const Icon = RESOURCE_ICON[r];
        return (
          <span key={r} data-testid={`cost-${kind}-${r}`} className="relative inline-flex">
            <span className={`inline-flex h-5 items-center gap-0.5 rounded-[6px] px-1 text-caption tabular-nums ring-1 ring-inset ring-black/10 ${RESOURCE_PAINT[r]}`}>
              <Icon className="size-3" />
              {cost[r]! > 1 ? cost[r] : null}
            </span>
          </span>
        );
      })}
    </span>
  );
}
