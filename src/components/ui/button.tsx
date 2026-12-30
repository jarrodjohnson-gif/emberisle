import type { ButtonHTMLAttributes, Ref } from "react";
import { cn } from "@/lib/utils";

const VARIANT = {
  default: "bg-fg text-bg",
  primary: "bg-fg text-bg",
  secondary: "border border-control-line bg-bg text-fg",
  sea: "bg-sea-ink text-white",
  accent: "bg-accent-ink text-white",
  outline: "border border-control-line bg-transparent text-fg",
  ghost: "bg-transparent text-fg",
} as const;

const SIZE = {
  default: "h-11 min-w-11 px-4",
  sm: "h-11 min-w-11 px-3",
  lg: "h-12 px-5",
  icon: "size-11 p-0",
} as const;

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: keyof typeof VARIANT;
  size?: keyof typeof SIZE;
  // Close and Cancel press with ui_back instead of ui_click.
  back?: boolean;
  // For a button that plays its own sound.
  silent?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

// The pressed and hover looks are one rule for every button (styles.css, #3330), and lib/sound.ts plays the click. Corners are rounded-control, 12 px (docs/design/polish.md).
export function Button({ variant = "default", size = "default", className, type = "button", back, silent, ...props }: ButtonProps) {
  return (
    <button
      type={type}
      data-press={silent ? "silent" : back ? "back" : undefined}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-[15px]/[22px] font-semibold transition-[translate,--press,background-color] duration-(--duration-press) ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg disabled:pointer-events-none disabled:text-muted disabled:bg-bg disabled:border-border",
        VARIANT[variant],
        SIZE[size],
        className,
      )}
      {...props}
    />
  );
}
