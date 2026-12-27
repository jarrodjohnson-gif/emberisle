import type { ReactNode } from "react";
import { wayfarerRules } from "@/lib/game/fortunes";
import type { WayfarerMode } from "@/lib/game/types";

// #3343: How to play after its Goal line, one block per subject: a bold lead word and at most two sentences.
function Block({ lead, text }: { lead: string; text: string }) {
  return (
    <div>
      <h3 className="inline font-semibold">{lead}</h3> <p className="inline">{text}</p>
    </div>
  );
}

// `children` is the row of costs under Build: its chips live in the sheets chunk, with the Costs card.
export function SetupReference({ mode, children }: { mode: WayfarerMode; children: ReactNode }) {
  return (
    <>
      <Block lead="Your turn" text="Roll: each hex with that number pays every outpost touching it 1 good, a stronghold 2. Then trade and build." />
      <Block lead="Build" text="Outposts go on your paths, at least 2 paths from any building. A stronghold replaces an outpost." />
      {children}
      <Block lead="Trade" text="Swap with players, or give the bank 4 of one good for 1 (4:1). A dock you build on gives 3:1 or 2:1." />
      <Block lead="A 7" text={wayfarerRules(mode)} />
      <Block lead="Fortunes" text="Secret cards: one-time powers and hidden points. Play one a turn, never the turn you buy it." />
      <Block lead="Bonuses" text="2 points each for longest path (5 or more) and largest army (3 or more Wayfarers played)." />
      <Block lead="Setting up" text="Highest roll first (rematch: last winner), place an outpost and path, then again in reverse; your second outpost collects 1 good per hex." />
    </>
  );
}
