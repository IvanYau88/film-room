import type { Metadata } from "next";
import Link from "next/link";
import { coachPage } from "@/auth/server";
import { AddTeam, RosterEditor } from "@/components/roster-editor";
import { isOurs, otherTeams, teamOf } from "@/lib/teams";
import { getRepo } from "@/db";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Edit roster" };

export default async function RosterPage() {
  await coachPage("/roster");
  const players = await (await getRepo()).listPlayers();
  return (
    <div className="mx-auto max-w-2xl">
      <Link href="/players" className="text-sm text-muted-foreground underline underline-offset-2 hover:text-foreground">
        Back to team
      </Link>
      <h1 className="mb-1 mt-2 text-2xl font-semibold tracking-tight">Edit roster</h1>
      <p className="mb-1 text-muted-foreground">
        The voice agent matches spoken names against this list. Renaming keeps a player&rsquo;s link and clips.
      </p>
      <p className="mb-4 text-muted-foreground">
        Players sign in with their own accounts: share the invite link and link each account to a name on the{" "}
        <Link href="/players" className="underline underline-offset-2 hover:text-foreground">
          Team page
        </Link>
        . They see only their own clips, never coach notes.
      </p>
      <RosterEditor players={players.filter(isOurs)} />

      <h2 className="mb-1 mt-10 text-xl font-semibold tracking-tight">Other teams</h2>
      <p className="mb-4 text-muted-foreground">
        Opponents whose film you name. They are offered for naming only on films they play in (set under Player tracking
        on the film), never appear on the Team page and never get accounts.
      </p>
      {otherTeams(players).map((team) => (
        <section key={team} className="mb-6">
          <h3 className="mb-2 font-semibold">{team}</h3>
          <RosterEditor players={players.filter((p) => teamOf(p) === team)} team={team} />
        </section>
      ))}
      <h3 className="mb-2 font-semibold">Add a team</h3>
      <AddTeam />
    </div>
  );
}
