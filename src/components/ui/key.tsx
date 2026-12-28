/** The keyboard shortcut on a button; left out on phones and where the row of buttons is short of room. */
export function Key({ on = false, children }: { /** On a filled button. */ on?: boolean; children: string }) {
  return (
    <kbd className={`hidden h-5 min-w-5 items-center justify-center rounded-sm px-1 font-sans text-xs font-medium lg:inline-flex @max-[60rem]:hidden ${on ? "bg-primary-foreground/20" : "bg-muted text-muted-foreground"}`}>
      {children}
    </kbd>
  );
}
