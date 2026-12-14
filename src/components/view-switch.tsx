"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";

/** Switch this browser between the admin's own view and the app as a coach sees it (`/api/auth/view`). */
function useViewSwitch(to: "coach" | "admin") {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await api("/api/auth/view", { body: { as: to } });
      router.refresh();
    } finally {
      setBusy(false);
    }
  };
  return { busy, go: () => void go() };
}

/** Header button for an admin: look at the app as a coach sees it. */
export function ViewAsCoach() {
  const { busy, go } = useViewSwitch("coach");
  return (
    <button
      type="button"
      className="nav-link hidden whitespace-nowrap sm:inline-flex"
      disabled={busy}
      onClick={go}
      title="See Film Room as a coach sees it, without the tracking setup"
    >
      View as coach
    </button>
  );
}

/** While an admin looks at the coach's view: says so, with the way back. */
export function CoachViewBanner() {
  const { busy, go } = useViewSwitch("admin");
  return (
    <div role="status" className="border-b border-border bg-coaching-bg print:hidden">
      <div className="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2 text-sm sm:px-6">
        <p>You are seeing Film Room as a coach sees it.</p>
        <button type="button" className="font-medium underline underline-offset-2 hover:text-foreground" disabled={busy} onClick={go}>
          Back to admin view
        </button>
      </div>
    </div>
  );
}
