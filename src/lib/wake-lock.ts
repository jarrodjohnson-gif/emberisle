// #3100: a seat in a running online game keeps the phone's screen on (Screen Wake Lock), so waiting for the others does not lock
// the phone, drop the connection and hand the seat to a bot. main.tsx starts it; it only reads the store. A reconnect keeps the
// game's state, so the lock stays through it. The browser drops the lock itself whenever the page is hidden.
import { useGame } from "@/lib/game/store";

type GameStore = ReturnType<typeof useGame.getState>;

const seated = ({ screen, mode, spectator, state }: GameStore) =>
  screen === "play" && mode === "online" && !spectator && !!state && state.phase !== "over";

let on = false;
let lock: WakeLockSentinel | undefined;
let asking = false;
let again = false;

// Asks once for each game start and each return to the page: a refusal (low battery, no HTTPS, no support) is not retried before then.
async function ask() {
  if (!on || document.hidden || (lock && !lock.released)) return;
  if (asking) {
    again = true;
    return;
  }
  asking = true;
  again = false;
  try {
    lock = await navigator.wakeLock.request("screen");
  } catch { /* the screen locks as it always did */ }
  asking = false;
  if (!on) free();
  else if (again) void ask();
}

function free() {
  lock?.release().catch(() => {});
  lock = undefined;
}

function sync(s: GameStore) {
  if (seated(s) === on) return;
  on = !on;
  if (on) {
    document.addEventListener("visibilitychange", ask);
    void ask();
  } else {
    document.removeEventListener("visibilitychange", ask);
    free();
  }
}

useGame.subscribe(sync);
sync(useGame.getState());
