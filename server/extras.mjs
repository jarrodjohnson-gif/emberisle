// The table extras on the host (docs/design/extras.md): the setting a table opens with, and what it means for who may sit
// down. The rules are src/lib/game/extras.ts. A table with every extra off carries no field, on the wire or on disk.
import { readExtras } from "../src/lib/game/extras.ts";

export const extrasTag = (room) => (room.extras?.length ? { extras: room.extras } : {});
export const loadExtras = (saved) => (readExtras(saved).length ? { extras: readExtras(saved) } : {});
// A hello that opens a table names known extras only, each once.
export const badExtras = (value) => value !== undefined && !(Array.isArray(value) && readExtras(value).length === value.length);
// A page without `extras` cannot play their rules: it is refused at a table with one on, before anything of the room reaches it.
export const canExtras = (msg) => Array.isArray(msg.caps) && msg.caps.includes("extras");

// The rivals extra: what the win screen says when this win ended someone's run against the winner. Read once, before the
// game is recorded, so the record holds only earlier games. Guests and bots have no record.
export function runEnded(room, profiles) {
  if (!room.extras?.includes("rivals")) return undefined;
  const rows = room.roster.players;
  const winner = rows.find((p) => p.pid === room.game.winner);
  const mate = room.game.extras?.teams?.find((t) => t.includes(winner?.pid)) ?? [];
  const runs = rows
    .filter((p) => winner?.profileId && p.profileId && p !== winner && !mate.includes(p.pid))
    .map((p) => ({ name: p.name, run: -profiles.versus(winner.profileId, p.profileId).streak }))
    .filter((r) => r.run > 1)
    .sort((a, b) => b.run - a.run);
  return runs[0] && `${winner.name} ended ${runs[0].name}'s run of ${runs[0].run} wins between them.`;
}
