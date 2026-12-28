import type { ComponentProps, ComponentType } from "react";
import { ChevronsUpDown } from "lucide-react";

// #3491: one row of the title's Game options: an icon, the name, and the choice in grey on the right. The select is real and
// fills the row, so a tap anywhere on it opens the list; the icon and the words lie over it and let taps through (styles.css).
export function OptionRow({ icon: Icon, name, className = "", ...select }: ComponentProps<"select"> & { icon: ComponentType; name: string }) {
  return (
    <label className={`option-row ${className}`}>
      <select {...select} />
      <Icon />
      <span>{name}</span>
      <ChevronsUpDown />
    </label>
  );
}
