import { useLayoutEffect, useState } from "react";

// #402: true while the element has content scrolled out of view below its bottom edge.
// Returns a callback ref for the scroller (it may mount late) and the flag.
export function useMoreBelow(): [(el: HTMLElement | null) => void, boolean] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [more, setMore] = useState(false);
  useLayoutEffect(() => {
    if (!el) {
      setMore(false);
      return;
    }
    const update = () => {
      const more = el.scrollHeight - el.scrollTop - el.clientHeight > 1;
      setMore(more);
      if (!el.querySelector) return;
      // #2257: the pinned answer row (styles.css), never the quiet More time link or a vote with no buttons. Upright, the tray
      // keeps room for all of it (the vote is two lines at 200%); the column keeps its own floor. Held at the foot (its bottom
      // within the bottom padding, 14 px or 10 in the column, of where its sticky bottom holds it) the row takes the shade.
      const row = el.querySelector<HTMLElement>(".trade-answers,:scope>div:has(>button[data-testid^=turn-ext]:not([data-quiet]),>[data-testid=turn-extension-vote] button)");
      const floor = row && !el.classList.contains("hud-col") ? row.offsetHeight + 26 + "px" : "";
      if (el.style.minHeight != floor) el.style.minHeight = floor;
      el.toggleAttribute("data-pin-held", more && !!row && row.getBoundingClientRect().bottom + parseFloat(getComputedStyle(row).bottom) > el.getBoundingClientRect().bottom - 15);
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const resize = new ResizeObserver(update);
    resize.observe(el);
    const mutate = new MutationObserver(update);
    mutate.observe(el, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class", "style"] });
    return () => {
      el.removeEventListener("scroll", update);
      resize.disconnect();
      mutate.disconnect();
    };
  }, [el]);
  return [setEl, more];
}
