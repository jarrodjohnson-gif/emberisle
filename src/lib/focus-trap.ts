// Keyboard half of aria-modal: Tab and Shift+Tab cycle inside `ref` while `active`, focus moves in on open and back to the opener on close.
import { useEffect, type RefObject } from "react";

// The open traps, newest first. Tab belongs to the newest.
let stack: RefObject<HTMLElement | null>[] = [];

function focusableIn(ref: RefObject<HTMLElement | null>): HTMLElement[] {
  return [...(ref.current?.querySelectorAll<HTMLElement>("a[href],button,input,select,textarea,[tabindex]") ?? [])].filter(
    (el) => !(el as HTMLButtonElement).disabled && el.tabIndex >= 0 && !el.closest("[hidden]"),
  );
}

function onKey(e: KeyboardEvent) {
  if (e.key == "Tab") {
    e.preventDefault();
    const items = focusableIn(stack[0]!);
    if (e.shiftKey) items.reverse();
    (items[items.indexOf(document.activeElement as HTMLElement) + 1] ?? items[0])?.focus();
  }
}

// #2548: a sheet is a fixed overlay, its first control sits in its header, and its opener was on screen when it opened.
// Neither focus may scroll the page behind: at 568x320 the sideways column scrolled 8 px and the hand slid up with it.
const focus = (el?: HTMLElement | null) => el?.focus({ preventScroll: true });

// `initial` is a selector for the element to focus on open; the first focusable one otherwise. `opener` is where focus
// goes back on close; whatever was focused on open otherwise (Safari does not focus a clicked button, #302).
export function useFocusTrap(ref: RefObject<HTMLElement | null>, active: boolean, initial?: string, opener?: HTMLElement | null) {
  useEffect(() => {
    if (active) {
      // Adding the same listener again does nothing, so nested sheets share one.
      addEventListener("keydown", onKey, true);
      stack = [ref, ...stack];
      const back = opener ?? (document.activeElement as HTMLElement | null);
      focus((initial && ref.current?.querySelector<HTMLElement>(initial)) || focusableIn(ref)[0]);
      return () => {
        stack = stack.filter((r) => r != ref);
        if (!stack[0]) removeEventListener("keydown", onKey, true);
        focus(back); // does nothing if the opener has left the page
      };
    }
    return undefined;
  }, [ref, active, initial, opener]);
}
