import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { getViewer, pageViewer } from "@/auth/server";
import { loadPlayerPage } from "@/auth/viewer";
import { PlayerClient } from "@/components/player-client";
import { PlayerSoFar } from "@/components/stats-so-far";
import { getRepo } from "@/db";
import { trackingConfig } from "@/tracking/server";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };
type Props = Params & { searchParams: Promise<{ clip?: string | string[] }> };

/** Loaded once per request, shared by the title and the page. */
const playerPage = cache(async (slug: string) => {
  const viewer = await getViewer();
  return viewer ? loadPlayerPage(viewer, slug, await getRepo(), { tracking: trackingConfig().enabled }) : null;
});

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const page = await playerPage((await params).slug);
  return { title: page?.player.name ?? "Player" };
}

/** The coach sees any player's page, with coach notes; a player sees only their own, without them. */
export default async function PlayerPage({ params, searchParams }: Props) {
  const { slug } = await params;
  // A shared clip link (?clip=<id>) opens on that clip, also after signing in.
  const raw = (await searchParams).clip;
  const clipId = (Array.isArray(raw) ? raw[0] : raw) ?? null;
  await pageViewer(`/players/${slug}${clipId ? `?clip=${encodeURIComponent(clipId)}` : ""}`);
  const page = await playerPage(slug);
  if (!page) notFound();

  return (
    <div>
      {page.coach && (
        <Link href="/players" className="text-sm text-soft underline underline-offset-2 hover:text-ink">
          Back to team
        </Link>
      )}
      <div className="mb-4 mt-1 flex items-baseline justify-between gap-3">
        <h1 className="text-3xl font-semibold tracking-tight">{page.player.name}</h1>
        {page.clips.length > 0 && (
          <Link href={`/players/${slug}/print`} className="text-sm text-soft underline underline-offset-2 hover:text-ink">
            Print sheet
          </Link>
        )}
      </div>
      {page.soFar && <PlayerSoFar films={page.soFar} />}
      <PlayerClient player={page.player} clips={page.clips} roster={page.roster} summary={page.summary} coach={page.coach} followClipIds={page.followClipIds} openClipId={clipId} />
    </div>
  );
}
