import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * Shared look for every text box, select and text area. Inputs stay opaque with a real border so typed text is always
 * readable, and the type is 16px on phones so iOS does not zoom in on focus.
 */
export const inputClass =
  "min-h-9 w-full min-w-0 rounded-md border border-input bg-card px-3 py-1 text-base text-foreground shadow-xs transition-[color,box-shadow,border-color] outline-none placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground hover:not-disabled:border-muted-foreground/60 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 sm:text-sm dark:bg-input/30 file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground";

export function Input({ className, type, ...props }: ComponentProps<"input">) {
  return <input type={type} data-slot="input" className={cn(inputClass, className)} {...props} />;
}

export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return <textarea data-slot="textarea" className={cn(inputClass, "min-h-16 py-2", className)} {...props} />;
}

/** The browser's own select, styled like the inputs: its open list stays native, which phones handle best. */
export function NativeSelect({ className, ...props }: ComponentProps<"select">) {
  return <select data-slot="native-select" className={cn(inputClass, "cursor-pointer pr-8", className)} {...props} />;
}
