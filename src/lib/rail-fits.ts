// #2302: a desktop window too short for the four-seat rail over the tray shows the seats as the strip in the header (Hud.tsx),
// and the island's hole (mobile-fit.ts, playHole) frees the left side. The rail starts 80 px down and each seat takes 54 px;
// under it go a banner or the first-game tip (48 px with its gap) and the tray (144 px with the bottom margin): 492 px in all.
// A five or six seat table keeps its rail, which scrolls inside itself at short heights (docs/design/six-players.md, styles.css).
// Its own file, so the HUD gets it without the fit code.
// #2988: `text` is the root text size over 16 px. A larger one starts the rail lower (5rem) and spreads its cards (gap-1), each
// card grows by up to 11 px (styles.css, `.seat-card`) and the tip under it by up to 88 px more, so the window has to be that
// much taller. A five or six seat rail scrolls in `100dvh - 14.25rem` (styles.css), so at large text it needs 170 px of that.
export const railFits = (cssH: number, seats: number, text = 1) => {
  const more = Math.max(0, text - 1) || 0;
  if (seats > 4) return !more || cssH >= 228 * text + 170;
  return cssH >= 276 + 54 * seats + 168 * more + seats * Math.min(32 * more, 11) + 4 * more * (seats - 1);
};
