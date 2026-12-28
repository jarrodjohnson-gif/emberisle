import { CloudFog, Hash, Users } from "lucide-react";
import { ExtrasOptions } from "@/components/game/GameExtras";
import { OptionRow } from "@/components/game/OptionRow";
import { chunk } from "@/lib/lazy";
import { useGame } from "@/lib/game/store";

const WayfarerOptions = chunk(() => import("@/components/game/WayfarerOptions")).pick((m) => m.WayfarerOptions);

// The title's Game options.
export function GameOptions() {
  const rules = useGame((s) => s.wayfarerChoices);
  return <>
    <SeatChoice />
    <WayfarerOptions rules={{ ai: "on", online: "on", hotseat: "on", ...rules }} choose={useGame.getState().setWayfarerChoice} />
    <FogChoice />
    <NumberChoice />
    <ExtrasOptions />
  </>;
}

// #1609: the seats Play with bots and Pass and play deal. Five or six take the expanded island with paired turns.
function SeatChoice() {
  const count = useGame((s) => (s.seatCount === 5 || s.seatCount === 6 ? s.seatCount : 4));
  return (
    <div className="option-group">
      <OptionRow icon={Users} name="Seats" aria-label="Seats" value={count} onChange={(e) => {
        const n = Number(e.target.value);
        useGame.setState({ seatCount: n === 5 || n === 6 ? n : 4 });
      }}>
        {[4, 5, 6].map(n => <option key={n} value={n}>{n}</option>)}
      </OptionRow>
    </div>
  );
}

// #1156: how an online table opened here lays its number tokens. Fixed when the table opens, like the wayfarer.
function NumberChoice() {
  const value = useGame((s) => s.numberTokensChoice);
  return <>
    <OptionRow icon={Hash} name="Online numbers" className="option-row-long" aria-label="Online number tokens" aria-describedby="number-tokens-help" value={value} onChange={(e) => useGame.setState({ numberTokensChoice: e.target.value === "random" ? "random" : "official" })}>
      <option value="official">Official spiral</option><option value="random">Random</option>
    </OptionRow>
    <p id="number-tokens-help" className="option-help">Official spiral lays the numbers in the printed order. Random shuffles them, and no 6 or 8 touch.</p>
  </>;
}

// #2120: fog of war for an online table opened here; #2124: one shared veil. Fixed when the table opens.
// Practice and Pass and play are always Off.
function FogChoice() {
  const value = useGame((s) => s.fogChoice);
  return <div className="option-group">
    <OptionRow icon={CloudFog} name="Fog of war" aria-label="Online fog of war" aria-describedby="fog-help" value={value} onChange={(e) => useGame.setState({ fogChoice: e.target.value === "on" ? "on" : "off" })}>
      <option value="off">Off</option><option value="on">On</option>
    </OptionRow>
    <p id="fog-help" className="option-help">{value === "on" ? "Land unveils for all where anyone builds. Hidden tiles never leave the host." : "Full island for every seat."}</p>
  </div>;
}
