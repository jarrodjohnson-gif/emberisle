// #3331 (docs/design/sheets-home.md, "Motion"): a sheet rises 16 px and fades in, and sinks and fades out when it closes, on
// transform and opacity only (law 11). React takes a closed sheet off the page at once, so the table works again and focus
// goes back in that frame. What sinks is a copy without ids, roles or test ids, which takes no press and no focus.
// The open is CSS (`sheet-fade` and `sheet-rise` in styles.css); the close starts from wherever the sheet is, so it is not.
const IN = " var(--duration-base) var(--ease-out)";
const FADE = `sheet-fade${IN}`;
const RISE = `sheet-rise${IN}`;
const CLOSE = { duration: 150, easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "forwards" as const }; // --duration-quick, --ease-in
const LOW = "translateY(16px)";

let leaving: { of: Element; copy: HTMLElement; wash: boolean } | null = null;

function clear() {
  leaving?.copy.remove();
  leaving = null;
}

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function start(root: HTMLElement, wash: boolean) {
  const sheetOf = (el: HTMLElement) => (wash ? (el.firstElementChild as HTMLElement) : el);
  // StrictMode detaches and attaches a new sheet's ref once: that is not a close.
  const same = leaving?.of === root;
  // One sheet at a time (law 10). A backdrop that follows a backdrop starts at full strength, so the island does not flash.
  const follows = wash && !!leaving?.wash;
  clear();
  if (!same) {
    if (wash && !follows) {
      root.style.animation = FADE;
      sheetOf(root).style.animation = RISE;
    } else sheetOf(root).style.animation = `${FADE}, ${RISE}`;
  }
  return () => {
    if (still()) return;
    clear();
    const copy = root.cloneNode(true) as HTMLElement;
    for (const el of [copy, ...copy.querySelectorAll("*")]) for (const name of ["id", "role", "data-testid", "aria-labelledby"]) el.removeAttribute(name);
    copy.dataset.sheetLeaving = "";
    copy.inert = true;
    copy.ariaHidden = "true";
    copy.style.pointerEvents = "none";
    root.after(copy);
    const now = root.querySelectorAll("*");
    copy.querySelectorAll("*").forEach((el, i) => {
      if (now[i]!.scrollTop) el.scrollTop = now[i]!.scrollTop;
    });
    // From where it is: a sheet closed while it still rises sinks from there.
    const { opacity, transform } = getComputedStyle(sheetOf(root));
    if (wash) copy.animate({ opacity: [getComputedStyle(root).opacity, "0"] }, CLOSE);
    sheetOf(copy).animate({ opacity: [opacity, wash ? opacity : "0"], transform: [transform, LOW] }, CLOSE);
    leaving = { of: root, copy, wash };
    // A timer, not the animation's end, which a hidden tab may never report.
    setTimeout(() => leaving?.copy === copy && clear(), CLOSE.duration);
  };
}

// Refs. The first goes on a sheet's backdrop, whose first child is the sheet; the second on a sheet that has none.
export const washMotion = (backdrop: HTMLElement | null) => (backdrop ? start(backdrop, true) : undefined);
export const sheetMotion = (sheet: HTMLElement) => start(sheet, false);
