// #3234: where the roll's dice lie: on clear water beside the island, never over it. One place per layout, the same for every
// roll, so the eye learns it. All boxes are page pixels.
export type Box = { left: number; top: number; right: number; bottom: number };
// The middle of the dice and their sum, a die's side, the sum's size, whether the sum sits under the dice, and the side the
// dice come in from (away from the island).
export type DiceSpot = { x: number; y: number; die: number; sum: number; stack: boolean; from: 1 | -1 };

const DICE = [56, 48, 44, 40, 36, 28]; // 28 px is the least a die may be (docs/design/visual-direction.md)
const EDGE = 4;
const TIGHT = 1; // a 568x320 phone has 39 px of water between its seats and the island

// The group's box: two dice and the sum in a row, or the sum under the dice. Dice.tsx and styles.css (.roll-moment) draw it so.
export function groupSize(die: number, sum: number, stack: boolean): [number, number] {
  const pair = 2 * die + 8, wide = Math.round(sum * 1.6), high = Math.max(die, 36);
  return stack ? [Math.max(pair, wide), die + 8 + high] : [pair + 12 + wide, high];
}

export const meets = (a: Box, b: Box, gap = 0) => a.left < b.right + gap && a.right > b.left - gap && a.top < b.bottom + gap && a.bottom > b.top - gap;
export function boxOf(s: DiceSpot): Box {
  const [w, h] = groupSize(s.die, s.sum, s.stack);
  return { left: s.x - w / 2, right: s.x + w / 2, top: s.y - h / 2, bottom: s.y + h / 2 };
}

// The largest dice that fit clear of the island and the HUD: above the island, then beside it, then below; first clear of its
// docks and boats too (28 px), then only of the land. Null when the water holds none.
export function findSpot(view: Box, land: Box, solid: Box[]): DiceSpot | null {
  const midX = (land.left + land.right) / 2, midY = (land.top + land.bottom) / 2;
  for (const die of DICE) {
    const sum = die > 48 ? 56 : 48;
    for (const gap of [28, EDGE, TIGHT]) {
      for (const [side, stack] of [["top", false], ["right", false], ["right", true], ["left", false], ["left", true], ["bottom", false]] as const) {
        const [w, h] = groupSize(die, sum, stack);
        const x = side === "right" ? land.right + gap + w / 2 : side === "left" ? land.left - gap - w / 2 : midX;
        const y = side === "top" ? land.top - gap - h / 2 : side === "bottom" ? land.bottom + gap + h / 2 : midY;
        const spot: DiceSpot = { x, y, die, sum, stack, from: side === "right" ? 1 : -1 };
        const b = boxOf(spot);
        if (b.left >= view.left && b.right <= view.right && b.top >= view.top && b.bottom <= view.bottom && !solid.some((s) => meets(b, s, Math.min(gap, EDGE)))) return spot;
      }
    }
  }
  return null;
}
