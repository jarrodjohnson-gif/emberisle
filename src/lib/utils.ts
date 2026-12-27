import type { KeyboardEvent } from "react";
import { clsx, type ClassValue } from "clsx";
import { mergeClasses } from "./class-merge";

export function cn(...inputs: ClassValue[]) {
  return mergeClasses(clsx(inputs));
}

export { mulberry32 } from "./game/random";

export function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function tableCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  const buf = new Uint8Array(4);
  crypto.getRandomValues(buf);
  for (const b of buf) out += alphabet[b % alphabet.length];
  return out;
}

// #3199: the Enter (or Escape) that accepts or drops a word still being composed, in Japanese, Chinese or Korean, is for the
// keyboard and not for the field. Safari ends the composition before that key press and marks it only with key code 229.
export const composing = (e: KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229;
