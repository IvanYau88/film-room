import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getViewer, pageViewer } from "@/auth/server";
import { loadPlayerPage } from "@/auth/viewer";
import { PrintButton } from "@/components/print-button";
import { getRepo } from "@/db";
import { formatRange } from "@/lib/clip-range";
import { sheetGroups } from "@/lib/print-sheet";
import { TAG_LABELS } from "@/lib/types";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

export const metadata: Metadata = { title: "Clip sheet" };

/**
 * A player's clip notes on one page to print and hand out at practice, grouped by kind. Same access as the
 * player page (the coach any player, a player only themselves) and only what a player sees: never coach notes.
 */
export default async function PrintSheet({ params }: Params) {
  const { slug } = await params;
  await pageViewer(`/players/${slug}/print`);
  const viewer = await getViewer();
  const page = viewer ? await loadPlayerPage(viewer, slug, await getRepo(), { tracking: false }) : null;
  if (!page) notFound();
  const groups = sheetGroups(page.clips);

  return (
    <article className="mx-auto max-w-2xl print:max-w-none print:text-black">
      <div className="mb-4 flex items-start justify-between gap-3 print:hidden">
        <Link href={`/players/${slug}`} className="text-sm text-muted-foreground underline underline-offset-2 hover:text-foreground">
          Back to clips
        </Link>
        <PrintButton />
      </div>
      <h1 className="text-3xl font-semibold tracking-tight">{page.player.name}</h1>
      <p className="mt-1 text-muted-foreground print:text-black">
        {page.clips.length} {page.clips.length === 1 ? "clip" : "clips"}
      </p>
      {groups.length === 0 && <p className="mt-6 text-muted-foreground">No clips yet.</p>}
      {groups.map((g) => (
        <section key={g.tag} aria-label={TAG_LABELS[g.tag]} className="mt-6 break-inside-avoid-page">
          <h2 className="border-b border-border pb-1 text-lg font-semibold print:border-black">
            {TAG_LABELS[g.tag]} <span className="font-normal text-muted-foreground print:text-black">({g.clips.length})</span>
          </h2>
          <ul className="mt-2 space-y-2">
            {g.clips.map((c) => (
              <li key={c.id} className="break-inside-avoid">
                <p className="text-sm text-muted-foreground print:text-black">
                  {c.film} · <span className="font-mono">{formatRange({ start: c.startSec, end: c.endSec })}</span>
                </p>
                <p>{c.note || "No note"}</p>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </article>
  );
}
