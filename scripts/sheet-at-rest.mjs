// #3331: a sheet rises 16 px as it opens (src/lib/sheet-motion.ts). A proof that measures one waits here for the end of the
// rise first, so it reads the sheet where it stays. `sheet` is a locator for the sheet, its backdrop or anything in it.
export const sheetAtRest = (sheet) =>
  sheet.evaluate((el) => {
    const rising = document.getAnimations().filter((a) => a.animationName?.startsWith("sheet-") && (a.effect.target.contains(el) || el.contains(a.effect.target)));
    return Promise.allSettled(rising.map((a) => a.finished));
  });
