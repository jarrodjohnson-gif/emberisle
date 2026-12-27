import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { loadingScreen, online } from "@/components/game/chunks";
import { EmberisleApp } from "@/components/game/EmberisleApp";
import { useGame } from "@/lib/game/store";
import "./styles.css";

// Phone haptics must be ready before either restored network events or the first interactive tap.
// This async function leaves the entry module synchronous, so the lazy module can share its React imports.
void (async () => {
  try {
    if (matchMedia("(pointer: coarse)").matches && typeof navigator.vibrate === "function") {
      await Promise.race([import("./lib/haptics"), new Promise(resolve => setTimeout(resolve, 3000))]);
    }
  } catch { /* the optional motor must not prevent the game from loading */ }
  // The dial still starts before React, in parallel with the first render and island load (#196/#543).
  if (useGame.getState().rejoinTable()) void online.prefetch();
  // #3152: index.html's wordmark stays up until the loading screen can take its place in one frame, not a blank page.
  if (!useGame.getState().restoring) await loadingScreen.prefetch();
  createRoot(document.getElementById("root")!).render(
    <StrictMode><EmberisleApp /></StrictMode>,
  );
})();
