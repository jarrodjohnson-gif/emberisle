// #1923 (docs/design/payout-flight.md, "Goods and destinations"): where a payout good may land, and the centre text it must not
// cover. Read from the page, never from the hand's contents: a resource icon's rectangle and the seat it belongs to (the
// hand dock's data-seat), nothing else. Loaded with the flights (payout-flight.ts), so the first load carries none of it.
import type { Resource } from "@/lib/game/types";

export type Rect = { left: number; top: number; right: number; bottom: number };

// The centre moments a good may not cross: the roll, the turn stamp and a bot's line (#721). Gains live on the hand (#773).
const CENTRE = '[data-testid="roll-moment"],[data-testid="turn-moment"],[data-testid="bot-moment"]';
const PAD = 8;

// The visible owner of a point: the card, or nothing when a sheet, a menu or another surface sits over it.
const owns = (card: Element, x: number, y: number) => {
  const hit = document.elementFromPoint(x, y);
  return !!hit && card.contains(hit);
};

// The centre of the seat's `res` icon in canvas-local CSS pixels, or null when it is missing, hidden, clipped or covered.
// `full` also hit-tests the icon's corners, so a card half under a sheet or cut off by a scroller is refused at admission.
export function handTarget(seat: string, res: Resource, canvas: DOMRect, full: boolean): { x: number; y: number } | null {
  const dock = [...document.querySelectorAll('[data-testid="hand-dock"]')].find((d) => (d as HTMLElement).dataset["seat"] === seat);
  const card = dock?.querySelector(`[data-testid="resource-${res}"]`);
  const icon = card?.querySelector(".goods-icon");
  if (!card || !icon?.isConnected) return null;
  const r = icon.getBoundingClientRect();
  if (!(r.width > 0 && r.height > 0)) return null;
  const vv = window.visualViewport;
  const [vl, vt] = [vv?.offsetLeft ?? 0, vv?.offsetTop ?? 0];
  const [vr, vb] = [vl + (vv?.width ?? innerWidth), vt + (vv?.height ?? innerHeight)];
  if (r.left < Math.max(vl, canvas.left) || r.top < Math.max(vt, canvas.top) || r.right > Math.min(vr, canvas.right) || r.bottom > Math.min(vb, canvas.bottom)) return null;
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  if (!owns(card, x, y)) return null;
  if (full && ![[r.left + 1, r.top + 1], [r.right - 1, r.top + 1], [r.left + 1, r.bottom - 1], [r.right - 1, r.bottom - 1]].every(([px, py]) => owns(card, px!, py!))) return null;
  return { x: x - canvas.left, y: y - canvas.top };
}

// The centre text on screen now, in canvas-local CSS pixels, each grown by 8 px.
export function centreRects(canvas: DOMRect): Rect[] {
  const out: Rect[] = [];
  for (const el of document.querySelectorAll(CENTRE)) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) out.push({ left: r.left - canvas.left - PAD, top: r.top - canvas.top - PAD, right: r.right - canvas.left + PAD, bottom: r.bottom - canvas.top + PAD });
  }
  return out;
}
