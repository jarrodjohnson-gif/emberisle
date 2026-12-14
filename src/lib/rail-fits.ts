// #2302: a desktop window too short for the seat rail over the tray shows the seats as the strip in the header (Hud.tsx), and
// the island's hole (mobile-fit.ts, playHole) frees the left side. The rail starts 80 px down and each seat takes 54 px; under
// it go a banner or the first-game tip (48 px with its gap) and the tray (144 px with the bottom margin). Four seats need a
// window 492 px tall. Its own file, so the HUD gets it without the fit code.
export const railFits = (cssH: number, seats: number) => cssH >= 276 + 54 * seats;
