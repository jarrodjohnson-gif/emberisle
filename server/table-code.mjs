// A random table code must not spell an offensive word (#2918). Each entry is matched anywhere in the code, so
// three letters also catch the four-letter codes around them. The alphabet has no I, O, 0 or 1.
const BLOCKED = [
  "ANAL", "ANUS", "ARSE", "ASS", "CUM", "CUNT", "DYKE", "FAG", "FCK", "FCUK", "FKU", "FUC", "FUK", "GYP", "HEBE", "HEEB",
  "JAP", "KKK", "KUNT", "KYKE", "NGGA", "NGGR", "NGR", "PHUK", "RAPE", "SEX", "SLUT", "SPAZ", "TARD", "TWAT", "WANK",
];
// Digits that read as letters: R4P3 is as bad as RAPE.
const LOOKS_LIKE = { 3: "E", 4: "A", 5: "S", 6: "G", 7: "T", 9: "G" };

export function blockedCode(code) {
  const read = code.replace(/[345679]/g, (d) => LOOKS_LIKE[d]);
  return BLOCKED.some((word) => read.includes(word));
}

// Four characters of `alphabet`, drawn again while the result is blocked or `taken`. `pick(n)` returns 0..n-1.
export function drawTableCode(alphabet, pick, taken) {
  for (;;) {
    let out = "";
    for (let i = 0; i < 4; i++) out += alphabet[pick(alphabet.length)];
    if (!blockedCode(out) && !taken(out)) return out;
  }
}
