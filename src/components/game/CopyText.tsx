// Copy-to-clipboard with a fallback (#343). `navigator.clipboard` exists only in secure contexts, so on a LAN address over
// plain http (the "On your network" join line) it is missing, and it can also be denied. Then the text is shown in a
// read-only field (CopyFallback.tsx), focused with its text selected, so the person can copy it by hand. Either outcome is announced.
import { useEffect, useRef, useState } from "react";

export type CopyState<K extends string> = { what: K; text: string; ok: boolean } | null;

export function useCopy<K extends string>(key?: unknown) {
  const [state, setState] = useState<CopyState<K>>(null);
  const timer = useRef<number>(undefined);
  const seq = useRef(0);
  const cancel = () => {
    seq.current++;
    window.clearTimeout(timer.current);
  };
  const reset = () => {
    cancel();
    setState(null);
  };
  useEffect(() => {
    reset();
    return cancel;
  }, [key]);
  const copy = (what: K, text: string, ms = 1500) => {
    const mine = ++seq.current;
    window.clearTimeout(timer.current);
    const done = (ok: boolean) => {
      if (mine !== seq.current) return;
      setState({ what, text, ok });
      if (ok) timer.current = window.setTimeout(() => setState(null), ms);
    };
    try {
      if (typeof navigator.clipboard?.writeText !== "function") done(false);
      else Promise.resolve(navigator.clipboard.writeText(text)).then(() => done(true), () => done(false));
    } catch {
      done(false);
    }
  };
  return { state, copy, reset };
}
