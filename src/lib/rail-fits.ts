// #2302: a desktop window too short for the four-seat rail over the tray shows the seats as the strip in the header (Hud.tsx),
// and the island's hole (mobile-fit.ts, playHole) frees the left side. The rail starts 80 px down and each seat takes 54 px;
// under it go a banner or the first-game tip (48 px with its gap) and the tray (144 px with the bottom margin): 492 px in all.
// A five or six seat table keeps its rail, which scrolls inside itself at short heights (docs/design/six-players.md, styles.css).
// Its own file, so the HUD gets it without the fit code.
// #2988: the rail itself shows from 48rem wide (SeatRail.tsx, `md:`), and a media query's rem follows the browser's text
// setting. A computer window narrower than that shows the strip.
export const RAIL_WIDE = "(min-width: 48rem)";
export const railFits = (cssH: number, seats: number) => seats > 4 || cssH >= 276 + 54 * seats;
