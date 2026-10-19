import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PlayerClient } from "@/components/player-client";
import { getRepo } from "@/db";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  const player = await (await getRepo()).getPlayerBySlug(slug);
  return { title: player?.name ?? "Player" };
}

export default async function PlayerPage({ params }: Params) {
  const { slug } = await params;
  const repo = await getRepo();
  const player = await repo.getPlayerBySlug(slug);
  if (!player) notFound();

  const clips = await repo.listPlayerClips(player.id);
  const [summary, roster] = await Promise.all([repo.getSummary(player.id, clips), repo.listPlayers()]);

  return (
    <div>
      <Link href="/players" className="text-sm text-soft underline underline-offset-2 hover:text-ink">
        Back to team
      </Link>
      <h1 className="mb-4 mt-1 text-3xl font-semibold tracking-tight">{player.name}</h1>
      <PlayerClient player={player} clips={clips} roster={roster} summary={summary} />
    </div>
  );
}
