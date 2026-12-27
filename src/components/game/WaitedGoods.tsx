import { Fragment, useLayoutEffect, useRef } from "react";
import { RESOURCE_ICON } from "@/components/game/ResourceSymbols";
import { RESOURCE_LABEL, RESOURCES, type Resource } from "@/lib/game/types";

export type GoodsChange = { good: Resource; n: number }[];

// #3236: what a hand gained and lost between two counts, in the hand's own order.
export function goodsChange(was: Record<Resource, number>, now: Record<Resource, number>): GoodsChange {
  return RESOURCES.map((good) => ({ good, n: now[good] - was[good] })).filter((c) => c.n !== 0);
}

// "While you waited: +2 wood, −1 stone" in the tray's newest-event line. A good is never cut: when it does not all fit, the lead
// goes, then each good's word gives way to its icon in the hand, then the last goods go for a "…" (styles.css, by data-fit). A
// screen reader has all of it in words at every step.
export function WaitedGoods({ change }: { change: GoodsChange }) {
  const lead = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const line = lead.current!.parentElement!;
    const goods = [...line.querySelectorAll<HTMLElement>("[data-waited-good]")];
    const more = line.querySelector<HTMLElement>(".waited-more")!;
    const show = (fit: string, count: number) => {
      line.dataset["fit"] = fit;
      goods.forEach((g, i) => g.toggleAttribute("data-left-out", i >= count));
    };
    const fits = (last: HTMLElement) => {
      const box = line.getBoundingClientRect(), end = last.getBoundingClientRect();
      return end.right <= box.right + 0.1 && end.bottom <= box.bottom + 2;
    };
    const update = () => {
      for (const fit of ["all", "goods", "icons"]) {
        show(fit, goods.length);
        if (fits(goods.at(-1)!)) return;
      }
      for (let count = goods.length - 1; count > 0; count--) {
        show("some", count);
        if (fits(more)) return;
      }
    };
    update();
    // The row's width, and the sideways column's second line (scroll-fade.ts sets data-wrap) or an offer closing over the line.
    const resize = new ResizeObserver(update);
    resize.observe(line.parentElement!);
    const wrap = new MutationObserver(update);
    wrap.observe(line, { attributes: true, attributeFilter: ["data-wrap", "hidden"] });
    return () => {
      resize.disconnect();
      wrap.disconnect();
      delete line.dataset["fit"];
    };
  }, [change.map((c) => c.good + c.n).join()]);
  return (
    <>
      <span ref={lead} className="waited-lead">While you waited: </span>
      {change.map(({ good, n }, i) => {
        const Icon = RESOURCE_ICON[good];
        return (
          <Fragment key={good}>
            <span data-waited-good={good} className={`goods-${good}`}>
              {n > 0 ? "+" : "−"}{Math.abs(n)}
              <Icon className="goods-icon" aria-hidden />
              <span className="waited-word"> {RESOURCE_LABEL[good].toLowerCase()}{i < change.length - 1 ? "," : ""}</span>
            </span>
            {i < change.length - 1 ? " " : null}
          </Fragment>
        );
      })}
      <span aria-hidden className="waited-more" />
    </>
  );
}
