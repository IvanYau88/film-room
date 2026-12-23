import Link from "next/link";
import { getSignedIn } from "@/auth/server";
import { AccountMenu } from "@/components/account-menu";
import { NavLink } from "@/components/nav-link";
import { ThemeToggle } from "@/components/theme-toggle";
import { UnitsToggle } from "@/components/units";
import { CoachViewBanner } from "@/components/view-switch";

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
  const name = viewer?.role === "player" ? viewer.player.name : (account?.username ?? (coach?.admin ? "Admin" : "Coach"));

  return (
    // Sticks on desktop only: on phones the video is what sticks to the top (review and player pages).
    <header className="float-bar z-30 shrink-0 lg:sticky lg:top-0 print:hidden">
      <div className="flex h-14 w-full items-center gap-2 px-4">
        <Link href="/" aria-label="Film Room" className="flex shrink-0 items-center gap-2 text-base font-semibold tracking-tight sm:mr-3">
          <span aria-hidden className="grid size-6 place-items-center rounded-full bg-primary text-primary-foreground">
            <span className="size-2 rounded-full border-2 border-primary-foreground" />
          </span>
          {/* The mark alone on the narrowest phones, so the nav and toggles fit beside it. */}
          <span className="hidden min-[420px]:inline">Film Room</span>
        </Link>
        {signedIn && (
          <nav className="flex min-w-0 items-center gap-1" aria-label="Main">
            {links.map((l) => (
              <NavLink key={l.href} href={l.href} match={l.match}>
                {l.label}
              </NavLink>
            ))}
          </nav>
        )}
        <div className="ml-auto flex min-w-0 items-center gap-1 sm:gap-2">
          {/* Distances and speeds are on the review screen's panels, a desktop screen; on phones the bar has no room. */}
          <div className="hidden sm:block">
            <UnitsToggle />
          </div>
          <ThemeToggle />
          {signedIn && <AccountMenu name={name} title={account ? `Signed in as ${account.username}` : undefined} canViewAsCoach={Boolean(coach?.admin)} />}
        </div>
      </div>
      {coach?.viewingAsCoach && <CoachViewBanner />}
    </header>
  );
}
