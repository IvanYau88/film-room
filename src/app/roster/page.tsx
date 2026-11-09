import type { Metadata } from "next";
import Link from "next/link";
import { coachPage } from "@/auth/server";
import { RosterEditor } from "@/components/roster-editor";
import { getRepo } from "@/db";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Edit roster" };

export default async function RosterPage() {
  await coachPage("/roster");
  const players = await (await getRepo()).listPlayers();
  return (
    <div className="mx-auto max-w-2xl">
      <Link href="/players" className="text-sm text-soft underline underline-offset-2 hover:text-ink">
        Back to team
      </Link>
      <h1 className="mb-1 mt-2 text-2xl font-semibold tracking-tight">Edit roster</h1>
      <p className="mb-1 text-soft">
        The voice agent matches spoken names against this list. Renaming keeps a player&rsquo;s link and clips.
      </p>
      <p className="mb-4 text-soft">
        Players sign in with their own accounts: share the invite link and link each account to a name on the{" "}
        <Link href="/players" className="underline underline-offset-2 hover:text-ink">
          Team page
        </Link>
        . They see only their own clips, never coach notes.
      </p>
      <RosterEditor players={players} />
    </div>
  );
}
