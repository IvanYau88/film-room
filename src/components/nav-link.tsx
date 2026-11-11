"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/** A header link that marks itself as the current page (`aria-current`, styled by `.nav-link`). */
export function NavLink({ href, match, children }: { href: string; match: string[]; children: React.ReactNode }) {
  const path = usePathname() ?? "";
  const here = match.some((m) => (m === "/" ? path === "/" : path === m || path.startsWith(`${m}/`)));
  return (
    <Link href={href} className="nav-link" aria-current={here ? "page" : undefined}>
      {children}
    </Link>
  );
}
