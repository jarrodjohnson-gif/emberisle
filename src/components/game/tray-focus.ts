import { useLayoutEffect, useRef, type FocusEvent } from "react";

// Track focus inside a tray row and restore it to the tray when the row leaves (#1592).
export function useTrayFocus() {
  const had = useRef(false);
  // Return focus to Trade if present, else End turn, when a tray row ends (#1592).
  const restore = () => {
    if (!had.current) return;
    had.current = false;
    let tries = 0;
    const settle = () => {
      const at = document.activeElement;
      // An overlay is open, or focus is already on something outside the rows ("body *": the page itself doesn't count).
      if (
        tries++ > 30 ||
        document.querySelector("[role=dialog],[data-testid=chat-sheet],[data-testid=sound-sheet],[data-testid=player-menu]") ||
        (at?.closest("body *") && !at.closest(".trade-dock,.discard-pick,.take-row"))
      ) return;
      const visible = [...document.querySelectorAll<HTMLButtonElement>("[data-hud-stack] button")].filter((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 1 && r.height > 1 && getComputedStyle(b).visibility != "hidden" && !b.closest(".sr-only,[hidden]");
      });
      const target = visible.find((b) => b.textContent!.includes("Trade")) ?? visible.find((b) => b.textContent!.trim() == "End turn");
      if (target) target.focus();
      else if (tries < 15 || !document.querySelector("[data-hud-stack]")) requestAnimationFrame(settle);
    };
    requestAnimationFrame(settle);
  };
  const enter = () => { had.current = true; };
  useLayoutEffect(() => restore, []);
  return {
    restore,
    props: {
      onFocusCapture: enter,
      onPointerDownCapture: enter,
      onBlurCapture: (e: FocusEvent) => {
        had.current &&= e.currentTarget.contains((e.relatedTarget as Node | null) ?? e.currentTarget);
      },
    },
  };
}
