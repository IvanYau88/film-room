"use client";

import { ChevronDown, CircleUser } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef } from "react";
import { Menu, MenuItem } from "@/components/ui/menu";
import { useViewSwitch } from "@/components/view-switch";

/** Who is signed in, and what they can do about it. */
export function AccountMenu({ name, title, canViewAsCoach }: { name: string; title?: string; canViewAsCoach: boolean }) {
  const here = usePathname() === "/account";
  const { busy, go } = useViewSwitch("coach");
  // A real form post, outside the menu: the menu's items are gone from the page once one is chosen.
  const signOut = useRef<HTMLFormElement>(null);
  return (
    <>
      <Menu
        trigger={
          <button type="button" className="nav-link min-w-0 gap-1.5" aria-label={`Account menu, ${name}`} aria-current={here ? "page" : undefined} title={title}>
            <CircleUser aria-hidden className="size-4 shrink-0" />
            <span className="hidden max-w-48 truncate sm:inline">{name}</span>
            <ChevronDown aria-hidden className="size-4 shrink-0" />
          </button>
        }
      >
        <MenuItem asChild>
          <Link href="/account" aria-current={here ? "page" : undefined}>
            Account
          </Link>
        </MenuItem>
        {canViewAsCoach && (
          <MenuItem disabled={busy} onSelect={go} title="See Film Room as a coach sees it, without the tracking setup">
            View as coach
          </MenuItem>
        )}
        <MenuItem onSelect={() => signOut.current?.requestSubmit()}>Sign out</MenuItem>
      </Menu>
      <form ref={signOut} action="/api/auth/sign-out" method="post" hidden />
    </>
  );
}
