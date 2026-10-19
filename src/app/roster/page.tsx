import type { Metadata } from "next";
import Link from "next/link";
import { RosterEditor } from "@/components/roster-editor";
import { getRepo } from "@/db";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Edit roster" };

export default async function RosterPage() {
  const players = await (await getRepo()).listPlayers();
  return (
    <div className="mx-auto max-w-xl">
      <Link href="/players" className="text-sm text-soft underline underline-offset-2 hover:text-ink">
        Back to team
      </Link>
      <h1 className="mb-1 mt-2 text-2xl font-semibold tracking-tight">Edit roster</h1>
      <p className="mb-4 text-soft">
        The voice agent matches spoken names against this list. Renaming keeps a player&rsquo;s link and clips.
      </p>
      <RosterEditor players={players} />
    </div>
  );
}
