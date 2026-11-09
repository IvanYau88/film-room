import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getViewer, pageViewer } from "@/auth/server";
import { loadPlayerPage } from "@/auth/viewer";
import { PlayerClient } from "@/components/player-client";
import { getRepo } from "@/db";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  const viewer = await getViewer();
  const page = viewer ? await loadPlayerPage(viewer, slug, await getRepo()) : null;
  return { title: page?.player.name ?? "Player" };
}

/** The coach sees any player's page, with coach notes; a player sees only their own, without them. */
export default async function PlayerPage({ params }: Params) {
  const { slug } = await params;
  const viewer = await pageViewer(`/players/${slug}`);
  const page = await loadPlayerPage(viewer, slug, await getRepo());
  if (!page) notFound();

  return (
    <div>
      {page.coach && (
        <Link href="/players" className="text-sm text-soft underline underline-offset-2 hover:text-ink">
          Back to team
        </Link>
      )}
      <h1 className="mb-4 mt-1 text-3xl font-semibold tracking-tight">{page.player.name}</h1>
      <PlayerClient player={page.player} clips={page.clips} roster={page.roster} summary={page.summary} coach={page.coach} />
    </div>
  );
}
