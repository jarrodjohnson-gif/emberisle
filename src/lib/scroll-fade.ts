import { createElement, Fragment, useLayoutEffect, useState, type ReactNode } from "react";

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
      // #2868: in the sideways column the newest event has two lines (data-wrap, styles.css) if that adds no scroll and
      // leaves the top rows no taller, so the hand stays put (a two-line title or large text leaves it one line). Not by the
      // line's own length: the card keeps one size from event to event.
      const line = el.querySelector && el.classList.contains("hud-col") && el.querySelector<HTMLElement>(".tray-event");
      if (line) {
        line.removeAttribute("data-wrap");
        const top = line.parentElement!, over = el.scrollHeight - el.clientHeight, tall = top.offsetHeight;
        line.setAttribute("data-wrap", "");
        if (el.scrollHeight - el.clientHeight > over || top.offsetHeight > tall) line.removeAttribute("data-wrap");
      }
      const below = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (!el.querySelector) return setMore(below > 1);
      const cs = getComputedStyle(el);
      // #2257: the pinned answer row (styles.css), never the quiet More time link or a vote with no buttons. Upright, the tray
      // keeps room for all of it (the vote is two lines at 200%); the column keeps its own floor. Held at the foot (its bottom
      // where its sticky bottom holds it, over the bottom padding) the row takes the shade; resting just above that, it does not (#2984).
      // #3016: on an upright phone the row sits in the tray's top line.
      const row = el.querySelector<HTMLElement>(".trade-answers,:is(:scope,.tray-clock[data-clock=top])>div:has(>button[data-testid^=turn-ext]:not([data-quiet]),>[data-testid=turn-extension-vote] button)");
      // #3223: on another player's turn a lone Fortune button (.tray-extra) ends the tray. While only the padding under it is out of
      // view nothing is cut, so there is no shade.
      const lone = !row && !el.classList.contains("hud-col") && !!el.lastElementChild?.matches(".tray-extra");
      const more = below > (lone ? parseFloat(cs.paddingBottom) + 1 : 1);
      setMore(more);
      const floor = row && !el.classList.contains("hud-col") ? row.offsetHeight + 26 + "px" : "";
      if (el.style.minHeight != floor) el.style.minHeight = floor;
      // A row taller than the room between the padding and its sticky line (the wrapped last-30-s link in the column at 200%)
      // is not pinned (data-pin-off): it stays in its own place and the shade stays at the foot.
      // Its sticky line: 56 px up over End turn in the column, else the foot (styles.css), read from the layout, not from
      // the row's own style, which a static row does not use.
      const lift = row && !row.matches(".trade-answers") && el.matches(".hud-col:has(>.end-footer)") ? 56 : 0;
      const off = !!row && row.offsetHeight > el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - lift + 1;
      el.toggleAttribute("data-pin-off", off);
      el.toggleAttribute("data-pin-held", more && !!row && !off && row.getBoundingClientRect().bottom + lift > el.getBoundingClientRect().bottom - parseFloat(cs.paddingBottom) - 1);
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const resize = new ResizeObserver(update);
    resize.observe(el);
    const mutate = new MutationObserver(update);
    mutate.observe(el, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class", "style", "data-big"] });
    return () => {
      el.removeEventListener("scroll", update);
      resize.disconnect();
      mutate.disconnect();
    };
  }, [el]);
  return [setEl, more];
}

// #3160: the player card's rows. On a phone's sheet (`pad`, its padding) they scroll in a box of their own that ends at the
// sheet's bottom border, and while there is more below they fade into the sheet at its foot (Fable, PR #3168).
export function SheetBody({ pad, children }: { pad?: string | undefined; children: ReactNode }) {
  const [ref, more] = useMoreBelow();
  if (!pad) return children;
  return createElement(Fragment, null,
    createElement("div", { ref, "data-testid": "menu-scroll", className: `@container flex flex-col gap-1 overflow-y-auto overscroll-contain ${pad}` }, children),
    more && createElement("div", { "data-testid": "menu-more", className: "pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-surface to-transparent" }));
}
