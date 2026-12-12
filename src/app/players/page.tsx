import type { Metadata } from "next";
import Link from "next/link";
import { coachPage } from "@/auth/server";
import { HelperKeys } from "@/components/helper-keys";
import { TeamAccess } from "@/components/team-access";
import { TeamGrid } from "@/components/team-grid";
import { getRepo } from "@/db";
import { isOurs } from "@/lib/teams";
import { trackingConfig } from "@/tracking/server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Team" };

export default async function PlayersPage() {
  const coach = await coachPage("/players");
  const repo = await getRepo();
  const tracking = trackingConfig();
  const showKeys = coach.admin && tracking.enabled && Boolean(tracking.helperToken);
  const [allPlayers, mix, invite, accounts, helperKeys] = await Promise.all([
    repo.listPlayers(),
    repo.acceptedClipMix(),
    repo.getInviteCode(),
    repo.listTeamAccounts(),
    showKeys ? repo.listHelperKeys() : Promise.resolve([]),
  ]);

  // Other teams' players are for naming their film only (Edit roster, "Other teams").
  const players = allPlayers.filter(isOurs);
  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-4 flex items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Team</h1>
          <p className="mt-1 text-muted-foreground">Every player&rsquo;s clips. A signed-in player sees only their own page.</p>
        </div>
        <div className="flex flex-wrap justify-end gap-1">
          {/* A file download, not a page: a plain link (with `download`) rather than next/link. */}
          <a href="/api/clips/export" download className="rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground underline underline-offset-2 hover:text-foreground">
            Download all clips (CSV)
          </a>
          <Link href="/roster" className="rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground underline underline-offset-2 hover:text-foreground">
            Edit roster
          </Link>
        </div>
      </div>
      <TeamGrid players={players.map(({ id, name, slug }) => ({ id, name, slug }))} mix={mix} />
      <TeamAccess invite={invite} accounts={accounts} roster={players.map(({ id, name }) => ({ id, name }))} selfId={coach.accountId} admin={coach.admin} />
      {showKeys && <HelperKeys initial={helperKeys} />}
    </div>
  );
}
