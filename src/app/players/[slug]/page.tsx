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
type Props = Params & { searchParams: Promise<{ clip?: string | string[]; view?: string | string[] }> };

/**
 * Loaded once per request, shared by the title and the page. `asPlayer`: an admin looking at the page as the
 * player sees it, loaded exactly as for that player's own sign-in, so the preview cannot show more or less.
 */
const playerPage = cache(async (slug: string, asPlayer: boolean) => {
  const viewer = await getViewer();
  if (!viewer) return null;
  const repo = await getRepo();
  const options = { tracking: trackingConfig().enabled };
  if (asPlayer && viewer.role === "coach" && viewer.admin) {
    const player = await repo.getPlayerBySlug(slug);
    if (!player) return null;
    const page = await loadPlayerPage({ role: "player", accountId: null, username: null, player }, slug, repo, options);
    return page && { ...page, preview: true };
  }
  const page = await loadPlayerPage(viewer, slug, repo, options);
  return page && { ...page, preview: false, canPreview: viewer.role === "coach" && viewer.admin };
});

const first = (raw: string | string[] | undefined) => (Array.isArray(raw) ? raw[0] : raw) ?? null;

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const page = await playerPage((await params).slug, first((await searchParams).view) === "player");
  return { title: page?.player.name ?? "Player" };
}

/**
 * The coach sees any player's page, with coach notes; a player sees only their own, without them. An admin
 * can also see it as the player does (`?view=player`).
 */
export default async function PlayerPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const query = await searchParams;
  // A shared clip link (?clip=<id>) opens on that clip, also after signing in.
  const clipId = first(query.clip);
  await pageViewer(`/players/${slug}${clipId ? `?clip=${encodeURIComponent(clipId)}` : ""}`);
  const page = await playerPage(slug, first(query.view) === "player");
  if (!page) notFound();

  const quiet = "text-[0.8125rem] text-muted-foreground underline underline-offset-2 hover:text-foreground";
  return (
    <PlayerClient
      player={page.player}
      clips={page.clips}
      roster={page.roster}
      summary={page.summary}
      coach={page.coach}
      followClipIds={page.followClipIds}
      openClipId={clipId}
      preview={page.preview}
      // Keys: when either arrives after the page, React sees it as one of a list and warns without one.
      heading={
        <div key="heading">
          {page.preview && (
            <p role="status" className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg bg-coaching-bg px-4 py-2.5 text-sm">
              <span>You are seeing {page.player.name}&rsquo;s page as {page.player.name} sees it.</span>
              <Link href={`/players/${slug}`} className="font-medium underline underline-offset-2 hover:text-foreground">
                Back to your view
              </Link>
            </p>
          )}
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <h1 className="mr-auto text-lg leading-6 font-semibold">{page.player.name}</h1>
            {page.coach && (
              <Link href="/players" className={quiet}>
                Back to team
              </Link>
            )}
            {"canPreview" in page && page.canPreview && (
              <Link href={`/players/${slug}?view=player`} className={quiet}>
                View as player
              </Link>
            )}
            {page.clips.length > 0 && (
              <Link href={`/players/${slug}/print`} className={quiet}>
                Print sheet
              </Link>
            )}
          </div>
        </div>
      }
      soFar={page.soFar && <PlayerSoFar key="so-far" films={page.soFar} />}
    />
  );
}
