// #3428 (docs/design/sheets-home.md, "The goods row"): on an upright phone or tablet a sheet covers the tray, so the sheets you
// spend from (Build, Costs, Fortunes) show the hand's five counts under their title. Elsewhere the hand stays in view and
// styles.css hides the row. It steps aside when it would make its sheet scroll.
import { useLayoutEffect, useRef } from "react";
import { RESOURCE_ICON } from "@/components/game/ResourceSymbols";
import { RESOURCES, RESOURCE_LABEL, type PlayerState } from "@/lib/game/types";

export function GoodsRow({ me }: { me: PlayerState | undefined }) {
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const sheet = el.parentElement!;
    const fit = () => {
      el.hidden = false;
      el.hidden = [sheet, ...sheet.children].some((box) => box !== el && box.scrollHeight > box.clientHeight + 1 && getComputedStyle(box).overflowY === "auto");
    };
    fit();
    addEventListener("resize", fit);
    return () => removeEventListener("resize", fit);
  });
  // A watcher holds no goods.
  if (!me?.resources) return null;
  return (
    <div ref={row} role="list" data-testid="sheet-goods" aria-label="Your goods" className="goods-row">
      {RESOURCES.map((r) => {
        const Icon = RESOURCE_ICON[r];
        return (
          <div key={r} role="listitem" data-good={r} className={`goods-${r}`}>
            <Icon aria-hidden />
            <b>{me.resources[r]}</b>
            <span>{RESOURCE_LABEL[r]}</span>
          </div>
        );
      })}
    </div>
  );
}
