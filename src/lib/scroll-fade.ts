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
      // #2257: an answer row held at the tray's foot (styles.css) lifts the shade onto its top edge; one in its own place leaves it.
      // Held: its bottom within the tray's bottom padding (14 px, 10 in the column) of where its sticky bottom holds it.
      const row = el.querySelector?.(".trade-answers,:scope>div:has(>[data-testid^=turn-ext])");
      el.toggleAttribute?.("data-pin-held", more && !!row && row.getBoundingClientRect().bottom + parseFloat(getComputedStyle(row).bottom) > el.getBoundingClientRect().bottom - 15);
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
