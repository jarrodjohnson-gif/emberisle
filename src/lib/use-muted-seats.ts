// The React side of the per-table mute list (src/lib/muted-seats.ts), shared by the chat chunk and the Sound panel chunk.
import { useEffect, useState } from "react";
import { MUTE_EVENT, MUTE_KEY, mutedByCode, readMutedSeats } from "@/lib/muted-seats";

// Muting is a browser preference, scoped to one table code; no message reaches the host.
export function useMutedSeats(code: string) {
  const [, bump] = useState<number | boolean>(0);
  const draw = () => bump((n) => !n);

  useEffect(() => {
    const syncStorage = (event: StorageEvent) => {
      const key = event.key;
      // A local copy keeps the prefix out of this chunk. A direct compare is folded into the literal.
      let pref = MUTE_KEY;
      if (key === null) {
        mutedByCode.clear();
        draw();
        return;
      }
      const changed = key.slice(pref.length);
      if (pref + changed != key) return;
      mutedByCode.delete(changed);
      if (changed == code) draw();
    };
    window.addEventListener(MUTE_EVENT, draw);
    window.addEventListener("storage", syncStorage);
    return () => {
      window.removeEventListener(MUTE_EVENT, draw);
      window.removeEventListener("storage", syncStorage);
    };
  }, [code]);

  const toggle = (seat: string) => {
    if (!code || !seat) return;
    const next = new Set(readMutedSeats(code));
    next.has(seat) ? next.delete(seat) : next.add(seat);
    // The mute event's listener redraws this hook, so a second bump here only repeats that render.
    mutedByCode.set(code, [...next]);
    try {
      localStorage.setItem(MUTE_KEY + code, JSON.stringify([...next]));
    } catch {
      // The in-memory preference still applies and syncs to this tab's chat and reaction views.
    }
    window.dispatchEvent(new Event(MUTE_EVENT));
  };

  return { muted: new Set(readMutedSeats(code)), toggle };
}
