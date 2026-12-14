import Link from "next/link";
import { getSignedIn } from "@/auth/server";
import { NavLink } from "@/components/nav-link";
import { ThemeToggle } from "@/components/theme-toggle";
import { UnitsToggle } from "@/components/units";
import { CoachViewBanner, ViewAsCoach } from "@/components/view-switch";

export async function Header() {
  const signedIn = await getSignedIn();
  const viewer = signedIn?.viewer ?? null;
  const account = signedIn?.account ?? null;
  const links =
    viewer?.role === "coach"
      ? [
          { href: "/", label: "Films", match: ["/", "/films"] },
          { href: "/players", label: "Team", match: ["/players", "/roster"] },
        ]
      : viewer
        ? [{ href: `/players/${viewer.player.slug}`, label: "My clips", match: ["/players"] }]
        : [];
  const coach = viewer?.role === "coach" ? viewer : null;
  // The divider separates the name from the nav links, so it goes when there are none (/waiting). Each class
  // stands alone in the source: Tailwind finds classes by scanning it, and missed `sm:inline${...}`.
  const nameClass = ["hidden max-w-48 truncate text-sm text-muted-foreground sm:inline", links.length > 0 ? "ml-2 border-l border-border pl-3" : ""].join(" ").trim();

  return (
    // Sticks on desktop only: on phones the video is what sticks to the top (review and player pages).
    <header className="float-bar z-30 lg:sticky lg:top-0 print:hidden">
      <div className="flex h-14 w-full items-center justify-between gap-2 px-4 sm:px-6">
        <Link href="/" aria-label="Film Room" className="flex shrink-0 items-center gap-2 text-lg font-semibold tracking-tight">
          <span aria-hidden className="grid size-6 place-items-center rounded-full bg-primary text-primary-foreground">
            <span className="size-2 rounded-full border-2 border-primary-foreground" />
          </span>
          {/* The mark alone on the narrowest phones, so the nav and toggles fit beside it. */}
          <span className="hidden min-[420px]:inline">Film Room</span>
        </Link>
        <div className="flex min-w-0 items-center gap-1 sm:gap-2">
          {signedIn && (
            <nav className="flex min-w-0 items-center gap-1" aria-label="Main">
              {links.map((l) => (
                <NavLink key={l.href} href={l.href} match={l.match}>
                  {l.label}
                </NavLink>
              ))}
              {account ? (
                <Link
                  href="/account"
                  className={`${nameClass} hover:text-foreground hover:underline`}
                  title={`Signed in as ${account.username}. Change password.`}
                >
                  {viewer?.role === "player" ? viewer.player.name : account.username}
                </Link>
              ) : (
                <span className={nameClass}>{viewer?.role === "player" ? viewer.player.name : coach?.admin ? "Admin" : "Coach"}</span>
              )}
              {coach?.admin && <ViewAsCoach />}
              <form action="/api/auth/sign-out" method="post">
                <button type="submit" className="nav-link whitespace-nowrap">
                  Sign out
                </button>
              </form>
            </nav>
          )}
          {/* Distances and speeds are on the review screen's panels, a desktop screen; on phones the bar has no room. */}
          <div className="hidden sm:block">
            <UnitsToggle />
          </div>
          <ThemeToggle />
        </div>
      </div>
      {coach?.viewingAsCoach && <CoachViewBanner />}
    </header>
  );
}
