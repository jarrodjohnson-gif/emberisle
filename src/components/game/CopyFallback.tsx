// What useCopy (CopyText.tsx) shows and says. Only the lobby and the table menu draw it, so it loads with them.
import { useEffect, useRef } from "react";
import type { CopyState } from "@/components/game/CopyText";
import { cn } from "@/lib/utils";

// The polite live region is always mounted so a change is announced; the field shows only after a failed copy.
export function CopyFallback({ state, label, className, done = "Copied" }: { state: CopyState<string>; label: string; className?: string; done?: string | undefined }) {
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (state && !state.ok) {
      field.current?.focus();
      field.current?.select();
    }
  }, [state]);
  return (
    <>
      <p aria-live="polite" className="sr-only" data-testid="copy-status">
        {state ? (state.ok ? done : "Select and copy") : ""}
      </p>
      {state && !state.ok ? (
        <label className={cn("flex flex-col gap-1 text-xs text-muted", className)}>
          Select and copy
          <textarea
            ref={field}
            readOnly
            aria-label={label}
            data-testid="copy-fallback"
            value={state.text}
            rows={state.text.includes("\n") ? 4 : 1}
            wrap={state.text.includes("\n") ? "soft" : "off"}
            className="w-full resize-none rounded-[8px] border border-border bg-surface px-2 py-1 text-sm text-fg"
          />
        </label>
      ) : null}
    </>
  );
}
