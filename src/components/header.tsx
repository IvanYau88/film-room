import Link from "next/link";
import { getSignedIn } from "@/auth/server";

const navLink = "rounded-lg px-3 py-2 text-sm font-medium text-soft hover:bg-surface-2 hover:text-ink";

export async function Header() {
  const signedIn = await getSignedIn();
  const viewer = signedIn?.viewer ?? null;
  const account = signedIn?.account ?? null;
  const links =
    viewer?.role === "coach"
      ? [
          { href: "/", label: "Films" },
          { href: "/players", label: "Team" },
        ]
      : viewer
        ? [{ href: `/players/${viewer.player.slug}`, label: "My clips" }]
        : [];
  // The divider separates the name from the nav links, so it goes when there are none (/waiting).
  const nameClass = `hidden max-w-48 truncate text-sm text-soft sm:inline${links.length > 0 ? " ml-2 border-l border-line pl-3" : ""}`;

  return (
    <header className="border-b border-line bg-surface">
      <div className="mx-auto flex h-14 w-full max-w-7xl items-center justify-between gap-2 px-4 sm:px-6">
        <Link href="/" className="flex shrink-0 items-center gap-2 text-lg font-semibold tracking-tight">
          <span aria-hidden className="grid size-6 place-items-center rounded-full bg-turf text-turf-ink">
            <span className="size-2 rounded-full border-2 border-turf-ink" />
          </span>
          Film Room
        </Link>
        {signedIn && (
          <nav className="flex min-w-0 items-center gap-1" aria-label="Main">
            {links.map((l) => (
              <Link key={l.href} href={l.href} className={navLink}>
                {l.label}
              </Link>
            ))}
            {account ? (
              <Link
                href="/account"
                className={`${nameClass} hover:text-ink hover:underline`}
                title={`Signed in as ${account.username}. Change password.`}
              >
                {viewer?.role === "player" ? viewer.player.name : account.username}
              </Link>
            ) : (
              <span className={nameClass}>
                {viewer?.role === "player" ? viewer.player.name : "Coach"}
              </span>
            )}
            <form action="/api/auth/sign-out" method="post">
              <button type="submit" className={navLink}>
                Sign out
              </button>
            </form>
          </nav>
        )}
      </div>
    </header>
  );
}
