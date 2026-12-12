import Link from "next/link";
import type { SetupStep } from "@/lib/first-run";

/** The Films page before the first film: the setup steps in order, with the ones already done ticked. */
export function FirstRun({ steps }: { steps: SetupStep[] }) {
  return (
    <ol className="panel space-y-3 rounded-2xl p-5" aria-label="Getting started">
      {steps.map((s, k) => (
        <li key={s.key} className="flex gap-3" data-step={s.key} data-done={s.done || undefined}>
          <span
            aria-hidden
            className={`grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold ${s.done ? "bg-positive text-primary-foreground" : "border border-border text-muted-foreground"}`}
          >
            {s.done ? "✓" : k + 1}
          </span>
          <div className={s.done ? "text-muted-foreground" : undefined}>
            <p className="font-medium">
              {s.href && !s.done ? (
                <Link href={s.href} className="underline underline-offset-2 hover:text-primary">
                  {s.title}
                </Link>
              ) : (
                s.title
              )}
              {s.done && <span className="sr-only"> (done)</span>}
            </p>
            <p className="text-sm text-muted-foreground">{s.detail}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}
