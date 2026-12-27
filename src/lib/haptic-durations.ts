// #542: durations shared with the direct proof API; this data has no motor or UI side effects.
// #3349: `seven` is two pulses (on, off, on); the rest are one.
export const HAPTIC_MS = { land: 10, pay: 8, yourTurn: 15, fortune: 10, tradeOffer: 10, win: 20, seven: [15, 60, 15], robbed: 30, tradeDone: 12, award: 18, loss: 25 } as const;
